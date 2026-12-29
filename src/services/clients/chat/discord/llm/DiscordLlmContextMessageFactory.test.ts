import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { Message as DiscordMessage } from 'discord.js';

import type { IBotServiceContainer } from '../../../../IBotServiceContainer.js';
import type { ILogger } from '../../../../ILogger.js';
import { LlmRole } from '../../../llm/enums/LlmRole.js';
import { LlmMessage } from '../../../llm/models/LlmMessage.js';
import { DiscordLlmContextMessageFactory } from './DiscordLlmContextMessageFactory.js';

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

function createLlmChatMessage(): LlmMessage {
  return { role: LlmRole.User, content: JSON.stringify({ message: 'hello' }) };
}

function createMockContainer(
  logger: jest.Mocked<ILogger>
): IBotServiceContainer {
  return {
    getLogger: jest.fn(() => logger),
    getLlmChatMessageFactory: () => ({ create: () => ({ message: 'hello' }) }),
  } as unknown as IBotServiceContainer;
}

describe('DiscordLlmContextMessageFactory', () => {
  let logger: jest.Mocked<ILogger>;
  let factory: DiscordLlmContextMessageFactory;

  beforeEach((): void => {
    logger = createMockLogger();
    factory = new DiscordLlmContextMessageFactory(createMockContainer(logger));
  });

  describe('fromChatMessage()', () => {
    it('sets association metadata to explicit nulls and mirrors the message attribution fields', (): void => {
      const chatMessage = {
        id: 'msg-1',
        channelId: 'channel-1',
        guildId: 'server-1',
        author: { id: 'user-1' },
        createdAt: new Date('2026-01-01T00:00:00Z'),
      } as unknown as DiscordMessage;

      const result = factory.fromChatMessage(chatMessage);

      expect(result.messageId).toBe('msg-1');
      expect(result.associatedMessageId).toBeNull();
      expect(result.userId).toBe('user-1');
      expect(result.associatedUserId).toBeNull();
      expect(result.channelId).toBe('channel-1');
      expect(result.serverId).toBe('server-1');
      expect(result.timestamp).toEqual(new Date('2026-01-01T00:00:00Z'));
      expect(result.isReadOnly).toBe(false);
      expect(result.isPrivate).toBe(false);
      expect(result.isSummary).toBe(false);
      expect(result.chatMessage).toBe(chatMessage);
      expect(result.llmMessage).toEqual(createLlmChatMessage());
    });

    it('marks direct messages as private when the message has no guild', (): void => {
      const chatMessage = {
        id: 'dm-msg-1',
        channelId: 'dm-channel-1',
        guildId: null,
        author: { id: 'user-1' },
        createdAt: new Date('2026-01-01T00:00:00Z'),
      } as unknown as DiscordMessage;

      const result = factory.fromChatMessage(chatMessage);

      expect(result.serverId).toBeNull();
      expect(result.isPrivate).toBe(true);
    });
  });

  describe('fromLlmMessage()', () => {
    it('carries the association metadata straight into the context message', (): void => {
      const llmMessage: LlmMessage = {
        role: LlmRole.Assistant,
        content: 'response',
      };

      const result = factory.fromLlmMessage(
        llmMessage,
        'user-1',
        'server-1',
        'channel-1',
        'msg-1'
      );

      expect(result.messageId).toBeNull();
      expect(result.associatedMessageId).toBe('msg-1');
      expect(result.userId).toBeNull();
      expect(result.associatedUserId).toBe('user-1');
      expect(result.channelId).toBe('channel-1');
      expect(result.serverId).toBe('server-1');
      expect(result.chatMessage).toBeNull();
      expect(result.llmMessage).toBe(llmMessage);
      expect(result.isReadOnly).toBe(false);
      expect(result.isPrivate).toBe(false);
      expect(result.isSummary).toBe(false);
    });
  });
});
