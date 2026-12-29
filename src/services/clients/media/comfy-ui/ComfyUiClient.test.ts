import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';

import { BotMode } from '../../../../enums/BotMode.js';
import { NodeEnvironment } from '../../../../enums/NodeEnvironment.js';
import { TaskQueueStrategy } from '../../../../enums/TaskQueueStrategy.js';
import type { IConfigurationService } from '../../../environment-settings/IConfigurationService.js';
import type { IBotServiceContainer } from '../../../IBotServiceContainer.js';
import type { ILogger } from '../../../ILogger.js';
import { ComfyUiClient } from './ComfyUiClient.js';

jest.mock('./extensions/ExtendedComfyUIClient.js', () => {
  return {
    ExtendedComfyUIClient: jest.fn().mockImplementation(() => ({
      free: jest.fn(),
      getSystemStats: jest.fn(),
      connect: jest.fn(),
      disconnect: jest.fn(),
      interrupt: jest.fn(),
      getMultiMedia: jest.fn(),
      queuePrompt: jest.fn(),
      getHistory: jest.fn(),
      getMedia: jest.fn(),
    })),
  };
});

import { ExtendedComfyUIClient } from './extensions/ExtendedComfyUIClient.js';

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

function createMockConfigurationService(
  overrides: Partial<IConfigurationService> = {}
): IConfigurationService {
  return {
    packageName: 'musebot',
    version: '9.0.12',
    nodeEnvironment: NodeEnvironment.Test,
    botId: 'bot-1',
    botFunction: BotMode.Media,
    discordToken: 'token',
    discordChannels: [],
    discordChannelsDisallowed: [],
    botRequiresMention: false,
    botResponseRate: 100,
    botPrivateMessageUsers: [],
    errorMessage: 'error',
    maxTaskAttempts: 3,
    taskRetryDelayMilliseconds: 100,
    taskQueueStrategy: TaskQueueStrategy.Serial,
    taskQueueForceSerialAcrossHosts: false,
    comfyUiHosts: [new URL('http://localhost:8188')],
    comfyUiTimeoutMinutes: 30,
    comfyUiGuidanceScaleInterval: 0.5,
    randomPrompts: [],
    llmHosts: [],
    llmModels: [],
    llmModelConfigs: [],
    llmSystemPrompt: '',
    llmStreamsResponse: false,
    llmTimeoutMinutes: 0,
    llmEmbeddingModel: null,
    llmTopK: 5,
    llmReasoningViewLines: 25,
    llmContextWindow: null,
    llmContextCompressionThreshold: 0.75,
    llmEmbeddingInputLimitChars: 2000,
    llmAgentMaxIterations: 8,
    llmAgentTurnTimeoutSeconds: 120,
    llmAgentTurnRetries: 2,
    agentMediaStoreMaxObjectBytes: 25165824,
    agentMediaStoreMaxChannelBytes: 100663296,
    agentMediaStoreMaxEntriesPerChannel: 100,
    agentMediaStoreMaxTotalBytes: 402653184,
    agentMediaStoreIdleTtlMinutes: 1440,
    agentScratchpadMaxValueChars: 4096,
    agentScratchpadMaxEntries: 20,
    agentScratchpadMaxTotalChars: 8192,
    agentJobMaxHistoryPerChannel: 100,
    agentJobEventMaxDeliveryAttempts: 3,
    agentJobEventRetryDelaySeconds: 30,
    agentRecentChannelMessages: 10,
    agentContextCharBudget: 80000,
    agentDestructiveToolRoleIds: [],
    agentWriteToolRoleIds: [],
    agentExcludedTools: [],
    applicationName: 'Musebot',
    isProduction: false,
    ...overrides,
  };
}

