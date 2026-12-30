// Shared Mustache-style template engine for agent tool inputs (Decision 108,
// 110, 112). Supports {{ path }} interpolation, {{{ raw }}} / raw-by-default
// interpolation, sections (#name/^name//name) over booleans/arrays/objects,
// comments ({{! ... }}), dotted own-property paths, and the `\{{` escape.
// No HTML escaping unless the caller explicitly opts in. Supports reserved
// `{{ mediaStore.<id>[.<accessor>] }}` and `{{ scratchpad.<key> }}` lookups.

import { IAgentMediaStoreHandle, IMediaRecord } from '../tools/IAgentTool.js';

export const MAX_TEMPLATE_CHARS = 1_048_576;
export const MAX_TEMPLATE_NESTING = 4;

const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export class TemplateError extends Error {}

export interface ITemplateLookupResult {
  found: boolean;
  value?: unknown;
  error?: string;
}

export type TemplateLookup = (path: string[]) => ITemplateLookupResult;

export interface ITemplateRenderOptions {
  escapeHtml?: boolean;
  strict?: boolean;
  preserveUnknown?: boolean;
}

export interface ITemplateRenderResult {
  output: string;
  used: string[];
  missing: string[];
}

export interface ITemplateValidationResult {
  valid: boolean;
  errors: string[];
  variables: string[];
}

interface ITextNode {
  kind: 'text';
  text: string;
}

interface IVariableNode {
  kind: 'variable';
  path: string[];
  pathText: string;
  raw: boolean;
  source: string;
}

interface ISectionNode {
  kind: 'section';
  path: string[];
  pathText: string;
  inverted: boolean;
  children: TemplateNode[];
}

type TemplateNode = ITextNode | IVariableNode | ISectionNode;

interface IParseResult {
  nodes: TemplateNode[];
  index: number;
  closedPath: string | null;
}

function pathText(path: string[]): string {
  return path.join('.');
}

function parsePath(raw: string): { path: string[]; pathText: string } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new TemplateError('Empty template tag.');
  }
  if (trimmed === '.' || trimmed === 'this') {
    return { path: [trimmed], pathText: trimmed };
  }
  const segments = trimmed.split('.').map((segment) => segment.trim());
  for (const segment of segments) {
    if (segment.length === 0) {
      throw new TemplateError(
        `Invalid template path '${trimmed}': empty segment.`
      );
    }
    if (BLOCKED_KEYS.has(segment)) {
      throw new TemplateError(
        `Template path '${trimmed}' uses blocked key '${segment}'.`
      );
    }
  }
  return { path: segments, pathText: trimmed };
}

function parseTemplate(template: string): TemplateNode[] {
  if (template.length > MAX_TEMPLATE_CHARS) {
    throw new TemplateError(
      `The template is too long (max ${MAX_TEMPLATE_CHARS} characters).`
    );
  }
  const result = parseNodes(template, 0, null);
  if (result.index < template.length) {
    throw new TemplateError('Unexpected trailing template content.');
  }
  return result.nodes;
}

