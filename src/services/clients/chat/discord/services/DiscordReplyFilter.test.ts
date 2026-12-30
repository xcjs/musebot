import { describe, expect, it, jest } from '@jest/globals';
import { Message, MessageType } from 'discord.js';

import { IBotServiceContainer } from '../../../../IBotServiceContainer.js';
import { DiscordReplyFilter } from './DiscordReplyFilter.js';

const BOT_ID = 'bot-1';

function createLogger(): Record<string, jest.Mock> {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
}

function createServices(
  overrides: {
    discordChannels?: string[];
    discordChannelsDisallowed?: string[];
    requiresMention?: boolean;
    responseRate?: number;
  } = {}
): IBotServiceContainer {
  return {
    configurationService: {
      botPrivateMessageUsers: [],
      botRequiresMention: overrides.requiresMention ?? false,
      botResponseRate: overrides.responseRate ?? 100,
      discordChannels: overrides.discordChannels ?? [],
      discordChannelsDisallowed: overrides.discordChannelsDisallowed ?? [],
    },
    discordClient: { user: { id: BOT_ID } },
    featureService: { hasFeature: () => false },
    getLogger: () => createLogger(),
  } as unknown as IBotServiceContainer;
}

interface IMessageOptions {
  content?: string;
  authorId?: string;
  mentionedBot?: boolean;
  repliedUserId?: string;
  channelId?: string;
  thread?: boolean;
  parentId?: string;
}

function makeGuildMessage(options: IMessageOptions = {}): Message {
  const mentionedBot = options.mentionedBot ?? false;
  return {
    author: {
      id: options.authorId ?? 'user-1',
      username: 'tester',
      bot: false,
    },
    system: false,
    type:
      options.repliedUserId !== undefined
        ? MessageType.Reply
        : MessageType.Default,
    content: options.content ?? 'hello there',
    guild: {
      members: {
        resolve: (): { roles: { botRole: { id: string } | null } } => ({
          roles: { botRole: null },
        }),
      },
    },
    mentions: {
      members: mentionedBot ? [{ id: BOT_ID }] : [],
      roles: [],
      repliedUser:
        options.repliedUserId !== undefined
          ? { id: options.repliedUserId }
          : null,
    },
    channel: {
      id: options.channelId ?? 'channel-1',
      isThread: (): boolean => options.thread === true,
      parentId: options.parentId ?? null,
    },
    attachments: { values: () => [] },
  } as unknown as Message;
}

function makeFilter(services: IBotServiceContainer): DiscordReplyFilter {
  return new DiscordReplyFilter(services);
}

describe('DiscordReplyFilter thread handling', () => {
  it('replies to a thread message that mentions the bot', (): void => {
    const filter = makeFilter(createServices());

    expect(
      filter.shouldReply(
        makeGuildMessage({
          thread: true,
          parentId: 'parent-1',
          channelId: 'thread-1',
          mentionedBot: true,
        }),
        null
      )
    ).toBe(true);
  });

  it('replies to a thread message that is a reply to the bot', (): void => {
    const filter = makeFilter(createServices());

    expect(
      filter.shouldReply(
        makeGuildMessage({
          thread: true,
          parentId: 'parent-1',
          channelId: 'thread-1',
          repliedUserId: BOT_ID,
        }),
        null
      )
    ).toBe(true);
  });

  it('ignores a thread message that neither mentions the bot nor replies to it', (): void => {
    const filter = makeFilter(createServices());

    expect(
      filter.shouldReply(
        makeGuildMessage({
          thread: true,
          parentId: 'parent-1',
          channelId: 'thread-1',
        }),
        null
      )
    ).toBe(false);
  });

  it('matches the allowed channel list against the thread parent channel', (): void => {
    const filter = makeFilter(
      createServices({ discordChannels: ['parent-1'] })
    );

    expect(
      filter.shouldReply(
        makeGuildMessage({
          thread: true,
          parentId: 'parent-1',
          channelId: 'thread-1',
          mentionedBot: true,
        }),
        null
      )
    ).toBe(true);
    expect(
      filter.shouldReply(
        makeGuildMessage({
          thread: true,
          parentId: 'other-parent',
          channelId: 'thread-1',
          mentionedBot: true,
        }),
        null
      )
    ).toBe(false);
  });

  it('rejects a thread message when the thread parent channel is disallowed', (): void => {
    const filter = makeFilter(
      createServices({ discordChannelsDisallowed: ['parent-1'] })
    );

    expect(
      filter.shouldReply(
        makeGuildMessage({
          thread: true,
          parentId: 'parent-1',
          channelId: 'thread-1',
          mentionedBot: true,
        }),
        null
      )
    ).toBe(false);
  });

  it('skips the mention requirement and response rate gates for thread replies to the bot', (): void => {
    const filter = makeFilter(
      createServices({ requiresMention: true, responseRate: 0 })
    );

    expect(
      filter.shouldReply(
        makeGuildMessage({
          thread: true,
          parentId: 'parent-1',
          channelId: 'thread-1',
          repliedUserId: BOT_ID,
        }),
        null
      )
    ).toBe(true);
  });
});
