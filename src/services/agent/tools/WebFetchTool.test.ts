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
    scratchpad: new Map(),
    comfyUiJobs: [],
    registry,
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
    makeFetch(
      new Response(body, {
        status: 200,
        headers: { 'content-type': 'image/png' },
      })
    );

    const result = await new WebFetchTool({
      fetchContent: () => null,
    } as never).execute(
      { url: 'https://example.com/pictures/cat.png', binary: true },
      context
    );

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
    expect(record.description).toContain(
      'https://example.com/pictures/cat.png'
    );
    expect(record.requestedBy).toEqual({
      userId: 'user-1',
      username: 'tester',
    });
    expect(result.media).toHaveLength(1);
  });

  it('refuses HTML responses (use text mode instead)', async () => {
    const { registry, ...context } = makeContext();
    makeFetch(
      new Response('<html></html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      })
    );

    const result = await new WebFetchTool({
      fetchContent: () => null,
    } as never).execute(
      { url: 'https://example.com/page', binary: true },
      context
    );

    expect(result.ok).toBe(false);
    expect(result.content).toContain('text/html');
    expect(registry.size).toBe(0);
  });

  it('refuses JSON responses (SPA catch-alls also answer with JSON)', async () => {
    const { registry, ...context } = makeContext();
    makeFetch(
      new Response('{"error":"not found"}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );

    const result = await new WebFetchTool({
      fetchContent: () => null,
    } as never).execute(
      { url: 'https://example.com/api', binary: true },
      context
    );

    expect(result.ok).toBe(false);
    expect(registry.size).toBe(0);
  });

  it('refuses downloads over the per-file cap', async () => {
    const { registry, ...context } = makeContext();
    makeFetch(
      new Response(Buffer.alloc(4), {
        status: 200,
        headers: {
          'content-type': 'video/mp4',
          'content-length': String(25 * 1024 * 1024),
        },
      })
    );

    const result = await new WebFetchTool({
      fetchContent: () => null,
    } as never).execute(
      { url: 'https://example.com/movie.mp4', binary: true },
      context
    );

    expect(result.ok).toBe(false);
    expect(result.content).toContain('over the');
    expect(registry.size).toBe(0);
  });

  it('reports failed and non-2xx downloads without registering media', async () => {
    const { registry, ...context } = makeContext();
    makeFetch(new Response('nope', { status: 404 }));

    const missing = await new WebFetchTool({
      fetchContent: () => null,
    } as never).execute(
      { url: 'https://example.com/cat.png', binary: true },
      context
    );
    expect(missing.ok).toBe(false);
    expect(missing.content).toContain('404');
    expect(registry.size).toBe(0);
  });
});

describe('web_fetch auto-indexing', () => {
  it('indexes successful text fetches with source, channel, and user metadata', async () => {
    const base = makeContext();
    const indexPage = jest.fn();
    const indexedContext = {
      ...base,
      services: { webIndexService: { indexPage } } as never,
    };

    await new WebFetchTool({
      fetchContent: () =>
        Promise.resolve({
          url: 'https://example.com/page',
          title: 'Example Page',
          content: 'Readable body.',
        }),
    } as never).execute({ url: 'https://example.com/page' }, indexedContext);

    expect(indexPage).toHaveBeenCalledWith({
      url: 'https://example.com/page',
      title: 'Example Page',
      content: 'Readable body.',
      source: 'web_fetch',
      originChannelId: 'channel-1',
      originUserId: 'user-1',
    });
  });

  it('does not fail the fetch when index writes throw', async () => {
    const base = makeContext();
    const indexedContext = {
      ...base,
      services: {
        webIndexService: {
          indexPage: jest.fn(() => {
            throw new Error('index unavailable');
          }),
        },
      } as never,
    };

    const result = await new WebFetchTool({
      fetchContent: () =>
        Promise.resolve({
          url: 'https://example.com/page',
          title: 'Example Page',
          content: 'Readable body.',
        }),
    } as never).execute({ url: 'https://example.com/page' }, indexedContext);

    expect(result.ok).toBe(true);
    expect(result.content).toBe('Readable body.');
  });
});

describe('web_fetch text mode (unchanged)', () => {
  it('still extracts readable text without touching the registry', async () => {
    const { registry, ...context } = makeContext();
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await new WebFetchTool({
      fetchContent: () => ({
        url: 'https://example.com/page',
        content: 'Readable body.',
      }),
    } as never).execute({ url: 'https://example.com/page' }, context);

    expect(result.ok).toBe(true);
    expect(result.content).toBe('Readable body.');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(registry.size).toBe(0);
  });

  it('stores long page text in the media store and returns an excerpt plus reference', async () => {
    const { registry, ...context } = makeContext();
    const longBody = `START${'x'.repeat(40000)}END`;

    const result = await new WebFetchTool({
      fetchContent: () => ({
        url: 'https://example.com/page',
        content: longBody,
      }),
    } as never).execute({ url: 'https://example.com/page' }, context);

    expect(result.ok).toBe(true);
    expect(result.content).toContain('reference: {{ mediaStore.');
    expect(result.content).toContain('filename: web-fetch-example.com.txt');
    expect(result.content).toContain('full output was 40008 characters');
    expect(result.content).toContain('START' + 'x'.repeat(29995));
    expect(result.content).not.toContain('END');
    expect(registry.size).toBe(1);
    const record = result.media?.[0];
    expect(record?.bytes.toString('utf8')).toBe(longBody);
  });
});

describe('web_fetch Accept header (Decision 79)', () => {
  it('sends the agent-supplied Accept header in binary mode', async () => {
    const { registry, ...context } = makeContext();
    const fetchSpy = jest.spyOn(global, 'fetch');
    fetchSpy.mockResolvedValue(
      new Response(Buffer.from([0x01]), {
        status: 200,
        headers: { 'content-type': 'image/webp' },
      })
    );

    const result = await new WebFetchTool({
      fetchContent: () => null,
    } as never).execute(
      {
        url: 'https://example.com/pictures/cat',
        binary: true,
        accept: 'image/webp, image/*',
      },
      context
    );

    expect(result.ok).toBe(true);
    expect(fetchSpy.mock.calls[0]?.[1]).toMatchObject({
      headers: { Accept: 'image/webp, image/*' },
    });
    expect(registry.size).toBe(1);
  });

  it('omits the Accept header entirely when not supplied in binary mode', async () => {
    const { registry, ...context } = makeContext();
    const fetchSpy = jest.spyOn(global, 'fetch');
    fetchSpy.mockResolvedValue(
      new Response(Buffer.from([0x01]), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      })
    );

    const result = await new WebFetchTool({
      fetchContent: () => null,
    } as never).execute(
      { url: 'https://example.com/cat.png', binary: true },
      context
    );

    expect(result.ok).toBe(true);
    expect(fetchSpy.mock.calls[0]?.[1]).not.toHaveProperty('headers');
    expect(registry.size).toBe(1);
  });

  it('rejects Accept values carrying control characters (header injection)', async () => {
    const { registry, ...context } = makeContext();
    const { fetch: fetchMock } = makeInjectableFetch();

    const result = await new WebFetchTool({
      fetchContent: () => null,
    } as never).execute(
      {
        url: 'https://example.com/cat.png',
        binary: true,
        accept: 'image/png\r\nX-Injected: yes',
      },
      context
    );

    expect(result.ok).toBe(false);
    expect(result.content).toContain('printable single-line');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(registry.size).toBe(0);
  });

  it('rejects overlong Accept values', async () => {
    const { registry, ...context } = makeContext();
    const { fetch: fetchMock } = makeInjectableFetch();

    const result = await new WebFetchTool({
      fetchContent: () => null,
    } as never).execute(
      {
        url: 'https://example.com/cat.png',
        binary: true,
        accept: 'a'.repeat(257),
      },
      context
    );

    expect(result.ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(registry.size).toBe(0);
  });

  it('passes the Accept value through to the text mode service call', async () => {
    const { registry, ...context } = makeContext();
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    const fetchContentMock = jest
      .fn<
        (
          url: string,
          options?: unknown
        ) => Promise<{ url: string; content: string } | null>
      >()
      .mockResolvedValue({
        url: 'https://example.com/page',
        content: 'Readable body.',
      });

    const result = await new WebFetchTool({
      fetchContent: fetchContentMock,
    } as never).execute(
      { url: 'https://example.com/page', accept: 'text/html' },
      context
    );

    expect(result.ok).toBe(true);
    expect(fetchContentMock).toHaveBeenCalledWith('https://example.com/page', {
      accept: 'text/html',
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(registry.size).toBe(0);
  });

  it('returns the detailed failure reason from fetchResource', async () => {
    const { registry, ...context } = makeContext();

    const fetchResource = jest.fn(() =>
      Promise.resolve({ ok: false, reason: 'HTTP 404' })
    );
    const result = await new WebFetchTool({ fetchResource } as never).execute(
      { url: 'https://example.com/missing' },
      context
    );

    expect(result.ok).toBe(false);
    expect(result.content).toContain('HTTP 404');
    expect(registry.size).toBe(0);
  });

  it('fetches JSON and indexes the extracted text', async () => {
    const { registry, ...context } = makeContext();
    const indexPage = jest.fn();
    const indexedContext = {
      ...context,
      services: { webIndexService: { indexPage } } as never,
    };

    const fetchResource = jest.fn(() =>
      Promise.resolve({
        ok: true,
        result: {
          url: 'https://example.com/data.json',
          title: 'Data Feed',
          content: '{\n  "items": [\n    "alpha"\n  ]\n}',
          format: 'json',
        },
      })
    );
    const result = await new WebFetchTool({ fetchResource } as never).execute(
      { url: 'https://example.com/data.json' },
      indexedContext
    );

    expect(result.ok).toBe(true);
    expect(result.content).toContain('"items"');
    expect(indexPage).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://example.com/data.json',
        title: 'Data Feed',
        source: 'web_fetch',
      })
    );
    expect(registry.size).toBe(0);
  });
});

// Installs a jest.fn for global.fetch without a pinned response so callers
// can install their own, and lets rejection paths assert it never ran.
function makeInjectableFetch(): { fetch: jest.Mock } {
  const fetchMock = jest.fn();
  global.fetch = fetchMock as unknown as typeof fetch;
  return { fetch: fetchMock };
}
