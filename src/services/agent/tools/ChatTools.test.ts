import { afterEach, describe, expect, it, jest } from '@jest/globals';

import { createMockServiceContainer } from '../../../test-utils/mockBotServiceContainer.js';
import {
  ChatChannelSearchTool,
  ChatEditMessageTool,
  ChatListEmojisTool,
  ChatListThreadsTool,
  ChatLookupUserTool,
  ChatReadMessageTool,
  ChatReadRecentTool,
  ChatReadSinceTool,
  ChatReplyTool,
} from './ChatTools.js';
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
      mediaRegistry: new Map(),
      scratchpad: new Map(),
      comfyUiJobs: [],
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
      sourceDetail: {},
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
        fetch: (): Promise<unknown> =>
          Promise.resolve({
            isTextBased: (): boolean => true,
            isDMBased: (): boolean => false,
            send: jest.fn((): Promise<unknown> =>
              Promise.resolve({ id: 'sent-1' })
            ),
          }),
      },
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
        fetch: (): Promise<unknown> =>
          Promise.resolve({
            isTextBased: (): boolean => true,
            isDMBased: (): boolean => false,
            send: (): Promise<never> => Promise.reject(new Error('boom')),
          }),
      },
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
    const configurationService = (
      services as unknown as {
        configurationService: Record<string, unknown>;
      }
    ).configurationService;
    override(services, 'configurationService', {
      ...configurationService,
      discordChannels: ['channel-1'],
    });
    const messageStub = {
      id: 'msg-1',
      author: { id: 'author-1', username: 'author', displayName: 'Author' },
      createdAt: { toISOString: (): string => '2026-12-16T00:00:00.000Z' },
      content: 'with an attachment',
      attachments: new Map([
        [
          'a-1',
          {
            name: 'a.png',
            size: 8,
            contentType: 'image/png',
            url: 'https://example.test/a.png',
          },
        ],
      ]),
    };
    override(services, 'discordClient', {
      channels: {
        fetch: (): Promise<unknown> =>
          Promise.resolve({
            isTextBased: (): boolean => true,
            messages: {
              fetch: (_messageId: string): Promise<unknown> =>
                Promise.resolve(messageStub),
            },
          }),
      },
    });
    jest.spyOn(globalThis, 'fetch').mockImplementation((): Promise<Response> =>
      Promise.resolve({
        ok: true,
        arrayBuffer: (): Promise<ArrayBuffer> =>
          Promise.resolve(new ArrayBuffer(8)),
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
      username: 'tester',
    });
  });

  it('includes the sent message id in the chat_reply result', async (): Promise<void> => {
    const { services, context } = makeFixture();
    override(services, 'discordClient', {
      channels: {
        fetch: (): Promise<unknown> =>
          Promise.resolve({
            isTextBased: (): boolean => true,
            isDMBased: (): boolean => false,
            send: (): Promise<unknown> => Promise.resolve({ id: 'sent-42' }),
          }),
      },
    });

    const result = await new ChatReplyTool().execute(
      { text: 'hello' },
      context
    );
    expect(result.ok).toBe(true);
    expect(result.content).toBe('Reply sent (message id: sent-42).');
  });

  it('chat_lookup_user returns member details by id and falls back to users.fetch', async (): Promise<void> => {
    const { services, context } = makeFixture();
    context.guildId = 'guild-1';
    const member = {
      user: {
        id: 'user-9',
        username: 'alice',
        bot: false,
        createdTimestamp: 1700000000000,
        avatarURL: (): string => 'https://cdn.example/alice.png',
        displayAvatarURL: (): string => 'https://cdn.example/alice.png',
        defaultAvatarURL: 'https://cdn.example/default.png',
        bannerURL: (): string => 'https://cdn.example/alice-banner.png',
        avatarDecorationURL: (): string =>
          'https://cdn.example/alice-decoration.png',
      },
      displayName: 'Alice A',
      joinedTimestamp: 1700000100000,
      avatarURL: (): string => 'https://cdn.example/alice-guild.png',
      displayAvatarURL: (): string => 'https://cdn.example/alice-guild.png',
      bannerURL: (): string => 'https://cdn.example/alice-guild-banner.png',
      displayBannerURL: (): string =>
        'https://cdn.example/alice-guild-banner.png',
      avatarDecorationURL: (): string =>
        'https://cdn.example/alice-guild-decoration.png',
      displayAvatarDecorationURL: (): string =>
        'https://cdn.example/alice-guild-decoration.png',
      roles: { cache: new Map([['r-1', { name: 'Moderator' }]]) },
    };
    override(services, 'discordClient', {
      guilds: {
        fetch: (): Promise<unknown> =>
          Promise.resolve({
            members: {
              fetch: (id: string): Promise<unknown> =>
                id === 'user-9'
                  ? Promise.resolve(member)
                  : Promise.reject(new Error('not found')),
            },
          }),
      },
      users: {
        fetch: (): Promise<unknown> =>
          Promise.resolve({
            id: 'user-8',
            username: 'bob',
            displayName: 'Bobby',
            bot: false,
            createdTimestamp: 1700000000000,
            avatarURL: (): null => null,
            displayAvatarURL: (): string => 'https://cdn.example/default.png',
            defaultAvatarURL: 'https://cdn.example/default.png',
            bannerURL: (): null => null,
            avatarDecorationURL: (): null => null,
          }),
      },
    });

    const found = await new ChatLookupUserTool().execute(
      { user_id: 'user-9' },
      context
    );
    expect(found.ok).toBe(true);
    expect(JSON.parse(found.content)).toMatchObject({
      id: 'user-9',
      username: 'alice',
      displayName: 'Alice A',
      roles: ['Moderator'],
      avatarUrl: 'https://cdn.example/alice.png',
      displayAvatarUrl: 'https://cdn.example/alice-guild.png',
      guildAvatarUrl: 'https://cdn.example/alice-guild.png',
      defaultAvatarUrl: 'https://cdn.example/default.png',
      bannerUrl: 'https://cdn.example/alice-banner.png',
      guildBannerUrl: 'https://cdn.example/alice-guild-banner.png',
      displayBannerUrl: 'https://cdn.example/alice-guild-banner.png',
      avatarDecorationUrl: 'https://cdn.example/alice-decoration.png',
      guildAvatarDecorationUrl:
        'https://cdn.example/alice-guild-decoration.png',
      displayAvatarDecorationUrl:
        'https://cdn.example/alice-guild-decoration.png',
    });

    const fallback = await new ChatLookupUserTool().execute(
      { user_id: 'user-8' },
      context
    );
    expect(fallback.ok).toBe(true);
    expect(JSON.parse(fallback.content)).toMatchObject({
      id: 'user-8',
      username: 'bob',
      joined: null,
      roles: [],
      avatarUrl: null,
      displayAvatarUrl: 'https://cdn.example/default.png',
      guildAvatarUrl: null,
      defaultAvatarUrl: 'https://cdn.example/default.png',
      bannerUrl: null,
      guildBannerUrl: null,
      displayBannerUrl: null,
      avatarDecorationUrl: null,
      guildAvatarDecorationUrl: null,
      displayAvatarDecorationUrl: null,
    });
  });

  it('chat_lookup_user searches members and validates its inputs', async (): Promise<void> => {
    const { services, context } = makeFixture();
    context.guildId = 'guild-1';
    override(services, 'discordClient', {
      guilds: {
        fetch: (): Promise<unknown> =>
          Promise.resolve({
            members: {
              fetch: (): Promise<unknown> =>
                Promise.resolve(
                  new Map([
                    [
                      'user-9',
                      {
                        user: {
                          id: 'user-9',
                          username: 'alice',
                          bot: false,
                          avatarURL: (): string =>
                            'https://cdn.example/alice.png',
                          defaultAvatarURL: 'https://cdn.example/default.png',
                        },
                        displayName: 'Alice A',
                        avatarURL: (): null => null,
                      },
                    ],
                  ])
                ),
            },
          }),
      },
    });

    expect(
      (await new ChatLookupUserTool().execute({}, context)).content
    ).toContain('user_id or a query');
    const search = await new ChatLookupUserTool().execute(
      { query: 'ali' },
      context
    );
    expect(search.ok).toBe(true);
    expect(search.content).toContain(
      'user-9 alice (Alice A) avatar=https://cdn.example/alice.png'
    );

    context.guildId = null;
    expect(
      (await new ChatLookupUserTool().execute({ query: 'ali' }, context))
        .content
    ).toContain('requires a server');
  });

  it('chat_list_emojis lists custom emoji mentions and handles empty/no-guild cases', async (): Promise<void> => {
    const { services, context } = makeFixture();
    expect((await new ChatListEmojisTool().execute({}, context)).ok).toBe(
      false
    );

    context.guildId = 'guild-1';
    override(services, 'discordClient', {
      guilds: {
        fetch: (): Promise<unknown> =>
          Promise.resolve({
            emojis: {
              cache: new Map([
                ['e-1', { id: 'e-1', name: 'party', animated: false }],
                ['e-2', { id: 'e-2', name: 'spin', animated: true }],
              ]),
            },
          }),
      },
    });

    const result = await new ChatListEmojisTool().execute({}, context);
    expect(result.ok).toBe(true);
    expect(JSON.parse(result.content)).toEqual([
      { id: 'e-1', name: 'party', animated: false, mention: '<:party:e-1>' },
      { id: 'e-2', name: 'spin', animated: true, mention: '<a:spin:e-2>' },
    ]);
  });

  it('chat_edit_message edits only bot-authored messages', async (): Promise<void> => {
    const { services, context } = makeFixture();
    const edit = jest.fn(
      (_options: {
        content: string;
        allowedMentions?: unknown;
      }): Promise<void> => Promise.resolve()
    );
    let authorId = 'someone-else';
    override(services, 'discordClient', {
      user: { id: 'bot-1' },
      channels: {
        fetch: (): Promise<unknown> =>
          Promise.resolve({
            messages: {
              fetch: (): Promise<unknown> =>
                Promise.resolve({
                  author: { id: authorId },
                  edit,
                }),
            },
          }),
      },
    });

    const notBot = await new ChatEditMessageTool().execute(
      { message_id: 'm-1', text: 'new' },
      context
    );
    expect(notBot.ok).toBe(false);
    expect(notBot.content).toContain('Only messages the bot sent');

    authorId = 'bot-1';
    const edited = await new ChatEditMessageTool().execute(
      { message_id: 'm-1', text: 'new text' },
      context
    );
    expect(edited.ok).toBe(true);
    expect(edited.content).toBe('Edited message m-1.');
    expect(edit).toHaveBeenCalledWith({
      content: 'new text',
      allowedMentions: { parse: [] },
    });

    authorId = 'someone-else';
    const rejected = await new ChatEditMessageTool().execute(
      { message_id: 'm-2', text: 'new text' },
      context
    );
    expect(rejected.ok).toBe(false);
    expect(rejected.content).toContain('Only messages the bot sent');
  });

  it('chat_edit_message splits oversized text across the edited message and new messages', async (): Promise<void> => {
    const { services, context } = makeFixture();
    const edit = jest.fn(
      (_options: {
        content: string;
        allowedMentions?: unknown;
      }): Promise<void> => Promise.resolve()
    );
    let sendCounter = 0;
    const send = jest.fn(
      (_options: {
        content: string;
        allowedMentions?: unknown;
      }): Promise<unknown> => Promise.resolve({ id: `sent-${++sendCounter}` })
    );
    override(services, 'discordClient', {
      user: { id: 'bot-1' },
      channels: {
        fetch: (): Promise<unknown> =>
          Promise.resolve({
            isTextBased: (): boolean => true,
            isDMBased: (): boolean => false,
            messages: {
              fetch: (): Promise<unknown> =>
                Promise.resolve({
                  author: { id: 'bot-1' },
                  edit,
                }),
            },
            send,
          }),
      },
    });

    const result = await new ChatEditMessageTool().execute(
      { message_id: 'm-1', text: 'a'.repeat(2500) },
      context
    );

    expect(result.ok).toBe(true);
    expect(result.content).toContain('Edited message m-1');
    expect(result.content).toContain('sent-1');
    expect(edit).toHaveBeenCalledTimes(1);
    const editArg = edit.mock.calls[0]?.[0] as {
      content: string;
      allowedMentions?: unknown;
    };
    expect(editArg.content.length).toBeLessThanOrEqual(2000);
    expect(editArg.allowedMentions).toEqual({ parse: [] });
    expect(send).toHaveBeenCalledTimes(1);
    const sendArg = send.mock.calls[0]?.[0] as {
      content: string;
      allowedMentions?: unknown;
    };
    expect(sendArg.content.length).toBeLessThanOrEqual(2000);
    expect(sendArg.allowedMentions).toEqual({ parse: [] });
  });
});

