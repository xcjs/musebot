// Lossless JSON parser/serializer shared by the agent's json_* and
// encoding_json tools (Decisions 111/112). Numbers keep their exact source
// lexemes so values beyond Number's safe range survive round trips, and
// object keys live in a Map so lookups are own-property only.
//
// Safety rules:
// - prototype-polluting keys (__proto__, constructor, prototype) are rejected
//   at any object level with a positioned error;
// - input and output are capped at 1 MiB (1_048_576 characters);
// - container nesting is capped at 64 levels;
// - duplicate object keys follow JSON.parse semantics: the last value wins,
//   and the key keeps its first insertion position for deterministic output.

export const MAX_LOSSLESS_JSON_CHARS = 1_048_576;
export const MAX_LOSSLESS_JSON_DEPTH = 64;

const PROTOTYPE_POLLUTING_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

export type JsonNodeKind =
  'object' | 'array' | 'string' | 'number' | 'boolean' | 'null';

export interface IJsonObjectNode {
  kind: 'object';
  entries: Map<string, JsonNode>;
}

export interface IJsonArrayNode {
  kind: 'array';
  items: JsonNode[];
}

export interface IJsonStringNode {
  kind: 'string';
  value: string;
}

export interface IJsonNumberNode {
  kind: 'number';
  lexeme: string;
}

export interface IJsonBooleanNode {
  kind: 'boolean';
  value: boolean;
}

export interface IJsonNullNode {
  kind: 'null';
}

export type JsonNode =
  | IJsonObjectNode
  | IJsonArrayNode
  | IJsonStringNode
  | IJsonNumberNode
  | IJsonBooleanNode
  | IJsonNullNode;

export interface IJsonPosition {
  offset: number;
  line: number;
  column: number;
}

// Positioned JSON error. The message already includes the line/column/offset
// suffix when a position is supplied.
export class LosslessJsonError extends Error {
  readonly offset: number | null;
  readonly line: number | null;
  readonly column: number | null;

  constructor(message: string, position?: IJsonPosition) {
    super(
      position === undefined
        ? message
        : `${message} at line ${position.line}, column ${position.column} (offset ${position.offset})`
    );
    this.name = 'LosslessJsonError';
    this.offset = position?.offset ?? null;
    this.line = position?.line ?? null;
    this.column = position?.column ?? null;
  }
}

export type JsonPathSegment =
  { kind: 'key'; key: string } | { kind: 'index'; index: number };

export function isPrototypePollutingKey(key: string): boolean {
  return PROTOTYPE_POLLUTING_KEYS.has(key);
}

// Computes 1-based line/column plus offset for an error position.
export function getJsonPosition(source: string, offset: number): IJsonPosition {
  const bounded = Math.max(0, Math.min(offset, source.length));
  let line = 1;
  let column = 1;
  for (let index = 0; index < bounded; index++) {
    if (source[index] === '\n') {
      line++;
      column = 1;
    } else {
      column++;
    }
  }
  return { offset: bounded, line, column };
}

export function jsonNodeType(node: JsonNode): JsonNodeKind {
  return node.kind;
}

// --- Parser ---------------------------------------------------------------

class LosslessJsonParser {
  readonly #source: string;
  #offset = 0;

  constructor(source: string) {
    this.#source = source;
  }

  parse(): JsonNode {
    this.#skipWhitespace();
    if (this.#offset >= this.#source.length) {
      this.#fail('Unexpected end of JSON input', this.#offset);
    }
    const value = this.#parseValue(0);
    this.#skipWhitespace();
    if (this.#offset < this.#source.length) {
      this.#fail('Unexpected trailing content after JSON value', this.#offset);
    }
    return value;
  }

  #fail(message: string, offset: number = this.#offset): never {
    throw new LosslessJsonError(message, getJsonPosition(this.#source, offset));
  }

  #skipWhitespace(): void {
    while (this.#offset < this.#source.length) {
      const ch = this.#source[this.#offset];
      if (ch !== ' ' && ch !== '\t' && ch !== '\n' && ch !== '\r') {
        break;
      }
      this.#offset++;
    }
  }

