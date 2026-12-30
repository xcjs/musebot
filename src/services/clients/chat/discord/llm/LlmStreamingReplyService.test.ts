import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import { Message } from 'discord.js';

import type { IBotServiceContainer } from '../../../../IBotServiceContainer.js';
import type { ILogger } from '../../../../ILogger.js';
import type { IChatMessageFactory } from '../../IChatMessageFactory.js';
import { LlmStreamingReplyService } from './LlmStreamingReplyService.js';

type UpdateMock = jest.Mock<
  (
    message: Message,
    messages: Message[],
    chatMessages: unknown[]
  ) => Promise<Message[]>
>;

function createMockServices(
  logger: jest.Mocked<ILogger>,
  update: UpdateMock
): IBotServiceContainer {
  return {
    getLogger: () => logger,
    getChatMessageFilters: () => [],
    getChatMessageFactory: (): IChatMessageFactory<Message> => ({
      updateMessages: update,
      createMessages: (): Promise<Message[]> => Promise.resolve<Message[]>([]),
    }),
  } as unknown as IBotServiceContainer;
}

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

describe('LlmStreamingReplyService', (): void => {
  let service: LlmStreamingReplyService;
  let logger: jest.Mocked<ILogger>;
  let update: UpdateMock;
  let replyStub: Message;
  let message: Message;

  beforeEach((): void => {
    logger = createMockLogger();
    replyStub = { id: 'reply-1' } as unknown as Message;
    update = jest.fn<UpdateMock>().mockResolvedValue([replyStub]);
    service = new LlmStreamingReplyService(createMockServices(logger, update));
    message = { id: 'target-1' } as unknown as Message;
  });

  afterEach((): void => {
    jest.clearAllMocks();
  });

  it('accumulates streamed batches across reply() calls', async (): Promise<void> => {
    await service.reply(message, 'hello ', false);
    await service.reply(message, 'world', true);

    expect(update.mock.calls[0][2]).toEqual([
      { content: 'hello ', attachments: [] },
    ]);
    expect(update.mock.calls[1][2]).toEqual([
      { content: 'hello world', attachments: [] },
    ]);
  });

  it('splits oversized reasoning views across the message chain', async (): Promise<void> => {
    const view = 'line\n'.repeat(600);

    await service.showReasoning(message, view);

    const chatMessages = update.mock.calls[0][2] as Array<{
      content: string;
      attachments: unknown[];
    }>;
    expect(chatMessages.length).toBeGreaterThan(1);
    for (const chatMessage of chatMessages) {
      expect(chatMessage.content.length).toBeLessThanOrEqual(2000);
      expect(chatMessage.content.length).toBeGreaterThan(0);
    }
    const joined = chatMessages
      .map((chatMessage) => chatMessage.content)
      .join(' ');
    expect(joined.match(/line/g)?.length).toBe(600);
  });

  it('bounds status views to a single tail message', async (): Promise<void> => {
    const status = 'x'.repeat(2500);

    await service.showStatus(message, status);

    const chatMessages = update.mock.calls[0][2] as Array<{
      content: string;
      attachments: unknown[];
    }>;
    expect(chatMessages.length).toBe(1);
    expect(chatMessages[0]?.content.length).toBeLessThanOrEqual(2000);
  });

  it('clearStatus() deletes a status-only tail', async (): Promise<void> => {
    await service.showStatus(message, 'Thinking...');

    await service.clearStatus(message);

    expect(update.mock.calls[1][2]).toEqual([]);
  });

  it('clearStatus() restores accumulated answer content into the tail', async (): Promise<void> => {
    await service.reply(message, 'Existing answer.', false);
    await service.showStatus(message, 'Thinking...');

    await service.clearStatus(message);

    expect(update.mock.calls[2][2]).toEqual([
      { content: 'Existing answer.', attachments: [] },
    ]);
  });

  it('resetAccumulation() drops accumulated content but keeps the reply targets', async (): Promise<void> => {
    await service.reply(message, 'first partial', false);

    const keptReplies = await service.reply(message, 'more', false);

    service.resetAccumulation();

    const freshReplies = await service.reply(message, 'fresh answer', false);

    // The same message array is reused as the edit target...
    expect(freshReplies).toBe(keptReplies);
    // ...but the next flush starts from empty accumulation.
    expect(update.mock.calls[2][2]).toEqual([
      { content: 'fresh answer', attachments: [] },
    ]);
  });

  it('beginTurn() separates appended turns with a paragraph break', async (): Promise<void> => {
    await service.reply(message, 'First sentence.', false);
    service.beginTurn();
    service.beginTurn();
    await service.reply(message, 'Second sentence.', true);

    expect(update.mock.calls[1][2]).toEqual([
      { content: 'First sentence.\n\nSecond sentence.', attachments: [] },
    ]);
  });

  it('beginTurn() is a no-op before any content and for one trailing newline', async (): Promise<void> => {
    service.beginTurn();
    await service.reply(message, 'First line.\n', true);
    service.beginTurn();
    await service.reply(message, 'Second line.', true);

    expect(update.mock.calls[0][2]).toEqual([
      { content: 'First line.\n', attachments: [] },
    ]);
    expect(update.mock.calls[1][2]).toEqual([
      { content: 'First line.\n\nSecond line.', attachments: [] },
    ]);
  });

  it('clearState() drops both the reply targets and the accumulation', async (): Promise<void> => {
    await service.reply(message, 'first', false);

    service.clearState();

    const replies = await service.reply(message, 'fresh answer', false);

    expect(replies).toEqual([replyStub]);
    expect(update.mock.calls[1][2]).toEqual([
      { content: 'fresh answer', attachments: [] },
    ]);
  });
});
