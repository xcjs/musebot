import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';

import { TaskQueueStrategy } from '../../../enums/TaskQueueStrategy.js';
import {
  createMockLogger,
  createMockServiceContainer,
  MockContainer,
} from '../../../test-utils/mockBotServiceContainer.js';
import type { ILlmClient } from '../../clients/llm/ILlmClient.js';
import type { ComfyUiClient } from '../../clients/media/comfy-ui/ComfyUiClient.js';
import {
  MediaCollectionResponse,
  MediaContainer,
} from '../../clients/media/comfy-ui/extensions/MediaResponse.js';
import type { IConfigurationService } from '../../environment-settings/IConfigurationService.js';
import type { SupportedFeature } from '../../features/enum/SupportedFeature.js';
import type { IFeatureService } from '../../features/IFeatureService.js';
import type { IBotServiceContainer } from '../../IBotServiceContainer.js';
import type { ILogger } from '../../ILogger.js';
import { ResourceType } from '../../parallelization/ResourceType.js';
import type { ITaskQueue } from '../../tasks/ITaskQueue.js';
import { ITaskJobOwner } from '../../tasks/models/BaseTask.js';
import { TerminalTaskError } from '../../tasks/TerminalTaskError.js';
import { AgentMediaStore } from '../AgentMediaStore.js';
import { AgentComfyUiJobTask, AgentLlmJobTask } from './AgentJobTasks.js';

const drainMicrotasks = async (): Promise<void> => {
  for (let i = 0; i < 200; i++) {
    await Promise.resolve();
  }
};

const captureError = async (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    (): null => null,
    (error: unknown): unknown => error
  );

const generateExchange = (
  content: string
): Awaited<ReturnType<ILlmClient['generate']>> => ({
  request: { model: 'test-model', messages: [] },
  response: { content },
});

const makeContainer = (
  filename: string | null,
  text: string,
  type: string
): MediaContainer => ({
  media: { filename } as never,
  blob: new Blob([text], { type }),
});

