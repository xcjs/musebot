// Agent encoding tools: zero-dependency text transformations the model can
// apply without service or host access. `encoding_*` is the family prefix —
// add future codecs alongside these.
//
// encoding_base64: encode UTF-8 text to base64/base64url or decode back.
// encoding_hex: encode UTF-8 text to lowercase hex or decode back.
// encoding_url: percent-encode or decode a URL component.
// encoding_json: encode text as a JSON string literal or decode back.

import {
  formatStoredTextMediaResult,
  IAgentTool,
  IToolContext,
  IToolParameters,
  IToolResult,
  mediaObjectCapBytes,
  storeTextMedia,
} from './IAgentTool.js';
import {
  decodeJsonStringLiteral,
  encodeJsonStringLiteral,
  LosslessJsonError,
} from './json-lossless.js';

export const MAX_ENCODING_INPUT_CHARS = 10000;
export const MAX_ENCODING_OUTPUT_CHARS = 30000;

type EncodingMode = 'encode' | 'decode';

type PreparedInput =
  { mode: EncodingMode; text: string } | { mode: EncodingMode; bytes: Buffer };

// Validates the shared mode + text parameters for every encoding tool. `text`
// may also be a byte array (Uint8Array or number[]) such as the value of a
// template `{{ mediaStore.<id>.uint8array }}` reference, letting the tools
// encode binary media like images.
function prepareInput(
  input: Record<string, unknown>,
  context: IToolContext
): PreparedInput | { error: string } {
  const mode = input['mode'];
  if (mode !== 'encode' && mode !== 'decode') {
    return { error: 'The mode parameter must be "encode" or "decode".' };
  }

  const text = input['text'];
  if (typeof text === 'string') {
    if (text.length === 0) {
      return { error: 'The text parameter is required.' };
    }
    if (text.length > MAX_ENCODING_INPUT_CHARS) {
      return {
        error: `The text parameter is too long (max ${MAX_ENCODING_INPUT_CHARS} characters).`,
      };
    }
    return { mode, text };
  }

  if (text instanceof Uint8Array || Array.isArray(text)) {
    if (text.length === 0) {
      return { error: 'The text parameter is required.' };
    }
    if (
      Array.isArray(text) &&
      !text.every(
        (value) =>
          typeof value === 'number' &&
          Number.isInteger(value) &&
          value >= 0 &&
          value <= 255
      )
    ) {
      return {
        error:
          'The text parameter must contain only byte values (integers 0-255).',
      };
    }
    const bytes = Buffer.from(text);
    const cap = mediaObjectCapBytes(context);
    if (bytes.length > cap) {
      return {
        error: `The byte input is too large (${bytes.length} bytes; max ${cap}).`,
      };
    }
    return { mode, bytes };
  }

  return { error: 'The text parameter is required.' };
}

function inputBytes(prepared: PreparedInput): Buffer {
  return 'bytes' in prepared
    ? prepared.bytes
    : Buffer.from(prepared.text, 'utf8');
}

function inputText(
  prepared: PreparedInput
): { text: string } | { error: string } {
  return 'text' in prepared
    ? { text: prepared.text }
    : decodeUtf8(prepared.bytes);
}

// Decodes UTF-8 bytes strictly so binary payloads are rejected instead of
// silently turning into replacement characters.
function decodeUtf8(bytes: Buffer): { text: string } | { error: string } {
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    return { error: 'The decoded bytes are not valid UTF-8 text.' };
  }
}

interface EncodingSuccessOptions {
  store: unknown;
  filename: unknown;
  defaultFilename: string;
  sourceTool: string;
  description: string;
  mode: EncodingMode;
}

