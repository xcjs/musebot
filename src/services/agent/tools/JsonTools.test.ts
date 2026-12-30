import { describe, expect, it } from '@jest/globals';

import {
  IAgentTool,
  IMediaRecord,
  IToolContext,
  IToolResult,
} from './IAgentTool.js';
import { JsonBuildTool, JsonCheckTool, JsonGetTool } from './JsonTools.js';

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
    comfyUiJobs: [],
  };
}

function storedText(result: IToolResult): string {
  return result.media?.[0]?.bytes.toString('utf8') ?? '';
}

describe('JsonCheckTool', () => {
  const tool = new JsonCheckTool();

  it('exposes the agent tool contract with raw json parameters', () => {
    const contract: IAgentTool = tool;
    expect(contract.name).toBe('json_check');
    expect(contract.rawParameters).toEqual(['json']);
    expect(contract.parameters.required).toEqual(['json']);
    expect(contract.parameters.additionalProperties).toBe(false);
    expect(contract.description.length).toBeGreaterThan(0);
  });

  it('reports valid root types and summaries', async () => {
    const object = await tool.execute({ json: '{"b":2,"a":1}' }, makeContext());
    expect(object).toEqual({
      ok: true,
      content: 'Valid JSON: object with 2 keys (b, a).',
    });

    const array = await tool.execute({ json: '[1,2,3]' }, makeContext());
    expect(array).toEqual({
      ok: true,
      content: 'Valid JSON: array with 3 items.',
    });

    const number = await tool.execute(
      { json: '123456789012345678901234567890' },
      makeContext()
    );
    expect(number).toEqual({
      ok: true,
      content: 'Valid JSON: number (123456789012345678901234567890).',
    });

    const string = await tool.execute({ json: '"hello"' }, makeContext());
    expect(string).toEqual({
      ok: true,
      content: 'Valid JSON: string with 5 characters.',
    });

    const boolean = await tool.execute({ json: 'false' }, makeContext());
    expect(boolean).toEqual({
      ok: true,
      content: 'Valid JSON: boolean (false).',
    });

    const empty = await tool.execute({ json: 'null' }, makeContext());
    expect(empty).toEqual({ ok: true, content: 'Valid JSON: null.' });
  });

  it('reports positioned syntax errors', async () => {
    const result = await tool.execute(
      { json: '{\n  "a": 1,\n}' },
      makeContext()
    );
    expect(result.ok).toBe(false);
    expect(result.content).toContain('Invalid JSON:');
    expect(result.content).toContain('Expected a string key in JSON object');
    expect(result.content).toContain('at line 3, column 1 (offset 12)');
  });

  it('rejects missing parameters, prototype keys, and oversized input', async () => {
    expect((await tool.execute({}, makeContext())).content).toContain(
      'json parameter is required'
    );
    expect((await tool.execute({ json: 42 }, makeContext())).ok).toBe(false);

    const polluting = await tool.execute(
      { json: '{"__proto__":{"x":1}}' },
      makeContext()
    );
    expect(polluting.ok).toBe(false);
    expect(polluting.content).toContain('prototype-polluting');
    expect(polluting.content).toContain('offset 1');

    const tooLarge = await tool.execute(
      { json: `"${'a'.repeat(1_048_576)}"` },
      makeContext()
    );
    expect(tooLarge.ok).toBe(false);
    expect(tooLarge.content).toContain('too large');
  });

  it('returns a resolved promise from execute synchronously', () => {
    const result = tool.execute({ json: '{}' }, makeContext());
    expect(result).toBeInstanceOf(Promise);
  });
});

