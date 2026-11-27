import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import type { IBotServiceContainer } from '../../../../IBotServiceContainer.js';
import type { ILogger } from '../../../../ILogger.js';
import { ParallelStrategy } from '../../../../parallelization/ParallelStrategy.js';
import { SerialStrategy } from '../../../../parallelization/SerialStrategy.js';
import type { ITaskQueue } from '../../../../tasks/ITaskQueue.js';
import type { ComfyUiClient } from '../ComfyUiClient.js';
import { ComfyUiTaskChannelPostProcessor } from './ComfyUiTaskChannelPostProcessor.js';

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

function createMockComfyUiClient(hostUrl: string = 'http://gpu.internal:7860'): jest.Mocked<ComfyUiClient> {
  return {
    host: new URL(hostUrl),
    free: jest.fn<() => Promise<boolean>>().mockResolvedValue(true),
  } as unknown as jest.Mocked<ComfyUiClient>;
}

function createMockTaskQueue(hasTasks: (channelName: string) => boolean = (): boolean => false): jest.Mocked<ITaskQueue> {
  return {
    hasChannelTasks: jest.fn(hasTasks),
  } as unknown as jest.Mocked<ITaskQueue>;
}

function createProcessor(
  comfyUiClient: jest.Mocked<ComfyUiClient>,
  taskQueue: jest.Mocked<ITaskQueue>,
  strategy: SerialStrategy | ParallelStrategy,
  logger: jest.Mocked<ILogger>): ComfyUiTaskChannelPostProcessor {
  return new ComfyUiTaskChannelPostProcessor({
    comfyUiClient,
    taskQueue,
    parallelizationStrategy: strategy,
    getLogger: jest.fn(() => logger),
  } as unknown as IBotServiceContainer);
}

describe('ComfyUiTaskChannelPostProcessor', () => {
  let mockLogger: jest.Mocked<ILogger>;
  let mockComfyUiClient: jest.Mocked<ComfyUiClient>;

  beforeEach((): void => {
    mockLogger = createMockLogger();
    mockComfyUiClient = createMockComfyUiClient();
  });

  afterEach((): void => {
    jest.clearAllMocks();
  });

  describe('with SerialStrategy', () => {
    it('should free ComfyUI when no companion channels have tasks', async (): Promise<void> => {
      const taskQueue = createMockTaskQueue();
      const processor = createProcessor(mockComfyUiClient, taskQueue, new SerialStrategy(true), mockLogger);

      await processor.postProcess();

      expect(taskQueue.hasChannelTasks).toHaveBeenCalledWith('GenerativeAI_gpu.internal');
      expect(taskQueue.hasChannelTasks).toHaveBeenCalledWith('GenerativeAI_Child_gpu.internal');
      expect(mockComfyUiClient.free).toHaveBeenCalledTimes(1);
    });

    it('should skip free() when a media task is queued on the shared channel', async (): Promise<void> => {
      const taskQueue = createMockTaskQueue(
        (channelName: string) => channelName === 'GenerativeAI_gpu.internal');
      const processor = createProcessor(mockComfyUiClient, taskQueue, new SerialStrategy(true), mockLogger);

      await processor.postProcess();

      expect(mockComfyUiClient.free).not.toHaveBeenCalled();
    });
  });

  describe('with ParallelStrategy', () => {
    it('should free ComfyUI when no companion channels have tasks', async (): Promise<void> => {
      const taskQueue = createMockTaskQueue();
      const processor = createProcessor(mockComfyUiClient, taskQueue, new ParallelStrategy(), mockLogger);

      await processor.postProcess();

      expect(taskQueue.hasChannelTasks).toHaveBeenCalledWith('Media_gpu.internal');
      expect(taskQueue.hasChannelTasks).toHaveBeenCalledWith('Media_Child_gpu.internal');
      expect(mockComfyUiClient.free).toHaveBeenCalledTimes(1);
    });

    it('should skip free() when a media task is queued on the child channel', async (): Promise<void> => {
      const taskQueue = createMockTaskQueue(
        (channelName: string) => channelName === 'Media_Child_gpu.internal');
      const processor = createProcessor(mockComfyUiClient, taskQueue, new ParallelStrategy(), mockLogger);

      await processor.postProcess();

      expect(mockComfyUiClient.free).not.toHaveBeenCalled();
    });
  });
});
