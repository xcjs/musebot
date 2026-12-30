import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';

import { BotMode } from '../../../enums/BotMode.js';
import { NodeEnvironment } from '../../../enums/NodeEnvironment.js';
import { TaskQueueStrategy } from '../../../enums/TaskQueueStrategy.js';
import type { IConfigurationService } from '../../environment-settings/IConfigurationService.js';
import type { IBotServiceContainer } from '../../IBotServiceContainer.js';
import type { ILogger } from '../../ILogger.js';
import { LlmHostFlavor } from './enums/LlmHostFlavor.js';
import { LlmModality } from './enums/LlmModality.js';
import { LlmRole } from './enums/LlmRole.js';
import { ILlmClient } from './ILlmClient.js';
import { LlamaCppRouterLifecycleStrategy } from './lifecycle/LlamaCppRouterLifecycleStrategy.js';
import { LlamaCppSingleLifecycleStrategy } from './lifecycle/LlamaCppSingleLifecycleStrategy.js';
import { NullLifecycleStrategy } from './lifecycle/NullLifecycleStrategy.js';
import { OllamaLifecycleStrategy } from './lifecycle/OllamaLifecycleStrategy.js';
import { LlmClient } from './LlmClient.js';
import { ILlmToolDefinition } from './models/ILlmToolDefinition.js';
import { IStructuredRequestData } from './models/IStructuredRequestData.js';
import { LlmHttpError } from './models/LlmHttpError.js';
import { LlmMessage } from './models/LlmMessage.js';
import { LlmStreamChunk } from './models/LlmStreamChunk.js';
import { LlmWireChatCompletionRequest } from './models/LlmWireChatCompletionRequest.js';

// LlmClient and OllamaLifecycleStrategy import fetch from the undici module rather
// than globalThis (undici#5360: a streaming fetch and its dispatcher must come from
// the same undici module), so the mock must intercept the module export. The
// `Agent` export stays real so dispatcher-identity assertions still hold. The
// global.fetch stub is kept for the lifecycle strategies that still use it.
const fetchMock = jest.fn<typeof fetch>();

jest.mock('undici', (): unknown => {
  const actual = jest.requireActual<Record<string, unknown>>('undici');
  return {
    ...actual,
    fetch: (...args: Parameters<typeof fetch>): Promise<Response> =>
      fetchMock(...args),
  };
});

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
    version: '9.6.0',
    nodeEnvironment: NodeEnvironment.Test,
    botId: 'bot-1',
    botFunction: BotMode.Chat,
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
    comfyUiHosts: [],
    comfyUiTimeoutMinutes: 30,
    comfyUiGuidanceScaleInterval: 0.5,
    randomPrompts: [],
    llmHosts: [
      { url: new URL('http://localhost:11434/v1'), token: null, isLocal: true },
    ],
    llmModels: ['test-model'],
    llmModelConfigs: [
      {
        name: 'test-model',
        inputModalities: [LlmModality.Text],
        outputModalities: [LlmModality.Text],
      },
    ],
    llmSystemPrompt: '',
    llmStreamsResponse: false,
    llmTimeoutMinutes: 0,
    llmEmbeddingModel: 'embed-model',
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
  configurationService: IConfigurationService,
  logger: jest.Mocked<ILogger>,
  resolveValue: { flavor: LlmHostFlavor; isLocal: boolean } = {
    flavor: LlmHostFlavor.Ollama,
    isLocal: true,
  }
): IBotServiceContainer {
  return {
    configurationService,
    agentMediaStore: null as never,
    featureService: null as never,
    taskQueue: null as never,
    typingService: null as never,
    discordClient: null as never,
    generativeChatClient: null as never,
    helpService: null as never,
    workflowService: null as never,
    webContentService: null as never,
    parallelizationStrategy: null as never,
    llmHostFlavorRegistry: {
      resolve: jest.fn(
        (): { flavor: LlmHostFlavor; isLocal: boolean } => resolveValue
      ),
    } as never,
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

function mockJsonResponse(body: unknown, status: number = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller): void {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });

  return new Response(stream, { status: 200 });
}

const visionPrompt =
  'You are a visual assistant. Describe what you see in the attached image(s)' +
  ' concisely and factually, as plain text. Focus on subjects, scene, colors, and any visible text.' +
  ' If multiple images are attached, describe each in order.';

