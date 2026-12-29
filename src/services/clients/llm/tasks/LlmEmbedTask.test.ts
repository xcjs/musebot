import { describe, expect, it, jest } from '@jest/globals';

import {
  createMockLogger,
  createMockServiceContainer,
} from '../../../../test-utils/mockBotServiceContainer.js';
import { LlmChatMessage } from '../models/LlmChatMessage.js';
import { LlmEmbedTask } from './LlmEmbedTask.js';

function createMessage(): LlmChatMessage {
  return {
    messageId: 'message-1',
    username: 'user',
    displayName: 'User',
    userId: 'user-1',
    isBot: false,
    message: 'Read https://example.com/page',
    datetime: '2026-01-01T00:00:00Z',
    roles: [],
    channel: { id: 'channel-1', name: 'general', topic: null },
    thread: null,
    server: { id: 'server-1', name: 'server' },
    mentions: { users: [], roles: [], everyone: false },
    attachments: [
      {
        filename: 'https://example.com/page',
        url: 'https://example.com/page',
        type: 'web',
        interpretation: '',
      },
    ],
  };
}

describe('LlmEmbedTask web attachment indexing', () => {
  it('indexes fetched web attachments into the shared web index', async () => {
    const services = createMockServiceContainer();
    const logger = createMockLogger();
    const memoryService = {
      hasMessage: jest.fn(() => Promise.resolve(false)),
      store: jest.fn((_message: LlmChatMessage, _ownerUserId?: string) =>
        Promise.resolve()
      ),
    };
    const webContentService = {
      fetchContent: jest.fn(() =>
        Promise.resolve({
          url: 'https://example.com/page',
          title: 'Example Page',
          content: 'Fetched page content.',
        })
      ),
    };
    const indexPage = jest.fn();
    Object.assign(services, {
      getLogger: () => logger,
      getMemoryService: () => memoryService,
      webContentService,
      webIndexService: { indexPage },
      featureService: { hasFeature: () => false },
    });

    const message = createMessage();
    await new LlmEmbedTask(services, message, 'owner-1').process();

    expect(message.attachments[0]?.interpretation).toBe(
      'Fetched page content.'
    );
    expect(indexPage).toHaveBeenCalledWith({
      url: 'https://example.com/page',
      title: 'Example Page',
      content: 'Fetched page content.',
      source: 'chat_link',
      originUserId: 'owner-1',
    });
    expect(memoryService.store).toHaveBeenCalledWith(message, 'owner-1');
  });

  it('does not fail memory storage when indexing throws', async () => {
    const services = createMockServiceContainer();
    const logger = createMockLogger();
    const memoryService = {
      hasMessage: jest.fn(() => Promise.resolve(false)),
      store: jest.fn((_message: LlmChatMessage, _ownerUserId?: string) =>
        Promise.resolve()
      ),
    };
    const webContentService = {
      fetchContent: jest.fn(() =>
        Promise.resolve({
          url: 'https://example.com/page',
          title: 'Example Page',
          content: 'Fetched page content.',
        })
      ),
    };
    Object.assign(services, {
      getLogger: () => logger,
      getMemoryService: () => memoryService,
      webContentService,
      webIndexService: {
        indexPage: jest.fn(() => {
          throw new Error('index unavailable');
        }),
      },
      featureService: { hasFeature: () => false },
    });

    const message = createMessage();
    await new LlmEmbedTask(services, message).process();

    expect(message.attachments[0]?.interpretation).toBe(
      'Fetched page content.'
    );
    expect(memoryService.store).toHaveBeenCalledWith(message, undefined);
  });
});
