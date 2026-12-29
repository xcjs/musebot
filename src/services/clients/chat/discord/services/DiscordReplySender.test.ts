import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import type { BaseMessageOptions } from 'discord.js';
import { Message } from 'discord.js';

import type { IBotServiceContainer } from '../../../../IBotServiceContainer.js';
import type { ILogger } from '../../../../ILogger.js';
import { TerminalTaskError } from '../../../../tasks/TerminalTaskError.js';
import { DiscordReplySender } from './DiscordReplySender.js';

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
    configurationService: { errorMessage: 'An error occurred' },
    getLogger: () => createMockLogger(),
  } as unknown as IBotServiceContainer;
}

type EditMock = jest.Mock<(payload: unknown) => Promise<unknown>>;

function createEditMessage(edit: EditMock): Message {
  return Object.assign(Object.create(Message.prototype), {
    id: 'reply-1',
    content: 'streamed content',
    components: [],
    edit,
  }) as unknown as Message;
}

describe('DiscordReplySender.reply() edit path', () => {
  let sender: DiscordReplySender;
  let reply: BaseMessageOptions;

  beforeEach((): void => {
    sender = new DiscordReplySender(createMockServices());

    reply = { content: 'fragment', files: [], components: [] };
  });

  afterEach((): void => {
    jest.clearAllMocks();
  });

  it('throws a TerminalTaskError when the edit finds the reply message deleted', async (): Promise<void> => {
    const error = Object.assign(new Error('Unknown Message'), { code: 10008 });
    const interaction = createEditMessage(
      jest.fn<(payload: unknown) => Promise<unknown>>().mockRejectedValue(error)
    );

    try {
      await sender.reply(interaction, reply, true);
      throw new Error('should have thrown');
    } catch (thrown) {
      expect(thrown).toBeInstanceOf(TerminalTaskError);
      expect((thrown as TerminalTaskError).cause).toBe(error);
    }
  });

  it('passes edit errors through unchanged when they are not unknown-message errors', async (): Promise<void> => {
    const original = new Error('network down');
    const interaction = createEditMessage(
      jest
        .fn<(payload: unknown) => Promise<unknown>>()
        .mockRejectedValue(original)
    );

    try {
      await sender.reply(interaction, reply, true);
      throw new Error('should have thrown');
    } catch (thrown) {
      expect(thrown).toBe(original);
    }
  });

  it('edits the message using its cached content on success', async (): Promise<void> => {
    const edit = jest
      .fn<(payload: unknown) => Promise<unknown>>()
      .mockResolvedValue(undefined);
    const interaction = createEditMessage(edit);

    await sender.reply(interaction, reply, true);

    expect(edit).toHaveBeenCalledWith({
      content: 'streamed content',
      files: [],
      components: [],
    });
  });
});
