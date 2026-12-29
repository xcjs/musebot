// Regression: web_search_list_providers must list providers without reaching
// into ES #private fields — a cast cannot read a private field from outside
// the class, so the old implementation threw 'Cannot read properties of
// undefined (reading map)'.

import { describe, expect, it, jest } from '@jest/globals';

import { IToolContext } from './IAgentTool.js';
import { WebSearchListProvidersTool, WebSearchTool } from './WebSearchTool.js';

describe('WebSearchTool result storage', () => {
  it('stores results over 30000 characters and returns an excerpt plus reference', async () => {
    const tool = new WebSearchTool();
    const providers = tool.getProviders() as unknown as Array<{
      name: string;
      availability: string;
      search: () => Promise<{
        results: Array<{
          provider: string;
          title: string;
          url: string;
          snippet: string;
        }>;
      }>;
    }>;
    const original = [...providers];
    providers.length = 0;
    const snippet = 'x'.repeat(40000);
    providers.push({
      name: 'test-provider',
      availability: 'test',
      search: () =>
        Promise.resolve({
          results: [
            {
              provider: 'test-provider',
              title: 'Big',
              url: 'https://example.com',
              snippet,
            },
          ],
        }),
    });

    try {
      const registry = new Map<
        string,
        import('./IAgentTool.js').IMediaRecord
      >();
      const result = await tool.execute(
        { query: 'big result', providers: ['test-provider'] },
        {
          services: null as never,
          channelId: 'channel-1',
          guildId: null,
          userId: 'user-1',
          username: 'tester',
          originMessageId: null,
          mediaRegistry: registry,
          scratchpad: new Map(),
          comfyUiJobs: [],
        }
      );
      expect(result.ok).toBe(true);
      expect(result.content).toContain('reference: {{ mediaStore.');
      expect(result.content).toContain('filename: web-search.txt');
      expect(result.content).toContain('full output was');
      expect(result.media?.[0]?.bytes.toString('utf8')).toContain(snippet);
    } finally {
      providers.length = 0;
      providers.push(...original);
    }
  });
  it('indexes successful provider results as untrusted snippets', async () => {
    const tool = new WebSearchTool();
    const providers = tool.getProviders() as unknown as Array<{
      name: string;
      availability: string;
      search: () => Promise<{
        results: Array<{
          provider: string;
          title: string;
          url: string;
          snippet: string;
        }>;
      }>;
    }>;
    const original = [...providers];
    providers.length = 0;
    providers.push({
      name: 'test-provider',
      availability: 'always',
      search: () =>
        Promise.resolve({
          results: [
            {
              provider: 'test-provider',
              title: 'Example Page',
              url: 'https://example.com/page',
              snippet: 'A concise search snippet.',
            },
          ],
        }),
    });
    const indexPage = jest.fn();

    try {
      const registry = new Map<
        string,
        import('./IAgentTool.js').IMediaRecord
      >();
      const result = await tool.execute(
        { query: 'example', providers: ['test-provider'] },
        {
          services: { webIndexService: { indexPage } } as never,
          channelId: 'channel-1',
          guildId: null,
          userId: 'user-1',
          username: 'tester',
          originMessageId: null,
          mediaRegistry: registry,
          scratchpad: new Map(),
          comfyUiJobs: [],
        }
      );

      expect(result.ok).toBe(true);
      expect(indexPage).toHaveBeenCalledWith({
        url: 'https://example.com/page',
        title: 'Example Page',
        content: 'A concise search snippet.',
        source: 'web_search',
        originChannelId: 'channel-1',
        originUserId: 'user-1',
      });
    } finally {
      providers.length = 0;
      providers.push(...original);
    }
  });
});

describe('WebSearchListProvidersTool', () => {
  it('lists every bundled provider name without throwing', async () => {
    const tool = new WebSearchListProvidersTool(new WebSearchTool());
    const result = await tool.execute({}, {} as IToolContext);
    expect(result.ok).toBe(true);
    expect(result.content.split('\n')).toHaveLength(3);
    expect(result.content).not.toMatch(/duckduckgo/i);
    expect(result.content).toMatch(/wikipedia.*always/i);
    expect(result.content).toMatch(/stackexchange.*always/i);
    expect(result.content).toMatch(/hackernews.*always/i);
  });
});
