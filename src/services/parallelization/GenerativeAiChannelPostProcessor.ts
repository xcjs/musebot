import { ILlmClient } from '../clients/llm/ILlmClient.js';
import { ComfyUiClient } from '../clients/media/comfy-ui/ComfyUiClient.js';
import { SupportedFeature } from '../features/enum/SupportedFeature.js';
import { IFeatureService } from '../features/IFeatureService.js';
import { IBotServiceContainer } from '../IBotServiceContainer.js';
import { ILogger } from '../ILogger.js';
import { ITaskQueue } from '../tasks/ITaskQueue.js';
import type { BaseTask } from '../tasks/models/BaseTask.js';
import { hasCompanionChannelTasks } from './companion-channel-utilities.js';
import { IParallelizationStrategy } from './IParallelizationStrategy.js';
import { ITaskChannelPostProcessor } from './ITaskChannelPostProcessor.js';
import { ResourceType } from './ResourceType.js';

export class GenerativeAiChannelPostProcessor implements ITaskChannelPostProcessor {
  readonly #featureService: IFeatureService;
  readonly #llmClient: ILlmClient;
  readonly #comfyUiClient: ComfyUiClient;
  readonly #taskQueue: ITaskQueue;
  readonly #parallelizationStrategy: IParallelizationStrategy;

  readonly #channelHostname: string | null;

  readonly #logger: ILogger;

  constructor(
    services: IBotServiceContainer,
    channelHostname: string | null = null
  ) {
    this.#featureService = services.featureService;
    this.#llmClient = services.llmClient;
    this.#comfyUiClient = services.comfyUiClient;
    this.#taskQueue = services.taskQueue;
    this.#parallelizationStrategy = services.parallelizationStrategy;

    this.#channelHostname = channelHostname;

    this.#logger = services.getLogger('GenerativeAiChannelPostProcessor');
  }

  async beforeNextTask(nextTask: BaseTask<unknown>): Promise<void> {
    if (nextTask.resourceType === ResourceType.Media) {
      if (
        this.#featureService.hasFeature(SupportedFeature.Txt2Txt) &&
        this.#matchesChannelHostname(this.#llmClient.host.hostname) &&
        !this.#hasOtherCompanionChannelTasks(
          ResourceType.LargeLanguageModel,
          this.#llmClient.host,
          nextTask.taskChannel
        )
      ) {
        await this.#llmClient.free();
      }
      return;
    }

    if (
      nextTask.resourceType === ResourceType.LargeLanguageModel &&
      this.#hasMediaFeature() &&
      this.#matchesChannelHostname(this.#comfyUiClient.host.hostname) &&
      !this.#hasOtherCompanionChannelTasks(
        ResourceType.Media,
        this.#comfyUiClient.host,
        nextTask.taskChannel
      )
    ) {
      await this.#comfyUiClient.free();
    }
  }

  #hasOtherCompanionChannelTasks(
    resourceType: ResourceType,
    resourceUrl: URL,
    ownChannelName: string
  ): boolean {
    return [
      this.#parallelizationStrategy.getTaskChannel(
        resourceType,
        false,
        resourceUrl
      ),
      this.#parallelizationStrategy.getTaskChannel(
        resourceType,
        true,
        resourceUrl
      ),
    ]
      .filter((name) => name !== ownChannelName)
      .some(
        (name) =>
          this.#taskQueue.isChannelActive(name) ||
          this.#taskQueue.hasChannelTasks(name)
      );
  }

  async postProcess(): Promise<void> {
    this.#logger.info('Running LLM and ComfyUI post-processors.');

    if (this.#hasMediaFeature()) {
      if (this.#matchesChannelHostname(this.#comfyUiClient.host.hostname)) {
        if (
          hasCompanionChannelTasks(
            this.#taskQueue,
            this.#parallelizationStrategy,
            ResourceType.Media,
            this.#comfyUiClient.host
          )
        ) {
          this.#logger.info(
            `Skipping ComfyUI free(): a media task is still queued for ${this.#comfyUiClient.host.hostname}.`
          );
        } else {
          await this.#comfyUiClient.free();
        }
      } else {
        this.#logger.info(
          `Skipping ComfyUI free(): this channel is scoped to '${this.#channelHostname}' but the ComfyUI host is ${this.#comfyUiClient.host.hostname}.`
        );
      }
    }

    if (this.#featureService.hasFeature(SupportedFeature.Txt2Txt)) {
      if (this.#matchesChannelHostname(this.#llmClient.host.hostname)) {
        if (
          hasCompanionChannelTasks(
            this.#taskQueue,
            this.#parallelizationStrategy,
            ResourceType.LargeLanguageModel,
            this.#llmClient.host
          )
        ) {
          this.#logger.info(
            `Skipping LLM free(): an LLM task is still queued for ${this.#llmClient.host.hostname}.`
          );
        } else {
          await this.#llmClient.free();
        }
      } else {
        this.#logger.info(
          `Skipping LLM free(): this channel is scoped to '${this.#channelHostname}' but the LLM host is ${this.#llmClient.host.hostname}.`
        );
      }
    }
  }

  #hasMediaFeature(): boolean {
    return (
      this.#featureService.hasFeature(SupportedFeature.Txt2Audio) ||
      this.#featureService.hasFeature(SupportedFeature.Txt2Img) ||
      this.#featureService.hasFeature(SupportedFeature.ContextualImg2Img) ||
      this.#featureService.hasFeature(SupportedFeature.Img2Img) ||
      this.#featureService.hasFeature(SupportedFeature.Img2Vid) ||
      this.#featureService.hasFeature(SupportedFeature.Txt2Music) ||
      this.#featureService.hasFeature(SupportedFeature.Txt2Vid)
    );
  }

  #matchesChannelHostname(hostname: string): boolean {
    return this.#channelHostname === null || this.#channelHostname === hostname;
  }
}
