// One streamed tool_call fragment (delta.tool_calls, the OpenAI convention):
// fragments arrive keyed by `index` across chunks — the id and function name
// appear (complete) in the first fragment of a call, and the JSON argument
// string arrives incrementally through repeated fragment deltas. The agent
// loop owns assembly (createStreamedToolCallAssembler).
export interface LlmStreamToolCall {
  index: number;
  id?: string;
  name?: string;
  argumentsDelta?: string;
}
