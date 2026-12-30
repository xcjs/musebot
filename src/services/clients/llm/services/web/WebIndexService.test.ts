import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';

import { ILogger } from '../../../../ILogger.js';
import { MemoryDatabase } from '../../memory/MemoryDatabase.js';
import {
  normalizeWebIndexUrl,
  WebIndexService,
  WebIndexSource,
} from './WebIndexService.js';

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

describe('WebIndexService', () => {
  let directory: string;
  let service: WebIndexService;

  beforeEach((): void => {
    directory = mkdtempSync(join(tmpdir(), 'musebot-web-index-'));
    service = new WebIndexService(
      join(directory, 'web-index.db'),
      createMockLogger()
    );
  });

  afterEach((): void => {
    service.close();
    rmSync(directory, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 100,
    });
  });

  it('indexes, updates, reads, and searches pages', (): void => {
    const first = service.indexPage({
      url: 'https://docs.example.com/guide#intro',
      title: 'Guide to Tool Calls',
      content:
        'Tool calling lets the model invoke functions and receive structured results.',
      source: WebIndexSource.WebFetch,
      originChannelId: 'channel-1',
      originUserId: 'user-1',
    });
    expect(first.url).toBe('https://docs.example.com/guide');

    const results = service.search({ query: 'tool functions' });
    expect(results).toHaveLength(1);
    expect(results[0]?.id).toBe(first.id);
    expect(results[0]?.title).toBe('Guide to Tool Calls');
    expect(results[0]?.snippet).toContain('functions');

    const updated = service.indexPage({
      url: 'https://docs.example.com/guide',
      title: 'Updated Guide',
      content: 'A refreshed page about prompt injection and web indexes.',
      source: WebIndexSource.IndexAdd,
    });
    expect(updated.id).toBe(first.id);
    expect(service.search({ query: 'tool functions' })).toHaveLength(0);
    expect(service.search({ query: 'prompt injection' })[0]?.id).toBe(first.id);
    expect(service.readById(first.id)?.content).toContain('refreshed page');
  });

  it('does not let a search snippet overwrite richer fetched content', (): void => {
    const rich = service.indexPage({
      url: 'https://example.com/rich',
      title: 'Rich Page',
      content: 'Full fetched article content that should be preserved.',
      source: WebIndexSource.WebFetch,
    });
    const snippet = service.indexPage({
      url: 'https://example.com/rich',
      title: 'Snippet Title',
      content: 'short snippet',
      source: WebIndexSource.WebSearch,
    });

    expect(snippet.id).toBe(rich.id);
    const stored = service.readByUrl('https://example.com/rich');
    expect(stored?.title).toBe('Rich Page');
    expect(stored?.source).toBe('web_fetch');
    expect(stored?.content).toContain('Full fetched article');
  });

  it('filters by host and paginates lists', (): void => {
    service.indexPage({
      url: 'https://docs.example.com/a',
      title: 'A',
      content: 'alpha',
      source: WebIndexSource.WebFetch,
    });
    service.indexPage({
      url: 'https://docs.example.com/b',
      title: 'B',
      content: 'beta',
      source: WebIndexSource.WebCrawl,
    });
    service.indexPage({
      url: 'https://blog.example.com/c',
      title: 'C',
      content: 'gamma',
      source: WebIndexSource.WebSearch,
    });

    expect(
      service.search({ query: 'alpha', host: 'example.com' })
    ).toHaveLength(1);
    expect(service.list({ host: 'docs.example.com' }).total).toBe(2);
    const page = service.list({ limit: 1, offset: 1 });
    expect(page.total).toBe(3);
    expect(page.pages).toHaveLength(1);
  });

  it('removes pages by id, url, or host and ignores empty filters', (): void => {
    const a = service.indexPage({
      url: 'https://example.com/a',
      title: 'A',
      content: 'alpha',
      source: WebIndexSource.WebFetch,
    });
    service.indexPage({
      url: 'https://example.com/b',
      title: 'B',
      content: 'beta',
      source: WebIndexSource.WebFetch,
    });

    expect(service.remove({})).toEqual({ removed: 0 });
    expect(service.remove({ id: a.id })).toEqual({ removed: 1 });
    expect(service.remove({ url: 'https://example.com/b' })).toEqual({
      removed: 1,
    });
    expect(service.list().total).toBe(0);
  });

  it('shares one SQLite file with the long-term memory database', (): void => {
    const sharedPath = join(directory, 'memory.db');
    const memoryDatabase = new MemoryDatabase(
      sharedPath,
      4,
      createMockLogger()
    );
    const sharedIndex = new WebIndexService(sharedPath, createMockLogger());

    try {
      sharedIndex.indexPage({
        url: 'https://example.com/shared',
        title: 'Shared Database Page',
        content: 'Web pages and memories coexist in one database file.',
        source: WebIndexSource.WebFetch,
      });

      expect(sharedIndex.search({ query: 'coexist' })[0]?.title).toBe(
        'Shared Database Page'
      );
      expect(memoryDatabase.hasConsent('user-1')).toBe(false);
    } finally {
      sharedIndex.close();
      memoryDatabase.close();
    }
  });

  it('normalizes URLs and rejects non-http schemes', (): void => {
    expect(normalizeWebIndexUrl('https://example.com')).toBe(
      'https://example.com/'
    );
    expect(() => normalizeWebIndexUrl('ftp://example.com/file')).toThrow(
      'Only http and https URLs'
    );
  });
});