function successResult(
  text: string,
  context: IToolContext,
  options: EncodingSuccessOptions
): IToolResult {
  if (options.store !== undefined && typeof options.store !== 'boolean') {
    return { ok: false, content: 'The store parameter must be a boolean.' };
  }

  if (options.store !== true) {
    if (text.length > MAX_ENCODING_OUTPUT_CHARS) {
      return {
        ok: false,
        content: `The encoded result is too long (max ${MAX_ENCODING_OUTPUT_CHARS} characters).`,
      };
    }
    return { ok: true, content: text };
  }

  let filename = options.defaultFilename;
  if (options.filename !== undefined) {
    if (
      typeof options.filename !== 'string' ||
      options.filename.trim().length === 0
    ) {
      return {
        ok: false,
        content: 'The filename parameter must be a non-empty string.',
      };
    }
    filename = options.filename.trim();
    if (filename.length > 200) {
      return {
        ok: false,
        content: 'The filename is too long (max 200 characters).',
      };
    }
  }

  const stored = storeTextMedia(context, {
    text,
    filename,
    sourceTool: options.sourceTool,
    description: options.description,
    sourceDetail: { mode: options.mode },
  });
  if ('error' in stored) {
    return { ok: false, content: stored.error };
  }
  return formatStoredTextMediaResult(
    stored,
    context,
    `encoded output stored in the channel media store — reference it with ${stored.reference} in later tool inputs`
  );
}

const MODE_PROPERTY = {
  type: 'string',
  enum: ['encode', 'decode'],
  description: '"encode" to encode text, "decode" to decode encoded text.',
};

const STORE_PROPERTY = {
  type: 'boolean',
  description:
    'Optional. When true, store the transformed text in the channel media store and return a media id and {{ mediaStore.<id>.text }} reference instead of inline text.',
};

const FILENAME_PROPERTY = {
  type: 'string',
  description: 'Optional filename when store is true (max 200 characters).',
};

export class EncodingBase64Tool implements IAgentTool {
  readonly name = 'encoding_base64';
  readonly description =
    'Encode text or raw bytes (such as an image from a media store `{{ mediaStore.<id>.uint8array }}` reference) to base64, or decode base64 back to UTF-8 text. mode: "encode" or "decode". Set url_safe: true to encode as unpadded base64url (- and _, no = padding); decoding accepts both standard and URL-safe input and ignores whitespace. Returns the transformed text inline, or stores it in the channel media store when store: true (use store for large binary inputs).';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      mode: MODE_PROPERTY,
      text: {
        type: 'string',
        description:
          'The plain text to encode, a byte array (Uint8Array or integer array 0-255, e.g. a media store uint8array value) to encode raw bytes, or the base64 text to decode.',
      },
      url_safe: {
        type: 'boolean',
        description:
          'Optional encode-only. When true, produce unpadded URL-safe base64url using - and _ and omitting = padding.',
      },
      store: STORE_PROPERTY,
      filename: FILENAME_PROPERTY,
    },
    required: ['mode', 'text'],
    additionalProperties: false,
  };

  execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const prepared = prepareInput(input, context);
    if ('error' in prepared) {
      return Promise.resolve({ ok: false, content: prepared.error });
    }
    const successOptions = {
      store: input['store'],
      filename: input['filename'],
      defaultFilename: `encoding_base64-${prepared.mode}.txt`,
      sourceTool: this.name,
      description: `Base64-${prepared.mode}d data.`,
      mode: prepared.mode,
    };

    if (prepared.mode === 'encode') {
      const urlSafe = input['url_safe'] === true;
      const encoded = inputBytes(prepared).toString(
        urlSafe ? 'base64url' : 'base64'
      );
      return Promise.resolve(successResult(encoded, context, successOptions));
    }

    const decodedInput = inputText(prepared);
    if ('error' in decodedInput) {
      return Promise.resolve({ ok: false, content: decodedInput.error });
    }
    const compact = decodedInput.text.replace(/\s+/g, '');
    if (compact.length === 0) {
      return Promise.resolve({
        ok: false,
        content: 'The base64 input is empty.',
      });
    }
    if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(compact)) {
      return Promise.resolve({
        ok: false,
        content: 'The input is not valid base64.',
      });
    }

    const unpadded = compact.replace(/=+$/, '');
    if (unpadded.length % 4 === 1) {
      return Promise.resolve({
        ok: false,
        content: 'The input is not valid base64.',
      });
    }

    const standard = unpadded.replace(/-/g, '+').replace(/_/g, '/');
    const padded = standard + '='.repeat((4 - (standard.length % 4)) % 4);
    const decoded = decodeUtf8(Buffer.from(padded, 'base64'));
    if ('error' in decoded) {
      return Promise.resolve({ ok: false, content: decoded.error });
    }
    return Promise.resolve(
      successResult(decoded.text, context, successOptions)
    );
  }
}

