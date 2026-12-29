import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';

import type { IBotServiceContainer } from '../../../IBotServiceContainer.js';
import type { ILogger } from '../../../ILogger.js';
import { ParallelStrategy } from '../../../parallelization/ParallelStrategy.js';
import { ResourceType } from '../../../parallelization/ResourceType.js';
import { SerialStrategy } from '../../../parallelization/SerialStrategy.js';
import type { ITaskQueue } from '../../../tasks/ITaskQueue.js';
import type { BaseTask } from '../../../tasks/models/BaseTask.js';
import type { ILlmClient } from '../ILlmClient.js';
import { LlmTaskChannelPostProcessor } from './LlmTaskChannelPostProcessor.js';

interface MockQueuedTask {
  readonly channelName: string;
  readonly resourceType: ResourceType;
}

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

function createMockLlmClient(
  hostUrl: string = 'http://localhost:11434'
): jest.Mocked<ILlmClient> {
  return {
    host: new URL(hostUrl),
    free: jest.fn<() => Promise<boolean>>().mockResolvedValue(true),
  } as unknown as jest.Mocked<ILlmClient>;
}

function createMockTaskQueue(
  queuedTasks: MockQueuedTask[] = []
): jest.Mocked<ITaskQueue> {
  return {
    hasChannelTasks: jest.fn((channelName: string): boolean =>
      queuedTasks.some((task) => task.channelName === channelName)
    ),
    hasChannelTaskMatching: jest.fn(
      (
        channelName: string,
        predicate: (task: BaseTask<unknown>) => boolean
      ): boolean =>
        queuedTasks.some(
          (task) =>
            task.channelName === channelName &&
            predicate({
              resourceType: task.resourceType,
            } as unknown as BaseTask<unknown>)
        )
    ),
  } as unknown as jest.Mocked<ITaskQueue>;
}

function createProcessor(
  llmClient: jest.Mocked<ILlmClient>,
  taskQueue: jest.Mocked<ITaskQueue>,
  strategy: SerialStrategy | ParallelStrategy,
  logger: jest.Mocked<ILogger>
): LlmTaskChannelPostProcessor {
  return new LlmTaskChannelPostProcessor({
    llmClient,
    taskQueue,
    parallelizationStrategy: strategy,
    getLogger: jest.fn(() => logger),
  } as unknown as IBotServiceContainer);
}

describe('LlmTaskChannelPostProcessor', () => {
  let mockLogger: jest.Mocked<ILogger>;
  let mockLlmClient: jest.Mocked<ILlmClient>;

  beforeEach((): void => {
    mockLogger = createMockLogger();
    mockLlmClient = createMockLlmClient();
  });

  afterEach((): void => {
    jest.clearAllMocks();
  });

  describe('with SerialStrategy', () => {
    it('should free the LLM when no companion channels have tasks', async (): Promise<void> => {
      const taskQueue = createMockTaskQueue();
      const processor = createProcessor(
        mockLlmClient,
        taskQueue,
        new SerialStrategy(true),
        mockLogger
      );

      await processor.postProcess();

      expect(
        taskQueue.hasChannelTaskMatching.mock.calls.map((call) => call[0])
      ).toEqual(
        expect.arrayContaining([
          'GenerativeAI_localhost',
          'GenerativeAI_Child_localhost',
        ])
      );
      expect(mockLlmClient.free).toHaveBeenCalledTimes(1);
    });

    it('should skip free() when an LLM task is queued on the child channel', async (): Promise<void> => {
      const taskQueue = createMockTaskQueue([
        {
          channelName: 'GenerativeAI_Child_localhost',
          resourceType: ResourceType.LargeLanguageModel,
        },
      ]);
      const processor = createProcessor(
        mockLlmClient,
        taskQueue,
        new SerialStrategy(true),
        mockLogger
      );

      await processor.postProcess();

      expect(mockLlmClient.free).not.toHaveBeenCalled();
    });

    describe('resource-aware matching', () => {
      it('should free the LLM when only a media task is queued on the shared channel', async (): Promise<void> => {
        const taskQueue = createMockTaskQueue([
          {
            channelName: 'GenerativeAI_Child_localhost',
            resourceType: ResourceType.Media,
          },
        ]);
        const processor = createProcessor(
          mockLlmClient,
          taskQueue,
          new SerialStrategy(true),
          mockLogger
        );

        await processor.postProcess();

        expect(mockLlmClient.free).toHaveBeenCalledTimes(1);
      });

      it('should skip free() conservatively when an untyped task is queued on the shared channel', async (): Promise<void> => {
        const taskQueue = createMockTaskQueue([
          {
            channelName: 'GenerativeAI_Child_localhost',
            resourceType: ResourceType.None,
          },
        ]);
        const processor = createProcessor(
          mockLlmClient,
          taskQueue,
          new SerialStrategy(true),
          mockLogger
        );

        await processor.postProcess();

        expect(mockLlmClient.free).not.toHaveBeenCalled();
      });
    });
  });

  describe('with ParallelStrategy', () => {
    it('should free the LLM when no companion channels have tasks', async (): Promise<void> => {
      const taskQueue = createMockTaskQueue();
      const processor = createProcessor(
        mockLlmClient,
        taskQueue,
        new ParallelStrategy(),
        mockLogger
      );

      await processor.postProcess();

      expect(
        taskQueue.hasChannelTaskMatching.mock.calls.map((call) => call[0])
      ).toEqual(
        expect.arrayContaining([
          'LargeLanguageModel_localhost',
          'LargeLanguageModel_Child_localhost',
        ])
      );
      expect(mockLlmClient.free).toHaveBeenCalledTimes(1);
    });

    it('should skip free() when an LLM task is queued on the parent channel', async (): Promise<void> => {
      const taskQueue = createMockTaskQueue([
        {
          channelName: 'LargeLanguageModel_localhost',
          resourceType: ResourceType.LargeLanguageModel,
        },
      ]);
      const processor = createProcessor(
        mockLlmClient,
        taskQueue,
        new ParallelStrategy(),
        mockLogger
      );

      await processor.postProcess();

      expect(mockLlmClient.free).not.toHaveBeenCalled();
    });
  });
});
