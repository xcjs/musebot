// A non-2xx LLM host response: carries the status so callers can classify it
// (e.g. the agent turn's retry policy: 5xx/429 retryable, other 4xx terminal)
// without re-parsing the message text.
export class LlmHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'LlmHttpError';
    this.status = status;
  }
}
