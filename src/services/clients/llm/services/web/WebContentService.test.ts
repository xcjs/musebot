import { afterEach, describe, expect, it, jest } from '@jest/globals';

import { ILogger } from '../../../../ILogger.js';
import { WebContentFormat } from './web-content-extractor.js';
import { WebContentService } from './WebContentService.js';

const REAL_FETCH = global.fetch;

function createMockLogger(): ILogger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    success: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    fatal: jest.fn(),
  };
}

function mockResponse(
  body: string,
  contentType?: string,
  status: number = 200
): void {
  const payload = contentType === undefined ? Buffer.from(body) : body;
  const headers =
    contentType === undefined ? undefined : { 'content-type': contentType };
  jest
    .spyOn(global, 'fetch')
    .mockResolvedValueOnce(new Response(payload, { status, headers }));
}

afterEach((): void => {
  global.fetch = REAL_FETCH;
  jest.restoreAllMocks();
});

describe('WebContentService.fetchResource', () => {
  const url = 'https://93.184.216.34/resource';

  it('extracts readable text from HTML', async (): Promise<void> => {
    mockResponse(
      '<html><head><title>Guide</title></head><body><article><h1>Guide</h1><p>Readable body.</p></article></body></html>',
      'text/html; charset=utf-8'
    );

    const outcome = await new WebContentService(
      createMockLogger()
    ).fetchResource(url);

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.result.format).toBe(WebContentFormat.Html);
      expect(outcome.result.content).toContain('Readable body.');
    }
  });

  it('pretty-prints JSON and uses its title field', async (): Promise<void> => {
    mockResponse(
      JSON.stringify({ title: 'API result', items: [1, 2] }),
      'application/json'
    );

    const outcome = await new WebContentService(
      createMockLogger()
    ).fetchResource(url);

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.result.format).toBe(WebContentFormat.Json);
      expect(outcome.result.title).toBe('API result');
      expect(outcome.result.content).toContain('"items": [');
    }
  });

  it('extracts RSS feed entries as readable XML text', async (): Promise<void> => {
    mockResponse(
      '<rss version="2.0"><channel><title>News</title>' +
        '<item><title>First item</title><link>https://example.com/one</link><description>Item summary</description></item>' +
        '</channel></rss>',
      'application/rss+xml'
    );

    const outcome = await new WebContentService(
      createMockLogger()
    ).fetchResource(url);

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.result.format).toBe(WebContentFormat.Xml);
      expect(outcome.result.title).toBe('News');
      expect(outcome.result.content).toContain('First item');
      expect(outcome.result.content).toContain('Item summary');
    }
  });

  it('returns plain text with a Markdown heading title', async (): Promise<void> => {
    mockResponse('# Notes\n\nPlain body text.', 'text/markdown');

    const outcome = await new WebContentService(
      createMockLogger()
    ).fetchResource(url);

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.result.format).toBe(WebContentFormat.Text);
      expect(outcome.result.title).toBe('Notes');
      expect(outcome.result.content).toContain('Plain body text.');
    }
  });

  it('sniffs JSON when the server omits a content type', async (): Promise<void> => {
    mockResponse('{"hello":"world"}');

    const outcome = await new WebContentService(
      createMockLogger()
    ).fetchResource(url);

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.result.format).toBe(WebContentFormat.Json);
    }
  });

  it('reports unsupported binary content types with a binary-mode hint', async (): Promise<void> => {
    mockResponse('%PDF-1.7', 'application/pdf');

    const outcome = await new WebContentService(
      createMockLogger()
    ).fetchResource(url);

    expect(outcome).toEqual({
      ok: false,
      reason:
        'Unsupported content type: application/pdf (use binary=true to download it)',
    });
  });

  it('reports HTTP failures and oversized responses', async (): Promise<void> => {
    mockResponse('missing', 'text/html', 404);
    const missing = await new WebContentService(
      createMockLogger()
    ).fetchResource(url);
    expect(missing).toEqual({ ok: false, reason: 'HTTP 404' });

    jest.spyOn(global, 'fetch').mockResolvedValueOnce(
      new Response('small', {
        status: 200,
        headers: { 'content-type': 'text/plain', 'content-length': '3000000' },
      })
    );
    const tooLarge = await new WebContentService(
      createMockLogger()
    ).fetchResource(url);
    expect(tooLarge.ok).toBe(false);
    if ('reason' in tooLarge) {
      expect(tooLarge.reason).toContain('2000000');
    }
  });

  it('reports timeouts distinctly', async (): Promise<void> => {
    jest
      .spyOn(global, 'fetch')
      .mockRejectedValueOnce(
        Object.assign(new Error('aborted'), { name: 'AbortError' })
      );

    const outcome = await new WebContentService(
      createMockLogger()
    ).fetchResource(url);

    expect(outcome).toEqual({ ok: false, reason: 'Request timed out' });
  });

  it('keeps fetchContent as a null-returning wrapper', async (): Promise<void> => {
    mockResponse('plain text', 'text/plain');
    const service = new WebContentService(createMockLogger());

    expect(await service.fetchContent(url)).toMatchObject({
      url,
      content: 'plain text',
    });

    mockResponse('nope', 'application/pdf');
    expect(await service.fetchContent(url)).toBeNull();
  });
});
