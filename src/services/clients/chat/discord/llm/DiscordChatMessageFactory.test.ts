import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import { Message } from 'discord.js';

import { BotMode } from '../../../../../enums/BotMode.js';
import type { IBotServiceContainer } from '../../../../IBotServiceContainer.js';
import type { ILogger } from '../../../../ILogger.js';
import { TerminalTaskError } from '../../../../tasks/TerminalTaskError.js';
import type { IChatMessage } from '../../IChatMessage.js';
import { DiscordConstants } from '../enums/DiscordConstants.js';
import { DiscordChatMessageFactory } from './DiscordChatMessageFactory.js';

function createMockLogger(): jest.Mocked<ILogger> {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    success: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    fatal: jest.fn(),
  };
}

function createMockServices(
  logger: jest.Mocked<ILogger>,
  botFunction: BotMode = BotMode.Chat
): IBotServiceContainer {
  return {
    getLogger: () => logger,
    actionRowBuilderFactory: { buildActionRows: () => ['action-row'] },
    configurationService: { botFunction },
  } as unknown as IBotServiceContainer;
}

type ReplyEditMock = jest.Mock<(payload: unknown) => Promise<unknown>>;

function createMessageStub(id: string, edit: ReplyEditMock): Message {
  return {
    id,
    edit,
  } as unknown as Message;
}

function createReplyStub(id: string, reply: ReplyEditMock): Message {
  return {
    id,
    reply,
  } as unknown as Message;
}

function createCodedError(): Error {
  return Object.assign(new Error('Unknown Message'), { code: 10008 });
}

