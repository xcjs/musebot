// Mustache-style templating tools (Decision 110, 112): mustache_check,
// mustache_build, mustache_apply. Always-gated, zero-dependency, sharing the
// same engine as the automatic tool-input template pass (Decision 108).

import {
  createContextLookup,
  createReservedLookup,
  hasBlockedKey,
  MAX_TEMPLATE_CHARS,
  renderTemplate,
  validateContextKey,
  validateTemplate,
} from '../templating/TemplateEngine.js';
import {
  allocateMediaId,
  IAgentTool,
  IMediaRecord,
  IToolContext,
  IToolParameters,
  IToolResult,
  mediaCleanupNudge,
  tryRegisterMedia,
} from './IAgentTool.js';
import { resolveContentType } from './MediaContentType.js';

const MAX_MUSTACHE_FILENAME_CHARS = 200;

function safeString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function reservedLookup(
  context: IToolContext
): ReturnType<typeof createReservedLookup> {
  let store = context.mediaStore;
  if (store === undefined) {
    try {
      store = context.services?.agentMediaStore?.getChannelHandle(
        context.workspaceChannelId ?? context.channelId
      );
    } catch {
      store = undefined;
    }
  }
  return createReservedLookup(store, context.scratchpad, {
    errorOnMissing: false,
  });
}

function parseContextParameter(
  raw: unknown
): { value: Record<string, unknown> } | { error: string } {
  if (raw === undefined || raw === null) {
    return { value: {} };
  }
  let value = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch (error) {
      return {
        error: `The context parameter is not valid JSON: ${(error as Error).message}`,
      };
    }
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { error: 'The context parameter must be a JSON object.' };
  }
  if (hasBlockedKey(value)) {
    return {
      error:
        'The context object contains a blocked key (__proto__, constructor, or prototype) or is nested too deeply.',
    };
  }
  return { value: value as Record<string, unknown> };
}

export class MustacheCheckTool implements IAgentTool {
  readonly name = 'mustache_check';
  readonly parallelSafe = true;
  readonly description =
    'Validate a Mustache-style template string and report its variable paths and any syntax errors without rendering it. Supports {{ path }}, {{{ path }}}, dotted own-property paths, sections (#name/^name//name), comments, and the \\{{ literal escape.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      template: { type: 'string', description: 'Template text to inspect.' },
    },
    required: ['template'],
    additionalProperties: false,
  };
  readonly rawParameters = ['template'];

  execute(
    input: Record<string, unknown>,
    _context: IToolContext
  ): Promise<IToolResult> {
    const template = safeString(input['template']);
    if (template.length === 0) {
      return Promise.resolve({
        ok: false,
        content: 'The template parameter is required.',
      });
    }
    if (template.length > MAX_TEMPLATE_CHARS) {
      return Promise.resolve({
        ok: false,
        content: `The template is too long (max ${MAX_TEMPLATE_CHARS} characters).`,
      });
    }

    const result = validateTemplate(template);
    if (!result.valid) {
      return Promise.resolve({
        ok: false,
        content: `Template syntax error: ${result.errors.join('; ')}`,
      });
    }
    const variables =
      result.variables.length > 0 ? result.variables.join(', ') : '(none)';
    return Promise.resolve({
      ok: true,
      content: `Template syntax: valid\nVariables: ${variables}`,
    });
  }
}