export class EncodingHexTool implements IAgentTool {
  readonly name = 'encoding_hex';
  readonly description =
    'Encode text or raw bytes (such as an image from a media store `{{ mediaStore.<id>.uint8array }}` reference) to lowercase hexadecimal, or decode hexadecimal back to UTF-8 text. mode: "encode" or "decode". Decoding ignores whitespace and accepts an optional 0x prefix; decoded bytes must be valid UTF-8. Returns the transformed text inline, or stores it in the channel media store when store: true (use store for large binary inputs).';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      mode: MODE_PROPERTY,
      text: {
        type: 'string',
        description:
          'The plain text to encode, a byte array (Uint8Array or integer array 0-255, e.g. a media store uint8array value) to encode raw bytes, or the hex digits to decode.',
      },
      store: STORE_PROPERTY,
      filename: FILENAME_PROPERTY,
    },
    required: ['mode', 'text'],
    additionalProperties: false,
  };

  execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const prepared = prepareInput(input, context);
    if ('error' in prepared) {
      return Promise.resolve({ ok: false, content: prepared.error });
    }
    const successOptions = {
      store: input['store'],
      filename: input['filename'],
      defaultFilename: `encoding_hex-${prepared.mode}.txt`,
      sourceTool: this.name,
      description: `Hex-${prepared.mode}d data.`,
      mode: prepared.mode,
    };

    if (prepared.mode === 'encode') {
      return Promise.resolve(
        successResult(
          inputBytes(prepared).toString('hex'),
          context,
          successOptions
        )
      );
    }

    const decodedInput = inputText(prepared);
    if ('error' in decodedInput) {
      return Promise.resolve({ ok: false, content: decodedInput.error });
    }
    const compact = decodedInput.text.replace(/\s+/g, '');
    const normalized = compact.replace(/^0x/i, '');
    if (normalized.length === 0) {
      return Promise.resolve({ ok: false, content: 'The hex input is empty.' });
    }
    if (!/^[0-9a-fA-F]+$/.test(normalized)) {
      return Promise.resolve({
        ok: false,
        content: 'The input contains non-hex characters.',
      });
    }
    if (normalized.length % 2 !== 0) {
      return Promise.resolve({
        ok: false,
        content: 'The hex input must have an even number of digits.',
      });
    }

    const decoded = decodeUtf8(Buffer.from(normalized, 'hex'));
    if ('error' in decoded) {
      return Promise.resolve({ ok: false, content: decoded.error });
    }
    return Promise.resolve(
      successResult(decoded.text, context, successOptions)
    );
  }
}

