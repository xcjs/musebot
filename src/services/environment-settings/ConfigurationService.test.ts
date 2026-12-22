import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import { BotMode } from '../../enums/BotMode.js';
import { NodeEnvironment } from '../../enums/NodeEnvironment.js';
import { TaskQueueStrategy } from '../../enums/TaskQueueStrategy.js';
import { ConfigurationService } from './ConfigurationService.js';

jest.mock('./ConfigLoader.js', () => ({
  ConfigLoader: {
    load: jest.fn()
  }
}));

import { ConfigLoader } from './ConfigLoader.js';
import type { IBotConfig } from './IBotConfig.js';

const mockToken = 'mockToken';
const mockUrl = 'http://localhost/';

const validChatBotConfig = {
  botId: 'bot-1',
  nodeEnvironment: 'test',
  mode: 'chat' as BotMode,
  requiresMention: true,
  responseRate: 100,
  errorMessage: 'An error occurred',
  chatApis: {
    discord: {
      token: mockToken,
      channels: ['1234567891234567892'],
      privateMessageUsers: ['user2']
    }
  },
  llm: {
    hosts: [{ url: mockUrl }],
    models: ['model1', 'model2'],
    systemPrompt: 'You are a helpful assistant',
    streamsResponse: false,
    contextWindow: 4096,
    contextCompressionThreshold: 0.75
  },
  comfyUi: {
    hosts: []
  }
};

const validMediaBotConfig = {
  botId: 'bot-1',
  nodeEnvironment: 'test',
  mode: 'media' as BotMode,
  requiresMention: true,
  responseRate: 100,
  errorMessage: 'An error occurred',
  chatApis: {
    discord: {
      token: mockToken,
      channels: ['1234567891234567892'],
      privateMessageUsers: ['user2']
    }
  },
  llm: {
    hosts: [{ url: mockUrl }],
    models: [],
    systemPrompt: 'You are a helpful assistant',
    streamsResponse: false
  },
  comfyUi: {
    hosts: ['http://localhost:8188']
  }
};

const globalConfig = {
  taskQueue: {
    numAttempts: 10,
    retryDelayMs: 1000,
    strategy: TaskQueueStrategy.Serial,
    forceSerialAcrossHosts: false
  }
};

