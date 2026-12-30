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

import {
  WebIndexService,
  WebIndexSource,
} from '../../clients/llm/services/web/WebIndexService.js';
import { ILogger } from '../../ILogger.js';
import { IToolContext } from './IAgentTool.js';
import {
  WebIndexAddTool,
  WebIndexListTool,
  WebIndexReadTool,
  WebIndexRemoveTool,
  WebIndexSearchTool,
} from './WebIndexTools.js';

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

describe('WebIndexTools', () => {
  let directory: string;
  let index: WebIndexService;
  let context: IToolContext;

  beforeEach((): void => {
    directory = mkdtempSync(join(tmpdir(), 'musebot-web-index-tools-'));
    index = new WebIndexService(':memory:', createMockLogger());
    context = {
      services: {
        webIndexService: index,
      } as never,
      channelId: 'channel-1',
      guildId: null,
      userId: 'user-1',
      username: 'tester',
      originMessageId: null,
      mediaRegistry: new Map(),
      scratchpad: new Map(),
      comfyUiJobs: [],
    };
  });

  afterEach((): void => {
    index.close();
    rmSync(directory, {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 100,
    });
  });

  it('searches, lists, and reads indexed pages with untrusted-content labeling', async (): Promise<void> => {
    index.indexPage({
      url: 'https://example.com/page',
      title: 'Example Page',
      content: 'Prompt injection is a risk when handling fetched web content.',
      source: WebIndexSource.WebFetch,
    });

    const search = await new WebIndexSearchTool().execute(
      { query: 'injection' },
      context
    );
    expect(search.ok).toBe(true);
    expect(search.content.toLowerCase()).toContain('untrusted');
    expect(search.content).toContain('https://example.com/page');

    const list = await new WebIndexListTool().execute({}, context);
    expect(list.content).toContain('#1');
    expect(list.content).toContain('1 page(s)');

    const read = await new WebIndexReadTool().execute(
      { url: 'https://example.com/page' },
      context
    );
    expect(read.ok).toBe(true);
    expect(read.content).toContain('Prompt injection is a risk');
  });

  it('adds a fetched URL and marks the tool as a write operation', async (): Promise<void> => {
    const tool = new WebIndexAddTool();
    expect(tool.write).toBe(true);
    context.services = {
      webIndexService: index,
      webContentService: {
        fetchContent: jest.fn(() =>
          Promise.resolve({
            url: 'https://example.com/new',
            title: 'New Page',
            content: 'Fresh content for the index.',
          })
        ),
      },
    } as never;

    const result = await tool.execute(
      { url: 'https://example.com/new' },
      context
    );
    expect(result.ok).toBe(true);
    expect(result.content).toContain('Indexed page #1');
    expect(index.readByUrl('https://example.com/new')?.content).toContain(
      'Fresh content'
    );
  });

  it('indexes non-HTML text extracted by fetchResource', async (): Promise<void> => {
    context.services = {
      webIndexService: index,
      webContentService: {
        fetchResource: jest.fn(() =>
          Promise.resolve({
            ok: true,
            result: {
              url: 'https://example.com/feed.json',
              title: 'Feed JSON',
              content: '{\n  "title": "Feed JSON"\n}',
              format: 'json',
            },
          })
        ),
      },
    } as never;

    const result = await new WebIndexAddTool().execute(
      { url: 'https://example.com/feed.json' },
      context
    );

    expect(result.ok).toBe(true);
    expect(result.content).toContain('Indexed page #1: Feed JSON');
    expect(index.readByUrl('https://example.com/feed.json')?.content).toContain(
      '"title"'
    );
  });

  it('removes indexed pages and refuses empty remove filters', async (): Promise<void> => {
    const tool = new WebIndexRemoveTool();
    expect(tool.destructive).toBe(true);
    index.indexPage({
      url: 'https://example.com/a',
      title: 'A',
      content: 'alpha',
      source: WebIndexSource.WebFetch,
    });

    expect((await tool.execute({}, context)).ok).toBe(false);
    const removed = await tool.execute({ host: 'example.com' }, context);
    expect(removed.ok).toBe(true);
    expect(removed.content).toContain('Removed 1 page(s)');
  });

  it('reports a missing index service clearly', async (): Promise<void> => {
    context.services = {} as never;
    const result = await new WebIndexSearchTool().execute(
      { query: 'anything' },
      context
    );
    expect(result.ok).toBe(false);
    expect(result.content).toContain('web index is not available');
  });
});