describe('ChatReplyTool chunking', () => {
  type RecordedSend = {
    content?: string;
    files: unknown[];
    allowedMentions?: unknown;
  };

  function chunkFixture(): { context: IToolContext; sends: RecordedSend[] } {
    const services = createMockServiceContainer();
    const sends: RecordedSend[] = [];
    let counter = 0;
    const context: IToolContext = {
      services: services as never,
      channelId: 'channel-1',
      guildId: null,
      userId: 'user-1',
      username: 'tester',
      originMessageId: null,
      mediaRegistry: new Map(),
      scratchpad: new Map(),
      comfyUiJobs: [],
    };
    function override(services: unknown, key: string, value: unknown): void {
      (services as Record<string, unknown>)[key] = value;
    }
    override(services, 'discordClient', {
      channels: {
        fetch: (): Promise<unknown> =>
          Promise.resolve({
            isTextBased: (): boolean => true,
            isDMBased: (): boolean => false,
            send: jest.fn(
              (options: {
                content?: string;
                files: unknown[];
                allowedMentions?: unknown;
              }): Promise<unknown> => {
                sends.push({
                  content: options.content,
                  files: options.files ?? [],
                  allowedMentions: options.allowedMentions,
                });
                counter++;
                return Promise.resolve({ id: `sent-${counter}` });
              }
            ),
          }),
      },
    });
    return { context, sends };
  }

  it('chunks a long reply without inserting marker text and reports every message id', async (): Promise<void> => {
    const { context, sends } = chunkFixture();
    const text = Array.from({ length: 800 }, () => 'word').join(' ');

    const result = await new ChatReplyTool().execute({ text }, context);

    expect(result.ok).toBe(true);
    expect(sends.length).toBeGreaterThan(1);
    for (const send of sends) {
      expect(send.content?.length).toBeLessThanOrEqual(2000);
      expect(send.allowedMentions).toEqual({ parse: [] });
    }
    // No invented text in the channel: chunking is detectable from the
    // result's message count and ids, not from markers in the message body.
    for (const send of sends) {
      expect(send.content?.includes('*(continued)*')).toBe(false);
    }
    const ids = sends.map((_, i) => `sent-${i + 1}`).join(', ');
    expect(result.content).toBe(
      `Reply sent as ${sends.length} messages (message ids: ${ids}).`
    );
  });

  it('defers to fence repair for code blocks that straddle the limit', async (): Promise<void> => {
    const { context, sends } = chunkFixture();
    const text = 'summary\n```js\n' + 'x'.repeat(4000) + '\n```';

    const result = await new ChatReplyTool().execute({ text }, context);

    expect(result.ok).toBe(true);
    expect(sends.length).toBeGreaterThan(1);
    for (const send of sends) {
      expect(send.content?.length).toBeLessThanOrEqual(2000);
    }
    // The chunk that ends mid-fence is closed; its continuation re-opens
    // with a fence, which itself signals continuation (a marker inside a
    // reopened code block would render as code).
    expect(sends[0]?.content?.endsWith('```')).toBe(true);
    expect(sends[1]?.content?.startsWith('```')).toBe(true);
  });

  it('delivers attachments with the final chunk', async (): Promise<void> => {
    const { context, sends } = chunkFixture();
    context.mediaRegistry.set('m-1', {
      id: 'm-1',
      filename: 'm-1.png',
      contentType: 'image/png',
      bytes: Buffer.from('x'),
      sourceTool: 'web_fetch',
      sourceDetail: {},
    });
    const text = Array.from({ length: 800 }, () => 'word').join(' ');

    const result = await new ChatReplyTool().execute(
      { text, media_ids: ['m-1'] },
      context
    );

    expect(result.ok).toBe(true);
    expect(sends.length).toBeGreaterThan(1);
    for (const send of sends.slice(0, -1)) {
      expect(send.files).toEqual([]);
    }
    expect(sends[sends.length - 1]?.files.length).toBe(1);
    expect(result.content).toContain('attached: m-1');
    expect(context.mediaRegistry.get('m-1')?.delivered).toBe(true);
  });

  it('renders markdown tables through the shared table filter before chunking', async (): Promise<void> => {
    const { context, sends } = chunkFixture();
    const text =
      'Options:\n\n| Tool | Accepts |\n| --- | --- |\n| read_workflow | full path |\n| update_workflow | relative name |\n\nSee the docs for details.';

    const result = await new ChatReplyTool().execute({ text }, context);

    expect(result.ok).toBe(true);
    const joined = sends.map((send) => send.content ?? '').join('\n');
    // The table filter renders the markdown table as an aligned text block
    // inside a fence, matching what streamed replies produce.
    expect(joined).toContain('```text');
    expect(joined).not.toContain('| --- | --- |');
  });
});

