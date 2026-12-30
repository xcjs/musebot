import { describe, expect, it, jest } from '@jest/globals';
import { ChatInputCommandInteraction, PermissionFlagsBits } from 'discord.js';

import type { IBotServiceContainer } from '../../../../IBotServiceContainer.js';
import {
  RESTART_REPLY_DELAY_MS,
  RestartCommandHandler,
} from './RestartCommandHandler.js';

interface TestInteractionOptions {
  readonly userId?: string;
  readonly ownerId?: string;
  readonly isAdmin?: boolean;
  readonly directMessage?: boolean;
  readonly memberPermissionsNull?: boolean;
}

function createInteraction(options: TestInteractionOptions = {}): {
  readonly interaction: ChatInputCommandInteraction;
  readonly editReply: jest.Mock<(content: string) => Promise<void>>;
} {
  const editReply = jest.fn((_content: string): Promise<void> =>
    Promise.resolve()
  );
  const interaction = {
    guildId: options.directMessage === true ? null : 'guild-1',
    guild:
      options.directMessage === true
        ? null
        : { ownerId: options.ownerId ?? 'owner-1' },
    user: { id: options.userId ?? 'user-1', tag: 'tester#0001' },
    memberPermissions:
      options.memberPermissionsNull === true
        ? null
        : {
            has: jest.fn(
              (permission: bigint): boolean =>
                options.isAdmin === true &&
                permission === PermissionFlagsBits.Administrator
            ),
          },
    editReply,
  } as unknown as ChatInputCommandInteraction;

  return { interaction, editReply };
}

function createServices(): IBotServiceContainer {
  return {
    getLogger: () => ({
      debug: jest.fn(),
      info: jest.fn(),
      success: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      fatal: jest.fn(),
    }),
  } as unknown as IBotServiceContainer;
}

describe('RestartCommandHandler', () => {
  it('allows the server owner to schedule a restart after replying', async (): Promise<void> => {
    const { interaction, editReply } = createInteraction({
      userId: 'owner-1',
      ownerId: 'owner-1',
    });
    const restart = jest.fn();
    const scheduleRestart =
      jest.fn<(callback: () => void, delayMs: number) => void>();
    const handler = new RestartCommandHandler(createServices(), {
      restart,
      scheduleRestart,
    });

    await handler.handle(interaction);

    expect(editReply).toHaveBeenCalledWith('Restarting Musebot...');
    expect(scheduleRestart).toHaveBeenCalledWith(
      expect.any(Function),
      RESTART_REPLY_DELAY_MS
    );
    expect(restart).not.toHaveBeenCalled();

    const [callback] = scheduleRestart.mock.calls[0];
    callback();

    expect(restart).toHaveBeenCalledTimes(1);
  });

  it('allows a server administrator to schedule a restart', async (): Promise<void> => {
    const { interaction, editReply } = createInteraction({
      userId: 'admin-1',
      ownerId: 'owner-1',
      isAdmin: true,
    });
    const restart = jest.fn();
    const scheduleRestart =
      jest.fn<(callback: () => void, delayMs: number) => void>();
    const handler = new RestartCommandHandler(createServices(), {
      restart,
      scheduleRestart,
    });

    await handler.handle(interaction);

    expect(editReply).toHaveBeenCalledWith('Restarting Musebot...');
    expect(scheduleRestart).toHaveBeenCalledTimes(1);
    scheduleRestart.mock.calls[0][0]();
    expect(restart).toHaveBeenCalledTimes(1);
  });

  it('rejects members who are neither the server owner nor an administrator', async (): Promise<void> => {
    const { interaction, editReply } = createInteraction({
      userId: 'member-1',
      ownerId: 'owner-1',
      isAdmin: false,
    });
    const restart = jest.fn();
    const scheduleRestart =
      jest.fn<(callback: () => void, delayMs: number) => void>();
    const handler = new RestartCommandHandler(createServices(), {
      restart,
      scheduleRestart,
    });

    await handler.handle(interaction);

    expect(editReply).toHaveBeenCalledWith(
      'Only the server owner or an administrator can restart Musebot.'
    );
    expect(scheduleRestart).not.toHaveBeenCalled();
    expect(restart).not.toHaveBeenCalled();
  });

  it('rejects members when guild permissions are unavailable', async (): Promise<void> => {
    const { interaction, editReply } = createInteraction({
      userId: 'member-1',
      ownerId: 'owner-1',
      memberPermissionsNull: true,
    });
    const restart = jest.fn();
    const scheduleRestart =
      jest.fn<(callback: () => void, delayMs: number) => void>();
    const handler = new RestartCommandHandler(createServices(), {
      restart,
      scheduleRestart,
    });

    await handler.handle(interaction);

    expect(editReply).toHaveBeenCalledWith(
      'Only the server owner or an administrator can restart Musebot.'
    );
    expect(scheduleRestart).not.toHaveBeenCalled();
  });

  it('rejects direct messages', async (): Promise<void> => {
    const { interaction, editReply } = createInteraction({
      userId: 'owner-1',
      ownerId: 'owner-1',
      directMessage: true,
    });
    const restart = jest.fn();
    const scheduleRestart =
      jest.fn<(callback: () => void, delayMs: number) => void>();
    const handler = new RestartCommandHandler(createServices(), {
      restart,
      scheduleRestart,
    });

    await handler.handle(interaction);

    expect(editReply).toHaveBeenCalledWith(
      'Only the server owner or an administrator can restart Musebot.'
    );
    expect(scheduleRestart).not.toHaveBeenCalled();
    expect(restart).not.toHaveBeenCalled();
  });
});