  #isDigit(ch: string | undefined): boolean {
    return ch !== undefined && ch >= '0' && ch <= '9';
  }

  #parseValue(depth: number): JsonNode {
    this.#skipWhitespace();
    if (this.#offset >= this.#source.length) {
      this.#fail('Unexpected end of JSON input', this.#offset);
    }
    const ch = this.#source[this.#offset];
    if (ch === '{') {
      return this.#parseObject(depth);
    }
    if (ch === '[') {
      return this.#parseArray(depth);
    }
    if (ch === '"') {
      return { kind: 'string', value: this.#parseString() };
    }
    if (ch === 't') {
      return this.#parseLiteral('true', { kind: 'boolean', value: true });
    }
    if (ch === 'f') {
      return this.#parseLiteral('false', { kind: 'boolean', value: false });
    }
    if (ch === 'n') {
      return this.#parseLiteral('null', { kind: 'null' });
    }
    if (ch === '-' || this.#isDigit(ch)) {
      return this.#parseNumber();
    }
    return this.#fail(`Unexpected character '${ch}' in JSON`, this.#offset);
  }

  #parseLiteral<T extends JsonNode>(literal: string, node: T): T {
    if (!this.#source.startsWith(literal, this.#offset)) {
      this.#fail(
        `Unexpected token while parsing JSON (expected '${literal}')`,
        this.#offset
      );
    }
    this.#offset += literal.length;
    return node;
  }

  #parseNumber(): IJsonNumberNode {
    const start = this.#offset;
    if (this.#source[this.#offset] === '-') {
      this.#offset++;
      if (!this.#isDigit(this.#source[this.#offset])) {
        this.#fail(
          'Invalid JSON number: expected a digit after "-"',
          this.#offset
        );
      }
    }
    if (this.#source[this.#offset] === '0') {
      this.#offset++;
      if (this.#isDigit(this.#source[this.#offset])) {
        this.#fail('Invalid JSON number: leading zeros are not allowed', start);
      }
    } else {
      while (this.#isDigit(this.#source[this.#offset])) {
        this.#offset++;
      }
    }
    if (this.#source[this.#offset] === '.') {
      this.#offset++;
      if (!this.#isDigit(this.#source[this.#offset])) {
        this.#fail(
          'Invalid JSON number: expected digits after the decimal point',
          this.#offset
        );
      }
      while (this.#isDigit(this.#source[this.#offset])) {
        this.#offset++;
      }
    }
    const exponent = this.#source[this.#offset];
    if (exponent === 'e' || exponent === 'E') {
      this.#offset++;
      const sign = this.#source[this.#offset];
      if (sign === '+' || sign === '-') {
        this.#offset++;
      }
      if (!this.#isDigit(this.#source[this.#offset])) {
        this.#fail(
          'Invalid JSON number: expected exponent digits',
          this.#offset
        );
      }
      while (this.#isDigit(this.#source[this.#offset])) {
        this.#offset++;
      }
    }
    const trailing = this.#source[this.#offset];
    if (
      trailing !== undefined &&
      (this.#isDigit(trailing) ||
        trailing === '.' ||
        trailing === '_' ||
        (trailing >= 'a' && trailing <= 'z') ||
        (trailing >= 'A' && trailing <= 'Z'))
    ) {
      this.#fail('Invalid JSON number', start);
    }
    return { kind: 'number', lexeme: this.#source.slice(start, this.#offset) };
  }

  #parseString(): string {
    const start = this.#offset;
    this.#offset++; // opening quote
    let result = '';
    while (this.#offset < this.#source.length) {
      const ch = this.#source[this.#offset];
      const code = this.#source.charCodeAt(this.#offset);
      if (ch === '"') {
        this.#offset++;
        return result;
      }
      if (code < 0x20) {
        this.#fail('Unescaped control character in JSON string', this.#offset);
      }
      if (ch === '\\') {
        this.#offset++;
        if (this.#offset >= this.#source.length) {
          this.#fail('Unterminated JSON string', start);
        }
        const escape = this.#source[this.#offset];
        if (escape === '"') {
          result += '"';
          this.#offset++;
        } else if (escape === '\\') {
          result += '\\';
          this.#offset++;
        } else if (escape === '/') {
          result += '/';
          this.#offset++;
        } else if (escape === 'b') {
          result += '\b';
          this.#offset++;
        } else if (escape === 'f') {
          result += '\f';
          this.#offset++;
        } else if (escape === 'n') {
          result += '\n';
          this.#offset++;
        } else if (escape === 'r') {
          result += '\r';
          this.#offset++;
        } else if (escape === 't') {
          result += '\t';
          this.#offset++;
        } else if (escape === 'u') {
          const escapeStart = this.#offset - 1;
          const hex = this.#source.slice(this.#offset + 1, this.#offset + 5);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
            this.#fail('Invalid \\u escape in JSON string', escapeStart);
          }
          result += String.fromCharCode(Number.parseInt(hex, 16));
          this.#offset += 5;
        } else {
          this.#fail(
            `Invalid escape sequence '\\${escape}' in JSON string`,
            this.#offset - 1
          );
        }
        continue;
      }
      result += ch;
      this.#offset++;
    }
    return this.#fail('Unterminated JSON string', start);
  }

  #parseObject(depth: number): IJsonObjectNode {
    const start = this.#offset;
    const childDepth = depth + 1;
    if (childDepth > MAX_LOSSLESS_JSON_DEPTH) {
      this.#fail(
        `JSON nesting depth exceeds the maximum of ${MAX_LOSSLESS_JSON_DEPTH}`,
        start
      );
    }
    this.#offset++; // {
    const entries = new Map<string, JsonNode>();
    this.#skipWhitespace();
    if (this.#source[this.#offset] === '}') {
      this.#offset++;
      return { kind: 'object', entries };
    }
    for (;;) {
      this.#skipWhitespace();
      const keyOffset = this.#offset;
      if (this.#source[this.#offset] !== '"') {
        this.#fail('Expected a string key in JSON object', this.#offset);
      }
      const key = this.#parseString();
      if (isPrototypePollutingKey(key)) {
        this.#fail(
          `The JSON key "${key}" is not allowed because it is a prototype-polluting name`,
          keyOffset
        );
      }
      this.#skipWhitespace();
      if (this.#source[this.#offset] !== ':') {
        this.#fail("Expected ':' after JSON object key", this.#offset);
      }
      this.#offset++;
      const value = this.#parseValue(childDepth);
      // Duplicate keys: last value wins, first key position is retained.
      entries.set(key, value);
      this.#skipWhitespace();
      const separator = this.#source[this.#offset];
      if (separator === ',') {
        this.#offset++;
        continue;
      }
      if (separator === '}') {
        this.#offset++;
        return { kind: 'object', entries };
      }
      if (this.#offset >= this.#source.length) {
        this.#fail('Unterminated JSON object', start);
      }
      this.#fail("Expected ',' or '}' in JSON object", this.#offset);
    }
  }

  #parseArray(depth: number): IJsonArrayNode {
    const start = this.#offset;
    const childDepth = depth + 1;
    if (childDepth > MAX_LOSSLESS_JSON_DEPTH) {
      this.#fail(
        `JSON nesting depth exceeds the maximum of ${MAX_LOSSLESS_JSON_DEPTH}`,
        start
      );
    }
    this.#offset++; // [
    const items: JsonNode[] = [];
    this.#skipWhitespace();
    if (this.#source[this.#offset] === ']') {
      this.#offset++;
      return { kind: 'array', items };
    }
    for (;;) {
      if (this.#offset >= this.#source.length) {
        this.#fail('Unterminated JSON array', start);
      }
      items.push(this.#parseValue(childDepth));
      this.#skipWhitespace();
      const separator = this.#source[this.#offset];
      if (separator === ',') {
        this.#offset++;
        continue;
      }
      if (separator === ']') {
        this.#offset++;
        return { kind: 'array', items };
      }
      if (this.#offset >= this.#source.length) {
        this.#fail('Unterminated JSON array', start);
      }
      this.#fail("Expected ',' or ']' in JSON array", this.#offset);
    }
  }
}

