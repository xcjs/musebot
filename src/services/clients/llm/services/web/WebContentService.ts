import {
  guardedFetch,
  PrivateAddressError,
} from '../../../../../utilities/network-utilities.js';
import { ILogger } from '../../../../ILogger.js';
import {
  detectWebContentFormat,
  extractWebContent,
  isDeclaredBinaryContentType,
  mimeTypeOf,
  WebContentFormat,
} from './web-content-extractor.js';

const URL_REGEX = /https?:\/\/[^\s<>"']+/gi;
const DEFAULT_ACCEPT =
  'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.9,text/plain;q=0.8,*/*;q=0.7';
const MAX_WEB_CONTENT_BYTES = 2_000_000;

export interface WebContentResult {
  readonly url: string;
  readonly title: string;
  readonly content: string;
  readonly contentType?: string;
  readonly format?: WebContentFormat;
}

// Optional per-call fetch options. `accept` overrides the hardcoded header
// when a caller is doing content negotiation (agent-supplied, Decision 79);
// the User-Agent stays code-owned regardless.
export interface WebContentFetchOptions {
  readonly accept?: string;
}

export interface WebContentFetchFailure {
  readonly ok: false;
  readonly reason: string;
}

export interface WebContentFetchSuccess {
  readonly ok: true;
  readonly result: WebContentResult;
}

export type WebContentFetchOutcome =
  WebContentFetchSuccess | WebContentFetchFailure;

export class WebContentService {
  readonly #logger: ILogger;

  constructor(logger: ILogger) {
    this.#logger = logger;
  }

  extractUrls(text: string): string[] {
    const matches = text.match(URL_REGEX);
    return matches ?? [];
  }

  async fetchResource(
    url: string,
    options?: WebContentFetchOptions
  ): Promise<WebContentFetchOutcome> {
    try {
      const response = await guardedFetch(url, {
        headers: {
          Accept: options?.accept ?? DEFAULT_ACCEPT,
          'User-Agent': 'Musebot/1.0 (+https://github.com/xcjs/musebot)',
        },
        timeoutMilliseconds: 15000,
      });

      if (!response.ok) {
        this.#logger.warn(
          `fetchResource: ${url} returned HTTP ${response.status}.`
        );
        return { ok: false, reason: `HTTP ${response.status}` };
      }

      const contentType = response.headers.get('content-type') ?? '';
      if (isDeclaredBinaryContentType(contentType)) {
        const mime = mimeTypeOf(contentType);
        this.#logger.debug(
          `fetchResource: ${url} is a binary resource (content-type: ${mime}).`
        );
        return {
          ok: false,
          reason: `Unsupported content type: ${mime} (use binary=true to download it)`,
        };
      }

      const body = await this.#readBodyLimited(response, MAX_WEB_CONTENT_BYTES);
      if (body === null) {
        this.#logger.warn(
          `fetchResource: ${url} exceeded the ${MAX_WEB_CONTENT_BYTES}-byte text limit.`
        );
        return {
          ok: false,
          reason: `Response exceeds the ${MAX_WEB_CONTENT_BYTES}-byte readable text limit`,
        };
      }

      const format = detectWebContentFormat(contentType, body);
      if (format === null) {
        const mime = mimeTypeOf(contentType);
        this.#logger.debug(
          `fetchResource: ${url} has an unsupported content type (${mime || 'unknown'}).`
        );
        return {
          ok: false,
          reason:
            mime.length > 0
              ? `Unsupported content type: ${mime} (use binary=true to download it)`
              : 'Unrecognized content type (use binary=true to download binary files)',
        };
      }

      const extracted = extractWebContent(format, body, url);
      if (extracted === null) {
        this.#logger.debug(
          `fetchResource: ${url} yielded no readable ${format} text.`
        );
        return { ok: false, reason: `No readable ${format} text found` };
      }

      this.#logger.info(
        `fetchResource: extracted ${extracted.content.length} chars of ${format} from ${url}.`
      );

      return {
        ok: true,
        result: {
          url,
          title: extracted.title.length > 0 ? extracted.title : url,
          content: extracted.content,
          ...(mimeTypeOf(contentType).length > 0
            ? { contentType: mimeTypeOf(contentType) }
            : {}),
          format,
        },
      };
    } catch (error) {
      const reason = this.#failureReason(error);
      this.#logger.error(`fetchResource: failed to fetch ${url}:`, error);
      return { ok: false, reason };
    }
  }

  async fetchContent(
    url: string,
    options?: WebContentFetchOptions
  ): Promise<WebContentResult | null> {
    const outcome = await this.fetchResource(url, options);
    return outcome.ok ? outcome.result : null;
  }

  async fetchAll(urls: string[]): Promise<WebContentResult[]> {
    const results: WebContentResult[] = [];

    for (const url of urls) {
      const result = await this.fetchContent(url);
      if (result !== null) {
        results.push(result);
      }
    }

    return results;
  }

  #failureReason(error: unknown): string {
    if (error instanceof PrivateAddressError) {
      return error.message;
    }
    const candidate = error as { name?: unknown; message?: unknown };
    if (candidate.name === 'TimeoutError' || candidate.name === 'AbortError') {
      return 'Request timed out';
    }
    const message =
      typeof candidate.message === 'string' && candidate.message.length > 0
        ? candidate.message
        : 'unknown error';
    return `Fetch failed: ${message}`;
  }

  async #readBodyLimited(
    response: Response,
    limitBytes: number
  ): Promise<string | null> {
    const contentLength = response.headers.get('content-length');
    if (contentLength !== null) {
      const parsedLength = Number(contentLength);
      if (Number.isFinite(parsedLength) && parsedLength > limitBytes) {
        return null;
      }
    }

    if (response.body === null) {
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length > limitBytes) {
        return null;
      }
      return buffer.toString('utf8');
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value !== undefined) {
        total += value.byteLength;
        if (total > limitBytes) {
          await reader.cancel();
          return null;
        }
        chunks.push(value);
      }
    }

    const combined = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder().decode(combined);
  }
}
