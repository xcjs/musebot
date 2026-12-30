import {
  ButtonInteraction,
  Client as DiscordClient,
  GatewayIntentBits,
  Message as DiscordMessage,
  MessageReaction,
  Partials,
  User,
} from 'discord.js';

import { BotInteraction } from '../enums/BotInteraction.js';
import { BotMode } from '../enums/BotMode.js';
import { IHttpExchange } from '../models/IHttpExchange.js';
import { IHttpExchangeWithAttachedData } from '../models/IHttpExchangeWithAttachedData.js';
import { AgentLoopTask } from './agent/AgentLoopTask.js';
import { AgentMediaStore } from './agent/AgentMediaStore.js';
import { ComfyUiReplyService } from './clients/chat/discord/comfy-ui/ComfyUiReplyService.js';
import { ActionRowBuilderFactory } from './clients/chat/discord/components/ActionRowBuilderFactory.js';
import { IActionRowBuilderFactory } from './clients/chat/discord/components/IActionRowBuilderFactory.js';
import { DiscordConstants } from './clients/chat/discord/enums/DiscordConstants.js';
import { DiscordAttachmentFilter } from './clients/chat/discord/filters/DiscordAttachmentFilter.js';
import { DiscordCodeBlockExtractFilter } from './clients/chat/discord/filters/DiscordCodeBlockExtractFilter.js';
import { DiscordCodeBlockSplitFilter } from './clients/chat/discord/filters/DiscordCodeBlockSplitFilter.js';
import { DiscordMarkdownTableFilter } from './clients/chat/discord/filters/DiscordMarkdownTableFilter.js';
import { DiscordMemoryInputFilter } from './clients/chat/discord/filters/DiscordMemoryInputFilter.js';
import { DiscordMessageSplitFilter } from './clients/chat/discord/filters/DiscordMessageSplitFilter.js';
import { GenerativeAgentChatClient } from './clients/chat/discord/GenerativeAgentChatClient.js';
import { GenerativeChatClient } from './clients/chat/discord/GenerativeChatClient.js';
import { GenerativeMediaChatClient } from './clients/chat/discord/GenerativeMediaChatClient.js';
import { DiscordChatMessageFactory } from './clients/chat/discord/llm/DiscordChatMessageFactory.js';
import { DiscordLlmChatMessageFactory } from './clients/chat/discord/llm/DiscordLlmChatMessageFactory.js';
import { DiscordLlmContextMessageFactory } from './clients/chat/discord/llm/DiscordLlmContextMessageFactory.js';
import { LlmReplyService } from './clients/chat/discord/llm/LlmReplyService.js';
import { LlmStreamingReplyService } from './clients/chat/discord/llm/LlmStreamingReplyService.js';
import { DiscordReplyService } from './clients/chat/discord/services/DiscordReplyService.js';
import { DiscordTypingService } from './clients/chat/discord/services/DiscordTypingService.js';
import { IChatMessageFactory } from './clients/chat/IChatMessageFactory.js';
import { IGenerativeChatClient } from './clients/chat/IGenerativeChatClient.js';
import { IInputChatMessageFilter } from './clients/chat/IInputChatMessageFilter.js';
import { IOutputChatMessageFilter } from './clients/chat/IOutputChatMessageFilter.js';
import { IReplyService } from './clients/chat/IReplyService.js';
import { ITypingService } from './clients/chat/ITypingService.js';
import { ShowHelpTask } from './clients/internal/tasks/ShowHelpTask.js';
import { AgentHelpService } from './clients/llm/help/AgentHelpService.js';
import { ChatHelpService } from './clients/llm/help/ChatHelpService.js';
import { ILlmClient } from './clients/llm/ILlmClient.js';
import { LlmClient } from './clients/llm/LlmClient.js';
import { LlmHostFlavorRegistry } from './clients/llm/LlmHostFlavorRegistry.js';
import { resolveMemoryDatabasePath } from './clients/llm/memory/memory-database-path.js';
import { MemoryService } from './clients/llm/memory/MemoryService.js';
import { ILlmRequest } from './clients/llm/models/ILlmRequest.js';
import { IStructuredRequestData } from './clients/llm/models/IStructuredRequestData.js';
import { LlmChatMessage } from './clients/llm/models/LlmChatMessage.js';
import { LlmGenerateResult } from './clients/llm/models/LlmGenerateResult.js';
import { ContextCompressionService } from './clients/llm/services/ContextCompressionService.js';
import { ContextService } from './clients/llm/services/ContextService.js';
import { IContextCompressionService } from './clients/llm/services/IContextCompressionService.js';
import { IContextMessageFactory } from './clients/llm/services/IContextMessageFactory.js';
import { IContextService } from './clients/llm/services/IContextService.js';
import { ILlmChatMessageFactory } from './clients/llm/services/ILlmChatMessageFactory.js';
import { IMemoryService } from './clients/llm/services/IMemoryService.js';
import { WebContentService } from './clients/llm/services/web/WebContentService.js';
import { WebIndexService } from './clients/llm/services/web/WebIndexService.js';
import { LlmEmbedTask } from './clients/llm/tasks/LlmEmbedTask.js';
import { LlmEmojiReactionTask } from './clients/llm/tasks/LlmEmojiReactionTask.js';
import { LlmGenerateStructuredTask } from './clients/llm/tasks/LlmGenerateStructuredTask.js';
import { LlmGenerateTask } from './clients/llm/tasks/LlmGenerateTask.js';
import { LlmMessageTask } from './clients/llm/tasks/LlmMessageTask.js';
import { ComfyUiClient } from './clients/media/comfy-ui/ComfyUiClient.js';
import { IWorkflow } from './clients/media/comfy-ui/models/IWorkflow.js';
import { IWorkflowService } from './clients/media/comfy-ui/services/IWorkflowService.js';
import { ContextualMediaMutator } from './clients/media/comfy-ui/services/workflow-mutators/ContextualMediaMutator.js';
import { ExpandPromptMutator } from './clients/media/comfy-ui/services/workflow-mutators/ExpandPromptMutator.js';
import { GuidanceScaleMutator } from './clients/media/comfy-ui/services/workflow-mutators/GuidanceScaleMutator.js';
import { IWorkflowMutator } from './clients/media/comfy-ui/services/workflow-mutators/IWorkflowMutator.js';
import { JsonMutator } from './clients/media/comfy-ui/services/workflow-mutators/JsonMutator.js';
import { MessageToMediaMutator } from './clients/media/comfy-ui/services/workflow-mutators/MessageToMediaMutator.js';
import { MessageToMusicMutator } from './clients/media/comfy-ui/services/workflow-mutators/MessageToMusicMutator.js';
import { RandomPromptMutator } from './clients/media/comfy-ui/services/workflow-mutators/RandomPromptMutator.js';
import { RetryMutator } from './clients/media/comfy-ui/services/workflow-mutators/RetryMutator.js';
import { WorkflowService } from './clients/media/comfy-ui/services/WorkflowService.js';
import { ComfyUiAttachmentTask } from './clients/media/comfy-ui/tasks/ComfyUiAttachmentTask.js';
import { ComfyUiImg2ImgInteractionTask } from './clients/media/comfy-ui/tasks/ComfyUiImg2ImgInteractionTask.js';
import { ComfyUiInteractionTask } from './clients/media/comfy-ui/tasks/ComfyUiInteractionTask.js';
import { ComfyUiMessageTask } from './clients/media/comfy-ui/tasks/ComfyUiMessageTask.js';
import { ShowDescriptionTask } from './clients/media/comfy-ui/tasks/ShowDescriptionTask.js';
import { MediaHelpService } from './clients/media/help/MediaHelpService.js';
import { ConfigurationService } from './environment-settings/ConfigurationService.js';
import { IBotConfig } from './environment-settings/IBotConfig.js';
import { IConfigurationService } from './environment-settings/IConfigurationService.js';
import { ContentTypeService } from './features/ContentTypeService.js';
import { SupportedFeature } from './features/enum/SupportedFeature.js';
import { FeatureService } from './features/FeatureService.js';
import { IContentTypeService } from './features/IContentTypeService.js';
import { IFeatureService } from './features/IFeatureService.js';
import { GlobalServiceContainer } from './GlobalServiceContainer.js';
import { IHelpService } from './help/IHelpService.js';
import { IBotServiceContainer } from './IBotServiceContainer.js';
import { IGlobalServiceContainer } from './IGlobalServiceContainer.js';
import { ILogger } from './ILogger.js';
import { Logger } from './Logger.js';
import { IParallelizationStrategy } from './parallelization/IParallelizationStrategy.js';
import { ITaskChannelPostProcessor } from './parallelization/ITaskChannelPostProcessor.js';
import { ITaskQueue } from './tasks/ITaskQueue.js';
import { BaseTask } from './tasks/models/BaseTask.js';