describe('ChatTools thread access', () => {
  type TestMessage = {
    id: string;
    author: { id: string; username: string; displayName: string };
    createdAt: { toISOString: () => string };
    content: string;
    attachments: Map<string, unknown>;
  };

  function makeMessage(
    id: string,
    content: string,
    authorId = 'user-1',
    username = 'tester'
  ): TestMessage {
    return {
      id,
      author: { id: authorId, username, displayName: username },
      createdAt: { toISOString: (): string => '2026-12-25T00:00:00.000Z' },
      content,
      attachments: new Map(),
    };
  }

  function makeTextChannel(
    id: string,
    messages: TestMessage[],
    extra: Record<string, unknown> = {}
  ): Record<string, unknown> {
    return {
      id,
      isTextBased: (): boolean => true,
      isDMBased: (): boolean => false,
      messages: {
        fetch: (): Promise<Map<string, TestMessage>> =>
          Promise.resolve(
            new Map(messages.map((message) => [message.id, message]))
          ),
      },
      ...extra,
    };
  }

  function makeThreadContext(configuredChannels: string[]): {
    services: ReturnType<typeof createMockServiceContainer>;
    context: IToolContext;
  } {
    const services = createMockServiceContainer();
    services.configurationService.discordChannels = configuredChannels;
    services.configurationService.discordChannelsDisallowed = [];
    const context: IToolContext = {
      services: services as never,
      channelId: 'channel-1',
      guildId: 'guild-1',
      userId: 'user-1',
      username: 'tester',
      originMessageId: null,
      mediaRegistry: new Map(),
      scratchpad: new Map(),
      comfyUiJobs: [],
    };
    return { services, context };
  }

  function overrideDiscordClient(
    services: unknown,
    fetch: (id: string) => Promise<unknown>
  ): void {
    (services as Record<string, unknown>)['discordClient'] = {
      channels: { fetch },
    };
  }

  it('chat_read_recent reads a thread under a configured parent channel via channel_id', async (): Promise<void> => {
    const { services, context } = makeThreadContext(['channel-1']);
    const fetched: string[] = [];
    const thread = makeTextChannel(
      'thread-1',
      [makeMessage('t-1', 'thread message')],
      {
        parentId: 'channel-1',
        isThread: (): boolean => true,
      }
    );
    overrideDiscordClient(services, (id: string): Promise<unknown> => {
      fetched.push(id);
      return Promise.resolve(thread);
    });

    const result = await new ChatReadRecentTool().execute(
      { channel_id: 'thread-1' },
      context
    );

    expect(result.ok).toBe(true);
    expect(result.content).toContain('thread message');
    expect(fetched).toEqual(['thread-1']);
  });

  it('rejects channel_id when the channel is not configured and its parent is not configured', async (): Promise<void> => {
    const { services, context } = makeThreadContext(['channel-1']);
    const other = makeTextChannel('thread-2', [makeMessage('t-2', 'secret')], {
      parentId: 'other-channel',
      isThread: (): boolean => true,
    });
    overrideDiscordClient(services, (): Promise<unknown> =>
      Promise.resolve(other)
    );

    const result = await new ChatReadRecentTool().execute(
      { channel_id: 'thread-2' },
      context
    );

    expect(result.ok).toBe(false);
    expect(result.content).toContain("outside the bot's configured channels");
  });

  it('chat_read_since and chat_channel_search accept channel_id for thread history', async (): Promise<void> => {
    const { services, context } = makeThreadContext(['channel-1']);
    const thread = makeTextChannel(
      'thread-1',
      [
        makeMessage('999999999999999999', 'older match'),
        makeMessage('0', 'newer match'),
      ],
      {
        parentId: 'channel-1',
        isThread: (): boolean => true,
      }
    );
    overrideDiscordClient(services, (): Promise<unknown> =>
      Promise.resolve(thread)
    );

    const since = await new ChatReadSinceTool().execute(
      { duration: '1d', channel_id: 'thread-1' },
      context
    );
    expect(since.ok).toBe(true);
    // Snowflake ids sort chronologically; the older message id is newer than
    // the derived boundary only when it sorts above it, so just assert the
    // requested channel was read without an access error.
    expect(since.content).not.toContain(
      "outside the bot's configured channels"
    );

    const search = await new ChatChannelSearchTool().execute(
      { query: 'match', channel_id: 'thread-1' },
      context
    );
    expect(search.ok).toBe(true);
    expect(search.content).toContain('newer match');
    expect(search.content).toContain('older match');
  });

  it('chat_read_message reads a message from a thread channel_id', async (): Promise<void> => {
    const { services, context } = makeThreadContext(['channel-1']);
    const message = makeMessage(
      'msg-in-thread',
      'hello from thread',
      'author-1',
      'author'
    );
    const thread = {
      id: 'thread-1',
      parentId: 'channel-1',
      isTextBased: (): boolean => true,
      isThread: (): boolean => true,
      messages: {
        fetch: (id: string): Promise<unknown> =>
          id === 'msg-in-thread'
            ? Promise.resolve(message)
            : Promise.reject(new Error('not found')),
      },
    };
    overrideDiscordClient(services, (): Promise<unknown> =>
      Promise.resolve(thread)
    );

    const result = await new ChatReadMessageTool().execute(
      { message_id: 'msg-in-thread', channel_id: 'thread-1' },
      context
    );

    expect(result.ok).toBe(true);
    expect(result.content).toContain('hello from thread');
  });

  it('chat_list_threads lists active and archived threads under a configured channel', async (): Promise<void> => {
    const { services, context } = makeThreadContext(['channel-1']);
    const active = {
      id: 'thread-1',
      name: 'Active Thread',
      parentId: 'channel-1',
      archived: false,
      locked: false,
      type: 11,
    };
    const archived = {
      id: 'thread-2',
      name: 'Old Thread',
      parentId: 'channel-1',
      archived: true,
      locked: true,
      type: 11,
    };
    const fetchArchived = jest.fn(
      (options: { type?: string }): Promise<unknown> =>
        Promise.resolve({
          threads: new Map(
            options.type === 'public' ? [[archived.id, archived]] : []
          ),
        })
    );
    const channel = makeTextChannel('channel-1', [], {
      threads: {
        fetchActive: (): Promise<unknown> =>
          Promise.resolve({ threads: new Map([[active.id, active]]) }),
        fetchArchived,
      },
    });
    overrideDiscordClient(services, (): Promise<unknown> =>
      Promise.resolve(channel)
    );

    const result = await new ChatListThreadsTool().execute({}, context);

    expect(result.ok).toBe(true);
    const threads = JSON.parse(result.content) as Array<{
      id: string;
      archived: boolean;
    }>;
    expect(threads).toEqual([
      expect.objectContaining({ id: 'thread-1', archived: false }),
      expect.objectContaining({ id: 'thread-2', archived: true }),
    ]);
  });

  it('chat_list_threads skips archived threads when include_archived is false', async (): Promise<void> => {
    const { services, context } = makeThreadContext(['channel-1']);
    const active = {
      id: 'thread-1',
      name: 'Active Thread',
      parentId: 'channel-1',
      archived: false,
      locked: false,
      type: 11,
    };
    const fetchArchived = jest.fn((): Promise<unknown> =>
      Promise.resolve({ threads: new Map() })
    );
    const channel = makeTextChannel('channel-1', [], {
      threads: {
        fetchActive: (): Promise<unknown> =>
          Promise.resolve({ threads: new Map([[active.id, active]]) }),
        fetchArchived,
      },
    });
    overrideDiscordClient(services, (): Promise<unknown> =>
      Promise.resolve(channel)
    );

    const result = await new ChatListThreadsTool().execute(
      { include_archived: false },
      context
    );

    expect(result.ok).toBe(true);
    expect(result.content).toContain('Active Thread');
    expect(result.content).not.toContain('Old Thread');
    expect(fetchArchived).not.toHaveBeenCalled();
  });
});