export function parseLosslessJson(text: string): JsonNode {
  if (typeof text !== 'string') {
    throw new LosslessJsonError('JSON input must be a string');
  }
  if (text.length > MAX_LOSSLESS_JSON_CHARS) {
    throw new LosslessJsonError(
      `JSON input is too large (max ${MAX_LOSSLESS_JSON_CHARS} characters)`
    );
  }
  return new LosslessJsonParser(text).parse();
}

// --- Serializer -----------------------------------------------------------

// Escapes a string as a JSON string literal. Lone UTF-16 surrogates are
// emitted as \uXXXX escapes so the result stays valid Unicode JSON.
export function escapeJsonString(value: string): string {
  let output = '"';
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code === 0x22) {
      output += '\\"';
    } else if (code === 0x5c) {
      output += '\\\\';
    } else if (code === 0x08) {
      output += '\\b';
    } else if (code === 0x0c) {
      output += '\\f';
    } else if (code === 0x0a) {
      output += '\\n';
    } else if (code === 0x0d) {
      output += '\\r';
    } else if (code === 0x09) {
      output += '\\t';
    } else if (code < 0x20) {
      output += `\\u${code.toString(16).padStart(4, '0')}`;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const nextCode =
        index + 1 < value.length ? value.charCodeAt(index + 1) : 0;
      if (nextCode >= 0xdc00 && nextCode <= 0xdfff) {
        output += value[index] + value[index + 1];
        index++;
      } else {
        output += `\\u${code.toString(16).padStart(4, '0')}`;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      output += `\\u${code.toString(16).padStart(4, '0')}`;
    } else {
      output += value[index];
    }
  }
  return `${output}"`;
}

