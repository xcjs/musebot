import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';

import type { ILlmClient } from '../clients/llm/ILlmClient.js';
import type { ComfyUiClient } from '../clients/media/comfy-ui/ComfyUiClient.js';
import type { IConfigurationService } from '../environment-settings/IConfigurationService.js';
import { SupportedFeature } from '../features/enum/SupportedFeature.js';
import type { IFeatureService } from '../features/IFeatureService.js';
import type { IBotServiceContainer } from '../IBotServiceContainer.js';
import type { ILogger } from '../ILogger.js';
import type { ITaskQueue } from '../tasks/ITaskQueue.js';
import type { BaseTask } from '../tasks/models/BaseTask.js';
import { GenerativeAiChannelPostProcessor } from './GenerativeAiChannelPostProcessor.js';
import type { ITaskChannelPostProcessor } from './ITaskChannelPostProcessor.js';
import { ResourceType } from './ResourceType.js';
import { SerialStrategy } from './SerialStrategy.js';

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

function createMockFeatureService(
  hasTxt2Txt: boolean,
  hasMedia: boolean
): jest.Mocked<IFeatureService> {
  return {
    hasFeature: jest.fn((feature) => {
      if (feature === SupportedFeature.Txt2Txt) return hasTxt2Txt;
      return hasMedia;
    }),
  } as unknown as jest.Mocked<IFeatureService>;
}

function createMockLlmClient(
  freeResult: boolean,
  hostUrl: string = 'http://127.0.0.1:11434'
): jest.Mocked<ILlmClient> {
  return {
    host: new URL(hostUrl),
    free: jest.fn<() => Promise<boolean>>().mockResolvedValue(freeResult),
  } as unknown as jest.Mocked<ILlmClient>;
}

function createMockComfyUiClient(
  freeResult: boolean,
  hostUrl: string = 'http://gpu.internal:7860'
): jest.Mocked<ComfyUiClient> {
  return {
    host: new URL(hostUrl),
    free: jest.fn<() => Promise<boolean>>().mockResolvedValue(freeResult),
  } as unknown as jest.Mocked<ComfyUiClient>;
}

