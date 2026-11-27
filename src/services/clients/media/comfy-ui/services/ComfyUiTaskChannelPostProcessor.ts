import { IBotServiceContainer } from '../../../../IBotServiceContainer.js';
import { ILogger } from '../../../../ILogger.js';
import { getCompanionChannelNames } from '../../../../parallelization/companion-channel-utilities.js';
import { IParallelizationStrategy } from '../../../../parallelization/IParallelizationStrategy.js';
import { ITaskChannelPostProcessor } from '../../../../parallelization/ITaskChannelPostProcessor.js';
import { ResourceType } from '../../../../parallelization/ResourceType.js';
import { ITaskQueue } from '../../../../tasks/ITaskQueue.js';
import { ComfyUiClient } from '../ComfyUiClient.js';

export class ComfyUiTaskChannelPostProcessor implements ITaskChannelPostProcessor {
  readonly #comfyUiClient: ComfyUiClient;
  readonly #taskQueue: ITaskQueue;
  readonly #parallelizationStrategy: IParallelizationStrategy;

  readonly #logger: ILogger;

  constructor(services: IBotServiceContainer) {
    this.#comfyUiClient = services.comfyUiClient;
    this.#taskQueue = services.taskQueue;
    this.#parallelizationStrategy = services.parallelizationStrategy;

    this.#logger = services.getLogger('ComfyUiTaskChannelPostProcessor');
  }

  async postProcess(): Promise<void> {
    const companionChannels = getCompanionChannelNames(
      this.#parallelizationStrategy,
      ResourceType.Media,
      this.#comfyUiClient.host);

    if (companionChannels.some(channelName => this.#taskQueue.hasChannelTasks(channelName))) {
      this.#logger.info(`Skipping ComfyUI free(): a media task is still queued on ${companionChannels.join(', ')}.`);

      return;
    }

    this.#logger.info('Freeing ComfyUI memory.');

    await this.#comfyUiClient.free();
  }
}