export class BotServiceContainer implements IBotServiceContainer {
  readonly #taskNotConfiguredError = new Error(
    'The task you are attempting to instantiate is not supported by your current configuration.'
  );

  readonly #globalServiceContainer: GlobalServiceContainer;

  get globalContainer(): IGlobalServiceContainer {
    return this.#globalServiceContainer;
  }

  readonly #configurationService: IConfigurationService;
  get configurationService(): IConfigurationService {
    return this.#configurationService;
  }

  get taskQueue(): ITaskQueue {
    return this.#globalServiceContainer.taskQueue;
  }

  get parallelizationStrategy(): IParallelizationStrategy {
    return this.#globalServiceContainer.parallelizationStrategy;
  }

  // Singletons -------------------------------------------------------------/

  readonly #featureService: IFeatureService;
  get featureService(): IFeatureService {
    return this.#featureService;
  }

  readonly #typingService: ITypingService;
  get typingService(): ITypingService {
    return this.#typingService;
  }

  readonly #discordClient: DiscordClient;
  get discordClient(): DiscordClient {
    return this.#discordClient;
  }

  readonly #generativeChatClient: IGenerativeChatClient;
  get generativeChatClient(): IGenerativeChatClient {
    return this.#generativeChatClient;
  }

  readonly #helpService: IHelpService;
  get helpService(): IHelpService {
    return this.#helpService;
  }

  readonly #workflowService: IWorkflowService;
  get workflowService(): IWorkflowService {
    return this.#workflowService;
  }

  readonly #webContentService: WebContentService;
  get webContentService(): WebContentService {
    return this.#webContentService;
  }

  #webIndexService: WebIndexService | null = null;
  get webIndexService(): WebIndexService {
    if (this.#webIndexService === null) {
      this.#webIndexService = new WebIndexService(
        resolveMemoryDatabasePath(this.#configurationService.botId),
        this.getLogger('WebIndexService')
      );
    }
    return this.#webIndexService;
  }

  #llmHostFlavorRegistry: LlmHostFlavorRegistry | null = null;
  get llmHostFlavorRegistry(): LlmHostFlavorRegistry {
    if (this.#llmHostFlavorRegistry === null) {
      this.#llmHostFlavorRegistry = new LlmHostFlavorRegistry(
        this.getLogger('LlmHostFlavorRegistry')
      );
    }
    return this.#llmHostFlavorRegistry;
  }

  readonly #agentMediaStore: AgentMediaStore;
  get agentMediaStore(): AgentMediaStore {
    return this.#agentMediaStore;
  }

  readonly #agentEventDispatchTimers = new Map<string, NodeJS.Timeout>();

  // Transients -------------------------------------------------------------/

  get contentTypeService(): IContentTypeService {
    return new ContentTypeService();
  }

  getReplyService<
    MessageType,
    ReactionType,
    AttachmentType,
    InteractionType,
  >(): IReplyService<
    MessageType,
    ReactionType,
    AttachmentType,
    InteractionType
  > {
    return new DiscordReplyService(this) as unknown as IReplyService<
      MessageType,
      ReactionType,
      AttachmentType,
      InteractionType
    >;
  }

  getWorkflowMutator(
    interactionType: BotInteraction,
    workflow: IWorkflow
  ): IWorkflowMutator {
    const mutators: IWorkflowMutator[] = [
      new ContextualMediaMutator(this),
      new GuidanceScaleMutator(this),
      new JsonMutator(this),
      new MessageToMediaMutator(this),
      new MessageToMusicMutator(this),
      new ExpandPromptMutator(this),
      new RandomPromptMutator(this),
      new RetryMutator(this),
    ];

    const supportedMutators = mutators.filter(
      (mutator) =>
        mutator.interactions.includes(interactionType) &&
        mutator.types.includes(workflow.type)
    );

    if (supportedMutators.length === 1) {
      return supportedMutators[0];
    }

    if (supportedMutators.length > 1) {
      const names = supportedMutators.map((m) => m.constructor.name).join(', ');
      throw new Error(
        `Ambiguous workflow mutator selection: ${supportedMutators.length} mutators match ` +
          `interaction '${interactionType}' and type '${workflow.type}': ${names}. ` +
          `Exactly one mutator must match.`
      );
    }

    throw this.#taskNotConfiguredError;
  }

  get comfyUiClient(): ComfyUiClient {
    return new ComfyUiClient(this);
  }

  get comfyUiReplyService(): ComfyUiReplyService {
    return new ComfyUiReplyService(this);
  }

  get llmClient(): ILlmClient {
    return new LlmClient(this);
  }

  get llmReplyService(): LlmReplyService {
    return new LlmReplyService(this);
  }

  get llmStreamingReplyService(): LlmStreamingReplyService {
    return new LlmStreamingReplyService(this);
  }

  get actionRowBuilderFactory(): IActionRowBuilderFactory {
    return new ActionRowBuilderFactory();
  }

  // Factories --------------------------------------------------------------/
  getLogger(prefix: string): ILogger {
    return new Logger(prefix, this.#configurationService.botId);
  }

  getChatMessageFilters(): IOutputChatMessageFilter[] {
    return [
      new DiscordCodeBlockExtractFilter(this),
      new DiscordMarkdownTableFilter(),
      new DiscordMessageSplitFilter(),
      new DiscordCodeBlockSplitFilter(),
      new DiscordAttachmentFilter(),
    ];
  }

  getInputChatMessageFilters<
    ChatMessageType,
  >(): IInputChatMessageFilter<ChatMessageType>[] {
    if (!this.featureService.hasFeature(SupportedFeature.LongTermMemory)) {
      return [];
    }

    return [
      new DiscordMemoryInputFilter(
        this
      ) as IInputChatMessageFilter<ChatMessageType>,
    ];
  }

  getChatMessageFactory<MessageType>(): IChatMessageFactory<MessageType> {
    return new DiscordChatMessageFactory(
      this
    ) as unknown as IChatMessageFactory<MessageType>;
  }

  #llmChatMessageFactory: ILlmChatMessageFactory<unknown> | null = null;
  getLlmChatMessageFactory<
    ChatMessageType,
  >(): ILlmChatMessageFactory<ChatMessageType> {
    if (this.#llmChatMessageFactory === null) {
      this.#llmChatMessageFactory = new DiscordLlmChatMessageFactory(this);
    }

    return this
      .#llmChatMessageFactory as ILlmChatMessageFactory<ChatMessageType>;
  }

  #memoryService: IMemoryService | null = null;
  getMemoryService(): IMemoryService {
    if (this.#memoryService === null) {
      this.#memoryService = new MemoryService(this);
    }

    return this.#memoryService;
  }

  #contextMessageFactory: IContextMessageFactory<unknown, unknown> | null =
    null;
  getContextMessageFactory<
    ChatMessageType,
    LlmMessageType,
  >(): IContextMessageFactory<ChatMessageType, LlmMessageType> {
    if (this.#contextMessageFactory === null) {
      this.#contextMessageFactory = new DiscordLlmContextMessageFactory(this);
    }

    return this.#contextMessageFactory as IContextMessageFactory<
      ChatMessageType,
      LlmMessageType
    >;
  }

  #contextService: IContextService<unknown, unknown> | null = null;
  getContextService<ChatMessageType, LlmMessageType>(): IContextService<
    ChatMessageType,
    LlmMessageType
  > {
    if (this.#contextService === null) {
      this.#contextService = new ContextService<
        ChatMessageType,
        LlmMessageType
      >(this);
    }

    return this.#contextService as IContextService<
      ChatMessageType,
      LlmMessageType
    >;
  }

  #contextCompressionService: IContextCompressionService | null = null;
  getContextCompressionService<
    ChatMessageType,
    LlmMessageType extends { role: string; content: string },
  >(): IContextCompressionService {
    if (this.#contextCompressionService === null) {
      this.#contextCompressionService = new ContextCompressionService<
        ChatMessageType,
        LlmMessageType
      >(this);
    }
    return this.#contextCompressionService;
  }

  getLlmGenerateTask(
    prompt: string,
    temperature: number | undefined
  ): BaseTask<IHttpExchange<ILlmRequest, LlmGenerateResult>> {
    if (!this.featureService.hasFeature(SupportedFeature.Txt2Txt)) {
      throw this.#taskNotConfiguredError;
    }

    return new LlmGenerateTask(this, prompt, temperature) as BaseTask<
      IHttpExchange<ILlmRequest, LlmGenerateResult>
    >;
  }

  getLlmGenerateStructuredTask<T>(
    prompt: string,
    structuredRequestData: IStructuredRequestData
  ): BaseTask<
    IHttpExchangeWithAttachedData<ILlmRequest, LlmGenerateResult, T>
  > {
    if (!this.featureService.hasFeature(SupportedFeature.Txt2Txt)) {
      throw this.#taskNotConfiguredError;
    }

    return new LlmGenerateStructuredTask<T>(
      this,
      prompt,
      structuredRequestData
    ) as BaseTask<
      IHttpExchangeWithAttachedData<ILlmRequest, LlmGenerateResult, T>
    >;
  }

  getEmbedTask(
    llmChatMessage: LlmChatMessage,
    ownerUserId?: string
  ): BaseTask<void> {
    return new LlmEmbedTask(
      this,
      llmChatMessage,
      ownerUserId
    ) as BaseTask<void>;
  }

  getEmojiReactionTask(
    reaction: MessageReaction,
    user: User
  ): BaseTask<unknown> {
    switch (this.configurationService.botFunction) {
      case BotMode.Chat:
        return new LlmEmojiReactionTask(
          this,
          reaction,
          user
        ) as BaseTask<unknown>;
      default:
        throw this.#taskNotConfiguredError;
    }
  }

  getMessageTask(message: DiscordMessage): BaseTask<unknown> {
    switch (this.configurationService.botFunction) {
      case BotMode.Chat:
        return new LlmMessageTask(this, message) as BaseTask<unknown>;
      case BotMode.Media:
        return new ComfyUiMessageTask(this, message) as BaseTask<unknown>;
      case BotMode.Agent:
        return new AgentLoopTask(this, message) as BaseTask<unknown>;
      default:
        throw this.#taskNotConfiguredError;
    }
  }

  getInteractionTask(interaction: ButtonInteraction): BaseTask<unknown> {
    switch (this.configurationService.botFunction) {
      case BotMode.Chat:
        switch (interaction.customId as BotInteraction) {
          case BotInteraction.Help:
            return new ShowHelpTask(this, interaction) as BaseTask<unknown>;
          default:
            throw this.#taskNotConfiguredError;
        }
      case BotMode.Media:
        switch (interaction.customId as BotInteraction) {
          case BotInteraction.Retry:
          case BotInteraction.GuidanceScaleMinus:
          case BotInteraction.GuidanceScalePlus:
          case BotInteraction.ExpandPrompt:
          case BotInteraction.Randomize:
            return new ComfyUiInteractionTask(
              this,
              interaction
            ) as BaseTask<unknown>;
          case BotInteraction.ShowSource:
            return new ShowDescriptionTask(
              this,
              interaction
            ) as BaseTask<unknown>;
          case BotInteraction.Help:
            return new ShowHelpTask(this, interaction) as BaseTask<unknown>;
          default:
            throw this.#taskNotConfiguredError;
        }
      default:
        throw this.#taskNotConfiguredError;
    }
  }

  getAttachmentTask(
    message: DiscordMessage,
    prompt: string
  ): BaseTask<unknown> {
    return new ComfyUiAttachmentTask(
      this,
      message,
      prompt
    ) as BaseTask<unknown>;
  }

  getCustomInteractionTask(
    interaction: ButtonInteraction,
    workflow: IWorkflow
  ): BaseTask<unknown> {
    switch (workflow.type) {
      case SupportedFeature.Img2Img:
        return new ComfyUiImg2ImgInteractionTask(
          this,
          interaction,
          workflow
        ) as BaseTask<unknown>;
      default:
        throw this.#taskNotConfiguredError;
    }
  }

  getTaskChannelPostProcessor(channelName: string): ITaskChannelPostProcessor {
    return this.#globalServiceContainer.getTaskChannelPostProcessor(
      this,
      channelName
    );
  }

  #registerAgentJobSettlementHandler(): void {
    this.taskQueue.addJobSettledHandler((job, _task) => {
      const owner = job.owner;
      if (owner === null || owner.botId !== this.#configurationService.botId) {
        return;
      }

      const conversationId = owner.channelId;
      const workspaceChannelId = owner.workspaceChannelId ?? owner.channelId;
      const handle = this.#agentMediaStore.getChannelHandle(workspaceChannelId);
      handle.unpinByJob(job.id);
      const overflow =
        job.error !== undefined && job.error.startsWith('store_overflow');
      this.#agentMediaStore.appendJobEvent(conversationId, {
        jobId: job.id,
        kind: job.kind,
        label: job.label,
        status: job.status,
        originMessageId: owner.originMessageId ?? null,
        originChannelId: owner.originChannelId ?? conversationId,
        originThreadId: owner.originThreadId ?? null,
        resultStoreIds: job.resultStoreIds,
        ...(job.error !== undefined ? { error: job.error } : {}),
        ...(overflow ? { cleanupHint: handle.cleanupNudge() } : {}),
        requester: {
          botId: owner.botId,
          channelId: conversationId,
          ...(owner.userId !== undefined ? { userId: owner.userId } : {}),
          ...(owner.username !== undefined ? { username: owner.username } : {}),
        },
      });

      if (this.#configurationService.botFunction !== BotMode.Agent) {
        return;
      }

      this.#scheduleAgentEventDispatch(conversationId);
    });
  }

  #scheduleAgentEventDispatch(
    conversationId: string,
    delayMilliseconds: number = 50
  ): void {
    const existing = this.#agentEventDispatchTimers.get(conversationId);
    if (existing !== undefined) {
      clearTimeout(existing);
    }

    const timer = setTimeout(() => {
      this.#agentEventDispatchTimers.delete(conversationId);
      void this.#dispatchPendingAgentEvents(conversationId).catch(
        (error: unknown) => {
          this.getLogger('BotServiceContainer').warn(
            `Could not dispatch follow-up agent turn for conversation ${conversationId}:`,
            error
          );
        }
      );
    }, delayMilliseconds);
    timer.unref?.();
    this.#agentEventDispatchTimers.set(conversationId, timer);
  }

  #handleAgentEventDeliveryFailure(
    conversationId: string,
    eventIds: string[]
  ): void {
    if (eventIds.length === 0) {
      return;
    }
    const maxAttempts =
      this.#configurationService.agentJobEventMaxDeliveryAttempts;
    const result = this.#agentMediaStore.recordJobEventFailure(
      conversationId,
      eventIds,
      maxAttempts
    );
    this.getLogger('BotServiceContainer').warn(
      `Job-event delivery failed in conversation ${conversationId}: ${result.retrying.length} retrying, ${result.deadLettered.length} dead-lettered (max attempts: ${maxAttempts}).`
    );
    if (result.retrying.length > 0) {
      const delayMilliseconds =
        this.#configurationService.agentJobEventRetryDelaySeconds * 1000;
      this.#scheduleAgentEventDispatch(conversationId, delayMilliseconds);
    }
  }

  async #dispatchPendingAgentEvents(conversationId: string): Promise<void> {
    const pending = this.#agentMediaStore.peekJobEvents(conversationId);
    const latest = pending[pending.length - 1];
    if (latest === undefined) {
      return;
    }

    const targetThread =
      latest.originThreadId ?? latest.originChannelId ?? conversationId;
    const group = pending.filter(
      (event) =>
        (event.originThreadId ?? event.originChannelId ?? conversationId) ===
        targetThread
    );

    await this.#dispatchAgentEventTurn(
      latest.jobId,
      conversationId,
      latest.originChannelId ?? conversationId,
      latest.originMessageId ?? null,
      latest.originThreadId ?? null,
      group.map((event) => event.id)
    );
  }

  async #dispatchAgentEventTurn(
    jobId: string,
    conversationId: string,
    originChannelId: string,
    originMessageId: string | null,
    originThreadId: string | null,
    eventIds: string[]
  ): Promise<void> {
    if (originMessageId === null) {
      this.#handleAgentEventDeliveryFailure(conversationId, eventIds);
      return;
    }

    try {
      const channel = await this.#discordClient.channels.fetch(originChannelId);
      if (channel === null) {
        this.#handleAgentEventDeliveryFailure(conversationId, eventIds);
        return;
      }
      const message = await (
        channel as unknown as {
          messages?: { fetch(id: string): Promise<DiscordMessage> };
        }
      ).messages?.fetch(originMessageId);
      if (message === undefined) {
        this.#handleAgentEventDeliveryFailure(conversationId, eventIds);
        return;
      }
      const processedIds = new Set(eventIds);
      const task = new AgentLoopTask(this, message, {
        eventTurn: true,
        eventThreadId: originThreadId,
        eventConversationId: conversationId,
        eventIds,
        onEventTurnComplete: (): void => {
          const remaining = this.#agentMediaStore.peekJobEvents(conversationId);
          if (remaining.some((event) => !processedIds.has(event.id))) {
            this.#scheduleAgentEventDispatch(conversationId);
          }
        },
        onEventDeliveryFailed: (failedEventIds: string[]): void => {
          this.#handleAgentEventDeliveryFailure(conversationId, failedEventIds);
        },
      }) as BaseTask<unknown>;
      this.taskQueue.add(task);
    } catch (error) {
      this.getLogger('BotServiceContainer').warn(
        `Could not fetch origin message for job ${jobId}; the job_event remains in the conversation inbox for the next agent turn:`,
        error
      );
      this.#handleAgentEventDeliveryFailure(conversationId, eventIds);
    }
  }

  constructor(globalContainer: GlobalServiceContainer, botConfig: IBotConfig) {
    this.#globalServiceContainer = globalContainer;
    this.#configurationService = new ConfigurationService(botConfig);
    this.#agentMediaStore = new AgentMediaStore(
      this.#configurationService,
      this.getLogger('AgentMediaStore')
    );
    this.#registerAgentJobSettlementHandler();
    this.#workflowService = new WorkflowService(
      this.getLogger('WorkflowService'),
      botConfig.botId
    );
    this.#webContentService = new WebContentService(
      this.getLogger('WebContentService')
    );
    this.#featureService = new FeatureService(this);
    this.#typingService = new DiscordTypingService(this);

    this.#discordClient = new DiscordClient({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildMessageReactions,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.DirectMessages,
        GatewayIntentBits.MessageContent,
      ],
      allowedMentions: { users: [], roles: [], repliedUser: false },
      partials: [Partials.Message, Partials.Channel, Partials.Reaction],
      shards: DiscordConstants.ShardCountAuto,
    });

    switch (this.configurationService.botFunction) {
      case BotMode.Chat:
        this.#helpService = new ChatHelpService(this);
        this.#generativeChatClient = new GenerativeChatClient(this);
        break;
      case BotMode.Media:
        this.#helpService = new MediaHelpService(this);
        this.#generativeChatClient = new GenerativeMediaChatClient(this);
        break;
      case BotMode.Agent:
        this.#helpService = new AgentHelpService(this);
        this.#generativeChatClient = new GenerativeAgentChatClient(this);
        break;
      default:
        throw new Error('An invalid BotMode was selected.');
    }
  }
}