function parseNodes(
  template: string,
  startIndex: number,
  expectedClose: string | null
): IParseResult {
  const nodes: TemplateNode[] = [];
  let textBuffer = '';
  let index = startIndex;

  const flushText = (): void => {
    if (textBuffer.length > 0) {
      nodes.push({ kind: 'text', text: textBuffer });
      textBuffer = '';
    }
  };

  while (index < template.length) {
    if (template.startsWith('\\{{', index)) {
      textBuffer += '{{';
      index += 3;
      continue;
    }

    if (!template.startsWith('{{', index)) {
      textBuffer += template[index];
      index++;
      continue;
    }

    flushText();

    const tagStart = index;
    const triple = template.startsWith('{{{', index);
    const openLen = triple ? 3 : 2;
    const closeToken = triple ? '}}}' : '}}';
    const closeIndex = template.indexOf(closeToken, index + openLen);
    if (closeIndex === -1) {
      throw new TemplateError('Unterminated template tag.');
    }
    const inner = template.slice(index + openLen, closeIndex).trim();
    index = closeIndex + closeToken.length;
    const source = template.slice(tagStart, index);

    if (inner.startsWith('!')) {
      continue;
    }

    if (inner.startsWith('#') || inner.startsWith('^')) {
      const inverted = inner.startsWith('^');
      const section = parsePath(inner.slice(1));
      const parsed = parseNodes(template, index, section.pathText);
      if (parsed.closedPath !== section.pathText) {
        throw new TemplateError(
          `Unclosed section '{{${inverted ? '^' : '#'}${section.pathText}}}'.`
        );
      }
      nodes.push({
        kind: 'section',
        path: section.path,
        pathText: section.pathText,
        inverted,
        children: parsed.nodes,
      });
      index = parsed.index;
      continue;
    }

    if (inner.startsWith('/')) {
      const closePath = parsePath(inner.slice(1));
      if (expectedClose === null) {
        throw new TemplateError(
          `Unexpected closing tag '{{/${closePath.pathText}}}'.`
        );
      }
      if (closePath.pathText !== expectedClose) {
        throw new TemplateError(
          `Mismatched closing tag '{{/${closePath.pathText}}}' (expected '{{/${expectedClose}}}').`
        );
      }
      return { nodes, index, closedPath: closePath.pathText };
    }

    const variable = parsePath(inner);
    nodes.push({
      kind: 'variable',
      path: variable.path,
      pathText: variable.pathText,
      raw: triple,
      source,
    });
  }

  if (expectedClose !== null) {
    throw new TemplateError(`Unclosed section '{{#${expectedClose}}}'.`);
  }

  flushText();
  return { nodes, index, closedPath: null };
}

function renderNodes(
  nodes: TemplateNode[],
  lookup: TemplateLookup,
  options: Required<ITemplateRenderOptions> & { nestedDepth?: number },
  scopes: unknown[],
  state: { used: Set<string>; missing: Set<string> }
): string {
  let output = '';

  for (const node of nodes) {
    if (node.kind === 'text') {
      output += node.text;
      continue;
    }

    if (node.kind === 'variable') {
      const resolved = resolveInScopes(node.path, scopes, lookup);
      if (resolved.error !== undefined) {
        throw new TemplateError(resolved.error);
      }
      if (!resolved.found) {
        if (options.preserveUnknown) {
          output += node.source;
          continue;
        }
        if (options.strict) {
          throw new TemplateError(
            `Template variable not found: ${node.pathText}`
          );
        }
        state.missing.add(node.pathText);
        continue;
      }

      state.used.add(node.pathText);
      let value = resolved.value;
      if (
        options.nestedDepth !== undefined &&
        typeof value === 'string' &&
        containsTemplateTag(value)
      ) {
        if (options.nestedDepth >= MAX_TEMPLATE_NESTING) {
          throw new TemplateError(
            `Template expansion exceeded the maximum nesting depth of ${MAX_TEMPLATE_NESTING} (possible cycle).`
          );
        }
        value = renderNodes(
          parseTemplate(value),
          lookup,
          { ...options, nestedDepth: options.nestedDepth + 1 },
          scopes,
          state
        );
      }

      output += stringifyValue(value, options.escapeHtml && !node.raw);
      continue;
    }

    const resolved = resolveInScopes(node.path, scopes, lookup);
    if (resolved.error !== undefined) {
      throw new TemplateError(resolved.error);
    }

    if (node.inverted) {
      const isEmpty =
        !resolved.found ||
        resolved.value === false ||
        resolved.value === null ||
        resolved.value === undefined ||
        (Array.isArray(resolved.value) && resolved.value.length === 0);
      if (isEmpty) {
        output += renderNodes(node.children, lookup, options, scopes, state);
      }
      continue;
    }

    if (!resolved.found) {
      if (options.strict) {
        throw new TemplateError(
          `Template variable not found: ${node.pathText}`
        );
      }
      state.missing.add(node.pathText);
      continue;
    }

    state.used.add(node.pathText);
    const value = resolved.value;
    if (value === false || value === null || value === undefined) {
      continue;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        output += renderNodes(
          node.children,
          lookup,
          options,
          [...scopes, item],
          state
        );
      }
      continue;
    }
    if (typeof value === 'object') {
      output += renderNodes(
        node.children,
        lookup,
        options,
        [...scopes, value],
        state
      );
      continue;
    }
    output += renderNodes(node.children, lookup, options, scopes, state);
  }

  return output;
}