describe('JsonGetTool', () => {
  const tool = new JsonGetTool();
  const document =
    '{"a":{"b":[{"c":10},{"c":123456789012345678901234567890}]},"title":"hi"}';

  it('exposes the agent tool contract with raw json parameter', () => {
    const contract: IAgentTool = tool;
    expect(contract.name).toBe('json_get');
    expect(contract.rawParameters).toEqual(['json']);
    expect(contract.parameters.required).toEqual(['json', 'path']);
    expect(contract.parameters.additionalProperties).toBe(false);
  });

  it('returns values as compact JSON preserving exact numeric lexemes', async () => {
    const big = await tool.execute(
      { json: document, path: 'a.b[1].c' },
      makeContext()
    );
    expect(big).toEqual({
      ok: true,
      content: '123456789012345678901234567890',
    });

    const string = await tool.execute(
      { json: document, path: 'title' },
      makeContext()
    );
    expect(string).toEqual({ ok: true, content: '"hi"' });

    const selectedObject = await tool.execute(
      { json: '{"a":1,"big":12345678901234567890}', path: 'a' },
      makeContext()
    );
    expect(selectedObject).toEqual({ ok: true, content: '1' });

    const rootArray = await tool.execute(
      { json: '[{"id":1},{"id":2}]', path: '[1].id' },
      makeContext()
    );
    expect(rootArray).toEqual({ ok: true, content: '2' });
  });

  it('stores selected values over the inline character limit in the media store', async () => {
    const longValue = 'a'.repeat(5000);
    const result = await tool.execute(
      { json: JSON.stringify({ text: longValue }), path: 'text' },
      makeContext()
    );
    expect(result.ok).toBe(true);
    expect(result.content).toContain('media id: ');
    expect(result.content).toContain('reference: {{ mediaStore.');
    expect(result.content).toContain('.text }}');
    expect(result.content).toContain('over the 4000 character inline limit');
    expect(result.content).not.toContain(longValue);
    expect(storedText(result)).toBe(JSON.stringify(longValue));
    expect(result.media?.[0]?.filename).toBe('json-get.json');
    expect(result.media?.[0]?.contentType).toBe('application/json');
  });

  it('reports missing keys with available keys and out-of-range indexes with bounds', async () => {
    const missingKey = await tool.execute(
      { json: document, path: 'a.missing' },
      makeContext()
    );
    expect(missingKey.ok).toBe(false);
    expect(missingKey.content).toContain('Key "missing" was not found');
    expect(missingKey.content).toContain('Available keys: "b"');

    const missingIndex = await tool.execute(
      { json: document, path: 'a.b[9]' },
      makeContext()
    );
    expect(missingIndex.ok).toBe(false);
    expect(missingIndex.content).toContain('Array index 9 is out of range');
    expect(missingIndex.content).toContain('Available indices: 0-1');

    const emptyArray = await tool.execute(
      { json: '{"items":[]}', path: 'items[0]' },
      makeContext()
    );
    expect(emptyArray.ok).toBe(false);
    expect(emptyArray.content).toContain('Available indices: (none)');
  });

  it('rejects invalid JSON, malformed paths, and missing parameters', async () => {
    const invalidJson = await tool.execute(
      { json: '{"a":}', path: 'a' },
      makeContext()
    );
    expect(invalidJson.ok).toBe(false);
    expect(invalidJson.content).toContain('Invalid JSON:');
    expect(invalidJson.content).toContain('line 1, column 6 (offset 5)');

    const invalidPath = await tool.execute(
      { json: document, path: 'a..b' },
      makeContext()
    );
    expect(invalidPath.ok).toBe(false);
    expect(invalidPath.content).toContain('Invalid JSON path');

    expect(
      (await tool.execute({ path: 'a' }, makeContext())).content
    ).toContain('json parameter is required');
    expect(
      (await tool.execute({ json: document }, makeContext())).content
    ).toContain('path parameter is required');
    expect(
      (await tool.execute({ json: document, path: '' }, makeContext())).content
    ).toContain('path parameter is required');
  });
});

