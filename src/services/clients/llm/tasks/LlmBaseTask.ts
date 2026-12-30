import {
  Attachment,
  Message as DiscordMessage,
  MessageReaction,
} from 'discord.js';

import { IConfigurationService } from '../../../environment-settings/IConfigurationService.js';
import { IBotServiceContainer } from '../../../IBotServiceContainer.js';
import { ResourceType } from '../../../parallelization/ResourceType.js';
import { BaseTask } from '../../../tasks/models/BaseTask.js';
import { LlmReplyService } from '../../chat/discord/llm/LlmReplyService.js';
import { LlmStreamingReplyService } from '../../chat/discord/llm/LlmStreamingReplyService.js';
import { IReplyService } from '../../chat/IReplyService.js';
import { ILlmClient } from '../ILlmClient.js';
import { LlmMessage } from '../models/LlmMessage.js';
import { IContextMessageFactory } from '../services/IContextMessageFactory.js';
import { IContextService } from '../services/IContextService.js';

export abstract class LlmBaseTask<T> extends BaseTask<T> {
  override get taskChannel(): string {
    return this.parallelizationStrategy.getTaskChannel(
      this.resourceType,
      this.isChild,
      this.llmClient.host
    );
  }

  override get resourceType(): ResourceType {
    return ResourceType.LargeLanguageModel;
  }

  readonly configurationService: IConfigurationService;
  readonly llmClient: ILlmClient;
  readonly contextMessageFactory: IContextMessageFactory<
    DiscordMessage,
    LlmMessage
  >;
  readonly contextService: IContextService<DiscordMessage, LlmMessage>;
  readonly llmReplyService: LlmReplyService;
  readonly llmStreamingReplyService: LlmStreamingReplyService;
  readonly replyService: IReplyService<
    DiscordMessage,
    MessageReaction,
    Attachment,
    DiscordMessage
  >;
  constructor(services: IBotServiceContainer) {
    super(services);

    this.configurationService = services.configurationService;
    this.llmClient = services.llmClient;
    this.contextMessageFactory = services.getContextMessageFactory<
      DiscordMessage,
      LlmMessage
    >();
    this.contextService = services.getContextService<
      DiscordMessage,
      LlmMessage
    >();
    this.llmReplyService = services.llmReplyService;
    this.llmStreamingReplyService = services.llmStreamingReplyService;
    this.replyService = services.getReplyService();
  }

  override async process(): Promise<void> {
    await super.process();
  }

  override async postProcess(): Promise<void> {
    await super.postProcess();
  }
}