function containsTemplateTag(text: string): boolean {
  let index = 0;
  while (index < text.length) {
    if (text.startsWith('\\{{', index)) {
      index += 3;
      continue;
    }
    if (text.startsWith('{{', index)) {
      return true;
    }
    index++;
  }
  return false;
}

function resolveInScopes(
  path: string[],
  scopes: unknown[],
  lookup: TemplateLookup
): ITemplateLookupResult {
  if (path.length === 1 && (path[0] === '.' || path[0] === 'this')) {
    if (scopes.length === 0) {
      return { found: false };
    }
    return { found: true, value: scopes[scopes.length - 1] };
  }

  for (let scopeIndex = scopes.length - 1; scopeIndex >= 0; scopeIndex--) {
    const scope = scopes[scopeIndex];
    if (scope === null || typeof scope !== 'object') {
      continue;
    }
    const resolved = resolveObjectPath(scope as Record<string, unknown>, path);
    if (resolved.found || resolved.error !== undefined) {
      return resolved;
    }
  }

  return lookup(path);
}

function resolveObjectPath(
  root: Record<string, unknown>,
  path: string[]
): ITemplateLookupResult {
  let current: unknown = root;
  for (const segment of path) {
    if (BLOCKED_KEYS.has(segment)) {
      return {
        found: false,
        error: `Template path '${pathText(path)}' uses blocked key '${segment}'.`,
      };
    }
    if (current === null || typeof current !== 'object') {
      return { found: false };
    }
    if (!Object.prototype.hasOwnProperty.call(current, segment)) {
      return { found: false };
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return { found: true, value: current };
}

function stringifyValue(value: unknown, escape: boolean): string {
  let text: string;
  if (value === null || value === undefined) {
    text = '';
  } else if (typeof value === 'string') {
    text = value;
  } else if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    text = String(value);
  } else {
    text = JSON.stringify(value) ?? '';
  }
  return escape ? escapeHtml(text) : text;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function collectVariables(nodes: TemplateNode[], out: Set<string>): void {
  for (const node of nodes) {
    if (node.kind === 'variable') {
      out.add(node.pathText);
    } else if (node.kind === 'section') {
      out.add(node.pathText);
      collectVariables(node.children, out);
    }
  }
}

export function validateTemplate(template: string): ITemplateValidationResult {
  try {
    const nodes = parseTemplate(template);
    const variables = new Set<string>();
    collectVariables(nodes, variables);
    return { valid: true, errors: [], variables: Array.from(variables) };
  } catch (error) {
    return {
      valid: false,
      errors: [(error as Error).message],
      variables: [],
    };
  }
}

export function renderTemplate(
  template: string,
  lookup: TemplateLookup,
  options: ITemplateRenderOptions = {}
): ITemplateRenderResult {
  return renderParsed(parseTemplate(template), lookup, options, false);
}

export function renderDeferredTemplate(
  template: string,
  lookup: TemplateLookup,
  options: ITemplateRenderOptions = {}
): ITemplateRenderResult {
  return renderParsed(parseTemplate(template), lookup, options, true);
}

function renderParsed(
  nodes: TemplateNode[],
  lookup: TemplateLookup,
  options: ITemplateRenderOptions,
  deferred: boolean
): ITemplateRenderResult {
  const state = { used: new Set<string>(), missing: new Set<string>() };
  const output = renderNodes(
    nodes,
    lookup,
    {
      escapeHtml: options.escapeHtml === true,
      strict: options.strict === true,
      preserveUnknown: options.preserveUnknown === true,
      ...(deferred ? { nestedDepth: 0 } : {}),
    },
    [],
    state
  );
  if (output.length > MAX_TEMPLATE_CHARS) {
    throw new TemplateError(
      `The rendered output is too long (max ${MAX_TEMPLATE_CHARS} characters).`
    );
  }
  return {
    output,
    used: Array.from(state.used),
    missing: Array.from(state.missing),
  };
}

export function isWholeTemplateReference(
  template: string
): { path: string[]; pathText: string } | null {
  try {
    const nodes = parseTemplate(template);
    const nonEmpty = nodes.filter(
      (node) => node.kind !== 'text' || node.text.length > 0
    );
    if (nonEmpty.length !== 1) {
      return null;
    }
    const node = nonEmpty[0];
    if (node.kind !== 'variable') {
      return null;
    }
    return { path: node.path, pathText: node.pathText };
  } catch {
    return null;
  }
}

export function resolveTemplateValue(
  template: string,
  lookup: TemplateLookup
): { value: unknown; used: string[] } {
  const whole = isWholeTemplateReference(template);
  if (whole !== null) {
    const resolved = lookup(whole.path);
    if (resolved.error !== undefined) {
      throw new TemplateError(resolved.error);
    }
    if (!resolved.found) {
      throw new TemplateError(`Template variable not found: ${whole.pathText}`);
    }
    return { value: resolved.value, used: [whole.pathText] };
  }
  const rendered = renderTemplate(template, lookup, { strict: true });
  return { value: rendered.output, used: rendered.used };
}

export function resolveTemplateArguments(
  input: Record<string, unknown>,
  lookup: TemplateLookup,
  rawParameters: readonly string[] = []
): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  try {
    const raw = new Set(rawParameters);
    const skipPass = input['parse_references'] === false;
    const resolved: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input)) {
      if (key === 'parse_references') {
        // Reserved per-call escape flag (Decision 108 amendment): consumed by
        // the engine, never forwarded to the tool.
        continue;
      }
      if (skipPass || raw.has(key)) {
        resolved[key] = value;
        continue;
      }
      resolved[key] = resolveNested(value, lookup);
    }
    return { ok: true, value: resolved };
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof TemplateError
          ? error.message
          : `Template error: ${(error as Error).message}`,
    };
  }
}