describe('LlmClient', (): void => {
  let mockLogger: jest.Mocked<ILogger>;
  let client: LlmClient;

  beforeEach((): void => {
    mockLogger = createMockLogger();
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach((): void => {
    jest.restoreAllMocks();
  });

  function makeClient(
    resolveValue: { flavor: LlmHostFlavor; isLocal: boolean } = {
      flavor: LlmHostFlavor.Ollama,
      isLocal: true,
    },
    configurationOverrides: Partial<IConfigurationService> = {}
  ): LlmClient {
    const config = createMockConfigurationService(configurationOverrides);
    const services = createMockServices(config, mockLogger, resolveValue);
    return new LlmClient(services);
  }

  describe('constructor', (): void => {
    it('selects a random host and model and logs them', (): void => {
      client = makeClient();

      expect(client.host).toEqual(new URL('http://localhost:11434/v1'));
      expect(client.model).toBe('test-model');
      expect(mockLogger.info).toHaveBeenCalledWith(
        'Selected host: http://localhost:11434/v1'
      );
      expect(mockLogger.info).toHaveBeenCalledWith(
        'Selected model: test-model'
      );
    });

    it('throws when no hosts are configured', (): void => {
      expect(() =>
        makeClient(
          { flavor: LlmHostFlavor.Ollama, isLocal: true },
          { llmHosts: [] }
        )
      ).toThrow('No LLM hosts configured in environment settings.');
    });
  });

  describe('strategy selection', (): void => {
    it('routes ollama-flavor local hosts to OllamaLifecycleStrategy', async (): Promise<void> => {
      const ollamaSpy = jest
        .spyOn(OllamaLifecycleStrategy.prototype, 'isModelLoaded')
        .mockResolvedValue(true);
      const nullSpy = jest
        .spyOn(NullLifecycleStrategy.prototype, 'isModelLoaded')
        .mockResolvedValue(false);

      client = makeClient({ flavor: LlmHostFlavor.Ollama, isLocal: true });

      expect(await client.isModelLoaded()).toBe(true);
      expect(ollamaSpy).toHaveBeenCalledTimes(1);
      expect(nullSpy).not.toHaveBeenCalled();
    });

    it('routes non-local hosts to NullLifecycleStrategy regardless of flavor', async (): Promise<void> => {
      const ollamaSpy = jest
        .spyOn(OllamaLifecycleStrategy.prototype, 'free')
        .mockResolvedValue(false);
      const nullSpy = jest
        .spyOn(NullLifecycleStrategy.prototype, 'free')
        .mockResolvedValue(true);

      client = makeClient({ flavor: LlmHostFlavor.Ollama, isLocal: false });

      expect(await client.free()).toBe(true);
      expect(nullSpy).toHaveBeenCalledTimes(1);
      expect(ollamaSpy).not.toHaveBeenCalled();
    });

    it('routes llamacpp-router flavor to LlamaCppRouterLifecycleStrategy', async (): Promise<void> => {
      const routerSpy = jest
        .spyOn(LlamaCppRouterLifecycleStrategy.prototype, 'isModelLoaded')
        .mockResolvedValue(true);
      const nullSpy = jest
        .spyOn(NullLifecycleStrategy.prototype, 'isModelLoaded')
        .mockResolvedValue(false);

      client = makeClient({
        flavor: LlmHostFlavor.LlamaCppRouter,
        isLocal: true,
      });

      expect(await client.isModelLoaded()).toBe(true);
      expect(routerSpy).toHaveBeenCalledTimes(1);
      expect(nullSpy).not.toHaveBeenCalled();
    });

    it('routes llamacpp-single flavor to LlamaCppSingleLifecycleStrategy', async (): Promise<void> => {
      const singleSpy = jest
        .spyOn(LlamaCppSingleLifecycleStrategy.prototype, 'waitForModelUnload')
        .mockResolvedValue(true);
      const nullSpy = jest
        .spyOn(NullLifecycleStrategy.prototype, 'waitForModelUnload')
        .mockResolvedValue(false);

      client = makeClient({
        flavor: LlmHostFlavor.LlamaCppSingle,
        isLocal: true,
      });

      expect(await client.waitForModelUnload(10)).toBe(true);
      expect(singleSpy).toHaveBeenCalledWith(10);
      expect(nullSpy).not.toHaveBeenCalled();
    });

    it('routes generic flavor to NullLifecycleStrategy', async (): Promise<void> => {
      const nullSpy = jest
        .spyOn(NullLifecycleStrategy.prototype, 'free')
        .mockResolvedValue(true);
      const ollamaSpy = jest
        .spyOn(OllamaLifecycleStrategy.prototype, 'free')
        .mockResolvedValue(false);

      client = makeClient({ flavor: LlmHostFlavor.Generic, isLocal: true });

      expect(await client.free()).toBe(true);
      expect(nullSpy).toHaveBeenCalledTimes(1);
      expect(ollamaSpy).not.toHaveBeenCalled();
    });

    it('uses declared input modalities for vision regardless of the host flavor', async (): Promise<void> => {
      const imageSpy = jest
        .spyOn(NullLifecycleStrategy.prototype, 'hasInputModality')
        .mockResolvedValue(true);
      const ollamaImageSpy = jest
        .spyOn(OllamaLifecycleStrategy.prototype, 'hasInputModality')
        .mockResolvedValue(true);

      client = makeClient(
        { flavor: LlmHostFlavor.Ollama, isLocal: false },
        {
          llmModelConfigs: [
            {
              name: 'test-model',
              inputModalities: [LlmModality.Text],
              outputModalities: [LlmModality.Text],
            },
          ],
        }
      );

      expect(await client.hasVisionCapability()).toBe(false);
      expect(imageSpy).not.toHaveBeenCalled();
      expect(ollamaImageSpy).not.toHaveBeenCalled();
    });

    it('returns true for a model declared with the image modality', async (): Promise<void> => {
      const imageSpy = jest
        .spyOn(NullLifecycleStrategy.prototype, 'hasInputModality')
        .mockResolvedValue(false);

      client = makeClient(
        { flavor: LlmHostFlavor.Ollama, isLocal: false },
        {
          llmModelConfigs: [
            {
              name: 'test-model',
              inputModalities: [LlmModality.Text, LlmModality.Image],
              outputModalities: [LlmModality.Text],
            },
          ],
        }
      );

      expect(await client.hasVisionCapability()).toBe(true);
      expect(imageSpy).not.toHaveBeenCalled();
    });

    it('falls back to the lifecycle strategy for models without declared modalities', async (): Promise<void> => {
      const imageSpy = jest
        .spyOn(NullLifecycleStrategy.prototype, 'hasInputModality')
        .mockResolvedValue(true);

      client = makeClient(
        { flavor: LlmHostFlavor.Ollama, isLocal: false },
        {
          llmModelConfigs: [],
        }
      );

      expect(await client.hasVisionCapability('unlisted-model')).toBe(true);
      expect(imageSpy).toHaveBeenCalledWith(
        'unlisted-model',
        LlmModality.Image
      );
    });
  });

  describe('hasInputModality()', (): void => {
    it('uses declared input modalities for audio without consulting the strategy', async (): Promise<void> => {
      const audioSpy = jest
        .spyOn(NullLifecycleStrategy.prototype, 'hasInputModality')
        .mockResolvedValue(false);
      const ollamaAudioSpy = jest
        .spyOn(OllamaLifecycleStrategy.prototype, 'hasInputModality')
        .mockResolvedValue(false);

      client = makeClient(
        { flavor: LlmHostFlavor.Ollama, isLocal: false },
        {
          llmModelConfigs: [
            {
              name: 'test-model',
              inputModalities: [LlmModality.Audio],
              outputModalities: [LlmModality.Text],
            },
          ],
        }
      );

      expect(
        await client.hasInputModality('test-model', LlmModality.Audio)
      ).toBe(true);
      expect(audioSpy).not.toHaveBeenCalled();
      expect(ollamaAudioSpy).not.toHaveBeenCalled();
    });

    it('falls back to the lifecycle strategy with the asked modality for unlisted models', async (): Promise<void> => {
      const audioSpy = jest
        .spyOn(NullLifecycleStrategy.prototype, 'hasInputModality')
        .mockResolvedValue(true);

      client = makeClient(
        { flavor: LlmHostFlavor.Ollama, isLocal: false },
        {
          llmModelConfigs: [],
        }
      );

      expect(
        await client.hasInputModality('unlisted-model', LlmModality.Audio)
      ).toBe(true);
      expect(audioSpy).toHaveBeenCalledWith(
        'unlisted-model',
        LlmModality.Audio
      );
    });
  });

  describe('generate()', (): void => {
    beforeEach((): void => {
      client = makeClient();
    });

    it('posts a single-user-message chat completion and maps the result', async (): Promise<void> => {
      fetchMock.mockResolvedValue(
        mockJsonResponse({
          choices: [{ message: { role: 'assistant', content: 'Hello!' } }],
          usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
        })
      );

      const exchange = await client.generate('Hi there', 0.7);

      const [url, init] = fetchMock.mock.calls[0];
      expect(String(url as string)).toBe(
        'http://localhost:11434/v1/chat/completions'
      );
      expect(init.method).toBe('POST');
      expect((init.headers as Record<string, string>)['Content-Type']).toBe(
        'application/json'
      );
      expect(
        (init.headers as Record<string, string>).Authorization
      ).toBeUndefined();
      expect(JSON.parse(init.body as string)).toEqual({
        model: 'test-model',
        messages: [{ role: 'user', content: 'Hi there' }],
        temperature: 0.7,
      });
      expect(exchange.request.messages).toEqual([
        { role: 'user', content: 'Hi there' },
      ]);
      expect(exchange.response.content).toBe('Hello!');
      expect(exchange.response.totalTokens).toBe(8);
      expect(exchange.response.promptTokens).toBe(5);
      expect(exchange.response.completionTokens).toBe(3);
    });

    it('omits temperature when not provided', async (): Promise<void> => {
      fetchMock.mockResolvedValue(
        mockJsonResponse({
          choices: [{ message: { role: 'assistant', content: 'ok' } }],
        })
      );

      await client.generate('Hi');

      const [, init] = fetchMock.mock.calls[0];
      const body = JSON.parse(
        init.body as string
      ) as LlmWireChatCompletionRequest;
      expect(body.temperature).toBeUndefined();
    });

    it('carries the override model in the request body when options provide one', async (): Promise<void> => {
      fetchMock.mockResolvedValue(
        mockJsonResponse({
          choices: [{ message: { role: 'assistant', content: 'ok' } }],
        })
      );

      await client.generate('Hi', undefined, { model: 'vision-model' });

      const [, init] = fetchMock.mock.calls[0];
      const body = JSON.parse(
        init.body as string
      ) as LlmWireChatCompletionRequest;
      expect(body.model).toBe('vision-model');
    });

    it('keeps the pool model in the request body when no override is provided', async (): Promise<void> => {
      fetchMock.mockResolvedValue(
        mockJsonResponse({
          choices: [{ message: { role: 'assistant', content: 'ok' } }],
        })
      );

      await client.generate('Hi');

      const [, init] = fetchMock.mock.calls[0];
      const body = JSON.parse(
        init.body as string
      ) as LlmWireChatCompletionRequest;
      expect(body.model).toBe('test-model');
    });

    it('passes an undici dispatcher with timeouts disabled so non-streamed generations are waited out', async (): Promise<void> => {
      fetchMock.mockResolvedValue(
        mockJsonResponse({
          choices: [{ message: { role: 'assistant', content: 'ok' } }],
        })
      );

      await client.generate('Hi');

      const [, init] = fetchMock.mock.calls[0];
      const initRecord = init as RequestInit & {
        dispatcher?: { constructor: { name: string } };
      };
      expect(initRecord.dispatcher).toBeDefined();
      // undici Agent instances report 'Dispatcher' as their constructor name's base
      expect(initRecord.dispatcher.constructor.name).toBe('Agent');
    });

    it('appends only the endpoint to the host as configured (config carries the /v1 route)', async (): Promise<void> => {
      client = makeClient(
        { flavor: LlmHostFlavor.Ollama, isLocal: true },
        {
          llmHosts: [
            {
              url: new URL('http://localhost:11434'),
              token: null,
              isLocal: true,
            },
          ],
        }
      );
      fetchMock.mockResolvedValueOnce(
        mockJsonResponse({
          choices: [{ message: { role: 'assistant', content: 'ok' } }],
        })
      );
      fetchMock.mockResolvedValueOnce(
        mockJsonResponse({ data: [{ index: 0, embedding: [0.1] }] })
      );

      await client.generate('Hi');
      await client.embed('text');

      expect(String(fetchMock.mock.calls[0][0] as string)).toBe(
        'http://localhost:11434/chat/completions'
      );
      expect(String(fetchMock.mock.calls[1][0] as string)).toBe(
        'http://localhost:11434/embeddings'
      );
    });

    it('wraps fetch errors preserving .cause', async (): Promise<void> => {
      const cause = new Error('network down');
      fetchMock.mockRejectedValue(cause);

      await expect(client.generate('Hi')).rejects.toThrow(
        'Failed to generate a response from the LLM.'
      );
      await expect(client.generate('Hi')).rejects.toMatchObject({ cause });
    });
  });

  describe('Bearer token', (): void => {
    it('sends Authorization header only when the host token is non-null', async (): Promise<void> => {
      client = makeClient(
        { flavor: LlmHostFlavor.Generic, isLocal: false },
        {
          llmHosts: [
            {
              url: new URL('https://api.example.com/v1'),
              token: 'secret-token',
              isLocal: false,
            },
          ],
        }
      );

      fetchMock.mockResolvedValue(
        mockJsonResponse({
          choices: [{ message: { role: 'assistant', content: 'ok' } }],
        })
      );

      await client.generate('Hi');

      const [url, init] = fetchMock.mock.calls[0];
      expect((init.headers as Record<string, string>).Authorization).toBe(
        'Bearer secret-token'
      );
      expect(String(url as string)).toBe(
        'https://api.example.com/v1/chat/completions'
      );
    });

    it('omits Authorization header when token is null', async (): Promise<void> => {
      client = makeClient();

      fetchMock.mockResolvedValue(
        mockJsonResponse({
          choices: [{ message: { role: 'assistant', content: 'ok' } }],
        })
      );

      await client.generate('Hi');

      const [, init] = fetchMock.mock.calls[0];
      expect(
        (init.headers as Record<string, string>).Authorization
      ).toBeUndefined();
    });
  });

  describe('generateStructured()', (): void => {
    beforeEach((): void => {
      client = makeClient();
    });

    it('sends a leading system message and json_schema response_format, parses trimmed JSON', async (): Promise<void> => {
      fetchMock.mockResolvedValue(
        mockJsonResponse({
          choices: [
            {
              message: {
                role: 'assistant',
                content: '{"answer": 42} trailing junk',
              },
            },
          ],
        })
      );

      const requestData: IStructuredRequestData = {
        systemPrompt: 'Always respond in JSON.',
        schema: { type: 'object', properties: { answer: { type: 'number' } } },
      };

      const result = await client.generateStructured<{ answer: number }>(
        'What is the answer?',
        requestData
      );

      const [, init] = fetchMock.mock.calls[0];
      const body = JSON.parse(
        init.body as string
      ) as LlmWireChatCompletionRequest;
      expect(body.messages[0]).toEqual({
        role: 'system',
        content: 'Always respond in JSON.',
      });
      expect(body.messages[1]).toEqual({
        role: 'user',
        content: 'What is the answer?',
      });
      expect(body.response_format).toEqual({
        type: 'json_schema',
        json_schema: {
          name: 'result',
          schema: {
            type: 'object',
            properties: { answer: { type: 'number' } },
          },
        },
      });
      expect(result.data).toEqual({ answer: 42 });
      expect(result.exchange.response.content).toBe(
        '{"answer": 42} trailing junk'
      );
    });

    it('wraps parse failures preserving .cause', async (): Promise<void> => {
      fetchMock.mockResolvedValue(
        mockJsonResponse({
          choices: [
            { message: { role: 'assistant', content: 'not json at all' } },
          ],
        })
      );

      const requestData: IStructuredRequestData = {
        systemPrompt: 'sys',
        schema: {},
      };

      await expect(
        client.generateStructured('prompt', requestData)
      ).rejects.toThrow('Failed to send the LLM a structured request.');
    });
  });

  describe('system message consolidation', (): void => {
    beforeEach((): void => {
      client = makeClient();
    });

    it('merges multiple system messages into a single leading system message', async (): Promise<void> => {
      fetchMock.mockResolvedValue(
        mockJsonResponse({
          choices: [{ message: { role: 'assistant', content: 'ok' } }],
        })
      );

      const context: LlmMessage[] = [
        { role: LlmRole.System, content: 'You are a helpful assistant.' },
        { role: LlmRole.User, content: 'hello' },
        { role: LlmRole.System, content: 'Summary of earlier conversation.' },
        { role: LlmRole.Assistant, content: 'earlier reply' },
      ];

      await client.sendMessage('next prompt', context);

      const [, init] = fetchMock.mock.calls[0];
      const body = JSON.parse(
        init.body as string
      ) as LlmWireChatCompletionRequest;
      expect(body.messages).toEqual([
        {
          role: 'system',
          content:
            'You are a helpful assistant.\n\nSummary of earlier conversation.',
        },
        { role: 'user', content: 'hello' },
        { role: 'assistant', content: 'earlier reply' },
        { role: 'user', content: 'next prompt' },
      ]);
    });

    it('skips empty system message content when consolidating', async (): Promise<void> => {
      fetchMock.mockResolvedValue(
        mockJsonResponse({
          choices: [{ message: { role: 'assistant', content: 'ok' } }],
        })
      );

      const context: LlmMessage[] = [
        { role: LlmRole.System, content: 'You are a helpful assistant.' },
        { role: LlmRole.System, content: '   ' },
        { role: LlmRole.System, content: 'Summary.' },
      ];

      await client.sendMessage('hi', context);

      const [, init] = fetchMock.mock.calls[0];
      const body = JSON.parse(
        init.body as string
      ) as LlmWireChatCompletionRequest;
      expect(body.messages[0]).toEqual({
        role: 'system',
        content: 'You are a helpful assistant.\n\nSummary.',
      });
    });

    it('moves a single system message to the front when it is not already first', async (): Promise<void> => {
      fetchMock.mockResolvedValue(
        mockJsonResponse({
          choices: [{ message: { role: 'assistant', content: 'ok' } }],
        })
      );

      const context: LlmMessage[] = [
        { role: LlmRole.User, content: 'hello' },
        { role: LlmRole.System, content: 'You are a helpful assistant.' },
      ];

      await client.sendMessage('hi', context);

      const [, init] = fetchMock.mock.calls[0];
      const body = JSON.parse(
        init.body as string
      ) as LlmWireChatCompletionRequest;
      expect(body.messages.map((message) => message.role)).toEqual([
        'system',
        'user',
        'user',
      ]);
    });

    it('leaves messages untouched when one system message is already first', async (): Promise<void> => {
      fetchMock.mockResolvedValue(
        mockJsonResponse({
          choices: [{ message: { role: 'assistant', content: 'ok' } }],
        })
      );

      const context: LlmMessage[] = [
        { role: LlmRole.System, content: 'You are a helpful assistant.' },
        { role: LlmRole.User, content: 'hello' },
      ];

      await client.sendMessage('hi', context);

      const [, init] = fetchMock.mock.calls[0];
      const body = JSON.parse(
        init.body as string
      ) as LlmWireChatCompletionRequest;
      expect(body.messages).toEqual([
        { role: 'system', content: 'You are a helpful assistant.' },
        { role: 'user', content: 'hello' },
        { role: 'user', content: 'hi' },
      ]);
    });
  });

  describe('sendMessage()', (): void => {
    beforeEach((): void => {
      client = makeClient();
    });

    it('appends the user message, pushes the assistant response into context, and returns both', async (): Promise<void> => {
      fetchMock.mockResolvedValue(
        mockJsonResponse({
          choices: [
            { message: { role: 'assistant', content: 'Hello to you!' } },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
        })
      );

      const context: LlmMessage[] = [
        { role: LlmRole.System, content: 'You are a helpful assistant.' },
        { role: LlmRole.User, content: 'Previous question' },
        { role: LlmRole.Assistant, content: 'Previous answer' },
      ];

      const result = await client.sendMessage('New question', context);

      const [, init] = fetchMock.mock.calls[0];
      const body = JSON.parse(
        init.body as string
      ) as LlmWireChatCompletionRequest;
      expect(body.messages).toHaveLength(4);
      expect(body.messages[3]).toEqual({
        role: 'user',
        content: 'New question',
      });
      expect(body.stream).toBe(false);

      expect(context).toHaveLength(4);
      expect(context[3]).toEqual({
        role: 'assistant',
        content: 'Hello to you!',
      });

      expect(result.data).toBe(context);
      expect(result.exchange.response.message.content).toBe('Hello to you!');
      expect(result.exchange.response.message.role).toBe(LlmRole.Assistant);
      expect(result.exchange.response.totalTokens).toBe(14);
    });

    it('attaches images as image_url content parts on the wire', async (): Promise<void> => {
      fetchMock.mockResolvedValue(
        mockJsonResponse({
          choices: [
            { message: { role: 'assistant', content: 'I see a cat.' } },
          ],
        })
      );

      const context: LlmMessage[] = [];
      const result = await client.sendMessage('What is this?', context, [
        'aGVsbG8=',
      ]);

      const [, init] = fetchMock.mock.calls[0];
      expect(JSON.parse(init.body as string)).toEqual({
        model: 'test-model',
        stream: false,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'What is this?' },
              {
                type: 'image_url',
                image_url: { url: 'data:image/jpeg;base64,aGVsbG8=' },
              },
            ],
          },
        ],
      });

      expect(result.data).toBe(context);
      expect(context[0]).toEqual({
        role: 'assistant',
        content: 'I see a cat.',
      });
    });

    it('serializes tool calls and tool results as structured wire messages', async (): Promise<void> => {
      fetchMock.mockResolvedValue(
        mockJsonResponse({
          choices: [{ message: { role: 'assistant', content: 'Done.' } }],
        })
      );

      const toolResult = JSON.stringify({
        tool: 'skill_list',
        ok: true,
        result: 'No skill packs installed.',
      });
      const context: LlmMessage[] = [
        { role: LlmRole.System, content: 'You are a helpful assistant.' },
        {
          role: LlmRole.Assistant,
          content: '',
          toolCalls: [
            { id: 'call_0', name: 'skill_list', arguments: { detail: 'all' } },
          ],
        },
        {
          role: LlmRole.Tool,
          toolCallId: 'call_0',
          content: toolResult,
        },
      ];

      await client.sendMessage('Continue', context);

      const [, init] = fetchMock.mock.calls[0];
      const body = JSON.parse(
        init.body as string
      ) as LlmWireChatCompletionRequest;
      expect(body.messages).toEqual([
        {
          role: 'system',
          content: 'You are a helpful assistant.',
        },
        {
          role: 'assistant',
          content: '',
          tool_calls: [
            {
              id: 'call_0',
              type: 'function',
              function: {
                name: 'skill_list',
                arguments: '{"detail":"all"}',
              },
            },
          ],
        },
        {
          role: 'tool',
          content: toolResult,
          tool_call_id: 'call_0',
        },
        {
          role: 'user',
          content: 'Continue',
        },
      ]);
    });

    it('wraps fetch failures preserving .cause', async (): Promise<void> => {
      const cause = new Error('boom');
      fetchMock.mockRejectedValue(cause);
      const context: LlmMessage[] = [];

      await expect(client.sendMessage('Hi', context)).rejects.toMatchObject({
        cause,
      });
    });
  });

  describe('sendMessageAndGetStream()', (): void => {
    beforeEach((): void => {
      client = makeClient();
    });

    it('returns an AsyncIterable of LlmStreamChunk parsed from SSE with usage on the final chunk', async (): Promise<void> => {
      const sseBody = [
        'data: {"choices":[{"delta":{"role":"assistant","content":"Hel"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"lo!"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":""}}],"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5}}\n\n',
        'data: [DONE]\n\n',
      ];
      fetchMock.mockResolvedValue(sseResponse(sseBody));

      const context: LlmMessage[] = [];
      const result = await client.sendMessageAndGetStream('Hi', context);

      expect(result).not.toBeNull();

      const [, init] = fetchMock.mock.calls[0];
      const body = JSON.parse(
        init.body as string
      ) as LlmWireChatCompletionRequest;
      expect(body.stream).toBe(true);
      expect(body.stream_options).toEqual({ include_usage: true });

      const chunks: LlmStreamChunk[] = [];
      for await (const chunk of (
        result as { exchange: { response: AsyncIterable<LlmStreamChunk> } }
      ).exchange.response) {
        chunks.push(chunk);
      }

      expect(chunks.map((chunk) => chunk.content)).toEqual(['Hel', 'lo!', '']);
      expect(chunks[chunks.length - 1].done).toBe(true);
      expect(chunks[chunks.length - 1].promptTokens).toBe(3);
      expect(chunks[chunks.length - 1].completionTokens).toBe(2);
      expect((result as { data: LlmMessage[] }).data).toBe(context);
    });

    it('handles chunks split across network reads', async (): Promise<void> => {
      const sseBody = [
        'data: {"choices":[{"delta":{"content":"par"}}]}\n\ndata: {"choices":[{"del',
        'ta":{"content":"tial"}}]}\n\ndata: [DONE]\n\n',
      ];
      fetchMock.mockResolvedValue(sseResponse(sseBody));

      const result = await client.sendMessageAndGetStream('Hi', []);

      const chunks: LlmStreamChunk[] = [];
      for await (const chunk of (
        result as { exchange: { response: AsyncIterable<LlmStreamChunk> } }
      ).exchange.response) {
        chunks.push(chunk);
      }

      expect(chunks.map((chunk) => chunk.content)).toEqual(['par', 'tial', '']);
      expect(chunks[chunks.length - 1].done).toBe(true);
    });

    it('surfaces reasoning deltas from reasoning_content and reasoning fields', async (): Promise<void> => {
      const sseBody = [
        'data: {"choices":[{"delta":{"role":"assistant","reasoning_content":"step one"}}]}\n\n',
        'data: {"choices":[{"delta":{"reasoning_content":"step two","content":""}}]}\n\n',
        'data: {"choices":[{"delta":{"reasoning":"openrouter thought","content":"Hi"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"there"}}]}\n\n',
        'data: [DONE]\n\n',
      ];
      fetchMock.mockResolvedValue(sseResponse(sseBody));

      const result = await client.sendMessageAndGetStream('Hi', []);

      const chunks: LlmStreamChunk[] = [];
      for await (const chunk of (
        result as { exchange: { response: AsyncIterable<LlmStreamChunk> } }
      ).exchange.response) {
        chunks.push(chunk);
      }

      expect(chunks).toEqual([
        { content: '', done: false, reasoning: 'step one' },
        { content: '', done: false, reasoning: 'step two' },
        { content: 'Hi', done: false, reasoning: 'openrouter thought' },
        { content: 'there', done: false },
        { content: '', done: true },
      ]);
    });

    it('rejects with the HTTP status error as .cause when the response is non-ok', async (): Promise<void> => {
      fetchMock.mockResolvedValue(
        mockJsonResponse({ error: 'server exploded' }, 500)
      );

      const rejection = await client
        .sendMessageAndGetStream('Hi', [])
        .catch((reason: unknown): Error => reason as Error);
      const error = rejection as Error;

      expect(error).toBeInstanceOf(Error);
      expect(error.message).toBe(
        'Failed to send the LLM a message and retrieve a stream.'
      );
      expect(error.cause).toBeInstanceOf(LlmHttpError);
      expect((error.cause as LlmHttpError).status).toBe(500);
      expect((error.cause as Error).message).toBe(
        'The LLM API at http://localhost:11434/v1/chat/completions responded with status 500: {"error":"server exploded"}'
      );
    });

    it('truncates long error bodies in the status error message', async (): Promise<void> => {
      fetchMock.mockResolvedValue(
        mockJsonResponse({ error: 'x'.repeat(600) }, 400)
      );

      const rejection = await client
        .sendMessageAndGetStream('Hi', [])
        .catch((reason: unknown): Error => reason as Error);
      const error = rejection as Error;

      expect(error.message).toBe(
        'Failed to send the LLM a message and retrieve a stream.'
      );
      expect((error.cause as Error).message).toBe(
        `The LLM API at http://localhost:11434/v1/chat/completions responded with status 400: ${'{"error":"' + 'x'.repeat(490)}`
      );
    });

    it('yields a terminal done chunk with usage when the stream ends without [DONE]', async (): Promise<void> => {
      const sseBody = [
        'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"lo!"}}],"usage":{"prompt_tokens":7,"completion_tokens":4,"total_tokens":11}}\n\n',
      ];
      fetchMock.mockResolvedValue(sseResponse(sseBody));

      const result = await client.sendMessageAndGetStream('Hi', []);

      expect(result).not.toBeNull();

      const chunks: LlmStreamChunk[] = [];
      for await (const chunk of (
        result as { exchange: { response: AsyncIterable<LlmStreamChunk> } }
      ).exchange.response) {
        chunks.push(chunk);
      }

      expect(chunks.map((chunk) => chunk.content)).toEqual(['Hel', 'lo!', '']);
      expect(chunks[chunks.length - 1].done).toBe(true);
      expect(chunks[chunks.length - 1].promptTokens).toBe(7);
      expect(chunks[chunks.length - 1].completionTokens).toBe(4);
    });

    it('wraps fetch failures preserving .cause', async (): Promise<void> => {
      const cause = new Error('stream boom');
      fetchMock.mockRejectedValue(cause);

      await expect(client.sendMessageAndGetStream('Hi', [])).rejects.toThrow(
        'Failed to send the LLM a message and retrieve a stream.'
      );
      await expect(
        client.sendMessageAndGetStream('Hi', [])
      ).rejects.toMatchObject({ cause });
    });

    it('surfaces streamed tool_call fragments from delta.tool_calls', async (): Promise<void> => {
      const sseBody = [
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"web_fetch","arguments":"{\\"u"}}]}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"rl\\": \\"https://example.com\\"}"}}]}}]}\n\n',
        'data: [DONE]\n\n',
      ];
      fetchMock.mockResolvedValue(sseResponse(sseBody));

      const result = await client.sendMessageAndGetStream('Hi', []);

      expect(result).not.toBeNull();

      const chunks: LlmStreamChunk[] = [];
      for await (const chunk of (
        result as { exchange: { response: AsyncIterable<LlmStreamChunk> } }
      ).exchange.response) {
        chunks.push(chunk);
      }

      expect(chunks[0].toolCalls).toEqual([
        { index: 0, id: 'call_1', name: 'web_fetch', argumentsDelta: '{"u' },
      ]);
      expect(chunks[1].toolCalls).toEqual([
        { index: 0, argumentsDelta: 'rl": "https://example.com"}' },
      ]);
      expect(chunks[2].done).toBe(true);
    });

    it('yields tool-call-only deltas alongside interleaved reasoning', async (): Promise<void> => {
      const sseBody = [
        'data: {"choices":[{"delta":{"reasoning":"thinking about tools"}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"echo_tool","arguments":"{}"}}]}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"call_2","function":{"name":"skill_list","arguments":"{\\"query\\":\\"docs\\"}"}}]}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"calling tools"}}]}\n\n',
        'data: [DONE]\n\n',
      ];
      fetchMock.mockResolvedValue(sseResponse(sseBody));

      const result = await client.sendMessageAndGetStream('Hi', []);

      const chunks: LlmStreamChunk[] = [];
      for await (const chunk of (
        result as { exchange: { response: AsyncIterable<LlmStreamChunk> } }
      ).exchange.response) {
        chunks.push(chunk);
      }

      expect(chunks).toHaveLength(5);
      expect(chunks[0].reasoning).toBe('thinking about tools');
      expect(chunks[1].toolCalls).toEqual([
        { index: 0, id: 'call_1', name: 'echo_tool', argumentsDelta: '{}' },
      ]);
      expect(chunks[2].toolCalls).toEqual([
        {
          index: 1,
          id: 'call_2',
          name: 'skill_list',
          argumentsDelta: '{"query":"docs"}',
        },
      ]);
      expect(chunks[3].content).toBe('calling tools');
      expect(chunks[4].done).toBe(true);
    });
  });

  describe('streamChatTurn()', (): void => {
    beforeEach((): void => {
      client = makeClient();
    });

    it('posts the agent messages verbatim with tools and stream options, and returns the messages as data', async (): Promise<void> => {
      fetchMock.mockResolvedValue(
        sseResponse([
          'data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n',
          'data: [DONE]\n\n',
        ])
      );

      const tools: ILlmToolDefinition[] = [
        {
          type: 'function',
          function: {
            name: 'web_fetch',
            description: 'Fetches a web page.',
            parameters: { type: 'object' },
          },
        },
      ];
      const messages: LlmMessage[] = [
        { role: LlmRole.System, content: 'You are a helpful assistant.' },
        { role: LlmRole.User, content: 'Hello' },
      ];

      const result = await client.streamChatTurn(messages, { tools });

      expect(result).not.toBeNull();

      const [, init] = fetchMock.mock.calls[0];
      const body = JSON.parse(
        init.body as string
      ) as LlmWireChatCompletionRequest;
      expect(body.model).toBe('test-model');
      expect(body.messages).toEqual([
        { role: LlmRole.System, content: 'You are a helpful assistant.' },
        { role: LlmRole.User, content: 'Hello' },
      ]);
      expect(body.tools).toEqual(tools);
      expect(body).not.toHaveProperty('tool_choice');
      expect(body.stream).toBe(true);
      expect(body.stream_options).toEqual({ include_usage: true });

      const chunks: LlmStreamChunk[] = [];
      for await (const chunk of (
        result as { exchange: { response: AsyncIterable<LlmStreamChunk> } }
      ).exchange.response) {
        chunks.push(chunk);
      }

      expect(chunks.map((chunk) => chunk.content)).toEqual(['Hi', '']);
      expect((result as { data: LlmMessage[] }).data).toBe(messages);
    });

    it('consolidates split system messages like the chat path', async (): Promise<void> => {
      fetchMock.mockResolvedValue(sseResponse(['data: [DONE]\n\n']));

      const messages: LlmMessage[] = [
        { role: LlmRole.System, content: 'One.' },
        { role: LlmRole.System, content: 'Two.' },
        { role: LlmRole.User, content: 'Hello' },
      ];

      await client.streamChatTurn(messages);

      const [, init] = fetchMock.mock.calls[0];
      const body = JSON.parse(
        init.body as string
      ) as LlmWireChatCompletionRequest;
      expect(body.messages).toEqual([
        { role: LlmRole.System, content: 'One.\n\nTwo.' },
        { role: LlmRole.User, content: 'Hello' },
      ]);
    });

    it('omits the tools field when no tools are provided', async (): Promise<void> => {
      fetchMock.mockResolvedValue(sseResponse(['data: [DONE]\n\n']));

      await client.streamChatTurn([{ role: LlmRole.User, content: 'Hi' }]);

      const [, init] = fetchMock.mock.calls[0];
      const body = JSON.parse(init.body as string) as Record<string, unknown>;
      expect(body.tools).toBeUndefined();
      expect(body.tool_choice).toBeUndefined();
    });

    it('rejects with LlmHttpError carrying the status when the response is non-ok', async (): Promise<void> => {
      fetchMock.mockResolvedValue(mockJsonResponse({ error: 'nope' }, 503));

      const rejection = await client
        .streamChatTurn([{ role: LlmRole.User, content: 'Hi' }])
        .catch((reason: unknown): unknown => reason);

      expect(rejection).toBeInstanceOf(LlmHttpError);
      expect((rejection as LlmHttpError).status).toBe(503);
      expect((rejection as Error).message).toBe(
        'The LLM API at http://localhost:11434/v1/chat/completions responded with status 503: {"error":"nope"}'
      );
    });

    it('returns null when the response body is missing', async (): Promise<void> => {
      fetchMock.mockResolvedValue(new Response(null, { status: 200 }));

      const result = await client.streamChatTurn([
        { role: LlmRole.User, content: 'Hi' },
      ]);

      expect(result).toBeNull();
    });

    it('rethrows fetch failures unwrapped so callers can classify them', async (): Promise<void> => {
      const abortError = new Error('The operation was aborted.');
      abortError.name = 'AbortError';
      fetchMock.mockRejectedValue(abortError);

      const rejection = await client
        .streamChatTurn([{ role: LlmRole.User, content: 'Hi' }])
        .catch((reason: unknown): unknown => reason);

      expect(rejection).toBe(abortError);
      expect((rejection as Error).name).toBe('AbortError');
    });

    it('passes the caller signal through to the underlying fetch', async (): Promise<void> => {
      fetchMock.mockResolvedValue(sseResponse(['data: [DONE]\n\n']));

      const controller = new AbortController();
      const messages: LlmMessage[] = [{ role: LlmRole.User, content: 'Hi' }];

      await client.streamChatTurn(messages, { signal: controller.signal });

      const [, init] = fetchMock.mock.calls[0];
      expect(init.signal).toBe(controller.signal);
    });
  });

  describe('embed() / embedBatch()', (): void => {
    beforeEach((): void => {
      client = makeClient();
    });

    it('embed() posts { model, input } to /v1/embeddings and returns data[0].embedding', async (): Promise<void> => {
      fetchMock.mockResolvedValue(
        mockJsonResponse({
          data: [{ index: 0, embedding: [0.1, 0.2, 0.3] }],
        })
      );

      const embedding = await client.embed('some text');

      const [url, init] = fetchMock.mock.calls[0];
      expect(String(url as string)).toBe(
        'http://localhost:11434/v1/embeddings'
      );
      expect(JSON.parse(init.body as string)).toEqual({
        model: 'embed-model',
        input: 'some text',
      });
      expect(embedding).toEqual([0.1, 0.2, 0.3]);
    });

    it('throws when no embedding model is configured', async (): Promise<void> => {
      client = makeClient(
        { flavor: LlmHostFlavor.Ollama, isLocal: true },
        { llmEmbeddingModel: null }
      );

      await expect(client.embed('text')).rejects.toThrow(
        'No embedding model configured.'
      );
    });

    it('embedBatch() posts the input array and maps data[].embedding in input order', async (): Promise<void> => {
      fetchMock.mockResolvedValue(
        mockJsonResponse({
          data: [
            { index: 1, embedding: [0.4, 0.5] },
            { index: 0, embedding: [0.1, 0.2] },
            { index: 2, embedding: [0.7] },
          ],
        })
      );

      const embeddings = await client.embedBatch(['a', 'b', 'c']);

      const [, init] = fetchMock.mock.calls[0];
      expect(JSON.parse(init.body as string)).toEqual({
        model: 'embed-model',
        input: ['a', 'b', 'c'],
      });
      expect(embeddings).toEqual([[0.1, 0.2], [0.4, 0.5], [0.7]]);
    });

    it('embedBatch() returns [] for empty input without a fetch', async (): Promise<void> => {
      const embeddings = await client.embedBatch([]);

      expect(embeddings).toEqual([]);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('embedBatch() throws when no embedding model is configured', async (): Promise<void> => {
      client = makeClient(
        { flavor: LlmHostFlavor.Ollama, isLocal: true },
        { llmEmbeddingModel: null }
      );

      await expect(client.embedBatch(['a'])).rejects.toThrow(
        'No embedding model configured.'
      );
    });
  });

  describe('interpretImages()', (): void => {
    beforeEach((): void => {
      client = makeClient();
    });

    it('returns empty string when no images are provided', async (): Promise<void> => {
      const result = await client.interpretImages([]);

      expect(result).toBe('');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('sends the hardcoded vision prompt with image content parts', async (): Promise<void> => {
      fetchMock.mockResolvedValue(
        mockJsonResponse({
          choices: [
            {
              message: {
                role: 'assistant',
                content: '  A cat sitting on a mat.  ',
              },
            },
          ],
        })
      );

      const result = await client.interpretImages(
        ['img1', 'img2'],
        'The bot generated this image.'
      );

      const [url, init] = fetchMock.mock.calls[0];
      expect(String(url as string)).toBe(
        'http://localhost:11434/v1/chat/completions'
      );
      expect(JSON.parse(init.body as string)).toEqual({
        model: 'test-model',
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: `${visionPrompt}\n\nContext for these images:\nThe bot generated this image.`,
              },
              {
                type: 'image_url',
                image_url: { url: 'data:image/jpeg;base64,img1' },
              },
              {
                type: 'image_url',
                image_url: { url: 'data:image/jpeg;base64,img2' },
              },
            ],
          },
        ],
      });
      expect(result).toBe('A cat sitting on a mat.');
    });

    it('omits the context paragraph when no context prompt is given', async (): Promise<void> => {
      fetchMock.mockResolvedValue(
        mockJsonResponse({
          choices: [{ message: { role: 'assistant', content: 'A scene.' } }],
        })
      );

      await client.interpretImages(['img1']);

      const [, init] = fetchMock.mock.calls[0];
      expect(JSON.parse(init.body as string)).toEqual({
        model: 'test-model',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: visionPrompt },
              {
                type: 'image_url',
                image_url: { url: 'data:image/jpeg;base64,img1' },
              },
            ],
          },
        ],
      });
    });

    it('wraps fetch failures preserving .cause', async (): Promise<void> => {
      const cause = new Error('vision boom');
      fetchMock.mockRejectedValue(cause);

      await expect(client.interpretImages(['img1'])).rejects.toThrow(
        'Failed to interpret image(s) via the LLM.'
      );
    });
  });

  describe('interpretMedia()', (): void => {
    beforeEach((): void => {
      client = makeClient();
    });

    it('returns an empty string without a fetch for empty segments', async (): Promise<void> => {
      const result = await client.interpretMedia([], 'Describe.');

      expect(result).toBe('');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('sends one user message with parts in the stable order and maps the media kinds', async (): Promise<void> => {
      fetchMock.mockResolvedValue(
        mockJsonResponse({
          choices: [
            {
              message: {
                role: 'assistant',
                content: '  A scene with audio.  ',
              },
            },
          ],
        })
      );

      const result = await client.interpretMedia(
        [
          { kind: 'image', data: 'img1' },
          { kind: 'video', data: 'viddata', mediaType: 'video/mp4' },
          { kind: 'audio-mp3', data: 'mp3data' },
          { kind: 'audio-wav', data: 'wavdata' },
        ],
        'Describe each record.'
      );

      const [url, init] = fetchMock.mock.calls[0];
      expect(String(url as string)).toBe(
        'http://localhost:11434/v1/chat/completions'
      );
      expect(JSON.parse(init.body as string)).toEqual({
        model: 'test-model',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Describe each record.' },
              {
                type: 'image_url',
                image_url: { url: 'data:image/jpeg;base64,img1' },
              },
              {
                type: 'input_audio',
                input_audio: { data: 'mp3data', format: 'mp3' },
              },
              {
                type: 'input_audio',
                input_audio: { data: 'wavdata', format: 'wav' },
              },
              {
                type: 'video_url',
                video_url: { url: 'data:video/mp4;base64,viddata' },
              },
            ],
          },
        ],
      });
      expect(result).toBe('A scene with audio.');
    });

    it('carries the override model through the options bag', async (): Promise<void> => {
      fetchMock.mockResolvedValue(
        mockJsonResponse({
          choices: [{ message: { role: 'assistant', content: 'ok' } }],
        })
      );

      await client.interpretMedia(
        [{ kind: 'image', data: 'img1' }],
        'Describe.',
        { model: 'vision-model' }
      );

      const [, init] = fetchMock.mock.calls[0];
      const body = JSON.parse(
        init.body as string
      ) as LlmWireChatCompletionRequest;
      expect(body.model).toBe('vision-model');
    });
  });

  describe('post-override model unload', (): void => {
    beforeEach((): void => {
      client = makeClient();
    });

    it('unloads an overridden model after a successful generate call', async (): Promise<void> => {
      fetchMock.mockResolvedValue(
        mockJsonResponse({
          choices: [{ message: { role: 'assistant', content: 'ok' } }],
        })
      );
      const freeModelSpy = jest
        .spyOn(OllamaLifecycleStrategy.prototype, 'freeModel')
        .mockResolvedValue(true);

      await client.generate('Say hi.', undefined, { model: 'vision-model' });

      expect(freeModelSpy).toHaveBeenCalledWith('vision-model');
    });

    it('does not unload when the override equals the pool model or is absent', async (): Promise<void> => {
      const freeModelSpy = jest
        .spyOn(OllamaLifecycleStrategy.prototype, 'freeModel')
        .mockResolvedValue(true);
      fetchMock
        .mockResolvedValueOnce(
          mockJsonResponse({
            choices: [{ message: { role: 'assistant', content: 'ok' } }],
          })
        )
        .mockResolvedValueOnce(
          mockJsonResponse({
            choices: [{ message: { role: 'assistant', content: 'ok' } }],
          })
        );

      await client.generate('Say hi.', undefined, { model: 'test-model' });
      await client.generate('Say hi.');

      expect(freeModelSpy).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('unloads an overridden model after a successful interpretMedia call', async (): Promise<void> => {
      fetchMock.mockResolvedValue(
        mockJsonResponse({
          choices: [{ message: { role: 'assistant', content: 'ok' } }],
        })
      );
      const freeModelSpy = jest
        .spyOn(OllamaLifecycleStrategy.prototype, 'freeModel')
        .mockResolvedValue(true);

      await client.interpretMedia(
        [{ kind: 'image', data: 'img1' }],
        'Describe.',
        { model: 'vision-model' }
      );

      expect(freeModelSpy).toHaveBeenCalledWith('vision-model');
    });

    it('still completes the call when the unload attempt fails', async (): Promise<void> => {
      fetchMock.mockResolvedValue(
        mockJsonResponse({
          choices: [{ message: { role: 'assistant', content: 'ok' } }],
        })
      );
      jest
        .spyOn(OllamaLifecycleStrategy.prototype, 'freeModel')
        .mockRejectedValue(new Error('unload failed'));

      await expect(
        client.generate('Say hi.', undefined, { model: 'vision-model' })
      ).resolves.toBeDefined();
    });
  });

  describe('lifecycle delegation', (): void => {
    it('delegates free(), isModelLoaded(), waitForModelUnload(), getContextWindow(), and hasInputModality() to the strategy', async (): Promise<void> => {
      client = makeClient();

      const freeSpy = jest
        .spyOn(OllamaLifecycleStrategy.prototype, 'free')
        .mockResolvedValue(true);
      const isModelLoadedSpy = jest
        .spyOn(OllamaLifecycleStrategy.prototype, 'isModelLoaded')
        .mockResolvedValue(false);
      const waitForModelUnloadSpy = jest
        .spyOn(OllamaLifecycleStrategy.prototype, 'waitForModelUnload')
        .mockResolvedValue(true);
      const getContextWindowSpy = jest
        .spyOn(OllamaLifecycleStrategy.prototype, 'getContextWindow')
        .mockResolvedValue(4096);
      const hasInputModalitySpy = jest
        .spyOn(OllamaLifecycleStrategy.prototype, 'hasInputModality')
        .mockResolvedValue(true);

      const llmClient: ILlmClient = client;

      expect(await llmClient.free()).toBe(true);
      expect(freeSpy).toHaveBeenCalledTimes(1);

      expect(await llmClient.isModelLoaded()).toBe(false);
      expect(isModelLoadedSpy).toHaveBeenCalledTimes(1);

      expect(await llmClient.waitForModelUnload(250)).toBe(true);
      expect(waitForModelUnloadSpy).toHaveBeenCalledWith(250);

      expect(await llmClient.getContextWindow()).toBe(4096);
      expect(getContextWindowSpy).toHaveBeenCalledTimes(1);

      expect(await llmClient.hasVisionCapability('some-model')).toBe(true);
      expect(hasInputModalitySpy).toHaveBeenCalledWith(
        'some-model',
        LlmModality.Image
      );
    });
  });

  describe('show()', (): void => {
    beforeEach((): void => {
      client = makeClient();
    });

    it('queries /api/show and maps the payload to LlmShowResponse', async (): Promise<void> => {
      fetchMock.mockResolvedValue(
        mockJsonResponse({
          model_info: { 'gemma.context_length': 100000 },
          capabilities: ['vision'],
        })
      );

      const result = await client.show();

      const [url, init] = fetchMock.mock.calls[0];
      expect(String(url as string)).toBe('http://localhost:11434/api/show');
      expect(JSON.parse(init.body as string)).toEqual({ model: 'test-model' });
      expect(result).toEqual({
        model_info: { 'gemma.context_length': 100000 },
        capabilities: ['vision'],
      });
    });

    it('passes the model argument through', async (): Promise<void> => {
      fetchMock.mockResolvedValue(mockJsonResponse({ capabilities: [] }));

      await client.show('other-model');

      const [, init] = fetchMock.mock.calls[0];
      expect(JSON.parse(init.body as string)).toEqual({ model: 'other-model' });
    });

    it('wraps failures preserving .cause', async (): Promise<void> => {
      const cause = new Error('show boom');
      fetchMock.mockRejectedValue(cause);

      await expect(client.show()).rejects.toThrow(
        "Failed to query the LLM for model details for 'test-model'."
      );
      await expect(client.show()).rejects.toMatchObject({ cause });
    });
  });
});
