import { describe, expect, it } from '@jest/globals';

import {
  EncodingBase64Tool,
  EncodingHexTool,
  EncodingJsonTool,
  EncodingUrlTool,
  MAX_ENCODING_INPUT_CHARS,
  MAX_ENCODING_OUTPUT_CHARS
} from './EncodingTools.js';
import { IMediaRecord, IToolContext } from './IAgentTool.js';

function makeContext(): IToolContext {
  return {
    services: null as never,
    channelId: 'channel-1',
    guildId: null,
    userId: 'user-1',
    username: 'tester',
    originMessageId: null,
    mediaRegistry: new Map<string, IMediaRecord>(),
    scratchpad: new Map(),
    comfyUiJobs: []
  };
}

describe('EncodingBase64Tool', () => {
  const tool = new EncodingBase64Tool();

  it('round-trips UTF-8 text through standard base64', async () => {
    const encoded = await tool.execute({ mode: 'encode', text: 'Hello, 世界! 🎉' }, makeContext());
    expect(encoded.ok).toBe(true);
    expect(encoded.content).toBe(Buffer.from('Hello, 世界! 🎉', 'utf8').toString('base64'));

    const decoded = await tool.execute({ mode: 'decode', text: encoded.content }, makeContext());
    expect(decoded).toEqual({ ok: true, content: 'Hello, 世界! 🎉' });
  });

  it('encodes unpadded base64url and decodes URL-safe input', async () => {
    const encoded = await tool.execute({ mode: 'encode', text: '<<??>>', url_safe: true }, makeContext());
    expect(encoded.ok).toBe(true);
    expect(encoded.content).toBe('PDw_Pz4-');
    expect(encoded.content).not.toContain('=');

    const decoded = await tool.execute({ mode: 'decode', text: 'PDw_Pz4-' }, makeContext());
    expect(decoded).toEqual({ ok: true, content: '<<??>>' });
  });

  it('ignores whitespace and accepts missing padding when decoding', async () => {
    expect(await tool.execute({ mode: 'decode', text: 'a G k\n=' }, makeContext()))
      .toEqual({ ok: true, content: 'hi' });
    expect(await tool.execute({ mode: 'decode', text: 'aGk' }, makeContext()))
      .toEqual({ ok: true, content: 'hi' });
  });

  it('rejects invalid base64 and non-UTF-8 bytes', async () => {
    expect((await tool.execute({ mode: 'decode', text: 'not base64!' }, makeContext())).ok).toBe(false);
    expect((await tool.execute({ mode: 'decode', text: 'a' }, makeContext())).ok).toBe(false);
    expect((await tool.execute({ mode: 'decode', text: '   ' }, makeContext())).content).toBe('The base64 input is empty.');
    const binary = await tool.execute({ mode: 'decode', text: '/w==' }, makeContext());
    expect(binary.ok).toBe(false);
    expect(binary.content).toContain('not valid UTF-8');
  });
});

describe('EncodingHexTool', () => {
  const tool = new EncodingHexTool();

  it('round-trips UTF-8 text through lowercase hex', async () => {
    const encoded = await tool.execute({ mode: 'encode', text: 'Hi 🌍' }, makeContext());
    expect(encoded).toEqual({ ok: true, content: Buffer.from('Hi 🌍', 'utf8').toString('hex') });
    expect((await tool.execute({ mode: 'decode', text: encoded.content }, makeContext())).content).toBe('Hi 🌍');
  });

  it('ignores whitespace and an optional 0x prefix when decoding', async () => {
    expect(await tool.execute({ mode: 'decode', text: '0x48 69' }, makeContext()))
      .toEqual({ ok: true, content: 'Hi' });
  });

  it('rejects odd-length, non-hex, empty, and non-UTF-8 input', async () => {
    expect((await tool.execute({ mode: 'decode', text: 'abc' }, makeContext())).content).toContain('even number');
    expect((await tool.execute({ mode: 'decode', text: 'zz' }, makeContext())).content).toContain('non-hex');
    expect((await tool.execute({ mode: 'decode', text: '0x ' }, makeContext())).content).toBe('The hex input is empty.');
    expect((await tool.execute({ mode: 'decode', text: 'ff' }, makeContext())).content).toContain('not valid UTF-8');
  });
});