export class EncodingUrlTool implements IAgentTool {
  readonly name = 'encoding_url';
  readonly description =
    'Percent-encode UTF-8 text (or a UTF-8 byte array such as a media store uint8array value) for use inside a URL component (encodeURIComponent semantics) or decode percent-encoded text. mode: "encode" or "decode". "+" is treated as a literal plus, not a space. Returns the transformed text inline, or stores it in the channel media store when store: true.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      mode: MODE_PROPERTY,
      text: {
        type: 'string',
        description:
          'The plain text or UTF-8 byte array (Uint8Array or integer array 0-255) to encode, or the percent-encoded text to decode.',
      },
      store: STORE_PROPERTY,
      filename: FILENAME_PROPERTY,
    },
    required: ['mode', 'text'],
    additionalProperties: false,
  };

  execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const prepared = prepareInput(input, context);
    if ('error' in prepared) {
      return Promise.resolve({ ok: false, content: prepared.error });
    }
    const decodedInput = inputText(prepared);
    if ('error' in decodedInput) {
      return Promise.resolve({ ok: false, content: decodedInput.error });
    }
    const successOptions = {
      store: input['store'],
      filename: input['filename'],
      defaultFilename: `encoding_url-${prepared.mode}.txt`,
      sourceTool: this.name,
      description: `URL percent-${prepared.mode}d text.`,
      mode: prepared.mode,
    };

    if (prepared.mode === 'encode') {
      try {
        return Promise.resolve(
          successResult(
            encodeURIComponent(decodedInput.text),
            context,
            successOptions
          )
        );
      } catch {
        return Promise.resolve({
          ok: false,
          content:
            'The text contains an unpaired surrogate and cannot be URL-encoded.',
        });
      }
    }

    try {
      return Promise.resolve(
        successResult(
          decodeURIComponent(decodedInput.text),
          context,
          successOptions
        )
      );
    } catch {
      return Promise.resolve({
        ok: false,
        content: 'The input is not valid URL percent-encoding.',
      });
    }
  }
}

export class EncodingJsonTool implements IAgentTool {
  readonly name = 'encoding_json';
  readonly description =
    'Encode plain text (or a UTF-8 byte array such as a media store uint8array value) as a JSON string literal (including surrounding double quotes, with standard JSON escaping) or decode a JSON string literal back to raw text. mode: "encode" or "decode". Decoding requires a valid JSON string literal and rejects malformed JSON or non-string JSON values with a positioned syntax error. Returns the transformed text inline, or stores it in the channel media store when store: true.';
  readonly rawParameters = ['text'];
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      mode: MODE_PROPERTY,
      text: {
        type: 'string',
        description:
          'The plain text or UTF-8 byte array (Uint8Array or integer array 0-255) to encode, or the JSON string literal (with quotes) to decode.',
      },
      store: STORE_PROPERTY,
      filename: FILENAME_PROPERTY,
    },
    required: ['mode', 'text'],
    additionalProperties: false,
  };

  execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const prepared = prepareInput(input, context);
    if ('error' in prepared) {
      return Promise.resolve({ ok: false, content: prepared.error });
    }
    const decodedInput = inputText(prepared);
    if ('error' in decodedInput) {
      return Promise.resolve({ ok: false, content: decodedInput.error });
    }
    const successOptions = {
      store: input['store'],
      filename: input['filename'],
      defaultFilename:
        prepared.mode === 'encode'
          ? 'encoding_json-encode.json'
          : 'encoding_json-decode.txt',
      sourceTool: this.name,
      description: `JSON string literal ${prepared.mode === 'encode' ? 'encoded' : 'decoded'} text.`,
      mode: prepared.mode,
    };

    if (prepared.mode === 'encode') {
      return Promise.resolve(
        successResult(
          encodeJsonStringLiteral(decodedInput.text),
          context,
          successOptions
        )
      );
    }

    try {
      const decoded = decodeJsonStringLiteral(decodedInput.text);
      return Promise.resolve(successResult(decoded, context, successOptions));
    } catch (error) {
      if (error instanceof LosslessJsonError) {
        return Promise.resolve({
          ok: false,
          content: `The input is not a valid JSON string: ${error.message}.`,
        });
      }
      const message = error instanceof Error ? error.message : String(error);
      return Promise.resolve({
        ok: false,
        content: `The input is not a valid JSON string: ${message}.`,
      });
    }
  }
}
