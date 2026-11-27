import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import type { IBotServiceContainer } from '../../../IBotServiceContainer.js';
import type { ILogger } from '../../../ILogger.js';
import { ParallelStrategy } from '../../../parallelization/ParallelStrategy.js';
import { SerialStrategy } from '../../../parallelization/SerialStrategy.js';
import type { ITaskQueue } from '../../../tasks/ITaskQueue.js';
import type { ILlmClient } from '../ILlmClient.js';
import { LlmTaskChannelPostProcessor } from './LlmTaskChannelPostProcessor.js';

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

function createMockLlmClient(hostUrl: string = 'http://localhost:11434'): jest.Mocked<ILlmClient> {
  return {
    host: new URL(hostUrl),
    free: jest.fn<() => Promise<boolean>>().mockResolvedValue(true),
  } as unknown as jest.Mocked<ILlmClient>;
}

function createMockTaskQueue(hasTasks: (channelName: string) => boolean = (): boolean => false): jest.Mocked<ITaskQueue> {
  return {
    hasChannelTasks: jest.fn(hasTasks),
  } as unknown as jest.Mocked<ITaskQueue>;
}

function createProcessor(
  llmClient: jest.Mocked<ILlmClient>,
  taskQueue: jest.Mocked<ITaskQueue>,
  strategy: SerialStrategy | ParallelStrategy,
  logger: jest.Mocked<ILogger>): LlmTaskChannelPostProcessor {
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
      const processor = createProcessor(mockLlmClient, taskQueue, new SerialStrategy(true), mockLogger);

      await processor.postProcess();

      expect(taskQueue.hasChannelTasks).toHaveBeenCalledWith('GenerativeAI_localhost');
      expect(taskQueue.hasChannelTasks).toHaveBeenCalledWith('GenerativeAI_Child_localhost');
      expect(mockLlmClient.free).toHaveBeenCalledTimes(1);
    });

    it('should skip free() when an LLM task is queued on the child channel', async (): Promise<void> => {
      const taskQueue = createMockTaskQueue(
        (channelName: string) => channelName === 'GenerativeAI_Child_localhost');
      const processor = createProcessor(mockLlmClient, taskQueue, new SerialStrategy(true), mockLogger);

      await processor.postProcess();

      expect(mockLlmClient.free).not.toHaveBeenCalled();
    });
  });

  describe('with ParallelStrategy', () => {
    it('should free the LLM when no companion channels have tasks', async (): Promise<void> => {
      const taskQueue = createMockTaskQueue();
      const processor = createProcessor(mockLlmClient, taskQueue, new ParallelStrategy(), mockLogger);

      await processor.postProcess();

      expect(taskQueue.hasChannelTasks).toHaveBeenCalledWith('LargeLanguageModel_localhost');
      expect(taskQueue.hasChannelTasks).toHaveBeenCalledWith('LargeLanguageModel_Child_localhost');
      expect(mockLlmClient.free).toHaveBeenCalledTimes(1);
    });

    it('should skip free() when an LLM task is queued on the parent channel', async (): Promise<void> => {
      const taskQueue = createMockTaskQueue(
        (channelName: string) => channelName === 'LargeLanguageModel_localhost');
      const processor = createProcessor(mockLlmClient, taskQueue, new ParallelStrategy(), mockLogger);

      await processor.postProcess();

      expect(mockLlmClient.free).not.toHaveBeenCalled();
    });
  });
});
