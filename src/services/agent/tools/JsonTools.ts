// Agent JSON tools: zero-dependency validation, path queries, and
// construction/merge over lossless JSON text (Decisions 111, 112).
// `json_*` is the family prefix — add future JSON utilities alongside these.
//
// All three tools share json-lossless.ts so number lexemes survive untouched
// (e.g. 123456789012345678 is never rounded through Number), prototype-
// polluting keys are rejected, and errors carry line/column/offset positions.

import {
  formatStoredTextMediaResult,
  IAgentTool,
  IToolContext,
  IToolParameters,
  IToolResult,
  storeTextMedia,
} from './IAgentTool.js';
import {
  buildJsonText,
  JsonNode,
  LosslessJsonError,
  parseLosslessJson,
  serializeLosslessJson,
  summarizeJsonNode,
  walkJsonPath,
} from './json-lossless.js';

function formatError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return typeof error === 'string' ? error : 'unknown error';
}

function fail(message: string): Promise<IToolResult> {
  return Promise.resolve({ ok: false, content: message });
}

// Larger selected values spill to the media store instead of eating context.
export const MAX_INLINE_JSON_GET_CHARS = 4000;
export const MAX_JSON_FILENAME_CHARS = 200;

// Validates JSON text and reports the root type and a short summary.
export class JsonCheckTool implements IAgentTool {
  readonly name = 'json_check';
  readonly parallelSafe = true;
  readonly description =
    'Validate a JSON string and report its root type and summary (key count, item count, string length, or number). Numbers are preserved lexically. Invalid JSON returns a positioned syntax error (line, column, offset). Rejects prototype-polluting keys (__proto__, constructor, prototype), inputs over 1 MiB, and nesting deeper than 64 levels.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      json: { type: 'string', description: 'The JSON text to validate.' },
    },
    required: ['json'],
    additionalProperties: false,
  };
  readonly rawParameters = ['json'];

  execute(
    input: Record<string, unknown>,
    _context: IToolContext
  ): Promise<IToolResult> {
    const json = input['json'];
    if (typeof json !== 'string') {
      return fail('The json parameter is required and must be a string.');
    }

    try {
      const node = parseLosslessJson(json);
      return Promise.resolve({
        ok: true,
        content: `Valid JSON: ${summarizeJsonNode(node)}.`,
      });
    } catch (error) {
      if (error instanceof LosslessJsonError) {
        return fail(`Invalid JSON: ${error.message}.`);
      }
      return fail(`Invalid JSON: ${formatError(error)}.`);
    }
  }
}

// Reads a value from JSON text using dot keys and [index] segments.
export class JsonGetTool implements IAgentTool {
  readonly name = 'json_get';
  readonly description =
    'Read a value from JSON text using a path of dot-separated keys and [index] segments, e.g. "a.b[0].c" or "[0].name". Returns the selected value as compact JSON preserving exact numeric lexemes. Values over 4000 characters are stored in the channel media store and returned as a media id/reference instead of inline. Missing keys report available keys and out-of-range indexes report array bounds.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      json: { type: 'string', description: 'The JSON text to read from.' },
      path: {
        type: 'string',
        description:
          'Path to the value: dot keys and [index] segments, e.g. "a.b[0].c".',
      },
    },
    required: ['json', 'path'],
    additionalProperties: false,
  };
  readonly rawParameters = ['json'];

  execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const json = input['json'];
    if (typeof json !== 'string') {
      return fail('The json parameter is required and must be a string.');
    }
    const path = input['path'];
    if (typeof path !== 'string' || path.length === 0) {
      return fail(
        'The path parameter is required and must be a non-empty string.'
      );
    }

    let root: JsonNode;
    try {
      root = parseLosslessJson(json);
    } catch (error) {
      if (error instanceof LosslessJsonError) {
        return fail(`Invalid JSON: ${error.message}.`);
      }
      return fail(`Invalid JSON: ${formatError(error)}.`);
    }

    let selected: JsonNode;
    try {
      selected = walkJsonPath(root, path);
    } catch (error) {
      if (error instanceof LosslessJsonError) {
        return fail(`Could not read path '${path}': ${error.message}.`);
      }
      return fail(`Could not read path '${path}': ${formatError(error)}.`);
    }

    let serialized: string;
    try {
      serialized = serializeLosslessJson(selected);
    } catch (error) {
      if (error instanceof LosslessJsonError) {
        return fail(
          `Could not serialize the selected value: ${error.message}.`
        );
      }
      return fail(
        `Could not serialize the selected value: ${formatError(error)}.`
      );
    }

    if (serialized.length <= MAX_INLINE_JSON_GET_CHARS) {
      return Promise.resolve({ ok: true, content: serialized });
    }

    const stored = storeTextMedia(context, {
      text: serialized,
      filename: 'json-get.json',
      sourceTool: this.name,
      description: `Selected JSON value at path '${path}'.`,
      sourceDetail: { path, inlineLimitChars: MAX_INLINE_JSON_GET_CHARS },
    });
    if ('error' in stored) {
      return fail(stored.error);
    }
    const result = formatStoredTextMediaResult(
      stored,
      context,
      `selected value is ${serialized.length} characters, over the ${MAX_INLINE_JSON_GET_CHARS} character inline limit; reference it with ${stored.reference} or {{ mediaStore.${stored.record.id}.json }} in later tool inputs`
    );
    return Promise.resolve({
      ...result,
      content: `${result.content}\nThe selected value at path '${path}' was stored in the channel media store instead of returned inline.`,
    });
  }
}

