import { describe, expect, it } from '@jest/globals';

import { IAgentTool } from '../tools/IAgentTool.js';
import { buildToolReplayMessages, buildToolWireDefinitions } from './ToolWireAdapter.js';

function makeTool(name: string): IAgentTool {
  return {
    name,
    description: `${name} description`,
    parameters: { type: 'object', properties: {}, required: [] },
    execute: async (): Promise<{ ok: boolean; content: string }> => { await Promise.resolve(); return { ok: true, content: '' }; }
  };
}

describe('ToolWireAdapter', () => {
  it('builds OpenAI function-shaped wire definitions', () => {
    const definitions = buildToolWireDefinitions([makeTool('web_fetch'), makeTool('chat_reply')]);

    expect(definitions).toHaveLength(2);
    expect(definitions[0]).toEqual({
      type: 'function',
      function: { name: 'web_fetch', description: 'web_fetch description', parameters: { type: 'object', properties: {}, required: [] } }
    });
  });

  it('replays dispatched calls as an in-band user message', () => {
    const messages = buildToolReplayMessages([
      { name: 'web_fetch', arguments: { url: 'https://example.com' }, id: 'call_0' }
    ]);

    expect(messages).toHaveLength(1);
    const parsed = JSON.parse(messages[0].content) as { type: string; calls: Array<{ tool: string }> };
    expect(parsed.type).toBe('tool_calls_dispatched');
    expect(parsed.calls[0].tool).toBe('web_fetch');
  });
});
