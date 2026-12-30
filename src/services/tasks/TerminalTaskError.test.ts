import { describe, expect, it } from '@jest/globals';

import {
  isUnknownMessageError,
  TerminalTaskError,
} from './TerminalTaskError.js';

describe('TerminalTaskError', () => {
  it('is an Error with a TerminalTaskError name', (): void => {
    const error = new TerminalTaskError('no more retries');

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('TerminalTaskError');
    expect(error.message).toBe('no more retries');
  });

  it('preserves a cause', (): void => {
    const cause = new Error('Unknown Message');
    const error = new TerminalTaskError('deleted', { cause });

    expect(error.cause).toBe(cause);
  });
});

describe('isUnknownMessageError()', () => {
  it('detects Discord Unknown Message errors by their API code', (): void => {
    const error = Object.assign(new Error('Unknown Message'), { code: 10008 });

    expect(isUnknownMessageError(error)).toBe(true);
  });

  it('rejects errors without the Unknown Message code', (): void => {
    expect(isUnknownMessageError(new Error('other'))).toBe(false);

    const wrongCode = Object.assign(new Error('Missing Permissions'), {
      code: 50013,
    });

    expect(isUnknownMessageError(wrongCode)).toBe(false);
  });

  it('rejects non-error values', (): void => {
    expect(isUnknownMessageError('Unknown Message')).toBe(false);
    expect(isUnknownMessageError(undefined)).toBe(false);
    expect(isUnknownMessageError(null)).toBe(false);
  });
});
