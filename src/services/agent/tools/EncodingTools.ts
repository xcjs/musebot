// Agent encoding tools: zero-dependency text transformations the model can
// apply without service or host access. `encoding_*` is the family prefix —
// add future codecs alongside these.
//
// encoding_base64: encode UTF-8 text to base64/base64url or decode back.
// encoding_hex: encode UTF-8 text to lowercase hex or decode back.
// encoding_url: percent-encode or decode a URL component.
// encoding_json: encode text as a JSON string literal or decode back.

import { IAgentTool, IToolContext, IToolParameters, IToolResult } from './IAgentTool.js';
import { decodeJsonStringLiteral, encodeJsonStringLiteral, LosslessJsonError } from './json-lossless.js';

export const MAX_ENCODING_INPUT_CHARS = 10000;
export const MAX_ENCODING_OUTPUT_CHARS = 30000;

type EncodingMode = 'encode' | 'decode';

interface PreparedInput {
  mode: EncodingMode;
  text: string;
}

// Validates the shared mode + text parameters for every encoding tool.
function prepareInput(input: Record<string, unknown>): PreparedInput | { error: string } {
  const mode = input['mode'];
  if (mode !== 'encode' && mode !== 'decode') {
    return { error: 'The mode parameter must be "encode" or "decode".' };
  }

  const text = input['text'];
  if (typeof text !== 'string' || text.length === 0) {
    return { error: 'The text parameter is required.' };
  }
  if (text.length > MAX_ENCODING_INPUT_CHARS) {
    return { error: `The text parameter is too long (max ${MAX_ENCODING_INPUT_CHARS} characters).` };
  }

  return { mode, text };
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

function successResult(text: string): IToolResult {
  if (text.length > MAX_ENCODING_OUTPUT_CHARS) {
    return { ok: false, content: `The encoded result is too long (max ${MAX_ENCODING_OUTPUT_CHARS} characters).` };
  }
  return { ok: true, content: text };
}

const MODE_PROPERTY = {
  type: 'string',
  enum: ['encode', 'decode'],
  description: '"encode" to encode text, "decode" to decode encoded text.'
};

export class EncodingBase64Tool implements IAgentTool {
  readonly name = 'encoding_base64';
  readonly description = 'Encode UTF-8 text to base64 or decode base64 back to UTF-8 text. mode: "encode" or "decode". Set url_safe: true to encode as unpadded base64url (- and _, no = padding); decoding accepts both standard and URL-safe input and ignores whitespace. Returns the transformed text.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      mode: MODE_PROPERTY,
      text: { type: 'string', description: 'The plain text to encode, or the base64 text to decode.' },
      url_safe: { type: 'boolean', description: 'Optional encode-only. When true, produce unpadded URL-safe base64url using - and _ and omitting = padding.' }
    },
    required: ['mode', 'text'],
    additionalProperties: false
  };

  execute(input: Record<string, unknown>, _context: IToolContext): Promise<IToolResult> {
    const prepared = prepareInput(input);
    if ('error' in prepared) {
      return Promise.resolve({ ok: false, content: prepared.error });
    }

    if (prepared.mode === 'encode') {
      const urlSafe = input['url_safe'] === true;
      const encoded = Buffer.from(prepared.text, 'utf8').toString(urlSafe ? 'base64url' : 'base64');
      return Promise.resolve(successResult(encoded));
    }

    const compact = prepared.text.replace(/\s+/g, '');
    if (compact.length === 0) {
      return Promise.resolve({ ok: false, content: 'The base64 input is empty.' });
    }
    if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(compact)) {
      return Promise.resolve({ ok: false, content: 'The input is not valid base64.' });
    }

    const unpadded = compact.replace(/=+$/, '');
    if (unpadded.length % 4 === 1) {
      return Promise.resolve({ ok: false, content: 'The input is not valid base64.' });
    }

    const standard = unpadded.replace(/-/g, '+').replace(/_/g, '/');
    const padded = standard + '='.repeat((4 - (standard.length % 4)) % 4);
    const decoded = decodeUtf8(Buffer.from(padded, 'base64'));
    if ('error' in decoded) {
      return Promise.resolve({ ok: false, content: decoded.error });
    }
    return Promise.resolve(successResult(decoded.text));
  }
}

