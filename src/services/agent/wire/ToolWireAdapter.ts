// Tool wire adapter (Decisions 22, 26, 64 wire notes; Constraints: Ollama /v1
// has no tool_choice — the system prompt drives dispatch, native `tools` and
// streamed/non-streamed `tool_calls` drive the calls).
//
// Because Musebot's OpenAI-compatible replay convention keeps a flat
// message list (no host-native tool-role history), the adapter shapes:
//  - buildToolWireDefinitions: the OpenAI `tools` array (function shape).
//  - buildToolReplayMessages: an in-band assistant/user pair carrying the
//    calls and their results (type-tagged JSON).

import { IAgentTool, IToolParameterProperty } from '../tools/IAgentTool.js';

export interface IToolCallRecord {
  name: string;
  arguments: Record<string, unknown>;
  id: string;
}

export function buildToolWireDefinitions(tools: IAgentTool[]): Array<{
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: unknown;
  };
}> {
  return tools.map(tool => ({
    type: 'function' as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters
    }
  }));
}

export function buildToolReplayMessages(toolCalls: IToolCallRecord[]): Array<{ role: string; content: string }> {
  return [
    {
      role: 'user',
      content: JSON.stringify({
        type: 'tool_calls_dispatched',
        calls: toolCalls.map(call => ({ id: call.id, tool: call.name, arguments: call.arguments }))
      })
    }
  ];
}

// Property descriptions flatten into the schema verbatim — hosts pass the
// JSON Schema through to the model (llama.cpp / Ollama tool templates).
export function describeParameter(property: IToolParameterProperty): string {
  const parts: string[] = [`type: ${property.type}`];

  if (property.description !== undefined) {
    parts.push(property.description);
  }

  if (property.enum !== undefined) {
    parts.push(`one of: ${property.enum.join(', ')}`);
  }

  return parts.join(' — ');
}