describe('DiscordChatMessageFactory', () => {
  let factory: DiscordChatMessageFactory;
  let chatMessage: IChatMessage;
  let mockLogger: jest.Mocked<ILogger>;

  beforeEach((): void => {
    mockLogger = createMockLogger();
    factory = new DiscordChatMessageFactory(createMockServices(mockLogger));

    chatMessage = { content: 'response', attachments: [] };
  });

  afterEach((): void => {
    jest.clearAllMocks();
  });

  describe('updateMessages', () => {
    it('throws a TerminalTaskError when an edit finds the reply message deleted', async (): Promise<void> => {
      const edit = jest
        .fn<(payload: unknown) => Promise<unknown>>()
        .mockRejectedValue(createCodedError());
      const existing = createMessageStub('reply-1', edit);
      const target = createReplyStub('target-1', jest.fn());

      try {
        await factory.updateMessages(target, [existing], [chatMessage]);
        throw new Error('should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(TerminalTaskError);
        expect((error as TerminalTaskError).message).toContain(
          'deleted while responding'
        );
        expect((error as TerminalTaskError).cause).toBeInstanceOf(Error);
      }
    });

    it('deletes surplus reply targets when the chat message list shrinks', async (): Promise<void> => {
      const existing = createMessageStub('reply-1', jest.fn());
      const staleTwo = {
        id: 'reply-2',
        edit: jest.fn(),
        delete: jest.fn<() => Promise<unknown>>().mockResolvedValue(undefined),
      } as unknown as Message;
      const staleThree = {
        id: 'reply-3',
        edit: jest.fn(),
        delete: jest.fn<() => Promise<unknown>>().mockResolvedValue(undefined),
      } as unknown as Message;
      const target = createReplyStub('target-1', jest.fn());

      const updated = await factory.updateMessages(
        target,
        [existing, staleTwo, staleThree],
        [chatMessage]
      );

      expect(staleTwo.delete).toHaveBeenCalledTimes(1);
      expect(staleThree.delete).toHaveBeenCalledTimes(1);
      expect(existing.edit).toHaveBeenCalledTimes(1);
      expect(updated).toHaveLength(1);
    });

    it('keeps shrinking when a stale reply delete fails', async (): Promise<void> => {
      const existing = createMessageStub('reply-1', jest.fn());
      const staleTwo = {
        id: 'reply-2',
        edit: jest.fn(),
        delete: jest
          .fn<() => Promise<unknown>>()
          .mockRejectedValue(new Error('boom')),
      } as unknown as Message;
      const staleThree = {
        id: 'reply-3',
        edit: jest.fn(),
        delete: jest.fn<() => Promise<unknown>>().mockResolvedValue(undefined),
      } as unknown as Message;
      const target = createReplyStub('target-1', jest.fn());

      const updated = await factory.updateMessages(
        target,
        [existing, staleTwo, staleThree],
        [chatMessage]
      );

      expect(mockLogger.warn).toHaveBeenCalled();
      expect(staleThree.delete).toHaveBeenCalledTimes(1);
      expect(updated).toHaveLength(1);
    });

    it('throws a TerminalTaskError when creating a reply finds the target message deleted', async (): Promise<void> => {
      const reply = jest
        .fn<(payload: unknown) => Promise<unknown>>()
        .mockRejectedValue(createCodedError());
      const target = createReplyStub('target-1', reply);

      try {
        await factory.updateMessages(target, [], [chatMessage]);
        throw new Error('should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(TerminalTaskError);
        expect((error as TerminalTaskError).message).toContain(
          'deleted while responding'
        );
      }
    });

    it('passes edit errors through unchanged when they are not unknown-message errors', async (): Promise<void> => {
      const original = new Error('network down');
      const existing = createMessageStub(
        'reply-1',
        jest
          .fn<(payload: unknown) => Promise<unknown>>()
          .mockRejectedValue(original)
      );
      const target = createReplyStub('target-1', jest.fn());

      try {
        await factory.updateMessages(target, [existing], [chatMessage]);
        throw new Error('should have thrown');
      } catch (error) {
        expect(error).toBe(original);
      }
    });

    it('sends content within the Discord message length limit unchanged', async (): Promise<void> => {
      const edit = jest
        .fn<(payload: unknown) => Promise<unknown>>()
        .mockResolvedValue({ id: 'reply-1' });
      const existing = createMessageStub('reply-1', edit);
      const target = createReplyStub('target-1', jest.fn());

      await factory.updateMessages(target, [existing], [chatMessage]);

      const payload = edit.mock.calls[0][0] as { content: string };
      expect(payload.content).toBe('response');
      expect(mockLogger.error).not.toHaveBeenCalled();
    });

    it('truncates reply content that exceeds the Discord message length limit', async (): Promise<void> => {
      const edit = jest
        .fn<(payload: unknown) => Promise<unknown>>()
        .mockResolvedValue({ id: 'reply-1' });
      const existing = createMessageStub('reply-1', edit);
      const target = createReplyStub('target-1', jest.fn());
      const oversized = 'x'.repeat(2500);

      await factory.updateMessages(
        target,
        [existing],
        [{ content: oversized, attachments: [] }]
      );

      const payload = edit.mock.calls[0][0] as { content: string };
      expect(payload.content.length).toBe(DiscordConstants.ContentMaxLength);
      expect(mockLogger.error).toHaveBeenCalledTimes(1);
      expect(mockLogger.error).toHaveBeenCalledWith(
        'Reply content exceeded the Discord message length limit',
        2500,
        oversized.slice(0, 100)
      );
    });

    it('returns the updated messages on success', async (): Promise<void> => {
      const existing = createMessageStub(
        'reply-1',
        jest
          .fn<(payload: unknown) => Promise<unknown>>()
          .mockResolvedValue({ id: 'reply-1' })
      );
      const target = createReplyStub('target-1', jest.fn());

      const updated = await factory.updateMessages(
        target,
        [existing],
        [chatMessage]
      );

      expect(updated.length).toBe(1);
      expect(updated[0]).toEqual({ id: 'reply-1' });
    });
  });

  describe('action bar by bot mode', () => {
    it('attaches the chat action row to the last message in chat mode', async (): Promise<void> => {
      const chatFactory = new DiscordChatMessageFactory(
        createMockServices(mockLogger, BotMode.Chat)
      );
      const reply = jest
        .fn<(payload: unknown) => Promise<unknown>>()
        .mockResolvedValue({ id: 'reply-1' });
      const target = createReplyStub('target-1', reply);

      await chatFactory.createMessages(target, [chatMessage]);

      const firstPayload = reply.mock.calls[0][0] as { components: unknown[] };
      expect(firstPayload.components).toEqual(['action-row']);
    });

    it.each([BotMode.Agent, BotMode.Media])(
      'omits the action bar in %s mode',
      async (botFunction): Promise<void> => {
        const nonChatFactory = new DiscordChatMessageFactory(
          createMockServices(mockLogger, botFunction)
        );
        const reply = jest
          .fn<(payload: unknown) => Promise<unknown>>()
          .mockResolvedValue({ id: 'reply-1' });
        const target = createReplyStub('target-1', reply);

        await nonChatFactory.createMessages(target, [chatMessage]);

        const firstPayload = reply.mock.calls[0][0] as {
          components: unknown[];
        };
        expect(firstPayload.components).toEqual([]);
      }
    );
  });

  describe('createMessages', () => {
    it('throws a TerminalTaskError when creating a reply finds the target message deleted', async (): Promise<void> => {
      const reply = jest
        .fn<(payload: unknown) => Promise<unknown>>()
        .mockRejectedValue(createCodedError());
      const target = createReplyStub('target-1', reply);

      try {
        await factory.createMessages(target, [chatMessage]);
        throw new Error('should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(TerminalTaskError);
        expect((error as TerminalTaskError).message).toContain(
          'deleted while responding'
        );
      }
    });

    it('returns the created replies on success', async (): Promise<void> => {
      const created = { id: 'reply-1' };
      const target = createReplyStub(
        'target-1',
        jest
          .fn<(payload: unknown) => Promise<unknown>>()
          .mockResolvedValue(created)
      );

      const replies = await factory.createMessages(target, [chatMessage]);

      expect(replies.length).toBe(1);
      expect(replies[0]).toBe(created);
    });
  });
});
