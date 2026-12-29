import { ChatInputCommandInteraction, PermissionFlagsBits } from 'discord.js';

import { IBotServiceContainer } from '../../../../IBotServiceContainer.js';
import { ILogger } from '../../../../ILogger.js';

export const RESTART_REPLY_DELAY_MS = 250;

export interface IRestartCommandHandlerOptions {
  readonly restart?: () => void;
  readonly scheduleRestart?: (callback: () => void, delayMs: number) => void;
}

export class RestartCommandHandler {
  readonly #logger: ILogger;
  readonly #restart: () => void;
  readonly #scheduleRestart: (callback: () => void, delayMs: number) => void;

  constructor(
    services: IBotServiceContainer,
    options: IRestartCommandHandlerOptions = {}
  ) {
    this.#logger = services.getLogger('RestartCommandHandler');
    this.#restart =
      options.restart ??
      ((): void => {
        process.exit(0);
      });
    this.#scheduleRestart =
      options.scheduleRestart ??
      ((callback: () => void, delayMs: number): void => {
        setTimeout(callback, delayMs);
      });
  }

  async handle(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!this.#canRestart(interaction)) {
      await interaction.editReply(
        'Only the server owner or an administrator can restart Musebot.'
      );
      return;
    }

    await interaction.editReply('Restarting Musebot...');
    this.#logger.info(
      `Restart requested by user ${interaction.user.id} in guild ${interaction.guildId ?? 'unknown'}.`
    );
    this.#scheduleRestart((): void => {
      this.#restart();
    }, RESTART_REPLY_DELAY_MS);
  }

  #canRestart(interaction: ChatInputCommandInteraction): boolean {
    if (interaction.guildId === null || interaction.guild === null) {
      return false;
    }

    if (interaction.guild.ownerId === interaction.user.id) {
      return true;
    }

    return (
      interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) ===
      true
    );
  }
}