export function encodeJsonStringLiteral(value: string): string {
  return escapeJsonString(value);
}

export function decodeJsonStringLiteral(text: string): string {
  const node = parseLosslessJson(text);
  if (node.kind !== 'string') {
    throw new LosslessJsonError(
      `Expected a JSON string literal but found a JSON ${node.kind} value`
    );
  }
  return node.value;
}

class JsonWriter {
  readonly #chunks: string[] = [];
  #length = 0;

  write(chunk: string): void {
    this.#length += chunk.length;
    if (this.#length > MAX_LOSSLESS_JSON_CHARS) {
      throw new LosslessJsonError(
        `JSON output is too large (max ${MAX_LOSSLESS_JSON_CHARS} characters)`
      );
    }
    this.#chunks.push(chunk);
  }

  toString(): string {
    return this.#chunks.join('');
  }
}

function writeJsonNode(node: JsonNode, writer: JsonWriter): void {
  if (node.kind === 'object') {
    writer.write('{');
    let first = true;
    for (const [key, value] of node.entries) {
      if (!first) {
        writer.write(',');
      }
      first = false;
      writer.write(escapeJsonString(key));
      writer.write(':');
      writeJsonNode(value, writer);
    }
    writer.write('}');
    return;
  }
  if (node.kind === 'array') {
    writer.write('[');
    for (let index = 0; index < node.items.length; index++) {
      if (index > 0) {
        writer.write(',');
      }
      writeJsonNode(node.items[index], writer);
    }
    writer.write(']');
    return;
  }
  if (node.kind === 'string') {
    writer.write(escapeJsonString(node.value));
    return;
  }
  if (node.kind === 'number') {
    writer.write(node.lexeme);
    return;
  }
  if (node.kind === 'boolean') {
    writer.write(node.value ? 'true' : 'false');
    return;
  }
  writer.write('null');
}