describe('EncodingUrlTool', () => {
  const tool = new EncodingUrlTool();

  it('round-trips a URL component with reserved and unicode characters', async () => {
    const original = 'a b/c?d=e&f=ü+%';
    const encoded = await tool.execute({ mode: 'encode', text: original }, makeContext());
    expect(encoded.ok).toBe(true);
    expect(encoded.content).toBe('a%20b%2Fc%3Fd%3De%26f%3D%C3%BC%2B%25');

    const decoded = await tool.execute({ mode: 'decode', text: encoded.content }, makeContext());
    expect(decoded).toEqual({ ok: true, content: original });
  });

  it('keeps plus signs literal and rejects malformed percent-encoding', async () => {
    expect((await tool.execute({ mode: 'decode', text: 'a+b' }, makeContext())).content).toBe('a+b');
    const malformed = await tool.execute({ mode: 'decode', text: '%E0%A4%A' }, makeContext());
    expect(malformed.ok).toBe(false);
    expect(malformed.content).toContain('not valid URL percent-encoding');
  });

  it('rejects unpaired surrogates when encoding', async () => {
    const result = await tool.execute({ mode: 'encode', text: '\uD800' }, makeContext());
    expect(result.ok).toBe(false);
    expect(result.content).toContain('unpaired surrogate');
  });
});

describe('EncodingJsonTool', () => {
  const tool = new EncodingJsonTool();

  it('encodes and decodes JSON string literals with standard escaping', async () => {
    const original = 'Line 1\n"quoted" \\ \t\u0001 🎉';
    const encoded = await tool.execute({ mode: 'encode', text: original }, makeContext());
    expect(encoded).toEqual({ ok: true, content: '"Line 1\\n\\"quoted\\" \\\\ \\t\\u0001 🎉"' });

    const decoded = await tool.execute({ mode: 'decode', text: encoded.content }, makeContext());
    expect(decoded).toEqual({ ok: true, content: original });
  });

  it('handles empty and unicode payloads and marks text as raw', async () => {
    expect(tool.rawParameters).toEqual(['text']);
    expect(tool.name).toBe('encoding_json');
    expect(tool.parameters.required).toEqual(['mode', 'text']);

    const empty = await tool.execute({ mode: 'encode', text: '""' }, makeContext());
    expect(empty).toEqual({ ok: true, content: '"\\"\\""' });
    expect(await tool.execute({ mode: 'decode', text: '"\\"\\""' }, makeContext()))
      .toEqual({ ok: true, content: '""' });

    const unicode = await tool.execute({ mode: 'encode', text: '\ud800 🎉' }, makeContext());
    expect(unicode).toEqual({ ok: true, content: '"\\ud800 🎉"' });
    expect(await tool.execute({ mode: 'decode', text: '"\\ud800\\ud83c\\udf89"' }, makeContext()))
      .toEqual({ ok: true, content: '\ud800🎉' });
  });

  it('rejects malformed JSON, non-string roots, and trailing content with positions', async () => {
    const malformed = await tool.execute({ mode: 'decode', text: '"abc' }, makeContext());
    expect(malformed.ok).toBe(false);
    expect(malformed.content).toContain('not a valid JSON string');
    expect(malformed.content).toContain('line 1, column 1 (offset 0)');

    const nonString = await tool.execute({ mode: 'decode', text: '{"a":1}' }, makeContext());
    expect(nonString.ok).toBe(false);
    expect(nonString.content).toContain('Expected a JSON string literal');
    expect(nonString.content).toContain('JSON object');

    const trailing = await tool.execute({ mode: 'decode', text: '"a" "b"' }, makeContext());
    expect(trailing.ok).toBe(false);
    expect(trailing.content).toContain('Unexpected trailing content');
    expect(trailing.content).toContain('offset 4');
  });

  it('caps input and encoded output sizes through the shared encoding limits', async () => {
    const tooLong = await tool.execute({ mode: 'encode', text: 'a'.repeat(MAX_ENCODING_INPUT_CHARS + 1) }, makeContext());
    expect(tooLong.ok).toBe(false);
    expect(tooLong.content).toContain('too long');

    const escaping = await tool.execute(
      { mode: 'encode', text: '\u0000'.repeat(Math.floor(MAX_ENCODING_OUTPUT_CHARS / 6) + 1) },
      makeContext()
    );
    expect(escaping.ok).toBe(false);
    expect(escaping.content).toContain('encoded result is too long');
  });
});