export class EncodingHexTool implements IAgentTool {
  readonly name = 'encoding_hex';
  readonly description = 'Encode UTF-8 text to lowercase hexadecimal or decode hexadecimal back to UTF-8 text. mode: "encode" or "decode". Decoding ignores whitespace and accepts an optional 0x prefix; decoded bytes must be valid UTF-8. Returns the transformed text.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      mode: MODE_PROPERTY,
      text: { type: 'string', description: 'The plain text to encode, or the hex digits to decode.' }
    },
    required: ['mode', 'text'],
    additionalProperties: false
  };

  execute(input: Record<string, unknown>, _context: IToolContext): Promise<IToolResult> {
    const prepared = prepareInput(input);
    if ('error' in prepared) {
      return Promise.resolve({ ok: false, content: prepared.error });
    }

    if (prepared.mode === 'encode') {
      return Promise.resolve(successResult(Buffer.from(prepared.text, 'utf8').toString('hex')));
    }

    const compact = prepared.text.replace(/\s+/g, '');
    const normalized = compact.replace(/^0x/i, '');
    if (normalized.length === 0) {
      return Promise.resolve({ ok: false, content: 'The hex input is empty.' });
    }
    if (!/^[0-9a-fA-F]+$/.test(normalized)) {
      return Promise.resolve({ ok: false, content: 'The input contains non-hex characters.' });
    }
    if (normalized.length % 2 !== 0) {
      return Promise.resolve({ ok: false, content: 'The hex input must have an even number of digits.' });
    }

    const decoded = decodeUtf8(Buffer.from(normalized, 'hex'));
    if ('error' in decoded) {
      return Promise.resolve({ ok: false, content: decoded.error });
    }
    return Promise.resolve(successResult(decoded.text));
  }
}

export class EncodingUrlTool implements IAgentTool {
  readonly name = 'encoding_url';
  readonly description = 'Percent-encode UTF-8 text for use inside a URL component (encodeURIComponent semantics) or decode percent-encoded text. mode: "encode" or "decode". "+" is treated as a literal plus, not a space. Returns the transformed text.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      mode: MODE_PROPERTY,
      text: { type: 'string', description: 'The plain text to encode, or the percent-encoded text to decode.' }
    },
    required: ['mode', 'text'],
    additionalProperties: false
  };

  execute(input: Record<string, unknown>, _context: IToolContext): Promise<IToolResult> {
    const prepared = prepareInput(input);
    if ('error' in prepared) {
      return Promise.resolve({ ok: false, content: prepared.error });
    }

    if (prepared.mode === 'encode') {
      try {
        return Promise.resolve(successResult(encodeURIComponent(prepared.text)));
      } catch {
        return Promise.resolve({ ok: false, content: 'The text contains an unpaired surrogate and cannot be URL-encoded.' });
      }
    }

    try {
      return Promise.resolve(successResult(decodeURIComponent(prepared.text)));
    } catch {
      return Promise.resolve({ ok: false, content: 'The input is not valid URL percent-encoding.' });
    }
  }
}

export class EncodingJsonTool implements IAgentTool {
  readonly name = 'encoding_json';
  readonly description = 'Encode plain text as a JSON string literal (including surrounding double quotes, with standard JSON escaping) or decode a JSON string literal back to raw text. mode: "encode" or "decode". Decoding requires a valid JSON string literal and rejects malformed JSON or non-string JSON values with a positioned syntax error. Returns the transformed text.';
  readonly rawParameters = ['text'];
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      mode: MODE_PROPERTY,
      text: { type: 'string', description: 'The plain text to encode, or the JSON string literal (with quotes) to decode.' }
    },
    required: ['mode', 'text'],
    additionalProperties: false
  };

  execute(input: Record<string, unknown>, _context: IToolContext): Promise<IToolResult> {
    const prepared = prepareInput(input);
    if ('error' in prepared) {
      return Promise.resolve({ ok: false, content: prepared.error });
    }

    if (prepared.mode === 'encode') {
      return Promise.resolve(successResult(encodeJsonStringLiteral(prepared.text)));
    }

    try {
      const decoded = decodeJsonStringLiteral(prepared.text);
      return Promise.resolve(successResult(decoded));
    } catch (error) {
      if (error instanceof LosslessJsonError) {
        return Promise.resolve({ ok: false, content: `The input is not a valid JSON string: ${error.message}.` });
      }
      const message = error instanceof Error ? error.message : String(error);
      return Promise.resolve({ ok: false, content: `The input is not a valid JSON string: ${message}.` });
    }
  }
}
