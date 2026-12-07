// The OpenAI-compatible `tools` array entry (function-call shape). Hosts
// receive it verbatim; Musebot never sends tool_choice.
export interface ILlmToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: unknown;
  };
}