// Compact deterministic serialization in Map insertion order, preserving
// every number's original lexeme.
export function serializeLosslessJson(node: JsonNode): string {
  const writer = new JsonWriter();
  writeJsonNode(node, writer);
  return writer.toString();
}

// --- Summary --------------------------------------------------------------

const SUMMARY_KEY_LIMIT = 12;
const SUMMARY_KEY_CHARS = 40;

export function summarizeJsonNode(node: JsonNode): string {
  if (node.kind === 'object') {
    const keys = Array.from(node.entries.keys());
    const count = keys.length;
    if (count === 0) {
      return 'object with 0 keys';
    }
    const shown = keys
      .slice(0, SUMMARY_KEY_LIMIT)
      .map((key) =>
        key.length > SUMMARY_KEY_CHARS
          ? `${key.slice(0, SUMMARY_KEY_CHARS)}...`
          : key
      )
      .join(', ');
    const suffix = count > SUMMARY_KEY_LIMIT ? ', ...' : '';
    return `object with ${count} ${count === 1 ? 'key' : 'keys'} (${shown}${suffix})`;
  }
  if (node.kind === 'array') {
    const count = node.items.length;
    return `array with ${count} ${count === 1 ? 'item' : 'items'}`;
  }
  if (node.kind === 'string') {
    const count = node.value.length;
    return `string with ${count} ${count === 1 ? 'character' : 'characters'}`;
  }
  if (node.kind === 'number') {
    return `number (${node.lexeme})`;
  }
  if (node.kind === 'boolean') {
    return `boolean (${node.value ? 'true' : 'false'})`;
  }
  return 'null';
}

// --- Path parsing / walking -----------------------------------------------

export function parseJsonPath(path: string): JsonPathSegment[] {
  if (path.length === 0) {
    throw new LosslessJsonError(
      "Invalid JSON path '': the path must not be empty"
    );
  }
  const segments: JsonPathSegment[] = [];
  let index = 0;
  let afterDot = false;
  while (index < path.length) {
    const ch = path[index];
    if (ch === '[') {
      const start = index;
      index++;
      const digitsStart = index;
      while (index < path.length && path[index] >= '0' && path[index] <= '9') {
        index++;
      }
      const digits = path.slice(digitsStart, index);
      if (index >= path.length || path[index] !== ']') {
        throw new LosslessJsonError(
          `Invalid JSON path '${path}': expected ']' for the index starting at position ${start}`
        );
      }
      if (digits.length === 0) {
        throw new LosslessJsonError(
          `Invalid JSON path '${path}': index at position ${start} is empty`
        );
      }
      if (digits.length > 1 && digits[0] === '0') {
        throw new LosslessJsonError(
          `Invalid JSON path '${path}': index at position ${start} has leading zeros`
        );
      }
      const parsed = Number(digits);
      if (!Number.isSafeInteger(parsed)) {
        throw new LosslessJsonError(
          `Invalid JSON path '${path}': index at position ${start} is too large`
        );
      }
      segments.push({ kind: 'index', index: parsed });
      index++;
      afterDot = false;
      if (index < path.length && path[index] !== '.' && path[index] !== '[') {
        throw new LosslessJsonError(
          `Invalid JSON path '${path}': expected '.' or '[' at position ${index}`
        );
      }
      continue;
    }
    if (ch === '.') {
      if (segments.length === 0 || afterDot) {
        throw new LosslessJsonError(
          `Invalid JSON path '${path}': unexpected '.' at position ${index}`
        );
      }
      index++;
      if (index >= path.length) {
        throw new LosslessJsonError(
          `Invalid JSON path '${path}': trailing '.' at position ${index - 1}`
        );
      }
      if (path[index] === '.' || path[index] === '[') {
        throw new LosslessJsonError(
          `Invalid JSON path '${path}': expected a key after '.' at position ${index}`
        );
      }
      afterDot = true;
      continue;
    }
    if (ch === ']') {
      throw new LosslessJsonError(
        `Invalid JSON path '${path}': unexpected ']' at position ${index}`
      );
    }
    const start = index;
    while (index < path.length) {
      const current = path[index];
      if (
        current === '.' ||
        current === '[' ||
        current === ']' ||
        /\s/.test(current)
      ) {
        break;
      }
      index++;
    }
    if (index === start) {
      throw new LosslessJsonError(
        `Invalid JSON path '${path}': unexpected '${ch}' at position ${index}`
      );
    }
    if (segments.length > 0 && !afterDot) {
      throw new LosslessJsonError(
        `Invalid JSON path '${path}': expected '.' or '[' at position ${start}`
      );
    }
    segments.push({ kind: 'key', key: path.slice(start, index) });
    afterDot = false;
  }
  return segments;
}