function createMockServices(
  config: IConfigurationService,
  logger: jest.Mocked<ILogger>
): IBotServiceContainer {
  return {
    configurationService: config,
    agentMediaStore: null as never,
    featureService: null as never,
    taskQueue: null as never,
    typingService: null as never,
    discordClient: null as never,
    generativeChatClient: { name: 'TestBot' } as never,
    helpService: null as never,
    workflowService: null as never,
    webContentService: null as never,
    llmHostFlavorRegistry: null as never,
    parallelizationStrategy: null as never,
    getLogger: jest.fn(() => logger),
    getTaskChannelPostProcessor: () => null as never,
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
    comfyUiClient: null as never,
    comfyUiReplyService: null as never,
    llmClient: null as never,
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

function createDeviceStats(
  vramTotal: number,
  vramFree: number
): {
  name: string;
  type: string;
  index: number;
  vram_total: number;
  vram_free: number;
  torch_vram_total: number;
  torch_vram_free: number;
} {
  return {
    name: 'cuda:0',
    type: 'cuda',
    index: 0,
    vram_total: vramTotal,
    vram_free: vramFree,
    torch_vram_total: vramTotal,
    torch_vram_free: vramFree,
  };
}

describe('ComfyUiClient', () => {
  let mockConfig: IConfigurationService;
  let mockLogger: jest.Mocked<ILogger>;
  let mockExtendedClient: {
    free: jest.Mock<() => Promise<boolean>>;
    getSystemStats: jest.Mock<() => Promise<unknown>>;
  };
  let client: ComfyUiClient;

  beforeEach((): void => {
    mockLogger = createMockLogger();
    mockConfig = createMockConfigurationService();
    mockExtendedClient = {
      free: jest.fn<() => Promise<boolean>>(),
      getSystemStats: jest.fn<() => Promise<unknown>>(),
    };
    (ExtendedComfyUIClient as unknown as jest.Mock).mockImplementation(
      () => mockExtendedClient
    );

    client = new ComfyUiClient(createMockServices(mockConfig, mockLogger));
  });

  afterEach((): void => {
    jest.clearAllMocks();
  });

  describe('free()', () => {
    it('should return true when /free succeeds', async (): Promise<void> => {
      mockExtendedClient.free.mockResolvedValue(true);

      const result = await client.free();

      expect(result).toBe(true);
      expect(mockExtendedClient.free).toHaveBeenCalledTimes(1);
      expect(mockExtendedClient.getSystemStats).not.toHaveBeenCalled();
    });

    it('should return false when ExtendedComfyUIClient.free returns false', async (): Promise<void> => {
      mockExtendedClient.free.mockResolvedValue(false);

      const result = await client.free();

      expect(result).toBe(false);
      expect(mockExtendedClient.getSystemStats).not.toHaveBeenCalled();
      expect(mockLogger.error).toHaveBeenCalled();
    });

    it('should return false when free throws', async (): Promise<void> => {
      mockExtendedClient.free.mockRejectedValue(new Error('free failed'));

      const result = await client.free();

      expect(result).toBe(false);
      expect(mockLogger.error).toHaveBeenCalled();
    });
  });

  describe('getSystemStats()', () => {
    it('should passthrough to the extended client', async (): Promise<void> => {
      const expectedStats = { devices: [createDeviceStats(10000, 9000)] };
      mockExtendedClient.getSystemStats.mockResolvedValue(expectedStats);

      const result = await client.getSystemStats();

      expect(result).toBe(expectedStats);
      expect(mockExtendedClient.getSystemStats).toHaveBeenCalledTimes(1);
    });
  });

  describe('constructor', () => {
    it('should use a unique ComfyUI client id for each client instance', (): void => {
      const calls = (ExtendedComfyUIClient as unknown as jest.Mock).mock
        .calls as [string, string][];

      new ComfyUiClient(createMockServices(mockConfig, mockLogger));

      expect(calls).toHaveLength(2);
      expect(calls[0][1]).toMatch(/^Musebot_TestBot_/);
      expect(calls[1][1]).toMatch(/^Musebot_TestBot_/);
      expect(calls[0][1]).not.toBe(calls[1][1]);
    });
  });
});
