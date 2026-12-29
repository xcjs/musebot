import { describe, expect, it } from '@jest/globals';

import { LlmStreamToolCall } from '../../clients/llm/models/LlmStreamToolCall.js';
import { IAgentTool, IToolParameters } from '../tools/IAgentTool.js';
import {
  buildToolReplayMessages,
  buildToolWireDefinitions,
  createStreamedToolCallAssembler,
  parseToolArguments,
  safeParseArguments,
} from './ToolWireAdapter.js';

function makeTool(name: string): IAgentTool {
  return {
    name,
    description: `${name} description`,
    parameters: { type: 'object', properties: {}, required: [] },
    execute: async (): Promise<{ ok: boolean; content: string }> => {
      await Promise.resolve();
      return { ok: true, content: '' };
    },
  };
}

describe('ToolWireAdapter', () => {
  it('builds OpenAI function-shaped wire definitions', () => {
    const definitions = buildToolWireDefinitions([
      makeTool('web_fetch'),
      makeTool('chat_reply'),
    ]);

    expect(definitions).toHaveLength(2);
    expect(definitions[0]).toEqual({
      type: 'function',
      function: {
        name: 'web_fetch',
        description: 'web_fetch description',
        parameters: {
          type: 'object',
          properties: {
            parse_references: {
              type: 'boolean',
              description:
                'Set false to use the arguments verbatim: Mustache-style {{ mediaStore... }} / {{ scratchpad... }} tags are not resolved.',
            },
          },
          required: [],
        },
      },
    });
  });

  it('preserves a tool-declared parse_references property', () => {
    const tool: IAgentTool = {
      ...makeTool('mustache_apply'),
      parameters: {
        type: 'object',
        properties: {
          parse_references: { type: 'boolean', description: 'custom' },
        },
        required: [],
      },
    };

    const definitions = buildToolWireDefinitions([tool]);

    expect(
      (definitions[0]?.function.parameters as IToolParameters).properties[
        'parse_references'
      ]
    ).toEqual({
      type: 'boolean',
      description: 'custom',
    });
  });

  it('replays dispatched calls as an in-band user message', () => {
    const messages = buildToolReplayMessages([
      {
        name: 'web_fetch',
        arguments: { url: 'https://example.com' },
        id: 'call_0',
      },
    ]);

    expect(messages).toHaveLength(1);
    const parsed = JSON.parse(messages[0].content) as {
      type: string;
      calls: Array<{ tool: string }>;
    };
    expect(parsed.type).toBe('tool_calls_dispatched');
    expect(parsed.calls[0].tool).toBe('web_fetch');
  });

  it('collapses malformed tool arguments to an empty object', () => {
    expect(safeParseArguments(undefined)).toEqual({});
    expect(safeParseArguments('')).toEqual({});
    expect(safeParseArguments('not json')).toEqual({});
    expect(safeParseArguments('{"a": 1}')).toEqual({ a: 1 });
  });

  it('reports malformed and non-object tool arguments explicitly', () => {
    expect(parseToolArguments(undefined)).toEqual({ value: {}, error: null });
    expect(parseToolArguments('  ')).toEqual({ value: {}, error: null });
    expect(parseToolArguments('{"a": 1}')).toEqual({
      value: { a: 1 },
      error: null,
    });

    const malformed = parseToolArguments('not json');
    expect(malformed.value).toEqual({});
    expect(malformed.error).toContain('Invalid JSON');

    const array = parseToolArguments('[1, 2]');
    expect(array.value).toEqual({});
    expect(array.error).toContain('Expected a JSON object, received an array');

    const primitive = parseToolArguments('"text"');
    expect(primitive.error).toContain(
      'Expected a JSON object, received string'
    );

    const nullValue = parseToolArguments('null');
    expect(nullValue.error).toContain('Expected a JSON object, received null');
  });

  describe('createStreamedToolCallAssembler', () => {
    it('folds fragments split across chunks by index', () => {
      const assembler = createStreamedToolCallAssembler();

      const first: LlmStreamToolCall = {
        index: 0,
        id: 'call_1',
        name: 'web_fetch',
        argumentsDelta: '{"u',
      };
      const second: LlmStreamToolCall = {
        index: 0,
        argumentsDelta: 'rl": "https://example.com"}',
      };

      assembler.accept([first]);
      assembler.accept([second]);

      const calls = assembler.materialize();
      expect(calls).toHaveLength(1);
      expect(calls[0]).toEqual({
        id: 'call_1',
        name: 'web_fetch',
        arguments: { url: 'https://example.com' },
      });
    });

    it('assembles multiple calls in index order and applies the id fallback', () => {
      const assembler = createStreamedToolCallAssembler();

      assembler.accept([
        { index: 1, name: 'comfyui_img2img', argumentsDelta: '{"wf":"x"}' },
      ]);
      assembler.accept([
        { index: 0, id: 'call_A', name: 'web_fetch', argumentsDelta: '{}' },
      ]);

      const calls = assembler.materialize();

      expect(calls.map((call) => call.name)).toEqual([
        'web_fetch',
        'comfyui_img2img',
      ]);
      expect(calls[0].id).toBe('call_A');
      expect(calls[1].id).toBe('call_1');
      expect(calls[1].arguments).toEqual({ wf: 'x' });
    });

    it('keeps the first fragment id and name when later fragments repeat them', () => {
      const assembler = createStreamedToolCallAssembler();

      assembler.accept([{ index: 0, id: 'call_first', name: 'web_fetch' }]);
      assembler.accept([{ index: 0, id: 'call_second', name: 'other_tool' }]);

      const calls = assembler.materialize();

      expect(calls[0].id).toBe('call_first');
      expect(calls[0].name).toBe('web_fetch');
    });

    it('ignores empty accepts and drops calls with no name', () => {
      const assembler = createStreamedToolCallAssembler();

      assembler.accept(undefined);
      assembler.accept([{ index: 0, argumentsDelta: '{"x":1}' }]);

      expect(assembler.materialize()).toEqual([]);
    });

    it('parses the folded arguments with the same malformed-input behavior', () => {
      const assembler = createStreamedToolCallAssembler();

      assembler.accept([
        { index: 0, name: 'web_fetch', argumentsDelta: '{bad' },
      ]);

      const calls = assembler.materialize();

      expect(calls).toHaveLength(1);
      expect(calls[0].arguments).toEqual({});
      expect(calls[0].argumentError).toContain('Invalid JSON');
    });
  });
});
