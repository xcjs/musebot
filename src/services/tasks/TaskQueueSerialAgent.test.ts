import { describe, expect, it, jest } from '@jest/globals';

import {
  createMockGlobalContainer,
  createMockLogger,
  createMockServiceContainer,
  MockContainer,
} from '../../test-utils/mockBotServiceContainer.js';
import { ComfyUiBaseTask } from '../clients/media/comfy-ui/tasks/ComfyUiBaseTask.js';
import { SupportedFeature } from '../features/enum/SupportedFeature.js';
import { GenerativeAiChannelPostProcessor } from '../parallelization/GenerativeAiChannelPostProcessor.js';
import { ResourceType } from '../parallelization/ResourceType.js';
import { SerialStrategy } from '../parallelization/SerialStrategy.js';
import { TaskPriority } from './enums/TaskPriority.js';
import { BaseTask } from './models/BaseTask.js';
import { TaskQueue } from './TaskQueue.js';

class SerialTestTask extends BaseTask<unknown> {
  readonly #channelName: string;
  readonly #taskResourceType: ResourceType;
  readonly #onProcess: () => Promise<void>;

  constructor(
    services: MockContainer,
    channelName: string,
    taskResourceType: ResourceType,
    onProcess: () => Promise<void>
  ) {
    super(services);
    this.#channelName = channelName;
    this.#taskResourceType = taskResourceType;
    this.#onProcess = onProcess;
  }

  get taskChannel(): string {
    return this.#channelName;
  }

  override get resourceType(): ResourceType {
    return this.#taskResourceType;
  }

  override process(): Promise<void> {
    return this.#onProcess();
  }
}

class BackgroundSerialTestTask extends SerialTestTask {
  override get taskPriority(): TaskPriority {
    return TaskPriority.Background;
  }
}

class SerialMediaTestTask extends ComfyUiBaseTask {
  readonly #onProcess: () => Promise<void>;

  constructor(services: MockContainer, onProcess: () => Promise<void>) {
    super(services);
    this.#onProcess = onProcess;
  }

  override async process(): Promise<void> {
    await this.#onProcess();
  }
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 200; i++) {
    await Promise.resolve();
  }
};

describe('TaskQueue serial agent transitions', () => {
  it('unloads the LLM before a queued render starts even when a background LLM task is queued behind it', async () => {
    const logger = createMockLogger();
    const globalServices = createMockGlobalContainer({ logger });
    const queue = new TaskQueue(globalServices);
    const strategy = new SerialStrategy(false);
    const events: string[] = [];
    const llmFree = jest.fn((): Promise<boolean> => {
      events.push('llm-free');
      return Promise.resolve(true);
    });
    const comfyFree = jest.fn((): Promise<boolean> => {
      events.push('comfy-free');
      return Promise.resolve(true);
    });
    const botServices = createMockServiceContainer({ logger });

    let postProcessor: GenerativeAiChannelPostProcessor | null = null;
    Object.assign(botServices, {
      configurationService: {
        ...botServices.configurationService,
        taskQueueStrategy: 'serial',
      },
      featureService: {
        hasFeature: (feature: SupportedFeature): boolean =>
          feature === SupportedFeature.Txt2Txt ||
          feature === SupportedFeature.Txt2Img,
      },
      llmClient: {
        host: new URL('https://llm.test/v1'),
        free: llmFree,
      },
      comfyUiClient: {
        host: new URL('https://comfy.test'),
        free: comfyFree,
      },
      parallelizationStrategy: strategy,
      taskQueue: queue,
      getTaskChannelPostProcessor: (): GenerativeAiChannelPostProcessor => {
        postProcessor ??= new GenerativeAiChannelPostProcessor(
          botServices,
          null
        );
        return postProcessor;
      },
    });

    const llmChannel = strategy.getTaskChannel(
      ResourceType.LargeLanguageModel,
      false,
      new URL('https://llm.test/v1')
    );
    const mediaChannel = strategy.getTaskChannel(
      ResourceType.Media,
      false,
      new URL('https://comfy.test')
    );
    expect(llmChannel).toBe('GenerativeAI');
    expect(mediaChannel).toBe('GenerativeAI');

    let releaseLlm: () => void = () => {};
    const llmGate = new Promise<void>((resolve) => {
      releaseLlm = resolve;
    });
    const llmTask = new SerialTestTask(
      botServices,
      llmChannel,
      ResourceType.LargeLanguageModel,
      async () => {
        events.push('llm-start');
        await llmGate;
        events.push('llm-end');
      }
    );
    const renderTask = new SerialMediaTestTask(
      botServices,
      (): Promise<void> => {
        events.push('render-start');
        events.push('render-end');
        return Promise.resolve();
      }
    );
    const embedTask = new BackgroundSerialTestTask(
      botServices,
      llmChannel,
      ResourceType.LargeLanguageModel,
      (): Promise<void> => {
        events.push('embed-start');
        events.push('embed-end');
        return Promise.resolve();
      }
    );

    queue.add(llmTask);
    await flush();
    expect(events).toEqual(['llm-start']);

    queue.add(renderTask as unknown as BaseTask<unknown>);
    queue.add(embedTask);
    releaseLlm();
    await flush();

    const llmEnd = events.indexOf('llm-end');
    const llmFreeBeforeRender = events.indexOf('llm-free');
    const renderStart = events.indexOf('render-start');
    const embedStart = events.indexOf('embed-start');

    expect(renderStart).toBeGreaterThan(llmEnd);
    expect(embedStart).toBeGreaterThan(events.indexOf('render-end'));
    expect(llmFreeBeforeRender).toBeGreaterThan(llmEnd);
    expect(llmFreeBeforeRender).toBeLessThan(renderStart);
  });
});