const AVAILABLE_KEYS_LIMIT = 20;

function formatPathPrefix(
  segments: readonly JsonPathSegment[],
  count: number
): string {
  let prefix = '';
  for (let index = 0; index < count; index++) {
    const segment = segments[index];
    if (segment.kind === 'key') {
      prefix += prefix.length === 0 ? segment.key : `.${segment.key}`;
    } else {
      prefix += `[${segment.index}]`;
    }
  }
  return prefix.length === 0 ? '$' : prefix;
}

function formatAvailableKeys(entries: Map<string, JsonNode>): string {
  const keys = Array.from(entries.keys());
  if (keys.length === 0) {
    return 'Available keys: (none)';
  }
  const shown = keys
    .slice(0, AVAILABLE_KEYS_LIMIT)
    .map((key) => JSON.stringify(key))
    .join(', ');
  const suffix = keys.length > AVAILABLE_KEYS_LIMIT ? ', ...' : '';
  return `Available keys: ${shown}${suffix}`;
}

export function walkJsonPath(
  node: JsonNode,
  path: string | readonly JsonPathSegment[]
): JsonNode {
  const segments = typeof path === 'string' ? parseJsonPath(path) : path;
  let current = node;
  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index];
    const location = formatPathPrefix(segments, index);
    if (segment.kind === 'key') {
      if (current.kind !== 'object') {
        const hint =
          current.kind === 'array' ? ' (use [index] for arrays)' : '';
        throw new LosslessJsonError(
          `Cannot read key "${segment.key}" at '${location}' because the value is a JSON ${current.kind}${hint}`
        );
      }
      const next = current.entries.get(segment.key);
      if (next === undefined) {
        throw new LosslessJsonError(
          `Key "${segment.key}" was not found at '${location}'. ${formatAvailableKeys(current.entries)}`
        );
      }
      current = next;
    } else {
      if (current.kind !== 'array') {
        throw new LosslessJsonError(
          `Cannot read index [${segment.index}] at '${location}' because the value is a JSON ${current.kind}`
        );
      }
      if (segment.index >= current.items.length) {
        const available =
          current.items.length === 0
            ? 'Available indices: (none)'
            : `Available indices: 0-${current.items.length - 1}`;
        throw new LosslessJsonError(
          `Array index ${segment.index} is out of range (array length ${current.items.length}) at '${location}'. ${available}`
        );
      }
      current = current.items[segment.index];
    }
  }
  return current;
}

// --- Building / merging ---------------------------------------------------

