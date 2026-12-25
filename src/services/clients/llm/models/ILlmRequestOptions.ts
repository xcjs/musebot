// Trailing options bag for one-shot LLM requests (spec D1): a per-request
// model override rides the request body; omitting it keeps the client's
// pool-selected model exactly as before.
export interface ILlmRequestOptions {
  model?: string;
  // Cooperative cancellation: aborts the in-flight HTTP request (Decision 112).
  signal?: AbortSignal;
}