function resolveNested(value: unknown, lookup: TemplateLookup): unknown {
  if (typeof value === 'string') {
    return resolveTemplateValue(value, lookup).value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveNested(item, lookup));
  }
  if (value !== null && typeof value === 'object') {
    const resolved: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(
      value as Record<string, unknown>
    )) {
      resolved[key] = resolveNested(nested, lookup);
    }
    return resolved;
  }
  return value;
}

function bytesToText(record: IMediaRecord): string {
  return record.bytes.toString('utf8');
}

export function resolveMediaStoreReference(
  store: IAgentMediaStoreHandle | undefined,
  path: string[],
  errorOnMissing: boolean
): ITemplateLookupResult {
  if (path.length < 2) {
    return {
      found: false,
      error:
        'A mediaStore reference needs an id: use {{ mediaStore.<id> }} or {{ mediaStore.<id>.<accessor> }}.',
    };
  }
  const id = path[1];
  const record = store?.map.get(id);
  if (record === undefined) {
    if (errorOnMissing) {
      const available =
        store !== undefined && store.map.size > 0
          ? ` Available media ids: ${Array.from(store.map.keys()).join(', ')}.`
          : ' No media is currently held in this channel.';
      return {
        found: false,
        error: `Media id ${id} is not held in memory (see media_list).${available}`,
      };
    }
    return { found: false };
  }

  store?.touch(id);

  if (path.length === 2) {
    return { found: true, value: id };
  }

  if (path.length > 3) {
    return {
      found: false,
      error: `Unknown mediaStore accessor '${path.slice(2).join('.')}'.`,
    };
  }

  const accessor = path[2];
  switch (accessor) {
    case 'text':
      return { found: true, value: bytesToText(record) };
    case 'json': {
      try {
        return { found: true, value: JSON.parse(bytesToText(record)) };
      } catch (error) {
        return {
          found: false,
          error: `Media id ${id} is not valid JSON: ${(error as Error).message}`,
        };
      }
    }
    case 'base64':
      return { found: true, value: record.bytes.toString('base64') };
    case 'base64url':
      return { found: true, value: record.bytes.toString('base64url') };
    case 'hex':
      return { found: true, value: record.bytes.toString('hex') };
    case 'uint8array':
      return { found: true, value: Array.from(record.bytes) };
    case 'filename':
      return { found: true, value: record.filename };
    case 'contentType':
      return { found: true, value: record.contentType };
    case 'size':
      return { found: true, value: record.bytes.length };
    default:
      return {
        found: false,
        error: `Unknown mediaStore accessor '${accessor}'. Use text, json, base64, base64url, hex, uint8array, filename, contentType, or size.`,
      };
  }
}

