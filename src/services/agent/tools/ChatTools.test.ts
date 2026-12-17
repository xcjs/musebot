import { afterEach, describe, expect, it, jest } from '@jest/globals';

import { createMockServiceContainer } from '../../../test-utils/mockBotServiceContainer.js';
import { ChatReadMessageTool, ChatReplyTool } from './ChatTools.js';
import { IMediaRecord, IToolContext, tryRegisterMedia } from './IAgentTool.js';

describe('ChatTools media delivery', () => {
  function makeFixture(): {
    services: ReturnType<typeof createMockServiceContainer>;
    context: IToolContext;
  } {
    const services = createMockServiceContainer();
    const context: IToolContext = {
      services: services as never,
      channelId: 'channel-1',
      guildId: null,
      userId: 'user-1',
      username: 'tester',
      originMessageId: null,
      mediaRegistry: new Map()
    };
    return { services, context };
  }

  function makeRecord(id: string): IMediaRecord {
    return {
      id,
      filename: `${id}.png`,
      contentType: 'image/png',
      bytes: Buffer.from('x'),
      sourceTool: 'comfyui_execute_workflow',
      sourceDetail: {}
    };
  }

  function override(services: unknown, key: string, value: unknown): void {
    (services as Record<string, unknown>)[key] = value;
  }

  afterEach((): void => {
    jest.restoreAllMocks();
  });

  it('marks attached media delivered after a successful chat_reply', async (): Promise<void> => {
    const { services, context } = makeFixture();
    override(services, 'discordClient', {
      channels: {
        fetch: (): Promise<unknown> => Promise.resolve({
          isTextBased: (): boolean => true,
          isDMBased: (): boolean => false,
          send: jest.fn((): Promise<unknown> => Promise.resolve({ id: 'sent-1' }))
        })
      }
    });
    tryRegisterMedia(context, makeRecord('m-1'));

    const result = await new ChatReplyTool().execute(
      { text: 'here', media_ids: ['m-1'] },
      context
    );

    expect(result.ok).toBe(true);
    expect(result.content).toContain('attached: m-1');
    expect(context.mediaRegistry.get('m-1')?.delivered).toBe(true);
  });

  it('leaves delivered untouched when Discord rejects the reply', async (): Promise<void> => {
    const { services, context } = makeFixture();
    override(services, 'discordClient', {
      channels: {
        fetch: (): Promise<unknown> => Promise.resolve({
          isTextBased: (): boolean => true,
          isDMBased: (): boolean => false,
          send: (): Promise<never> => Promise.reject(new Error('boom'))
        })
      }
    });
    tryRegisterMedia(context, makeRecord('m-1'));

    const result = await new ChatReplyTool().execute(
      { text: 'here', media_ids: ['m-1'] },
      context
    );

    expect(result.ok).toBe(false);
    expect(result.content).toContain('Discord rejected the reply: boom');
    expect(context.mediaRegistry.get('m-1')?.delivered).toBeUndefined();
  });

  it('stamps the requester on chat_read_message attachment holds', async (): Promise<void> => {
    const { services, context } = makeFixture();
    const configurationService = (services as unknown as {
      configurationService: Record<string, unknown>;
    }).configurationService;
    override(services, 'configurationService', {
      ...configurationService,
      discordChannels: ['channel-1']
    });
    const messageStub = {
      id: 'msg-1',
      author: { id: 'author-1', username: 'author', displayName: 'Author' },
      createdAt: { toISOString: (): string => '2026-12-16T00:00:00.000Z' },
      content: 'with an attachment',
      attachments: new Map([[
        'a-1',
        { name: 'a.png', size: 8, contentType: 'image/png', url: 'https://example.test/a.png' }
      ]])
    };
    override(services, 'discordClient', {
      channels: {
        fetch: (): Promise<unknown> => Promise.resolve({
          isTextBased: (): boolean => true,
          messages: {
            fetch: (_messageId: string): Promise<unknown> => Promise.resolve(messageStub)
          }
        })
      }
    });
    jest.spyOn(globalThis, 'fetch').mockImplementation(
      (): Promise<Response> => Promise.resolve({
        ok: true,
        arrayBuffer: (): Promise<ArrayBuffer> => Promise.resolve(new ArrayBuffer(8))
      } as unknown as Response)
    );

    const result = await new ChatReadMessageTool().execute(
      { message_id: 'msg-1' },
      context
    );

    expect(result.ok).toBe(true);
    expect(result.content).toContain('media id msg-1-a0');
    expect(context.mediaRegistry.get('msg-1-a0')?.requestedBy).toEqual({
      userId: 'user-1',
      username: 'tester'
    });
  });
});
