import { afterEach, describe, expect, it, jest } from '@jest/globals';

import { guardedFetch, PrivateAddressError } from './network-utilities.js';

describe('guardedFetch redirect SSRF guard', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('rejects a redirect hop to a private address without following it', async (): Promise<void> => {
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: 'http://127.0.0.1/secret' },
      })
    );

    await expect(guardedFetch('http://8.8.8.8/start')).rejects.toBeInstanceOf(
      PrivateAddressError
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects non-http(s) redirect targets', async (): Promise<void> => {
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: 'file:///etc/passwd' },
      })
    );

    await expect(guardedFetch('http://8.8.8.8/start')).rejects.toThrow(
      'Redirect target must use http or https.'
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