describe('encoding tools media store output', () => {
  it('leaves output inline when store is omitted or false', async () => {
    const result = await new EncodingUrlTool().execute({ mode: 'encode', text: 'a b', store: false }, makeContext());
    expect(result).toEqual({ ok: true, content: 'a%20b' });
  });
  it('stores transformed text and returns a reference when store is true', async () => {
    const result = await new EncodingBase64Tool().execute(
      { mode: 'encode', text: 'stored hello', store: true, filename: 'encoded.txt' },
      makeContext()
    );
    expect(result.ok).toBe(true);
    expect(result.content).toContain('media id: ');
    expect(result.content).toContain('reference: {{ mediaStore.');
    expect(result.content).toContain('.text }}');
    expect(result.content).toContain('filename: encoded.txt');
    expect(result.content).toContain('contentType: text/plain');
    expect(result.content).not.toContain('c3RvcmVkIGhlbGxv');
    expect(result.media?.[0]?.bytes.toString('utf8')).toBe('c3RvcmVkIGhlbGxv');
    expect(result.media?.[0]?.sourceTool).toBe('encoding_base64');
  });

  it('infers the stored content type and source tool for JSON string literals', async () => {
    const result = await new EncodingJsonTool().execute(
      { mode: 'encode', text: 'hello', store: true },
      makeContext()
    );
    expect(result.ok).toBe(true);
    expect(result.content).toContain('filename: encoding_json-encode.json');
    expect(result.content).toContain('contentType: application/json');
    expect(result.media?.[0]?.bytes.toString('utf8')).toBe('"hello"');
  });

  it('validates store and filename parameters', async () => {
    const tool = new EncodingHexTool();
    const badStore = await tool.execute({ mode: 'encode', text: 'hi', store: 'yes' }, makeContext());
    expect(badStore.ok).toBe(false);
    expect(badStore.content).toContain('store parameter must be a boolean');

    const badFilename = await tool.execute({ mode: 'encode', text: 'hi', store: true, filename: '  ' }, makeContext());
    expect(badFilename.ok).toBe(false);
    expect(badFilename.content).toContain('filename parameter must be a non-empty string');

    const longFilename = await tool.execute({ mode: 'encode', text: 'hi', store: true, filename: 'a'.repeat(201) }, makeContext());
    expect(longFilename.ok).toBe(false);
    expect(longFilename.content).toContain('filename is too long');
  });
});

describe('encoding tool parameter validation', () => {
  const tools = [new EncodingBase64Tool(), new EncodingHexTool(), new EncodingUrlTool(), new EncodingJsonTool()];

  it('rejects missing text and invalid modes', async () => {
    for (const tool of tools) {
      expect((await tool.execute({ mode: 'encode' }, makeContext())).content).toBe('The text parameter is required.');
      expect((await tool.execute({ mode: 'encode', text: '' }, makeContext())).content).toBe('The text parameter is required.');
      const badMode = await tool.execute({ mode: 'rot13', text: 'hi' }, makeContext());
      expect(badMode.ok).toBe(false);
      expect(badMode.content).toContain('must be "encode" or "decode"');
    }
  });

  it('caps input and output sizes', async () => {
    const tooLong = await tools[0].execute({ mode: 'encode', text: 'a'.repeat(MAX_ENCODING_INPUT_CHARS + 1) }, makeContext());
    expect(tooLong.ok).toBe(false);
    expect(tooLong.content).toContain('too long');

    const urlResult = await new EncodingUrlTool().execute(
      { mode: 'encode', text: '🎉'.repeat(Math.floor(MAX_ENCODING_OUTPUT_CHARS / 12) + 1) },
      makeContext()
    );
    expect(urlResult.ok).toBe(false);
    expect(urlResult.content).toContain('encoded result is too long');
  });
});