describe('AgentJobTasks', () => {
  let mockLogger: jest.Mocked<ILogger>;
  let baseServices: MockContainer;
  let reportJobResult: jest.Mock<ITaskQueue['reportJobResult']>;

  const owner: ITaskJobOwner = {
    botId: 'bot-1',
    channelId: 'channel-1',
    userId: 'user-1',
    username: 'Tester',
  };

  beforeEach((): void => {
    mockLogger = createMockLogger();
    baseServices = createMockServiceContainer({ logger: mockLogger });
    reportJobResult = jest.fn<ITaskQueue['reportJobResult']>();
  });

  afterEach((): void => {
    jest.clearAllMocks();
  });

  function createServices(
    options: {
      config?: Partial<IConfigurationService>;
      featureService?: Partial<IFeatureService>;
      llmClient?: Partial<ILlmClient>;
      comfyUiClient?: Partial<ComfyUiClient>;
      taskQueue?: Partial<ITaskQueue>;
    } = {}
  ): IBotServiceContainer {
    const configurationService = {
      ...baseServices.configurationService,
      ...options.config,
    } as IConfigurationService;

    return {
      ...baseServices,
      configurationService,
      featureService: {
        hasFeature: jest.fn(() => true),
        ...options.featureService,
      },
      agentMediaStore: new AgentMediaStore(configurationService, mockLogger),
      taskQueue: {
        reportJobResult,
        isChannelActive: jest.fn(() => false),
        ...options.taskQueue,
      },
      llmClient: {
        host: new URL('http://llm.test/v1/'),
        ...options.llmClient,
      },
      comfyUiClient: {
        host: new URL('http://comfy.test/'),
        render: jest.fn<ComfyUiClient['render']>(),
        interrupt: jest
          .fn<ComfyUiClient['interrupt']>()
          .mockResolvedValue(undefined),
        ...options.comfyUiClient,
      },
      parallelizationStrategy: {
        getTaskChannel: jest.fn(
          (resourceType: ResourceType, _isChild: boolean, host: URL): string =>
            `${resourceType}:${host.hostname}`
        ),
      },
      getLogger: jest.fn(() => mockLogger),
    } as unknown as IBotServiceContainer;
  }

  describe('AgentLlmJobTask', () => {
    it('frees ComfyUI in serial mode before starting the LLM subagent', async (): Promise<void> => {
      const comfyFree = jest
        .fn<ComfyUiClient['free']>()
        .mockResolvedValue(true);
      const taskQueue = {
        isChannelActive: jest.fn((_channelName: string): boolean => false),
      };
      const services = createServices({
        comfyUiClient: { free: comfyFree },
        taskQueue,
      });
      const task = new AgentLlmJobTask(
        services,
        { prompt: 'Say hello' },
        owner
      );

      await task.preProcess();

      expect(taskQueue.isChannelActive).toHaveBeenCalledWith(
        'Media:comfy.test'
      );
      expect(comfyFree).toHaveBeenCalledTimes(1);
    });

    it('skips freeing ComfyUI when a media task is already active', async (): Promise<void> => {
      const comfyFree = jest
        .fn<ComfyUiClient['free']>()
        .mockResolvedValue(true);
      const services = createServices({
        comfyUiClient: { free: comfyFree },
        taskQueue: { isChannelActive: jest.fn(() => true) },
      });
      const task = new AgentLlmJobTask(
        services,
        { prompt: 'Say hello' },
        owner
      );

      await task.preProcess();

      expect(comfyFree).not.toHaveBeenCalled();
    });

    it('rejects in serial mode when ComfyUI cannot be freed', async (): Promise<void> => {
      const comfyFree = jest
        .fn<ComfyUiClient['free']>()
        .mockResolvedValue(false);
      const services = createServices({ comfyUiClient: { free: comfyFree } });
      const task = new AgentLlmJobTask(
        services,
        { prompt: 'Say hello' },
        owner
      );

      await expect(task.preProcess()).rejects.toThrow(
        'ComfyUI VRAM could not be freed'
      );
    });

    it('does not free ComfyUI in parallel mode', async (): Promise<void> => {
      const comfyFree = jest
        .fn<ComfyUiClient['free']>()
        .mockResolvedValue(true);
      const services = createServices({
        config: { taskQueueStrategy: TaskQueueStrategy.Parallel },
        comfyUiClient: { free: comfyFree },
      });
      const task = new AgentLlmJobTask(
        services,
        { prompt: 'Say hello' },
        owner
      );

      await task.preProcess();

      expect(comfyFree).not.toHaveBeenCalled();
    });

    it('does not free ComfyUI when only text features are available', async (): Promise<void> => {
      const comfyFree = jest
        .fn<ComfyUiClient['free']>()
        .mockResolvedValue(true);
      const services = createServices({
        comfyUiClient: { free: comfyFree },
        featureService: {
          hasFeature: jest.fn(
            (feature: SupportedFeature): boolean => feature === undefined
          ),
        },
      });
      const task = new AgentLlmJobTask(
        services,
        { prompt: 'Say hello' },
        owner
      );

      await task.preProcess();

      expect(comfyFree).not.toHaveBeenCalled();
    });

    it('exposes its job metadata, resource type, and task channel', (): void => {
      const services = createServices();
      const prompt = 'p'.repeat(80);
      const task = new AgentLlmJobTask(services, { prompt }, owner);

      expect(task.jobKind).toBe('llm_subagent');
      expect(task.jobLabel).toBe(`LLM subagent: ${'p'.repeat(60)}`);
      expect(task.jobOwner).toBe(owner);
      expect(task.resourceType).toBe(ResourceType.LargeLanguageModel);
      expect(task.taskChannel).toBe('LargeLanguageModel:llm.test');
    });

    it('parks the response as a UTF-8 text file in the channel media store under an integer id', async (): Promise<void> => {
      const content = 'Héllo, 世界!';
      const llmGenerate = jest
        .fn<ILlmClient['generate']>()
        .mockResolvedValue(generateExchange(content));
      const services = createServices({ llmClient: { generate: llmGenerate } });
      const task = new AgentLlmJobTask(
        services,
        {
          prompt: 'Say hello',
          model: 'model-x',
          temperature: 0.25,
        },
        owner
      );

      await task.process();

      expect(llmGenerate).toHaveBeenCalledWith(
        'Say hello',
        0.25,
        expect.objectContaining({ model: 'model-x' })
      );
      expect(llmGenerate.mock.calls[0]?.[2]?.signal).toBe(task.abortSignal);

      const records = Array.from(
        services.agentMediaStore.getChannelMap('channel-1').values()
      );
      expect(records).toHaveLength(1);
      const record = records[0];
      expect(record.id).toBe('1');
      expect(record.filename).toBe(`subagent-${task.id.slice(0, 8)}.txt`);
      expect(record.contentType).toBe('text/plain');
      expect(record.bytes.equals(Buffer.from(content, 'utf8'))).toBe(true);
      expect(record.sourceTool).toBe('taskqueue_enqueue');
      expect(record.sourceDetail).toEqual({
        kind: 'llm_subagent',
        jobId: task.id,
      });
      expect(record.description).toBe('LLM subagent response.');
      expect(record.requestedBy).toEqual({
        userId: 'user-1',
        username: 'Tester',
      });

      expect(task.jobResultStoreIds).toEqual(['1']);
      expect(reportJobResult).toHaveBeenCalledWith(task.id, ['1']);
    });

    it('fails without parking or reporting when the response content is empty', async (): Promise<void> => {
      const llmGenerate = jest
        .fn<ILlmClient['generate']>()
        .mockResolvedValue(generateExchange(''));
      const services = createServices({ llmClient: { generate: llmGenerate } });
      const task = new AgentLlmJobTask(
        services,
        { prompt: 'Say nothing' },
        owner
      );

      await expect(task.process()).rejects.toThrow(
        'The subagent returned empty content.'
      );

      expect(services.agentMediaStore.getChannelMap('channel-1').size).toBe(0);
      expect(task.jobResultStoreIds).toEqual([]);
      expect(reportJobResult).not.toHaveBeenCalled();
    });

    it('fails terminally with store_overflow when the media store rejects the response', async (): Promise<void> => {
      const llmGenerate = jest
        .fn<ILlmClient['generate']>()
        .mockResolvedValue(generateExchange('hello'));
      const services = createServices({
        config: { agentMediaStoreMaxObjectBytes: 4 },
        llmClient: { generate: llmGenerate },
      });
      const task = new AgentLlmJobTask(services, { prompt: 'Overflow' }, owner);

      const error = await captureError(task.process());

      expect(error).toBeInstanceOf(TerminalTaskError);
      expect((error as Error).message).toMatch(/^store_overflow: /);
      expect(services.agentMediaStore.getChannelMap('channel-1').size).toBe(0);
      expect(task.jobResultStoreIds).toEqual([]);
      expect(reportJobResult).not.toHaveBeenCalled();
    });

    it('rejects as cancelled when aborted during generation', async (): Promise<void> => {
      const llmGenerate = jest.fn<ILlmClient['generate']>();
      const services = createServices({ llmClient: { generate: llmGenerate } });
      const task = new AgentLlmJobTask(
        services,
        { prompt: 'Cancel me' },
        owner
      );
      llmGenerate.mockImplementation(
        (): Promise<Awaited<ReturnType<ILlmClient['generate']>>> => {
          task.cancel();
          return Promise.resolve(generateExchange('late content'));
        }
      );

      const error = await captureError(task.process());

      expect(error).toBeInstanceOf(TerminalTaskError);
      expect((error as Error).message).toBe(
        'The queued LLM job was cancelled.'
      );
      expect(services.agentMediaStore.getChannelMap('channel-1').size).toBe(0);
      expect(task.jobResultStoreIds).toEqual([]);
      expect(reportJobResult).not.toHaveBeenCalled();
    });
  });

  describe('AgentComfyUiJobTask', () => {
    it('frees the LLM in serial mode before starting the queued render', async (): Promise<void> => {
      const llmFree = jest.fn<ILlmClient['free']>().mockResolvedValue(true);
      const taskQueue = {
        isChannelActive: jest.fn((_channelName: string): boolean => false),
      };
      const services = createServices({
        llmClient: { free: llmFree },
        taskQueue,
      });
      const task = new AgentComfyUiJobTask(
        services,
        { prompt: 'A cat', workflowName: 'wf' },
        owner
      );

      await task.preProcess();

      expect(taskQueue.isChannelActive).toHaveBeenCalledWith(
        'LargeLanguageModel:llm.test'
      );
      expect(llmFree).toHaveBeenCalledTimes(1);
    });

    it('rejects in serial mode when the LLM cannot be freed', async (): Promise<void> => {
      const llmFree = jest.fn<ILlmClient['free']>().mockResolvedValue(false);
      const services = createServices({ llmClient: { free: llmFree } });
      const task = new AgentComfyUiJobTask(
        services,
        { prompt: 'A cat', workflowName: 'wf' },
        owner
      );

      await expect(task.preProcess()).rejects.toThrow(
        'LLM VRAM could not be freed'
      );
    });

    it('does not free the LLM when Txt2Txt is unavailable', async (): Promise<void> => {
      const llmFree = jest.fn<ILlmClient['free']>().mockResolvedValue(true);
      const services = createServices({
        featureService: { hasFeature: jest.fn(() => false) },
        llmClient: { free: llmFree },
      });
      const task = new AgentComfyUiJobTask(
        services,
        { prompt: 'A cat', workflowName: 'wf' },
        owner
      );

      await task.preProcess();

      expect(llmFree).not.toHaveBeenCalled();
    });

    it('exposes its job metadata, resource type, and task channel', (): void => {
      const services = createServices();
      const task = new AgentComfyUiJobTask(
        services,
        { prompt: {}, workflowName: 'wf' },
        owner
      );

      expect(task.jobKind).toBe('comfyui_render');
      expect(task.jobLabel).toBe('ComfyUI render: wf');
      expect(task.jobOwner).toBe(owner);
      expect(task.resourceType).toBe(ResourceType.Media);
      expect(task.taskChannel).toBe('Media:comfy.test');
    });

    it('maps rendered media outputs into the channel store and reports their ids', async (): Promise<void> => {
      const render = jest.fn<ComfyUiClient['render']>().mockResolvedValue({
        'node-1': [
          makeContainer('a.png', 'png-bytes', 'image/png'),
          makeContainer('b.jpg', 'jpg-bytes', 'application/octet-stream'),
        ],
        'node-2': [makeContainer(null, 'fallback-bytes', '')],
      } as unknown as MediaCollectionResponse);
      const services = createServices({ comfyUiClient: { render } });
      const task = new AgentComfyUiJobTask(
        services,
        {
          prompt: { workflow: 'x' },
          workflowName: 'wf-cat',
        },
        owner
      );

      await task.process();

      expect(render).toHaveBeenCalledWith([{ workflow: 'x' }] as never);

      const records = Array.from(
        services.agentMediaStore.getChannelMap('channel-1').values()
      );
      expect(records.map((record) => record.id)).toEqual(['1', '2', '3']);
      expect(records.map((record) => record.filename)).toEqual([
        'a.png',
        'b.jpg',
        'output',
      ]);
      expect(records.map((record) => record.contentType)).toEqual([
        'image/png',
        'image/jpeg',
        'application/octet-stream',
      ]);
      expect(records[0].bytes.equals(Buffer.from('png-bytes', 'utf8'))).toBe(
        true
      );
      expect(records[1].bytes.equals(Buffer.from('jpg-bytes', 'utf8'))).toBe(
        true
      );
      expect(
        records[2].bytes.equals(Buffer.from('fallback-bytes', 'utf8'))
      ).toBe(true);
      for (const record of records) {
        expect(record.sourceTool).toBe('taskqueue_enqueue');
        expect(record.sourceDetail).toEqual({
          kind: 'comfyui_render',
          workflow: 'wf-cat',
          jobId: task.id,
        });
        expect(record.description).toBe('Render output of workflow wf-cat.');
        expect(record.requestedBy).toEqual({
          userId: 'user-1',
          username: 'Tester',
        });
      }

      expect(task.jobResultStoreIds).toEqual(['1', '2', '3']);
      expect(reportJobResult).toHaveBeenCalledWith(task.id, ['1', '2', '3']);
    });

    it('fails without parking or reporting when the render returns no outputs', async (): Promise<void> => {
      const render = jest.fn<ComfyUiClient['render']>().mockResolvedValue({});
      const services = createServices({ comfyUiClient: { render } });
      const task = new AgentComfyUiJobTask(
        services,
        { prompt: {}, workflowName: 'wf-empty' },
        owner
      );

      const error = await captureError(task.process());

      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(TerminalTaskError);
      expect((error as Error).message).toBe(
        'The render completed with no fetchable outputs.'
      );
      expect(services.agentMediaStore.getChannelMap('channel-1').size).toBe(0);
      expect(task.jobResultStoreIds).toEqual([]);
      expect(reportJobResult).not.toHaveBeenCalled();
    });

    it('fails terminally with store_overflow when the media store rejects the output', async (): Promise<void> => {
      const render = jest.fn<ComfyUiClient['render']>().mockResolvedValue({
        'node-1': [makeContainer('too-big.png', 'long-output', 'image/png')],
      } as unknown as MediaCollectionResponse);
      const services = createServices({
        config: { agentMediaStoreMaxObjectBytes: 4 },
        comfyUiClient: { render },
      });
      const task = new AgentComfyUiJobTask(
        services,
        { prompt: {}, workflowName: 'wf-overflow' },
        owner
      );

      const error = await captureError(task.process());

      expect(error).toBeInstanceOf(TerminalTaskError);
      expect((error as Error).message).toMatch(/^store_overflow: /);
      expect(services.agentMediaStore.getChannelMap('channel-1').size).toBe(0);
      expect(task.jobResultStoreIds).toEqual([]);
      expect(reportJobResult).not.toHaveBeenCalled();
    });

    it('calls ComfyUiClient.interrupt on cancel and logs a warning when interrupt fails', async (): Promise<void> => {
      const interrupt = jest
        .fn<ComfyUiClient['interrupt']>()
        .mockRejectedValue(new Error('interrupt unavailable'));
      const services = createServices({ comfyUiClient: { interrupt } });
      const task = new AgentComfyUiJobTask(
        services,
        { prompt: {}, workflowName: 'wf' },
        owner
      );

      task.cancel();
      await drainMicrotasks();

      expect(interrupt).toHaveBeenCalledTimes(1);
      expect(mockLogger.warn).toHaveBeenCalledWith(
        `Failed to interrupt cancelled ComfyUI job ${task.id}: interrupt unavailable`
      );
    });

    it('calls ComfyUiClient.interrupt on cancel without warning when it succeeds', async (): Promise<void> => {
      const interrupt = jest
        .fn<ComfyUiClient['interrupt']>()
        .mockResolvedValue(undefined);
      const services = createServices({ comfyUiClient: { interrupt } });
      const task = new AgentComfyUiJobTask(
        services,
        { prompt: {}, workflowName: 'wf' },
        owner
      );

      task.cancel();
      await drainMicrotasks();

      expect(interrupt).toHaveBeenCalledTimes(1);
      expect(mockLogger.warn).not.toHaveBeenCalled();
    });

    it('rejects as cancelled when aborted during render', async (): Promise<void> => {
      const interrupt = jest
        .fn<ComfyUiClient['interrupt']>()
        .mockResolvedValue(undefined);
      const render = jest.fn<ComfyUiClient['render']>();
      const services = createServices({ comfyUiClient: { render, interrupt } });
      const task = new AgentComfyUiJobTask(
        services,
        { prompt: {}, workflowName: 'wf-cancel' },
        owner
      );
      render.mockImplementation((): Promise<MediaCollectionResponse> => {
        task.cancel();
        return Promise.resolve({
          'node-1': [makeContainer('a.png', 'x', 'image/png')],
        } as unknown as MediaCollectionResponse);
      });

      const error = await captureError(task.process());
      await drainMicrotasks();

      expect(error).toBeInstanceOf(TerminalTaskError);
      expect((error as Error).message).toBe(
        'The queued ComfyUI job was cancelled.'
      );
      expect(interrupt).toHaveBeenCalledTimes(1);
      expect(services.agentMediaStore.getChannelMap('channel-1').size).toBe(0);
      expect(task.jobResultStoreIds).toEqual([]);
      expect(reportJobResult).not.toHaveBeenCalled();
    });
  });
});