// Constructs or merges a JSON object from entries and/or base JSON text.
export class JsonBuildTool implements IAgentTool {
  readonly name = 'json_build';
  readonly description =
    'Construct or merge compact JSON object text from an entries object and/or optional base JSON text (raw), then store the result in the channel media store and return its media id and reference. entries holds top-level key/value pairs; matching keys replace base values while untouched base values keep their exact number lexemes. Provide entries and/or base (at least one). Entries values must be valid JSON-compatible values (strings, finite numbers, booleans, null, arrays, plain objects). Rejects prototype-polluting keys, output over 1 MiB, and nesting deeper than 64 levels. For exact large numbers beyond 2^53, keep them in base JSON text.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      entries: {
        type: 'object',
        description:
          'Top-level key/value pairs to build or merge into the JSON object. Values must be JSON-compatible; omit to return base normalized as compact JSON.',
      },
      base: {
        type: 'string',
        description:
          'Optional raw JSON object text to start from. Top-level entries are added or replace matching keys; untouched values and exact number lexemes are preserved.',
      },
      filename: {
        type: 'string',
        description:
          'Optional filename for the stored JSON object (default "json-build.json", max 200 characters).',
      },
    },
    required: [],
    additionalProperties: false,
  };
  readonly rawParameters = ['base'];

  execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const rawBase = input['base'];
    if (rawBase !== undefined && typeof rawBase !== 'string') {
      return fail('The base parameter must be a JSON string.');
    }

    const rawEntries = input['entries'];
    if (rawEntries !== undefined) {
      if (
        rawEntries === null ||
        typeof rawEntries !== 'object' ||
        Array.isArray(rawEntries)
      ) {
        return fail('The entries parameter must be a JSON object.');
      }
      const prototype: unknown = Object.getPrototypeOf(rawEntries);
      if (prototype !== Object.prototype && prototype !== null) {
        return fail('The entries parameter must be a plain JSON object.');
      }
    }

    if (rawEntries === undefined && rawBase === undefined) {
      return fail('Provide an entries object and/or base JSON text object.');
    }

    let filename = 'json-build.json';
    if (input['filename'] !== undefined) {
      if (
        typeof input['filename'] !== 'string' ||
        input['filename'].trim().length === 0
      ) {
        return fail('The filename parameter must be a non-empty string.');
      }
      filename = input['filename'].trim();
      if (filename.length > MAX_JSON_FILENAME_CHARS) {
        return fail(
          `The filename is too long (max ${MAX_JSON_FILENAME_CHARS} characters).`
        );
      }
    }

    const entries = (rawEntries ?? {}) as Record<string, unknown>;
    const base = typeof rawBase === 'string' ? rawBase : undefined;

    let built: string;
    try {
      built = buildJsonText(entries, base);
    } catch (error) {
      if (error instanceof LosslessJsonError) {
        return fail(`Could not build JSON: ${error.message}.`);
      }
      return fail(`Could not build JSON: ${formatError(error)}.`);
    }

    const stored = storeTextMedia(context, {
      text: built,
      filename,
      contentType: 'application/json',
      sourceTool: this.name,
      description: 'JSON object built by json_build.',
      sourceDetail: {
        entryCount: Object.keys(entries).length,
        hasBase: base !== undefined,
      },
    });
    if ('error' in stored) {
      return fail(stored.error);
    }
    return Promise.resolve(
      formatStoredTextMediaResult(
        stored,
        context,
        `JSON object stored in the channel media store — reference it with ${stored.reference} or {{ mediaStore.${stored.record.id}.json }} in later tool inputs`
      )
    );
  }
}
