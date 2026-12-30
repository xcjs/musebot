import { afterEach, describe, expect, it, jest } from '@jest/globals';

import { IToolContext } from './IAgentTool.js';
import { WebFetchTool } from './WebFetchTool.js';

function makeContext(): IToolContext {
  return {
    services: null as never,
    channelId: 'channel-1',
    guildId: null,
    userId: 'user-1',
    username: 'tester',
    originMessageId: null,
    mediaRegistry: new Map(),
    scratchpad: new Map(),
    comfyUiJobs: [],
  };
}

describe('WebFetchTool SSRF guard', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('rejects private hosts in text mode before calling the content service', async (): Promise<void> => {
    const fetchContent = jest.fn(() => Promise.resolve({ content: 'secret' }));
    const tool = new WebFetchTool({ fetchContent } as never);
    const fetchSpy = jest.spyOn(globalThis, 'fetch');

    const result = await tool.execute(
      { url: 'http://127.0.0.1/internal' },
      makeContext()
    );

    expect(result.ok).toBe(false);
    expect(result.content).toContain('local or private address');
    expect(fetchContent).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects private hosts in binary mode before fetching', async (): Promise<void> => {
    const tool = new WebFetchTool({ fetchContent: jest.fn() } as never);
    const fetchSpy = jest.spyOn(globalThis, 'fetch');

    const result = await tool.execute(
      { url: 'http://localhost/image.png', binary: true },
      makeContext()
    );

    expect(result.ok).toBe(false);
    expect(result.content).toContain('local or private address');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