describe('JsonBuildTool', () => {
  const tool = new JsonBuildTool();

  it('exposes the agent tool contract with raw base parameter', () => {
    const contract: IAgentTool = tool;
    expect(contract.name).toBe('json_build');
    expect(contract.rawParameters).toEqual(['base']);
    expect(contract.parameters.required).toEqual([]);
    expect(contract.parameters.additionalProperties).toBe(false);
  });

  it('builds compact JSON from entries and stores it in the media store', async () => {
    const result = await tool.execute(
      {
        entries: {
          name: 'Ada',
          count: 2,
          active: true,
          tags: ['x', 'y'],
          nested: { ok: null },
        },
      },
      makeContext()
    );
    expect(result.ok).toBe(true);
    expect(result.content).toContain('reference: {{ mediaStore.');
    expect(result.content).toContain('filename: json-build.json');
    expect(result.content).toContain('contentType: application/json');
    expect(storedText(result)).toBe(
      '{"name":"Ada","count":2,"active":true,"tags":["x","y"],"nested":{"ok":null}}'
    );
    expect(result.media?.[0]?.sourceTool).toBe('json_build');
    expect(result.media?.[0]?.requestedBy).toEqual({
      userId: 'user-1',
      username: 'tester',
    });
  });

  it('merges entries over base JSON preserving untouched number lexemes', async () => {
    const result = await tool.execute(
      {
        base: ' { "keep": 123456789012345678901234567890, "replace": 1, "nested": { "x": 1 } } ',
        entries: { replace: 2, nested: { y: 2 }, added: 'yes' },
      },
      makeContext()
    );
    expect(result.ok).toBe(true);
    expect(storedText(result)).toBe(
      '{"keep":123456789012345678901234567890,"replace":2,"nested":{"y":2},"added":"yes"}'
    );
  });

  it('normalizes base-only input and accepts an optional stored filename', async () => {
    const result = await tool.execute({ base: ' [ 1, 2 ] ' }, makeContext());
    expect(result.ok).toBe(false);
    expect(result.content).toContain('Base JSON must be an object');

    const objectResult = await tool.execute(
      { base: ' { "big": 12345678901234567890 } ', filename: 'custom.json' },
      makeContext()
    );
    expect(objectResult.ok).toBe(true);
    expect(objectResult.content).toContain('filename: custom.json');
    expect(storedText(objectResult)).toBe('{"big":12345678901234567890}');

    const badFilename = await tool.execute(
      { entries: {}, filename: '   ' },
      makeContext()
    );
    expect(badFilename.ok).toBe(false);
    expect(badFilename.content).toContain(
      'filename parameter must be a non-empty string'
    );
  });

  it('rejects missing inputs, bad parameter shapes, and invalid base syntax', async () => {
    expect((await tool.execute({}, makeContext())).content).toContain(
      'Provide an entries object and/or base'
    );
    expect(
      (await tool.execute({ entries: [1, 2] }, makeContext())).content
    ).toContain('entries parameter must be a JSON object');
    expect(
      (await tool.execute({ entries: null }, makeContext())).content
    ).toContain('entries parameter must be a JSON object');
    expect(
      (await tool.execute({ entries: new Date() }, makeContext())).content
    ).toContain('entries parameter must be a plain JSON object');
    expect((await tool.execute({ base: 1 }, makeContext())).content).toContain(
      'base parameter must be a JSON string'
    );

    const badBase = await tool.execute({ base: '{"a":}' }, makeContext());
    expect(badBase.ok).toBe(false);
    expect(badBase.content).toContain('Could not build JSON:');
    expect(badBase.content).toContain('line 1, column 6 (offset 5)');
  });

  it('rejects non-JSON values and prototype-polluting keys model-facing', async () => {
    const badValue = await tool.execute(
      { entries: { value: undefined } },
      makeContext()
    );
    expect(badValue.ok).toBe(false);
    expect(badValue.content).toContain('not a JSON value');

    const nonFinite = await tool.execute(
      { entries: { value: Number.NaN } },
      makeContext()
    );
    expect(nonFinite.ok).toBe(false);
    expect(nonFinite.content).toContain('not a finite JSON number');

    const pollutingEntries = JSON.parse(
      '{"ok":1,"__proto__":{"polluted":true}}'
    ) as Record<string, unknown>;
    const polluting = await tool.execute(
      { entries: pollutingEntries },
      makeContext()
    );
    expect(polluting.ok).toBe(false);
    expect(polluting.content).toContain('prototype-polluting');

    const pollutingBase = await tool.execute(
      { base: '{"constructor":1}' },
      makeContext()
    );
    expect(pollutingBase.ok).toBe(false);
    expect(pollutingBase.content).toContain('prototype-polluting');
  });

  it('rejects outputs over 1 MiB and nesting deeper than 64 levels', async () => {
    const tooLarge = await tool.execute(
      { entries: { text: 'a'.repeat(1_048_576) } },
      makeContext()
    );
    expect(tooLarge.ok).toBe(false);
    expect(tooLarge.content).toContain('output is too large');

    let deep: unknown = 1;
    for (let index = 0; index < 64; index++) {
      deep = [deep];
    }
    const tooDeep = await tool.execute({ entries: { deep } }, makeContext());
    expect(tooDeep.ok).toBe(false);
    expect(tooDeep.content).toContain('nesting depth exceeds the maximum');
  });
});