beforeEach(() => {
  (ConfigLoader.load as jest.Mock).mockReturnValue({
    global: globalConfig,
    bots: [validChatBotConfig]
  });

  Object.keys(process.env).filter(key => key.startsWith('MUSEBOT_')).forEach(key => {
    delete process.env[key];
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  Object.keys(process.env).filter(key => key.startsWith('MUSEBOT_')).forEach(key => {
    delete process.env[key];
  });
});

describe('ConfigurationService', () => {
  describe('configuration loading', () => {
    it('should load configuration from config.jsonc by default', () => {
      const service = new ConfigurationService(validChatBotConfig as unknown as IBotConfig);

      expect(service.nodeEnvironment).toBe(NodeEnvironment.Test);
             
      expect(jest.mocked(ConfigLoader.load)).toHaveBeenCalled();
    });
  });

  describe('mode validation', () => {
    it('should load successfully with chat mode', () => {
      (ConfigLoader.load as jest.Mock).mockReturnValue({
        global: globalConfig,
        bots: [validChatBotConfig]
      });

      const service = new ConfigurationService(validChatBotConfig as unknown as IBotConfig);
      expect(service.nodeEnvironment).toBe(NodeEnvironment.Test);
    });

    it('should load successfully with media mode', () => {
      (ConfigLoader.load as jest.Mock).mockReturnValue({
        global: globalConfig,
        bots: [validMediaBotConfig]
      });

      const service = new ConfigurationService(validMediaBotConfig as unknown as IBotConfig);
      expect(service.nodeEnvironment).toBe(NodeEnvironment.Test);
    });

    it('should throw error for invalid mode', () => {
      const invalidBotConfig = {
        ...validChatBotConfig,
        mode: 'invalid'
      };

      expect(() => {
        new ConfigurationService(invalidBotConfig as unknown as IBotConfig);
      }).toThrow(/Invalid mode/);
    });

    it('should validate required fields for media mode', () => {
      const configWithoutHosts = {
        ...validMediaBotConfig,
        comfyUi: {
          hosts: []
        }
      };

      (ConfigLoader.load as jest.Mock).mockReturnValue({
        global: globalConfig,
        bots: [configWithoutHosts]
      });

      expect(() => {
        new ConfigurationService(configWithoutHosts as unknown as IBotConfig);
      }).toThrow('Media mode requires at least one ComfyUI host configured in comfyUi.hosts.');
    });

    it('should validate required fields for chat mode', () => {
      const configWithoutLlmHosts = {
        ...validChatBotConfig,
        llm: {
          hosts: [],
          models: [],
          systemPrompt: '',
          streamsResponse: false
        }
      };

      (ConfigLoader.load as jest.Mock).mockReturnValue({
        global: globalConfig,
        bots: [configWithoutLlmHosts]
      });

      expect(() => {
        new ConfigurationService(configWithoutLlmHosts as unknown as IBotConfig);
      }).toThrow('Chat mode requires at least one LLM host configured in llm.hosts.');
    });

    it('should warn for missing LLM models in chat mode', () => {
      const consoleSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

      const config = {
        ...validChatBotConfig,
        llm: {
          hosts: [{ url: mockUrl }],
          models: [],
          systemPrompt: '',
          streamsResponse: false
        }
      };

      (ConfigLoader.load as jest.Mock).mockReturnValue({
        global: globalConfig,
        bots: [config]
      });

      new ConfigurationService(config as unknown as IBotConfig);

      expect(consoleSpy).toHaveBeenCalledWith(
        '[ConfigurationService] Warning: Chat mode has no LLM models configured. Model selection not yet supported.'
      );

      consoleSpy.mockRestore();
    });
  });

  describe('environment variable validation', () => {
    it('should throw error when MUSEBOT_* environment variables are detected', () => {
      process.env.MUSEBOT_TEST = 'value';

      expect(() => {
        new ConfigurationService(validChatBotConfig as unknown as IBotConfig);
      }).toThrow(/\.env support has been removed/);
    });

    it('should throw error with detected environment variable names', () => {
      process.env.MUSEBOT_FUNCTION = 'chat';
      process.env.MUSEBOT_DISCORD_TOKEN = '12345';

      const expectedVars = 'MUSEBOT_FUNCTION, MUSEBOT_DISCORD_TOKEN';

      expect(() => {
        new ConfigurationService(validChatBotConfig as unknown as IBotConfig);
      }).toThrow(expectedVars);
    });
  });

  describe('properties', () => {
    it('should have botId', () => {
      (ConfigLoader.load as jest.Mock).mockReturnValue({
        global: globalConfig,
        bots: [validChatBotConfig]
      });

      const service = new ConfigurationService(validChatBotConfig as unknown as IBotConfig);
      expect(service.botId).toBe('bot-1');
    });

    it('should have botResponseRate', () => {
      (ConfigLoader.load as jest.Mock).mockReturnValue({
        global: globalConfig,
        bots: [validChatBotConfig]
      });

      const service = new ConfigurationService(validChatBotConfig as unknown as IBotConfig);
      expect(service.botResponseRate).toBe(100);
    });

    it('should have taskQueue configuration', () => {
      (ConfigLoader.load as jest.Mock).mockReturnValue({
        global: globalConfig,
        bots: [validChatBotConfig]
      });

      const service = new ConfigurationService(validChatBotConfig as unknown as IBotConfig);
      expect(service.maxTaskAttempts).toBe(10);
      expect(service.taskRetryDelayMilliseconds).toBe(1000);
      expect(service.taskQueueStrategy).toBe(TaskQueueStrategy.Serial);
      expect(service.taskQueueForceSerialAcrossHosts).toBe(false);
    });

    it('should have discord configuration', () => {
      (ConfigLoader.load as jest.Mock).mockReturnValue({
        global: globalConfig,
        bots: [validChatBotConfig]
      });

      const service = new ConfigurationService(validChatBotConfig as unknown as IBotConfig);
      expect(service.discordToken).toBe(mockToken);
      expect(service.discordChannels).toEqual(['1234567891234567892']);
    });

    it('should have llm configuration', () => {
      (ConfigLoader.load as jest.Mock).mockReturnValue({
        global: globalConfig,
        bots: [validChatBotConfig]
      });

      const service = new ConfigurationService(validChatBotConfig as unknown as IBotConfig);
      expect(service.llmHosts).toEqual([{ url: new URL(mockUrl), token: null, isLocal: null }]);
      expect(service.llmModels).toEqual(['model1', 'model2']);
      expect(service.llmSystemPrompt).toBe('You are a helpful assistant');
      expect(service.llmStreamsResponse).toBe(false);
    });

    it('should default llmContextWindow to null when not set', () => {
      const configWithoutContextWindow = {
        ...validChatBotConfig,
        llm: {
          ...validChatBotConfig.llm,
          contextWindow: undefined,
          contextCompressionThreshold: undefined
        }
      };

      (ConfigLoader.load as jest.Mock).mockReturnValue({
        global: globalConfig,
        bots: [configWithoutContextWindow]
      });

      const service = new ConfigurationService(configWithoutContextWindow as unknown as IBotConfig);
      expect(service.llmContextWindow).toBeNull();
    });

    it('should return configured llmContextWindow when set', () => {
      const configWithContextWindow = {
        ...validChatBotConfig,
        llm: {
          ...validChatBotConfig.llm,
          contextWindow: 8192
        }
      };

      (ConfigLoader.load as jest.Mock).mockReturnValue({
        global: globalConfig,
        bots: [configWithContextWindow]
      });

      const service = new ConfigurationService(configWithContextWindow as unknown as IBotConfig);
      expect(service.llmContextWindow).toBe(8192);
    });

    it('should default llmReasoningViewLines to 25 when not set', (): void => {
      const configWithoutReasoningViewLines = {
        ...validChatBotConfig,
        llm: {
          ...validChatBotConfig.llm,
          reasoningViewLines: undefined
        }
      };

      (ConfigLoader.load as jest.Mock).mockReturnValue({
        global: globalConfig,
        bots: [configWithoutReasoningViewLines]
      });

      const service = new ConfigurationService(configWithoutReasoningViewLines as unknown as IBotConfig);
      expect(service.llmReasoningViewLines).toBe(25);
    });

    it('should return configured reasoningViewLines when set', (): void => {
      const configWithReasoningViewLines = {
        ...validChatBotConfig,
        llm: {
          ...validChatBotConfig.llm,
          reasoningViewLines: 12
        }
      };

      (ConfigLoader.load as jest.Mock).mockReturnValue({
        global: globalConfig,
        bots: [configWithReasoningViewLines]
      });

      const service = new ConfigurationService(configWithReasoningViewLines as unknown as IBotConfig);
      expect(service.llmReasoningViewLines).toBe(12);
    });

    it('should default llmAgentMaxIterations to 8 when not set', (): void => {
      const configWithoutAgentMaxIterations = {
        ...validChatBotConfig,
        llm: {
          ...validChatBotConfig.llm,
          agentMaxIterations: undefined
        }
      };

      (ConfigLoader.load as jest.Mock).mockReturnValue({
        global: globalConfig,
        bots: [configWithoutAgentMaxIterations]
      });

      const service = new ConfigurationService(configWithoutAgentMaxIterations as unknown as IBotConfig);
      expect(service.llmAgentMaxIterations).toBe(8);
    });

    it('should return configured agentMaxIterations when set', (): void => {
      const configWithAgentMaxIterations = {
        ...validChatBotConfig,
        llm: {
          ...validChatBotConfig.llm,
          agentMaxIterations: 300
        }
      };

      (ConfigLoader.load as jest.Mock).mockReturnValue({
        global: globalConfig,
        bots: [configWithAgentMaxIterations]
      });

      const service = new ConfigurationService(configWithAgentMaxIterations as unknown as IBotConfig);
      expect(service.llmAgentMaxIterations).toBe(300);
    });

    it('should default llmAgentTurnTimeoutSeconds to 120 when not set', (): void => {
      const configWithoutAgentTurnTimeout = {
        ...validChatBotConfig,
        llm: {
          ...validChatBotConfig.llm,
          agentTurnTimeoutSeconds: undefined
        }
      };

      (ConfigLoader.load as jest.Mock).mockReturnValue({
        global: globalConfig,
        bots: [configWithoutAgentTurnTimeout]
      });

      const service = new ConfigurationService(configWithoutAgentTurnTimeout as unknown as IBotConfig);
      expect(service.llmAgentTurnTimeoutSeconds).toBe(120);
    });

    it('should return configured agentTurnTimeoutSeconds when set', (): void => {
      const configWithAgentTurnTimeout = {
        ...validChatBotConfig,
        llm: {
          ...validChatBotConfig.llm,
          agentTurnTimeoutSeconds: 45
        }
      };

      (ConfigLoader.load as jest.Mock).mockReturnValue({
        global: globalConfig,
        bots: [configWithAgentTurnTimeout]
      });

      const service = new ConfigurationService(configWithAgentTurnTimeout as unknown as IBotConfig);
      expect(service.llmAgentTurnTimeoutSeconds).toBe(45);
    });

    it('should default llmAgentTurnRetries to 2 when not set', (): void => {
      const configWithoutAgentTurnRetries = {
        ...validChatBotConfig,
        llm: {
          ...validChatBotConfig.llm,
          agentTurnRetries: undefined
        }
      };

      (ConfigLoader.load as jest.Mock).mockReturnValue({
        global: globalConfig,
        bots: [configWithoutAgentTurnRetries]
      });

      const service = new ConfigurationService(configWithoutAgentTurnRetries as unknown as IBotConfig);
      expect(service.llmAgentTurnRetries).toBe(2);
    });

    it('should return configured agentTurnRetries when set', (): void => {
      const configWithAgentTurnRetries = {
        ...validChatBotConfig,
        llm: {
          ...validChatBotConfig.llm,
          agentTurnRetries: 5
        }
      };

      (ConfigLoader.load as jest.Mock).mockReturnValue({
        global: globalConfig,
        bots: [configWithAgentTurnRetries]
      });

      const service = new ConfigurationService(configWithAgentTurnRetries as unknown as IBotConfig);
      expect(service.llmAgentTurnRetries).toBe(5);
    });

    it('should default llmContextCompressionThreshold to 0.75 when not set', () => {
      const configWithoutThreshold = {
        ...validChatBotConfig,
        llm: {
          ...validChatBotConfig.llm,
          contextCompressionThreshold: undefined
        }
      };

      (ConfigLoader.load as jest.Mock).mockReturnValue({
        global: globalConfig,
        bots: [configWithoutThreshold]
      });

      const service = new ConfigurationService(configWithoutThreshold as unknown as IBotConfig);
      expect(service.llmContextCompressionThreshold).toBe(0.75);
    });

    it('should return configured llmContextCompressionThreshold when set', () => {
      const configWithThreshold = {
        ...validChatBotConfig,
        llm: {
          ...validChatBotConfig.llm,
          contextCompressionThreshold: 0.5
        }
      };

      (ConfigLoader.load as jest.Mock).mockReturnValue({
        global: globalConfig,
        bots: [configWithThreshold]
      });

      const service = new ConfigurationService(configWithThreshold as unknown as IBotConfig);
      expect(service.llmContextCompressionThreshold).toBe(0.5);
    });

    it('should join system prompt array with newlines', () => {
      const configWithArrayPrompt = {
        ...validChatBotConfig,
        llm: {
          ...validChatBotConfig.llm,
          systemPrompt: ['You are a helpful assistant.', 'Always be concise.', 'Never hallucinate.']
        }
      };

      (ConfigLoader.load as jest.Mock).mockReturnValue({
        global: globalConfig,
        bots: [configWithArrayPrompt]
      });

      const service = new ConfigurationService(configWithArrayPrompt as unknown as IBotConfig);
      expect(service.llmSystemPrompt).toBe('You are a helpful assistant.\nAlways be concise.\nNever hallucinate.');
    });

    it('should have applicationName', () => {
      (ConfigLoader.load as jest.Mock).mockReturnValue({
        global: globalConfig,
        bots: [validChatBotConfig]
      });

      const service = new ConfigurationService(validChatBotConfig as unknown as IBotConfig);
      expect(service.applicationName).toBe('Musebot');
    });

    it('should have isProduction', () => {
      (ConfigLoader.load as jest.Mock).mockReturnValue({
        global: globalConfig,
        bots: [validChatBotConfig]
      });

      const service = new ConfigurationService(validChatBotConfig as unknown as IBotConfig);
      expect(service.isProduction).toBe(false);
    });
  });

  describe('comfyUI', () => {
    it('should have comfyUi configuration', () => {
      (ConfigLoader.load as jest.Mock).mockReturnValue({
        global: globalConfig,
        bots: [validChatBotConfig]
      });

      const service = new ConfigurationService(validChatBotConfig as unknown as IBotConfig);
      expect(service.comfyUiHosts).toEqual([]);
      expect(service.comfyUiGuidanceScaleInterval).toBe(0.5);
    });

    it('should have correct guidanceScaleInterval from config', () => {
      const configWithCustomInterval = {
        ...validChatBotConfig,
        comfyUi: {
          ...validChatBotConfig.comfyUi,
          guidanceScaleInterval: 0.7
        }
      };

      (ConfigLoader.load as jest.Mock).mockReturnValue({
        global: globalConfig,
        bots: [configWithCustomInterval]
      });

      const service = new ConfigurationService(configWithCustomInterval as unknown as IBotConfig);
      expect(service.comfyUiGuidanceScaleInterval).toBe(0.7);
    });
  });
});

describe('ConfigurationService agent configuration', () => {
  function makeAgentService(
    agent?: Record<string, unknown>,
    llmOverrides: Record<string, unknown> = {}
  ): ConfigurationService {
    const config = {
      ...validChatBotConfig,
      llm: { ...validChatBotConfig.llm, ...llmOverrides },
      ...(agent !== undefined ? { agent } : {})
    } as unknown as IBotConfig;

    (ConfigLoader.load as jest.Mock).mockReturnValue({
      global: globalConfig,
      bots: [config]
    });

    return new ConfigurationService(config);
  }

  it('should default all agent settings when bots[].agent is absent', (): void => {
    const service = makeAgentService();

    expect(service.llmAgentMaxIterations).toBe(8);
    expect(service.llmAgentTurnTimeoutSeconds).toBe(120);
    expect(service.llmAgentTurnRetries).toBe(2);
    expect(service.agentMediaStoreMaxObjectBytes).toBe(24 * 1024 * 1024);
    expect(service.agentMediaStoreMaxChannelBytes).toBe(96 * 1024 * 1024);
    expect(service.agentMediaStoreMaxEntriesPerChannel).toBe(100);
    expect(service.agentMediaStoreMaxTotalBytes).toBe(384 * 1024 * 1024);
    expect(service.agentMediaStoreIdleTtlMinutes).toBe(1440);
    expect(service.agentScratchpadMaxValueChars).toBe(4096);
    expect(service.agentScratchpadMaxEntries).toBe(20);
    expect(service.agentScratchpadMaxTotalChars).toBe(8000);
    expect(service.agentJobMaxHistoryPerChannel).toBe(100);
    expect(service.agentJobEventsMaxPending).toBe(50);
  });

  it('should read bots[].agent fields and override legacy llm.agent* values', (): void => {
    const service = makeAgentService(
      { maxIterations: 3, turnTimeoutSeconds: 15, turnRetries: 0 },
      { agentMaxIterations: 99, agentTurnTimeoutSeconds: 99, agentTurnRetries: 9 }
    );

    expect(service.llmAgentMaxIterations).toBe(3);
    expect(service.llmAgentTurnTimeoutSeconds).toBe(15);
    expect(service.llmAgentTurnRetries).toBe(0);
  });

  it('should fall back to legacy llm.agent* values for unset bots[].agent fields', (): void => {
    const service = makeAgentService(
      { maxIterations: 4 },
      { agentMaxIterations: 99, agentTurnTimeoutSeconds: 45, agentTurnRetries: 5 }
    );

    expect(service.llmAgentMaxIterations).toBe(4);
    expect(service.llmAgentTurnTimeoutSeconds).toBe(45);
    expect(service.llmAgentTurnRetries).toBe(5);
  });

  it('should read mediaStore, scratchpad, jobs, and jobEvents settings', (): void => {
    const service = makeAgentService({
      mediaStore: {
        maxObjectBytes: 1024,
        maxChannelBytes: 2048,
        maxEntriesPerChannel: 3,
        maxTotalBytes: 4096,
        idleTtlMinutes: 5
      },
      scratchpad: {
        maxValueChars: 100,
        maxEntries: 2,
        maxTotalChars: 300
      },
      jobs: {
        maxHistoryPerChannel: 7
      },
      jobEvents: {
        maxPending: 9
      }
    });

    expect(service.agentMediaStoreMaxObjectBytes).toBe(1024);
    expect(service.agentMediaStoreMaxChannelBytes).toBe(2048);
    expect(service.agentMediaStoreMaxEntriesPerChannel).toBe(3);
    expect(service.agentMediaStoreMaxTotalBytes).toBe(4096);
    expect(service.agentMediaStoreIdleTtlMinutes).toBe(5);
    expect(service.agentScratchpadMaxValueChars).toBe(100);
    expect(service.agentScratchpadMaxEntries).toBe(2);
    expect(service.agentScratchpadMaxTotalChars).toBe(300);
    expect(service.agentJobMaxHistoryPerChannel).toBe(7);
    expect(service.agentJobEventsMaxPending).toBe(9);
  });

  it('should accept zero for non-negative integer agent settings', (): void => {
    const service = makeAgentService({
      maxIterations: 0,
      turnTimeoutSeconds: 0,
      turnRetries: 0,
      mediaStore: { idleTtlMinutes: 0 },
      scratchpad: { maxEntries: 0 },
      jobEvents: { maxPending: 0 }
    });

    expect(service.llmAgentMaxIterations).toBe(0);
    expect(service.llmAgentTurnTimeoutSeconds).toBe(0);
    expect(service.llmAgentTurnRetries).toBe(0);
    expect(service.agentMediaStoreIdleTtlMinutes).toBe(0);
    expect(service.agentScratchpadMaxEntries).toBe(0);
    expect(service.agentJobEventsMaxPending).toBe(0);
  });

  const invalidAgentSettings: Array<{ label: string; agent: Record<string, unknown>; path: string }> = [
    { label: 'negative agent.maxIterations', agent: { maxIterations: -1 }, path: 'agent.maxIterations' },
    { label: 'non-integer agent.turnTimeoutSeconds', agent: { turnTimeoutSeconds: 1.5 }, path: 'agent.turnTimeoutSeconds' },
    { label: 'negative agent.turnRetries', agent: { turnRetries: -2 }, path: 'agent.turnRetries' },
    { label: 'negative agent.mediaStore.maxObjectBytes', agent: { mediaStore: { maxObjectBytes: -1 } }, path: 'agent.mediaStore.maxObjectBytes' },
    { label: 'non-integer agent.mediaStore.maxChannelBytes', agent: { mediaStore: { maxChannelBytes: 1024.5 } }, path: 'agent.mediaStore.maxChannelBytes' },
    { label: 'negative agent.mediaStore.maxEntriesPerChannel', agent: { mediaStore: { maxEntriesPerChannel: -3 } }, path: 'agent.mediaStore.maxEntriesPerChannel' },
    { label: 'non-integer agent.mediaStore.maxTotalBytes', agent: { mediaStore: { maxTotalBytes: 2048.5 } }, path: 'agent.mediaStore.maxTotalBytes' },
    { label: 'negative agent.mediaStore.idleTtlMinutes', agent: { mediaStore: { idleTtlMinutes: -5 } }, path: 'agent.mediaStore.idleTtlMinutes' },
    { label: 'non-integer agent.scratchpad.maxValueChars', agent: { scratchpad: { maxValueChars: 50.5 } }, path: 'agent.scratchpad.maxValueChars' },
    { label: 'negative agent.scratchpad.maxEntries', agent: { scratchpad: { maxEntries: -1 } }, path: 'agent.scratchpad.maxEntries' },
    { label: 'non-integer agent.scratchpad.maxTotalChars', agent: { scratchpad: { maxTotalChars: 100.5 } }, path: 'agent.scratchpad.maxTotalChars' },
    { label: 'negative agent.jobs.maxHistoryPerChannel', agent: { jobs: { maxHistoryPerChannel: -1 } }, path: 'agent.jobs.maxHistoryPerChannel' },
    { label: 'non-integer agent.jobEvents.maxPending', agent: { jobEvents: { maxPending: 2.5 } }, path: 'agent.jobEvents.maxPending' }
  ];

  it.each(invalidAgentSettings)('should reject $label', ({ agent, path }): void => {
    expect(() => makeAgentService(agent)).toThrow(`Invalid ${path}: expected a non-negative integer.`);
  });
});

describe('ConfigurationService error cases', () => {
  beforeEach(() => {
    (ConfigLoader.load as jest.Mock).mockImplementation(() => {
      throw new Error('config.jsonc could not be found or accessed.');
    });

    Object.keys(process.env).filter(key => key.startsWith('MUSEBOT_')).forEach(key => {
      delete process.env[key];
    });
  });

  it('should throw error when config file does not exist', () => {
    (ConfigLoader.load as jest.Mock).mockImplementation(() => {
      throw new Error('./config.jsonc could not be found or accessed.');
    });

    expect(() => {
      new ConfigurationService(validChatBotConfig as unknown as IBotConfig);
    }).toThrow('./config.jsonc could not be found or accessed.');
  });

  it('should throw error when JSON syntax is invalid', () => {
    (ConfigLoader.load as jest.Mock).mockImplementation(() => {
      throw new Error('config.jsonc could not be parsed.');
    });

    expect(() => {
      new ConfigurationService(validChatBotConfig as unknown as IBotConfig);
    }).toThrow('config.jsonc could not be parsed.');
  });

  afterEach(() => {
    jest.restoreAllMocks();
    Object.keys(process.env).filter(key => key.startsWith('MUSEBOT_')).forEach(key => {
      delete process.env[key];
    });
  });
});