function buildNodeFromValue(
  value: unknown,
  depth: number,
  path: string,
  seen: Set<object>
): JsonNode {
  if (value === null) {
    return { kind: 'null' };
  }
  if (typeof value === 'boolean') {
    return { kind: 'boolean', value };
  }
  if (typeof value === 'string') {
    return { kind: 'string', value };
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new LosslessJsonError(
        `Value at '${path}' is not a finite JSON number (${String(value)})`
      );
    }
    return {
      kind: 'number',
      lexeme: Object.is(value, -0) ? '0' : String(value),
    };
  }
  if (
    typeof value === 'undefined' ||
    typeof value === 'bigint' ||
    typeof value === 'function' ||
    typeof value === 'symbol'
  ) {
    throw new LosslessJsonError(
      `Value at '${path}' is not a JSON value (${typeof value})`
    );
  }

  const objectValue = value as object;
  if (seen.has(objectValue)) {
    throw new LosslessJsonError(
      `Value at '${path}' contains a circular reference`
    );
  }
  if (Array.isArray(value)) {
    if (depth > MAX_LOSSLESS_JSON_DEPTH) {
      throw new LosslessJsonError(
        `JSON nesting depth exceeds the maximum of ${MAX_LOSSLESS_JSON_DEPTH} at '${path}'`
      );
    }
    const arrayValue = value as unknown[];
    seen.add(objectValue);
    const items: JsonNode[] = [];
    for (let index = 0; index < arrayValue.length; index++) {
      if (!Object.prototype.hasOwnProperty.call(arrayValue, index)) {
        throw new LosslessJsonError(
          `Value at '${path}[${index}]' is not a JSON value (array hole)`
        );
      }
      items.push(
        buildNodeFromValue(
          arrayValue[index],
          depth + 1,
          `${path}[${index}]`,
          seen
        )
      );
    }
    seen.delete(objectValue);
    return { kind: 'array', items };
  }

  const prototype: unknown = Object.getPrototypeOf(objectValue);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new LosslessJsonError(
      `Value at '${path}' is not a plain JSON object`
    );
  }
  if (depth > MAX_LOSSLESS_JSON_DEPTH) {
    throw new LosslessJsonError(
      `JSON nesting depth exceeds the maximum of ${MAX_LOSSLESS_JSON_DEPTH} at '${path}'`
    );
  }
  const record = objectValue as Record<string, unknown>;
  seen.add(objectValue);
  const entries = new Map<string, JsonNode>();
  for (const key of Object.keys(record)) {
    if (isPrototypePollutingKey(key)) {
      throw new LosslessJsonError(
        `The JSON key "${key}" at '${path}' is not allowed because it is a prototype-polluting name`
      );
    }
    entries.set(
      key,
      buildNodeFromValue(record[key], depth + 1, `${path}.${key}`, seen)
    );
  }
  seen.delete(objectValue);
  return { kind: 'object', entries };
}

export function jsonNodeFromValue(value: unknown): JsonNode {
  return buildNodeFromValue(value, 1, '$', new Set<object>());
}

// Builds a root object from entries, optionally merging over the top-level
// keys of a base JSON object. Existing base keys keep their order and values
// keep their exact number lexemes unless overridden.
export function buildJsonObjectNode(
  entries: Record<string, unknown>,
  base?: string
): JsonNode {
  let root: IJsonObjectNode;
  if (base !== undefined) {
    const parsed = parseLosslessJson(base);
    if (parsed.kind !== 'object') {
      throw new LosslessJsonError(
        `Base JSON must be an object to merge entries, but it is a JSON ${parsed.kind} value`
      );
    }
    root = { kind: 'object', entries: new Map(parsed.entries) };
  } else {
    root = { kind: 'object', entries: new Map() };
  }
  const seen = new Set<object>();
  for (const key of Object.keys(entries)) {
    if (isPrototypePollutingKey(key)) {
      throw new LosslessJsonError(
        `The JSON key "${key}" in entries is not allowed because it is a prototype-polluting name`
      );
    }
    root.entries.set(
      key,
      buildNodeFromValue(entries[key], 2, `$.${key}`, seen)
    );
  }
  return root;
}

export function buildJsonText(
  entries: Record<string, unknown>,
  base?: string
): string {
  return serializeLosslessJson(buildJsonObjectNode(entries, base));
}