export class MustacheBuildTool implements IAgentTool {
  readonly name = 'mustache_build';
  readonly parallelSafe = true;
  readonly description =
    'Build and validate a Mustache render context object from key/value entries and/or a base object. Returns compact JSON text ready for mustache_apply. Rejects empty keys, dotted keys, and blocked prototype keys.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      entries: {
        type: 'array',
        items: { type: 'object' },
        description:
          'Optional key/value entries: either an array of { "key": "...", "value": ... } objects or an object map of key to value.',
      },
      base: {
        type: 'object',
        description:
          'Optional base context object to merge entries into (entries win).',
      },
    },
    required: [],
    additionalProperties: false,
  };
  readonly rawParameters = ['entries', 'base'];

  execute(
    input: Record<string, unknown>,
    _context: IToolContext
  ): Promise<IToolResult> {
    const context: Record<string, unknown> = {};

    const base = input['base'];
    if (base !== undefined) {
      if (base === null || typeof base !== 'object' || Array.isArray(base)) {
        return Promise.resolve({
          ok: false,
          content: 'The base parameter must be a JSON object.',
        });
      }
      if (hasBlockedKey(base)) {
        return Promise.resolve({
          ok: false,
          content:
            'The base object contains a blocked key (__proto__, constructor, or prototype) or is nested too deeply.',
        });
      }
      for (const [key, value] of Object.entries(
        base as Record<string, unknown>
      )) {
        const keyError = validateContextKey(key);
        if (keyError !== null) {
          return Promise.resolve({ ok: false, content: keyError });
        }
        context[key] = value;
      }
    }

    const entries = input['entries'];
    if (entries !== undefined) {
      const pairs: Array<[string, unknown]> = [];
      if (Array.isArray(entries)) {
        if (entries.length > 100) {
          return Promise.resolve({
            ok: false,
            content: 'At most 100 entries may be provided.',
          });
        }
        for (let index = 0; index < entries.length; index++) {
          const entry: unknown = entries[index];
          if (
            entry === null ||
            typeof entry !== 'object' ||
            Array.isArray(entry)
          ) {
            return Promise.resolve({
              ok: false,
              content: `Entry ${index + 1} must be a { "key": "...", "value": ... } object.`,
            });
          }
          const record = entry as Record<string, unknown>;
          const key = safeString(record['key']);
          if (key.length === 0) {
            return Promise.resolve({
              ok: false,
              content: `Entry ${index + 1} is missing a key.`,
            });
          }
          if (!Object.prototype.hasOwnProperty.call(record, 'value')) {
            return Promise.resolve({
              ok: false,
              content: `Entry ${index + 1} ('${key}') is missing a value.`,
            });
          }
          pairs.push([key, record['value']]);
        }
      } else if (entries !== null && typeof entries === 'object') {
        if (hasBlockedKey(entries)) {
          return Promise.resolve({
            ok: false,
            content:
              'The entries object contains a blocked key (__proto__, constructor, or prototype) or is nested too deeply.',
          });
        }
        for (const [key, value] of Object.entries(
          entries as Record<string, unknown>
        )) {
          pairs.push([key, value]);
        }
      } else {
        return Promise.resolve({
          ok: false,
          content:
            'The entries parameter must be an array of { key, value } objects or an object map.',
        });
      }

      for (const [key, value] of pairs) {
        const keyError = validateContextKey(key);
        if (keyError !== null) {
          return Promise.resolve({ ok: false, content: keyError });
        }
        if (hasBlockedKey(value)) {
          return Promise.resolve({
            ok: false,
            content: `Entry '${key}' contains a blocked key (__proto__, constructor, or prototype) or is nested too deeply.`,
          });
        }
        context[key] = value;
      }
    }

    const serialized = JSON.stringify(context);
    if (serialized.length > MAX_TEMPLATE_CHARS) {
      return Promise.resolve({
        ok: false,
        content: `The built context is too large (max ${MAX_TEMPLATE_CHARS} characters).`,
      });
    }
    const keys = Object.keys(context);
    return Promise.resolve({
      ok: true,
      content: `Built context object (${keys.length} key${keys.length === 1 ? '' : 's'}):\n${serialized}`,
    });
  }
}

