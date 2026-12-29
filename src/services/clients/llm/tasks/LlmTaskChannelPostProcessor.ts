import { IBotServiceContainer } from '../../../IBotServiceContainer.js';
import { ILogger } from '../../../ILogger.js';
import { hasCompanionChannelTasks } from '../../../parallelization/companion-channel-utilities.js';
import { IParallelizationStrategy } from '../../../parallelization/IParallelizationStrategy.js';
import { ITaskChannelPostProcessor } from '../../../parallelization/ITaskChannelPostProcessor.js';
import { ResourceType } from '../../../parallelization/ResourceType.js';
import { ITaskQueue } from '../../../tasks/ITaskQueue.js';
import { ILlmClient } from '../ILlmClient.js';

export class LlmTaskChannelPostProcessor implements ITaskChannelPostProcessor {
  readonly #llmClient: ILlmClient;
  readonly #taskQueue: ITaskQueue;
  readonly #parallelizationStrategy: IParallelizationStrategy;

  readonly #logger: ILogger;

  constructor(services: IBotServiceContainer) {
    this.#llmClient = services.llmClient;
    this.#taskQueue = services.taskQueue;
    this.#parallelizationStrategy = services.parallelizationStrategy;

    this.#logger = services.getLogger('LlmTaskChannelPostProcessor');
  }

  async postProcess(): Promise<void> {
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

      return;
    }

    this.#logger.info('Freeing LLM memory.');

    await this.#llmClient.free();
  }
}