export function resolveScratchpadReference(
  scratchpad: Map<string, string> | undefined,
  path: string[],
  errorOnMissing: boolean
): ITemplateLookupResult {
  if (path.length !== 2) {
    return {
      found: false,
      error: 'A scratchpad reference needs a key: use {{ scratchpad.<key> }}.',
    };
  }
  const key = path[1];
  if (scratchpad === undefined || !scratchpad.has(key)) {
    if (errorOnMissing) {
      const available =
        scratchpad !== undefined && scratchpad.size > 0
          ? ` Available scratchpad keys: ${Array.from(scratchpad.keys()).join(', ')}.`
          : ' The scratchpad is empty.';
      return {
        found: false,
        error: `Scratchpad note '${key}' does not exist.${available}`,
      };
    }
    return { found: false };
  }
  return { found: true, value: scratchpad.get(key) };
}

export function createReservedLookup(
  store: IAgentMediaStoreHandle | undefined,
  scratchpad: Map<string, string> | undefined,
  options: { errorOnMissing?: boolean } = {}
): TemplateLookup {
  const errorOnMissing = options.errorOnMissing !== false;
  return (path: string[]): ITemplateLookupResult => {
    const root = path[0];
    if (root === 'mediaStore') {
      return resolveMediaStoreReference(store, path, errorOnMissing);
    }
    if (root === 'scratchpad') {
      return resolveScratchpadReference(scratchpad, path, errorOnMissing);
    }
    if (errorOnMissing) {
      return {
        found: false,
        error: `Unknown template reference '${pathText(path)}'. Use mediaStore.<id>[.<accessor>] or scratchpad.<key>.`,
      };
    }
    return { found: false };
  };
}

export function createContextLookup(
  contextObject: Record<string, unknown> | undefined,
  reserved: TemplateLookup
): TemplateLookup {
  return (path: string[]): ITemplateLookupResult => {
    if (contextObject !== undefined) {
      const resolved = resolveObjectPath(contextObject, path);
      if (resolved.found || resolved.error !== undefined) {
        return resolved;
      }
    }
    return reserved(path);
  };
}

export function validateContextKey(key: string): string | null {
  if (key.length === 0) {
    return 'Context keys must not be empty.';
  }
  if (BLOCKED_KEYS.has(key)) {
    return `Context key '${key}' is blocked.`;
  }
  if (key.includes('.')) {
    return `Context key '${key}' must not contain dots (use nested objects for dotted paths).`;
  }
  return null;
}

export function hasBlockedKey(value: unknown, depth = 0): boolean {
  if (depth > 64) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.some((item) => hasBlockedKey(item, depth + 1));
  }
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      if (BLOCKED_KEYS.has(key)) {
        return true;
      }
      if (hasBlockedKey((value as Record<string, unknown>)[key], depth + 1)) {
        return true;
      }
    }
  }
  return false;
}
