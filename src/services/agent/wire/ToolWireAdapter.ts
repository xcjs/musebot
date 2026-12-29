// Tool wire adapter (Decisions 22, 26, 64 wire notes; Constraints: Ollama /v1
// has no tool_choice — the system prompt drives dispatch, native `tools` and
// streamed/non-streamed `tool_calls` drive the calls).
//
// Because Musebot's OpenAI-compatible replay convention keeps a flat
// message list (no host-native tool-role history), the adapter shapes:
//  - buildToolWireDefinitions: the OpenAI `tools` array (function shape).
//  - buildToolReplayMessages: an in-band assistant/user pair carrying the
//    calls and their results (type-tagged JSON).
//  - createStreamedToolCallAssembler: folds streamed tool_calls fragments
//    (Decision 83) into the same IToolCallRecord shape the non-streamed
//    turn mapping produces.

import { LlmRole } from '../../clients/llm/enums/LlmRole.js';
import { ILlmToolDefinition } from '../../clients/llm/models/ILlmToolDefinition.js';
import { LlmMessage } from '../../clients/llm/models/LlmMessage.js';
import { LlmStreamToolCall } from '../../clients/llm/models/LlmStreamToolCall.js';
import { IAgentTool, IToolParameterProperty } from '../tools/IAgentTool.js';

export interface IToolCallRecord {
  name: string;
  arguments: Record<string, unknown>;
  id: string;
  // Present when the raw arguments string could not be parsed as a JSON
  // object. The dispatcher reports this to the model instead of running the
  // tool with an empty argument object.
  argumentError?: string;
}

export interface IParsedToolArguments {
  value: Record<string, unknown>;
  error: string | null;
}

// Reserved per-call escape flag (Decision 108 amendment): injected into every
// advertised tool schema so the model can opt out of the reference pass.
// The engine strips the key before tool.execute sees the arguments.
const PARSE_REFERENCES_PROPERTY: IToolParameterProperty = {
  type: 'boolean',
  description:
    'Set false to use the arguments verbatim: Mustache-style {{ mediaStore... }} / {{ scratchpad... }} tags are not resolved.',
};

export function buildToolWireDefinitions(
  tools: IAgentTool[]
): ILlmToolDefinition[] {
  return tools.map((tool) => {
    const parameters = tool.parameters;
    const properties =
      parameters.properties['parse_references'] === undefined
        ? {
            ...parameters.properties,
            parse_references: PARSE_REFERENCES_PROPERTY,
          }
        : parameters.properties;

    return {
      type: 'function' as const,
      function: {
        name: tool.name,
        description: tool.description,
        parameters: { ...parameters, properties },
      },
    };
  });
}

export function buildToolReplayMessages(
  toolCalls: IToolCallRecord[]
): LlmMessage[] {
  return [
    {
      role: LlmRole.User,
      content: JSON.stringify({
        type: 'tool_calls_dispatched',
        calls: toolCalls.map((call) => ({
          id: call.id,
          tool: call.name,
          arguments: call.arguments,
        })),
      }),
    },
  ];
}

// Parses a tool call's raw arguments string. The caller gets both the parsed
// object fallback and an explicit error so the loop can report malformed
// arguments to the model without executing the tool on an empty object.
export function parseToolArguments(
  value: string | undefined
): IParsedToolArguments {
  if (value === undefined || value.trim().length === 0) {
    return { value: {}, error: null };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'invalid JSON';
    return {
      value: {},
      error: `Invalid JSON (${detail}). Re-issue the call with a valid JSON object matching the tool schema.`,
    };
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const received =
      parsed === null
        ? 'null'
        : Array.isArray(parsed)
          ? 'an array'
          : typeof parsed;
    return {
      value: {},
      error: `Expected a JSON object, received ${received}. Re-issue the call with a valid JSON object matching the tool schema.`,
    };
  }

  return { value: parsed as Record<string, unknown>, error: null };
}

// Backwards-compatible object-only view of parseToolArguments. Prefer
// parseToolArguments when the caller needs to surface malformed input.
export function safeParseArguments(
  value: string | undefined
): Record<string, unknown> {
  return parseToolArguments(value).value;
}

// Folds streamed tool_call fragments (delta.tool_calls) into complete calls.
// Fragments arrive keyed by `index` — the id and function name appear once in
// the first fragment of a call, and the JSON arguments string arrives
// incrementally across subsequent fragments. materialize() returns calls in
// index order, parsed, with the same `call_<i>` id fallback the
// non-streamed turn mapping uses and empty-name calls dropped.
export function createStreamedToolCallAssembler(): {
  accept: (toolCalls: LlmStreamToolCall[] | undefined) => void;
  materialize: () => IToolCallRecord[];
} {
  const callsByIndex = new Map<
    number,
    { id: string | undefined; name: string | undefined; arguments: string }
  >();

  return {
    accept: (toolCalls: LlmStreamToolCall[] | undefined): void => {
      if (toolCalls === undefined) {
        return;
      }

      for (const fragment of toolCalls) {
        const entry = callsByIndex.get(fragment.index) ?? {
          id: undefined,
          name: undefined,
          arguments: '',
        };

        if (entry.id === undefined && fragment.id !== undefined) {
          entry.id = fragment.id;
        }

        if (entry.name === undefined && fragment.name !== undefined) {
          entry.name = fragment.name;
        }

        if (fragment.argumentsDelta !== undefined) {
          entry.arguments += fragment.argumentsDelta;
        }

        callsByIndex.set(fragment.index, entry);
      }
    },
    materialize: (): IToolCallRecord[] => {
      return [...callsByIndex.entries()]
        .sort((left, right) => left[0] - right[0])
        .map(([index, entry]) => {
          const parsed = parseToolArguments(entry.arguments);
          return {
            id: entry.id ?? `call_${index}`,
            name: entry.name ?? '',
            arguments: parsed.value,
            ...(parsed.error !== null ? { argumentError: parsed.error } : {}),
          };
        })
        .filter((call) => call.name.length > 0);
    },
  };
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
