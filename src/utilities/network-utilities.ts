import { lookup } from 'node:dns/promises';

export const MAX_GUARDED_REDIRECTS = 5;
export const DEFAULT_GUARDED_FETCH_TIMEOUT_MILLISECONDS = 30000;

export class PrivateAddressError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PrivateAddressError';
  }
}

export function isPrivateIpLiteral(address: string): boolean {
  const lower = address.toLowerCase().trim();
  if (lower.startsWith('::ffff:')) {
    return isPrivateIpLiteral(lower.slice(7));
  }
  if (lower.includes(':')) {
    return (
      lower === '::1' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe80')
    );
  }
  const octets = lower.split('.').map(Number);
  if (
    octets.length !== 4 ||
    octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)
  ) {
    return false;
  }
  return (
    octets[0] === 0 ||
    octets[0] === 10 ||
    octets[0] === 127 ||
    (octets[0] === 172 && (octets[1] ?? 0) >= 16 && (octets[1] ?? 0) <= 31) ||
    (octets[0] === 192 && octets[1] === 168) ||
    (octets[0] === 100 && (octets[1] ?? 0) >= 64 && (octets[1] ?? 0) <= 127) ||
    (octets[0] === 169 && octets[1] === 254)
  );
}

export async function isPrivateHost(hostname: string): Promise<boolean> {
  const lower = hostname.toLowerCase().replace(/\.$/, '');

  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.startsWith('127.') ||
    lower === '::1' ||
    lower === '0.0.0.0'
  ) {
    return true;
  }
  if (lower.includes(':')) {
    return isPrivateIpLiteral(lower);
  }

  try {
    const resolved = await lookup(lower);
    return isPrivateIpLiteral(resolved.address);
  } catch {
    return true;
  }
}

export interface IGuardedFetchOptions extends RequestInit {
  timeoutMilliseconds?: number;
  maxRedirects?: number;
}

// Fetches a public URL while validating every redirect hop against the same
// private-address guard as the initial URL (manual redirects, http(s) only).
export async function guardedFetch(
  input: string | URL,
  options: IGuardedFetchOptions = {}
): Promise<Response> {
  const {
    timeoutMilliseconds = DEFAULT_GUARDED_FETCH_TIMEOUT_MILLISECONDS,
    maxRedirects = MAX_GUARDED_REDIRECTS,
    ...init
  } = options;
  const signal = init.signal ?? AbortSignal.timeout(timeoutMilliseconds);
  let current = new URL(input.toString());
  let redirects = 0;

  while (true) {
    if (current.protocol !== 'http:' && current.protocol !== 'https:') {
      throw new Error('Only http and https URLs are allowed.');
    }
    if (await isPrivateHost(current.hostname)) {
      throw new PrivateAddressError(
        'The URL resolves to a local or private address; only public sites are fetchable.'
      );
    }

    const response = await fetch(current.toString(), {
      ...init,
      redirect: 'manual',
      signal,
    });

    const location = response.headers.get('location');
    if (
      ![301, 302, 303, 307, 308].includes(response.status) ||
      location === null
    ) {
      return response;
    }

    if (redirects >= maxRedirects) {
      throw new Error(
        `The URL redirected too many times (max ${maxRedirects}).`
      );
    }
    const next = new URL(location, current);
    if (next.protocol !== 'http:' && next.protocol !== 'https:') {
      throw new Error('Redirect target must use http or https.');
    }
    current = next;
    redirects++;
  }
}