export class MustacheApplyTool implements IAgentTool {
  readonly name = 'mustache_apply';
  readonly description =
    'Render a Mustache-style template against a context object and store the rendered output in the channel media store as a UTF-8 text object, returning its media id and {{ mediaStore.<id>.text }} reference instead of the output text. Interpolation is raw by default (no HTML escaping unless escape_html is true); supports dotted own-property paths, sections (#name/^name//name), comments, and reserved {{ mediaStore.<id>[.<accessor>] }} / {{ scratchpad.<key> }} references. Reports missing and unused variables; missing values render empty unless strict is true. Optional filename defaults to mustache-output.txt and determines the content type by extension.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      template: { type: 'string', description: 'Template text to render.' },
      context: {
        type: 'object',
        description:
          'Optional context object (or a JSON object string) supplying template variables.',
      },
      filename: {
        type: 'string',
        description:
          'Optional filename for the stored output object (max 200 chars; default "mustache-output.txt"). Its extension sets the content type (e.g. .json, .txt, .md).',
      },
      strict: {
        type: 'boolean',
        description:
          'If true, missing variables fail the call instead of rendering empty (default false).',
      },
      escape_html: {
        type: 'boolean',
        description:
          'If true, HTML-escape single-brace interpolations (default false; triple braces stay raw).',
      },
    },
    required: ['template'],
    additionalProperties: false,
  };
  readonly rawParameters = ['template', 'context'];

  execute(
    input: Record<string, unknown>,
    toolContext: IToolContext
  ): Promise<IToolResult> {
    const template = safeString(input['template']);
    if (template.length === 0) {
      return Promise.resolve({
        ok: false,
        content: 'The template parameter is required.',
      });
    }
    if (template.length > MAX_TEMPLATE_CHARS) {
      return Promise.resolve({
        ok: false,
        content: `The template is too long (max ${MAX_TEMPLATE_CHARS} characters).`,
      });
    }

    const rawFilename =
      typeof input['filename'] === 'string' ? input['filename'].trim() : '';
    const filename =
      rawFilename.length > 0 ? rawFilename : 'mustache-output.txt';
    if (filename.length > MAX_MUSTACHE_FILENAME_CHARS) {
      return Promise.resolve({
        ok: false,
        content: `The filename is too long (max ${MAX_MUSTACHE_FILENAME_CHARS} characters).`,
      });
    }

    const parsedContext = parseContextParameter(input['context']);
    if ('error' in parsedContext) {
      return Promise.resolve({ ok: false, content: parsedContext.error });
    }

    const reserved = reservedLookup(toolContext);
    const lookup = createContextLookup(parsedContext.value, reserved);
    const strict = input['strict'] === true;
    const escapeHtml = input['escape_html'] === true;

    try {
      const rendered = renderTemplate(template, lookup, { strict, escapeHtml });
      const notes: string[] = [];
      if (rendered.missing.length > 0) {
        notes.push(`missing: ${rendered.missing.join(', ')}`);
      }
      const rootNames = new Set(
        validateTemplate(template).variables.map(
          (variable) => variable.split('.')[0]
        )
      );
      const unused = Object.keys(parsedContext.value).filter(
        (key) => !rootNames.has(key)
      );
      if (unused.length > 0) {
        notes.push(`unused: ${unused.join(', ')}`);
      }

      const bytes = Buffer.from(rendered.output, 'utf8');
      const contentType = resolveContentType('', filename);
      const mediaId = allocateMediaId(
        toolContext,
        `mustache-${Date.now()}-${this.#mediaCounter++}`
      );
      const record: IMediaRecord = {
        id: mediaId,
        filename,
        contentType,
        bytes,
        sourceTool: this.name,
        sourceDetail: {
          templateChars: template.length,
          outputChars: rendered.output.length,
        },
        description: 'Rendered output of a mustache template.',
        requestedBy: {
          userId: toolContext.userId,
          username: toolContext.username,
        },
      };
      const registryError = tryRegisterMedia(toolContext, record);
      if (registryError !== null) {
        return Promise.resolve({ ok: false, content: registryError });
      }

      const nudge = mediaCleanupNudge(toolContext);
      const lines = [
        `media id: ${mediaId}`,
        `reference: {{ mediaStore.${mediaId}.text }}`,
        `filename: ${filename}`,
        `contentType: ${contentType}`,
        `size: ${bytes.length} bytes (rendered output stored in the channel media store — reference it with {{ mediaStore.${mediaId}.text }} or other accessors in later tool inputs).`,
      ];
      if (notes.length > 0) {
        lines.push(`Template notes: ${notes.join('; ')}`);
      }
      if (nudge.length > 0) {
        lines.push(nudge);
      }
      return Promise.resolve({
        ok: true,
        media: [record],
        content: lines.join('\n'),
      });
    } catch (error) {
      return Promise.resolve({ ok: false, content: (error as Error).message });
    }
  }

  #mediaCounter = 0;
}