interface MockQueuedTask {
  readonly channelName: string;
  readonly resourceType: ResourceType;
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

function createMockServices(
  logger: jest.Mocked<ILogger>,
  featureService: jest.Mocked<IFeatureService>,
  llmClient: jest.Mocked<ILlmClient>,
  comfyUiClient: jest.Mocked<ComfyUiClient>,
  taskQueue: jest.Mocked<ITaskQueue>
): IBotServiceContainer {
  return {
    configurationService: {} as unknown as IConfigurationService,
    agentMediaStore: null as never,
    featureService,
    taskQueue,
    typingService: null as never,
    discordClient: null as never,
    generativeChatClient: null as never,
    helpService: null as never,
    workflowService: null as never,
    webContentService: null as never,
    llmHostFlavorRegistry: null as never,
    parallelizationStrategy: new SerialStrategy(true),
    getLogger: jest.fn(() => logger),
    getTaskChannelPostProcessor: (() =>
      null as never) as unknown as () => ITaskChannelPostProcessor,
    getContextMessageFactory: () => null as never,
    getContextService: () => null as never,
    getContextCompressionService: () => null as never,
    getLlmGenerateTask: () => null as never,
    getLlmGenerateStructuredTask: () => null as never,
    getEmojiReactionTask: () => null as never,
    getEmbedTask: () => null as never,
    getMessageTask: () => null as never,
    getInteractionTask: () => null as never,
    getAttachmentTask: () => null as never,
    getCustomInteractionTask: () => null as never,
    getWorkflowMutator: () => null as never,
    getReplyService: () => null as never,
    contentTypeService: null as never,
    comfyUiClient,
    comfyUiReplyService: null as never,
    llmClient,
    llmReplyService: null as never,
    llmStreamingReplyService: null as never,
    actionRowBuilderFactory: null as never,
    getChatMessageFilters: () => [],
    getInputChatMessageFilters: () => [],
    getChatMessageFactory: () => null as never,
    getLlmChatMessageFactory: () => null as never,
    getMemoryService: () => null as never,
  };
}

describe('GenerativeAiChannelPostProcessor', () => {
  let mockLogger: jest.Mocked<ILogger>;
  let mockFeatureService: jest.Mocked<IFeatureService>;
  let mockLlmClient: jest.Mocked<ILlmClient>;
  let mockComfyUiClient: jest.Mocked<ComfyUiClient>;
  let mockTaskQueue: jest.Mocked<ITaskQueue>;
  let processor: GenerativeAiChannelPostProcessor;

  beforeEach((): void => {
    mockLogger = createMockLogger();
    mockFeatureService = createMockFeatureService(true, true);
    mockLlmClient = createMockLlmClient(true);
    mockComfyUiClient = createMockComfyUiClient(true);
    mockTaskQueue = createMockTaskQueue();

    processor = new GenerativeAiChannelPostProcessor(
      createMockServices(
        mockLogger,
        mockFeatureService,
        mockLlmClient,
        mockComfyUiClient,
        mockTaskQueue
      )
    );
  });

  afterEach((): void => {
    jest.clearAllMocks();
  });

  describe('postProcess()', () => {
    it('should call both free() methods when both feature types are available', async (): Promise<void> => {
      await processor.postProcess();

      expect(mockComfyUiClient.free).toHaveBeenCalledTimes(1);
      expect(mockLlmClient.free).toHaveBeenCalledTimes(1);
      expect(mockLogger.warn).not.toHaveBeenCalled();
    });

    it('should not call ComfyUI free() when no media features available', async (): Promise<void> => {
      const noMedia = createMockFeatureService(true, false);
      processor = new GenerativeAiChannelPostProcessor(
        createMockServices(
          mockLogger,
          noMedia,
          mockLlmClient,
          mockComfyUiClient,
          mockTaskQueue
        )
      );

      await processor.postProcess();

      expect(mockComfyUiClient.free).not.toHaveBeenCalled();
      expect(mockLlmClient.free).toHaveBeenCalledTimes(1);
    });

    it('should not call LLM free() when Txt2Txt feature unavailable', async (): Promise<void> => {
      const noTxt2Txt = createMockFeatureService(false, true);
      processor = new GenerativeAiChannelPostProcessor(
        createMockServices(
          mockLogger,
          noTxt2Txt,
          mockLlmClient,
          mockComfyUiClient,
          mockTaskQueue
        )
      );

      await processor.postProcess();

      expect(mockComfyUiClient.free).toHaveBeenCalledTimes(1);
      expect(mockLlmClient.free).not.toHaveBeenCalled();
    });
  });

  describe('postProcess() scoped to a channel hostname', () => {
    it('should free ComfyUI but not the LLM when the channel is scoped to the ComfyUI host', async (): Promise<void> => {
      processor = new GenerativeAiChannelPostProcessor(
        createMockServices(
          mockLogger,
          mockFeatureService,
          mockLlmClient,
          mockComfyUiClient,
          mockTaskQueue
        ),
        'gpu.internal'
      );

      await processor.postProcess();

      expect(mockComfyUiClient.free).toHaveBeenCalledTimes(1);
      expect(mockLlmClient.free).not.toHaveBeenCalled();
    });

    it('should free the LLM but not ComfyUI when the channel is scoped to the LLM host', async (): Promise<void> => {
      processor = new GenerativeAiChannelPostProcessor(
        createMockServices(
          mockLogger,
          mockFeatureService,
          mockLlmClient,
          mockComfyUiClient,
          mockTaskQueue
        ),
        '127.0.0.1'
      );

      await processor.postProcess();

      expect(mockLlmClient.free).toHaveBeenCalledTimes(1);
      expect(mockComfyUiClient.free).not.toHaveBeenCalled();
    });

    it('should free both when the channel host is shared by both clients', async (): Promise<void> => {
      const sharedLlmClient = createMockLlmClient(
        true,
        'http://gpu.internal:11434'
      );
      const sharedComfyUiClient = createMockComfyUiClient(
        true,
        'http://gpu.internal:7860'
      );
      processor = new GenerativeAiChannelPostProcessor(
        createMockServices(
          mockLogger,
          mockFeatureService,
          sharedLlmClient,
          sharedComfyUiClient,
          mockTaskQueue
        ),
        'gpu.internal'
      );

      await processor.postProcess();

      expect(sharedComfyUiClient.free).toHaveBeenCalledTimes(1);
      expect(sharedLlmClient.free).toHaveBeenCalledTimes(1);
    });
  });

  describe('postProcess() with queued companion tasks', () => {
    it('should skip LLM free() when an LLM task is still queued on the child channel', async (): Promise<void> => {
      const busyTaskQueue = createMockTaskQueue([
        {
          channelName: 'GenerativeAI_Child_127.0.0.1',
          resourceType: ResourceType.LargeLanguageModel,
        },
      ]);
      processor = new GenerativeAiChannelPostProcessor(
        createMockServices(
          mockLogger,
          mockFeatureService,
          mockLlmClient,
          mockComfyUiClient,
          busyTaskQueue
        )
      );

      await processor.postProcess();

      expect(busyTaskQueue.hasChannelTaskMatching).toHaveBeenCalledWith(
        'GenerativeAI_Child_127.0.0.1',
        expect.any(Function)
      );
      expect(mockLlmClient.free).not.toHaveBeenCalled();
      expect(mockComfyUiClient.free).toHaveBeenCalledTimes(1);
    });

    it('should skip LLM free() when an LLM task is still queued on the parent channel', async (): Promise<void> => {
      const busyTaskQueue = createMockTaskQueue([
        {
          channelName: 'GenerativeAI_127.0.0.1',
          resourceType: ResourceType.LargeLanguageModel,
        },
      ]);
      processor = new GenerativeAiChannelPostProcessor(
        createMockServices(
          mockLogger,
          mockFeatureService,
          mockLlmClient,
          mockComfyUiClient,
          busyTaskQueue
        )
      );

      await processor.postProcess();

      expect(mockLlmClient.free).not.toHaveBeenCalled();
      expect(mockComfyUiClient.free).toHaveBeenCalledTimes(1);
    });

    it('should skip ComfyUI free() when a media task is still queued on the parent channel', async (): Promise<void> => {
      const busyTaskQueue = createMockTaskQueue([
        {
          channelName: 'GenerativeAI_gpu.internal',
          resourceType: ResourceType.Media,
        },
      ]);
      processor = new GenerativeAiChannelPostProcessor(
        createMockServices(
          mockLogger,
          mockFeatureService,
          mockLlmClient,
          mockComfyUiClient,
          busyTaskQueue
        )
      );

      await processor.postProcess();

      expect(mockComfyUiClient.free).not.toHaveBeenCalled();
      expect(mockLlmClient.free).toHaveBeenCalledTimes(1);
    });

    it('should skip ComfyUI free() when a media task is still queued on the child channel', async (): Promise<void> => {
      const busyTaskQueue = createMockTaskQueue([
        {
          channelName: 'GenerativeAI_Child_gpu.internal',
          resourceType: ResourceType.Media,
        },
      ]);
      processor = new GenerativeAiChannelPostProcessor(
        createMockServices(
          mockLogger,
          mockFeatureService,
          mockLlmClient,
          mockComfyUiClient,
          busyTaskQueue
        )
      );

      await processor.postProcess();

      expect(mockComfyUiClient.free).not.toHaveBeenCalled();
      expect(mockLlmClient.free).toHaveBeenCalledTimes(1);
    });

    it('should skip the LLM free() of a hostname-scoped channel when an LLM task is queued', async (): Promise<void> => {
      const busyTaskQueue = createMockTaskQueue([
        {
          channelName: 'GenerativeAI_Child_127.0.0.1',
          resourceType: ResourceType.LargeLanguageModel,
        },
      ]);
      processor = new GenerativeAiChannelPostProcessor(
        createMockServices(
          mockLogger,
          mockFeatureService,
          mockLlmClient,
          mockComfyUiClient,
          busyTaskQueue
        ),
        '127.0.0.1'
      );

      await processor.postProcess();

      expect(mockLlmClient.free).not.toHaveBeenCalled();
      expect(mockComfyUiClient.free).not.toHaveBeenCalled();
    });

    it('should free both when no companion channel has tasks', async (): Promise<void> => {
      await processor.postProcess();

      expect(
        mockTaskQueue.hasChannelTaskMatching.mock.calls.map((call) => call[0])
      ).toEqual(
        expect.arrayContaining([
          'GenerativeAI_127.0.0.1',
          'GenerativeAI_Child_127.0.0.1',
          'GenerativeAI_gpu.internal',
          'GenerativeAI_Child_gpu.internal',
        ])
      );
      expect(mockComfyUiClient.free).toHaveBeenCalledTimes(1);
      expect(mockLlmClient.free).toHaveBeenCalledTimes(1);
    });

    describe('cross-resource queued tasks on a shared host', () => {
      it('should not let a queued media task defer the LLM free() on a shared host', async (): Promise<void> => {
        const sharedLlmClient = createMockLlmClient(
          true,
          'http://gpu.internal:11434'
        );
        const sharedComfyUiClient = createMockComfyUiClient(
          true,
          'http://gpu.internal:7860'
        );
        const sharedTaskQueue = createMockTaskQueue([
          {
            channelName: 'GenerativeAI_Child_gpu.internal',
            resourceType: ResourceType.Media,
          },
        ]);
        processor = new GenerativeAiChannelPostProcessor(
          createMockServices(
            mockLogger,
            mockFeatureService,
            sharedLlmClient,
            sharedComfyUiClient,
            sharedTaskQueue
          )
        );

        await processor.postProcess();

        expect(sharedLlmClient.free).toHaveBeenCalledTimes(1);
        expect(sharedComfyUiClient.free).not.toHaveBeenCalled();
      });

      it('should not let a queued LLM task defer the ComfyUI free() on a shared host', async (): Promise<void> => {
        const sharedLlmClient = createMockLlmClient(
          true,
          'http://gpu.internal:11434'
        );
        const sharedComfyUiClient = createMockComfyUiClient(
          true,
          'http://gpu.internal:7860'
        );
        const sharedTaskQueue = createMockTaskQueue([
          {
            channelName: 'GenerativeAI_gpu.internal',
            resourceType: ResourceType.LargeLanguageModel,
          },
        ]);
        processor = new GenerativeAiChannelPostProcessor(
          createMockServices(
            mockLogger,
            mockFeatureService,
            sharedLlmClient,
            sharedComfyUiClient,
            sharedTaskQueue
          )
        );

        await processor.postProcess();

        expect(sharedComfyUiClient.free).toHaveBeenCalledTimes(1);
        expect(sharedLlmClient.free).not.toHaveBeenCalled();
      });
    });
  });
});
