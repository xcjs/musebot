// Tests for web_fetch's binary mode (Decision 48 media-registry binding)
// and the text mode's unchanged behavior.

import { afterEach, describe, expect, it, jest } from '@jest/globals';

import { IMediaRecord, IToolContext } from './IAgentTool.js';
import { WebFetchTool } from './WebFetchTool.js';

function makeContext(): IToolContext & { registry: Map<string, IMediaRecord> } {
  const registry = new Map<string, IMediaRecord>();
  return {
    services: null as never,
    channelId: 'channel-1',
    guildId: null,
    userId: 'user-1',
    username: 'tester',
    originMessageId: null,
    mediaRegistry: registry,
    registry
  };
}

function makeFetch(response: Response): void {
  jest.spyOn(global, 'fetch').mockResolvedValue(response);
}

const REAL_FETCH = global.fetch;

afterEach(() => {
  global.fetch = REAL_FETCH;
  jest.restoreAllMocks();
});

describe('web_fetch binary mode', () => {
  it('downloads binary content into the media registry and returns a descriptor', async () => {
    const { registry, ...context } = makeContext();
    const body = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    makeFetch(new Response(body, { status: 200, headers: { 'content-type': 'image/png' } }));

    const result = await new WebFetchTool({ fetchContent: () => null } as never)
      .execute({ url: 'https://example.com/pictures/cat.png', binary: true }, context);

    expect(result.ok).toBe(true);
    expect(result.content).toContain('media id: web-');
    expect(result.content).toContain('filename: cat.png');
    expect(result.content).toContain('contentType: image/png');
    expect(result.content).toContain('size: 4 bytes');

    const record = Array.from(registry.values())[0];
    expect(record).toBeDefined();
    expect(record.filename).toBe('cat.png');
    expect(record.contentType).toBe('image/png');
    expect(record.bytes).toEqual(body);
    expect(record.description).toContain('https://example.com/pictures/cat.png');
    expect(result.media).toHaveLength(1);
  });

  it('refuses HTML responses (use text mode instead)', async () => {
    const { registry, ...context } = makeContext();
    makeFetch(new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }));

    const result = await new WebFetchTool({ fetchContent: () => null } as never)
      .execute({ url: 'https://example.com/page', binary: true }, context);

    expect(result.ok).toBe(false);
    expect(result.content).toContain('text/html');
    expect(registry.size).toBe(0);
  });

  it('refuses JSON responses (SPA catch-alls also answer with JSON)', async () => {
    const { registry, ...context } = makeContext();
    makeFetch(new Response('{"error":"not found"}', { status: 200, headers: { 'content-type': 'application/json' } }));

    const result = await new WebFetchTool({ fetchContent: () => null } as never)
      .execute({ url: 'https://example.com/api', binary: true }, context);

    expect(result.ok).toBe(false);
    expect(registry.size).toBe(0);
  });

  it('refuses downloads over the per-file cap', async () => {
    const { registry, ...context } = makeContext();
    makeFetch(new Response(Buffer.alloc(4), {
      status: 200,
      headers: { 'content-type': 'video/mp4', 'content-length': String(25 * 1024 * 1024) }
    }));

    const result = await new WebFetchTool({ fetchContent: () => null } as never)
      .execute({ url: 'https://example.com/movie.mp4', binary: true }, context);

    expect(result.ok).toBe(false);
    expect(result.content).toContain('over the');
    expect(registry.size).toBe(0);
  });

  it('reports failed and non-2xx downloads without registering media', async () => {
    const { registry, ...context } = makeContext();
    makeFetch(new Response('nope', { status: 404 }));

    const missing = await new WebFetchTool({ fetchContent: () => null } as never)
      .execute({ url: 'https://example.com/cat.png', binary: true }, context);
    expect(missing.ok).toBe(false);
    expect(missing.content).toContain('404');
    expect(registry.size).toBe(0);
  });
});

describe('web_fetch text mode (unchanged)', () => {
  it('still extracts readable text without touching the registry', async () => {
    const { registry, ...context } = makeContext();
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await new WebFetchTool({
      fetchContent: () => ({ url: 'https://example.com/page', content: 'Readable body.' })
    } as never).execute({ url: 'https://example.com/page' }, context);

    expect(result.ok).toBe(true);
    expect(result.content).toBe('Readable body.');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(registry.size).toBe(0);
  });
});
