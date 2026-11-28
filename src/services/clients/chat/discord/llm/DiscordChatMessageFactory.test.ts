import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Message } from 'discord.js';

import type { IBotServiceContainer } from '../../../../IBotServiceContainer.js';
import type { ILogger } from '../../../../ILogger.js';
import { TerminalTaskError } from '../../../../tasks/TerminalTaskError.js';
import type { IChatMessage } from '../../IChatMessage.js';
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

function createMockServices(): IBotServiceContainer {
  return {
    getLogger: () => createMockLogger(),
    actionRowBuilderFactory: { buildActionRows: () => [] },
    configurationService: {},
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

  beforeEach((): void => {
    factory = new DiscordChatMessageFactory(createMockServices());

    chatMessage = { content: 'response', attachments: [] };
  });

  afterEach((): void => {
    jest.clearAllMocks();
  });

  describe('updateMessages', () => {
    it('throws a TerminalTaskError when an edit finds the reply message deleted', async (): Promise<void> => {
      const edit = jest.fn<(payload: unknown) => Promise<unknown>>().mockRejectedValue(createCodedError());
      const existing = createMessageStub('reply-1', edit);
      const target = createReplyStub('target-1', jest.fn());

      try {
        await factory.updateMessages(target, [existing], [chatMessage]);
        throw new Error('should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(TerminalTaskError);
        expect((error as TerminalTaskError).message).toContain('deleted while responding');
        expect((error as TerminalTaskError).cause).toBeInstanceOf(Error);
      }
    });

    it('throws a TerminalTaskError when creating a reply finds the target message deleted', async (): Promise<void> => {
      const reply = jest.fn<(payload: unknown) => Promise<unknown>>().mockRejectedValue(createCodedError());
      const target = createReplyStub('target-1', reply);

      try {
        await factory.updateMessages(target, [], [chatMessage]);
        throw new Error('should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(TerminalTaskError);
        expect((error as TerminalTaskError).message).toContain('deleted while responding');
      }
    });

    it('passes edit errors through unchanged when they are not unknown-message errors', async (): Promise<void> => {
      const original = new Error('network down');
      const existing = createMessageStub('reply-1',
        jest.fn<(payload: unknown) => Promise<unknown>>().mockRejectedValue(original));
      const target = createReplyStub('target-1', jest.fn());

      try {
        await factory.updateMessages(target, [existing], [chatMessage]);
        throw new Error('should have thrown');
      } catch (error) {
        expect(error).toBe(original);
      }
    });

    it('returns the updated messages on success', async (): Promise<void> => {
      const existing = createMessageStub('reply-1',
        jest.fn<(payload: unknown) => Promise<unknown>>().mockResolvedValue({ id: 'reply-1' }));
      const target = createReplyStub('target-1', jest.fn());

      const updated = await factory.updateMessages(target, [existing], [chatMessage]);

      expect(updated.length).toBe(1);
      expect(updated[0]).toEqual({ id: 'reply-1' });
    });
  });

  describe('createMessages', () => {
    it('throws a TerminalTaskError when creating a reply finds the target message deleted', async (): Promise<void> => {
      const reply = jest.fn<(payload: unknown) => Promise<unknown>>().mockRejectedValue(createCodedError());
      const target = createReplyStub('target-1', reply);

      try {
        await factory.createMessages(target, [chatMessage]);
        throw new Error('should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(TerminalTaskError);
        expect((error as TerminalTaskError).message).toContain('deleted while responding');
      }
    });

    it('returns the created replies on success', async (): Promise<void> => {
      const created = { id: 'reply-1' };
      const target = createReplyStub('target-1',
        jest.fn<(payload: unknown) => Promise<unknown>>().mockResolvedValue(created));

      const replies = await factory.createMessages(target, [chatMessage]);

      expect(replies.length).toBe(1);
      expect(replies[0]).toBe(created);
    });
  });
});
