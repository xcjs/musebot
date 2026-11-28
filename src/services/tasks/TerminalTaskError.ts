/**
 * An error that indicates a task cannot succeed no matter how many times it
 * is retried. The task queue marks the owning task dead instead of
 * scheduling another attempt.
 */
export class TerminalTaskError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);

    this.name = 'TerminalTaskError';
  }
}

/**
 * Discord 'Unknown Message' API error (code 10008): the target message no
 * longer exists, so no Discord write against it can succeed.
 */
export function isUnknownMessageError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  return (error as { code?: unknown }).code === 10008;
}
