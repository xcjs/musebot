// The agent Discord client (Decision 17: conversations live in the bot's
// configured channels; Decision 13: reactive-only posture). Mirrors
// GenerativeChatClient's plumbing minus the chat-mode media-attach hook:
// messages dispatch to AgentLoopTask; typing; passive memory embedding
// reused; /memory slash command registration stays mode-agnostic.

import {
  Attachment,
  Client as DiscordClient,
  Events,
  Message as DiscordMessage,
  MessageReaction,
  TextChannel,
} from 'discord.js';

import { AgentLoopTask } from '../../../agent/AgentLoopTask.js';
import { IConfigurationService } from '../../../environment-settings/IConfigurationService.js';
import { SupportedFeature } from '../../../features/enum/SupportedFeature.js';
import { IFeatureService } from '../../../features/IFeatureService.js';
import { IBotServiceContainer } from '../../../IBotServiceContainer.js';
import { ITaskQueue } from '../../../tasks/ITaskQueue.js';
import { BaseTask } from '../../../tasks/models/BaseTask.js';
import { LlmMessage } from '../../llm/models/LlmMessage.js';
import { IContextMessageFactory } from '../../llm/services/IContextMessageFactory.js';
import { IContextService } from '../../llm/services/IContextService.js';
import { ILlmChatMessageFactory } from '../../llm/services/ILlmChatMessageFactory.js';
import { IMemoryService } from '../../llm/services/IMemoryService.js';
import { IReplyService } from '../IReplyService.js';
import { ITypingService } from '../ITypingService.js';
import { BaseDiscordClient } from './BaseDiscordClient.js';
import { MemoryCommandHandler } from './commands/MemoryCommandHandler.js';
import { RestartCommandHandler } from './commands/RestartCommandHandler.js';
import { DiscordAttachmentService } from './services/DiscordAttachmentService.js';

export class GenerativeAgentChatClient extends BaseDiscordClient {
  readonly #services: IBotServiceContainer;

  readonly #configurationService: IConfigurationService;
  readonly #discordClient: DiscordClient;
  readonly #contextMessageFactory: IContextMessageFactory<
    DiscordMessage,
    LlmMessage
  >;
  readonly #contextService: IContextService<DiscordMessage, LlmMessage>;
  readonly #typingService: ITypingService;
  readonly #replyService: IReplyService<
    DiscordMessage,
    MessageReaction,
    Attachment,
    DiscordMessage
  >;
  readonly #taskQueue: ITaskQueue;
  readonly #memoryService: IMemoryService;
  readonly #llmChatMessageFactory: ILlmChatMessageFactory<DiscordMessage>;
  readonly #featureService: IFeatureService;
  readonly #attachmentService: DiscordAttachmentService;

  constructor(services: IBotServiceContainer) {
    super(services);
    this.logger = services.getLogger('GenerativeAgentChatClient');

    this.#services = services;
    this.#configurationService = services.configurationService;
    this.#contextMessageFactory = services.getContextMessageFactory<
      DiscordMessage,
      LlmMessage
    >();
    this.#contextService = services.getContextService<
      DiscordMessage,
      LlmMessage
    >();
    this.#discordClient = services.discordClient;
    this.#typingService = services.typingService;
    this.#replyService = services.getReplyService();
    this.#taskQueue = services.taskQueue;
    this.#memoryService = services.getMemoryService();
    this.#llmChatMessageFactory =
      services.getLlmChatMessageFactory<DiscordMessage>();
    this.#featureService = services.featureService;
    this.#attachmentService = new DiscordAttachmentService();

    const systemPrompt = this.#configurationService.llmSystemPrompt;
    this.#contextService.addContext([
      this.#contextMessageFactory.fromSystemPrompt(systemPrompt, null, true),
    ]);

    this.#registerEvents();
  }

  #registerEvents(): void {
    this.#discordClient.once(
      Events.ClientReady,
      (event) => void this.onClientReady.call(this, event)
    );
    this.#discordClient.on(
      Events.MessageCreate,
      (message) => void this.#onMessageCreate.call(this, message)
    );
    this.#discordClient.on(
      Events.InteractionCreate,
      (interaction) =>
        void this.#onSlashCommand.call(
          this,
          interaction as import('discord.js').ChatInputCommandInteraction
        )
    );
  }

  async #onMessageCreate(message: DiscordMessage): Promise<void> {
    this.logger.info(
      `Discord message created. ${message.author.displayName} (${message.author.username}): "${message.content}"`
    );

    this.#storeMessagePassively(message);

    if (!this.#replyService.shouldReply(message, null)) {
      return;
    }

    if (
      message.guildId !== null &&
      !this.#cachedChannelIds.some((id) => id === message.channelId)
    ) {
      if (
        message.channel instanceof TextChannel &&
        message.channel.topic !== null &&
        message.channel.topic.length > 0
      ) {
        this.#contextService.addContext([
          this.#contextMessageFactory.fromSystemPrompt(
            message.channel.topic,
            message.channelId,
            false
          ),
        ]);
      }
      this.#cachedChannelIds.push(message.channelId);
    }

    this.logger.info('Dispatching agent task...');
    const agentTask = new AgentLoopTask(
      this.#services,
      message
    ) as BaseTask<unknown>;
    this.#taskQueue.add(agentTask);
    await this.#typingService.startTyping(message);
  }

  #cachedChannelIds: string[] = [];

  #storeMessagePassively(message: DiscordMessage): void {
    if (!this.#memoryService.isEnabled) {
      return;
    }

    if (message.author.bot) {
      return;
    }

    if (message.guild === null) {
      return;
    }

    if (
      this.#configurationService.discordChannelsDisallowed.includes(
        message.channel.id
      )
    ) {
      return;
    }

    if (
      this.#configurationService.discordChannels.length > 0 &&
      !this.#configurationService.discordChannels.includes(message.channel.id)
    ) {
      return;
    }

    const hasText = message.content.trim().length > 0;
    const hasImages =
      this.#featureService.hasFeature(SupportedFeature.Vision) &&
      this.#attachmentService.getImageAttachments(message).length > 0;

    if (!hasText && !hasImages) {
      return;
    }

    const llmChatMessage = this.#llmChatMessageFactory.create(message);
    const embedTask = this.#services.getEmbedTask(llmChatMessage);
    this.#taskQueue.add(embedTask);
  }

  async #onSlashCommand(
    interaction: import('discord.js').ChatInputCommandInteraction
  ): Promise<void> {
    if (!interaction.isChatInputCommand()) {
      return;
    }

    this.logger.info(
      'Beginning slash command response:',
      interaction.commandName
    );

    try {
      await interaction.deferReply();
    } catch (error) {
      this.logger.error(
        'An error occurred while deferring a slash command reply:',
        error
      );
    }

    if (interaction.commandName === 'memory') {
      await new MemoryCommandHandler(this.#services).handle(interaction);
      return;
    }

    if (interaction.commandName === 'restart') {
      await new RestartCommandHandler(this.#services).handle(interaction);
      return;
    }

    this.logger.warn(
      'An unknown slash command was passed:',
      interaction.commandName
    );
    await interaction.editReply('Unknown command.');
  }
}
