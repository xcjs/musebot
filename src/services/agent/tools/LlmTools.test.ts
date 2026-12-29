// LlmTools tests: the llm_analyze_media multi-record multimodal upgrade
// (spec 2026-12-06-agent-multimodal-design.md, D5).

import { describe, expect, it, jest } from '@jest/globals';

import { createMockServiceContainer } from '../../../test-utils/mockBotServiceContainer.js';
import { LlmModality } from '../../clients/llm/enums/LlmModality.js';
import type { ILlmClient } from '../../clients/llm/ILlmClient.js';
import type { ILlmModel } from '../../clients/llm/models/ILlmModel.js';
import type { IMediaRecord, IToolContext } from './IAgentTool.js';
import { LlmAnalyzeMediaTool, LlmSubagentTool } from './LlmTools.js';

function makeAnalyzeServices(
  configs: ILlmModel[] = [],
  poolModel: string = 'pool-model'
): {
  services: ReturnType<typeof createMockServiceContainer>;
  interpretMedia: jest.Mock;
  hasInputModality: jest.Mock;
} {
  const services = createMockServiceContainer();
  services.configurationService.llmHosts = [];
  services.configurationService.llmModels = configs.map(
    (config) => config.name
  );
  services.configurationService.llmModelConfigs = configs;

  const interpretMedia = jest.fn(
    (
      _segments: unknown,
      _prompt: string,
      _options?: Record<string, unknown>
    ): Promise<string> => Promise.resolve('Analysis result.')
  );
  const hasInputModality = jest.fn(
    (_model: string, _modality: LlmModality): Promise<boolean> =>
      Promise.resolve(true)
  );
  services.llmClient = {
    model: poolModel,
    hasInputModality,
    interpretMedia,
  } as unknown as ILlmClient;

  return { services, interpretMedia, hasInputModality };
}

function makeContext(): IToolContext {
  return {
    services: null as never,
    channelId: 'channel-1',
    guildId: null,
    userId: 'user-1',
    username: 'tester',
    originMessageId: null,
    mediaRegistry: new Map<string, IMediaRecord>(),
    scratchpad: new Map(),
    comfyUiJobs: [],
  };
}

function record(
  id: string,
  contentType: string,
  filename: string,
  payload: string = 'payload'
): IMediaRecord {
  return {
    id,
    filename,
    contentType,
    bytes: Buffer.from(payload),
    sourceTool: 'test',
    sourceDetail: {},
  };
}

describe('LlmAnalyzeMediaTool', (): void => {
  it('analyzes a legacy media_id image record with a single interpretMedia call', async (): Promise<void> => {
    const { services, interpretMedia } = makeAnalyzeServices();
    const context = makeContext();
    context.mediaRegistry.set(
      'img1',
      record('img1', 'image/png', 'shot.png', 'PNGDATA')
    );
    const tool = new LlmAnalyzeMediaTool(services);

    const result = await tool.execute(
      { media_id: 'img1', prompt: 'What is this?' },
      context
    );

    expect(result.ok).toBe(true);
    expect(result.content).toBe('Analysis result.');
    expect(interpretMedia).toHaveBeenCalledTimes(1);
    expect(interpretMedia).toHaveBeenCalledWith(
      [{ kind: 'image', data: Buffer.from('PNGDATA').toString('base64') }],
      'What is this?',
      undefined
    );
  });

  it('analyzes multiple media_ids on a single interpretMedia call with the default prompt', async (): Promise<void> => {
    const { services, interpretMedia } = makeAnalyzeServices();
    const context = makeContext();
    context.mediaRegistry.set(
      'img1',
      record('img1', 'image/png', 'a.png', 'ONE')
    );
    context.mediaRegistry.set(
      'img2',
      record('img2', 'image/png', 'b.png', 'TWO')
    );
    const tool = new LlmAnalyzeMediaTool(services);

    const result = await tool.execute({ media_ids: ['img1', 'img2'] }, context);

    expect(result.ok).toBe(true);
    expect(interpretMedia).toHaveBeenCalledTimes(1);
    expect(interpretMedia).toHaveBeenCalledWith(
      [
        { kind: 'image', data: Buffer.from('ONE').toString('base64') },
        { kind: 'image', data: Buffer.from('TWO').toString('base64') },
      ],
      'Describe each media record concisely and factually, then compare them. Plain text.',
      undefined
    );
  });

  it('gates every distinct modality and sends one mixed-kind request', async (): Promise<void> => {
    const { services, interpretMedia, hasInputModality } =
      makeAnalyzeServices();
    const context = makeContext();
    context.mediaRegistry.set('img', record('img', 'image/png', 'a.png', 'A'));
    context.mediaRegistry.set(
      'vid',
      record('vid', 'video/mp4', 'clip.mp4', 'V')
    );
    context.mediaRegistry.set(
      'snd',
      record('snd', 'audio/mpeg', 'song.mp3', 'S')
    );
    const tool = new LlmAnalyzeMediaTool(services);

    const result = await tool.execute(
      { media_ids: ['img', 'vid', 'snd'], prompt: 'Describe all.' },
      context
    );

    expect(result.ok).toBe(true);
    expect(hasInputModality).toHaveBeenCalledTimes(3);
    expect(hasInputModality).toHaveBeenCalledWith(
      'pool-model',
      LlmModality.Image
    );
    expect(hasInputModality).toHaveBeenCalledWith(
      'pool-model',
      LlmModality.Video
    );
    expect(hasInputModality).toHaveBeenCalledWith(
      'pool-model',
      LlmModality.Audio
    );
    expect(interpretMedia).toHaveBeenCalledTimes(1);
    const segments = interpretMedia.mock.calls[0]?.[0] as Array<{
      kind: string;
      mediaType?: string;
    }>;
    expect(segments).toHaveLength(3);
    expect(segments[0]).toEqual({
      kind: 'image',
      data: Buffer.from('A').toString('base64'),
    });
    expect(segments[1]).toEqual({
      kind: 'video',
      data: Buffer.from('V').toString('base64'),
      mediaType: 'video/mp4',
    });
    expect(segments[2]?.kind).toBe('audio-mp3');
  });

  it('rejects an audio record when the resolved model lacks audio input, naming capable models from config', async (): Promise<void> => {
    const { services, interpretMedia, hasInputModality } = makeAnalyzeServices(
      [
        {
          name: 'qwen',
          inputModalities: [LlmModality.Image],
          outputModalities: [LlmModality.Text],
        },
        {
          name: 'whisper',
          inputModalities: [LlmModality.Audio],
          outputModalities: [LlmModality.Text],
        },
      ],
      'qwen'
    );
    const context = makeContext();
    context.mediaRegistry.set(
      'snd',
      record('snd', 'audio/mpeg', 'song.mp3', 'S')
    );
    const tool = new LlmAnalyzeMediaTool(services);

    const result = await tool.execute({ media_ids: ['snd'] }, context);

    expect(result.ok).toBe(false);
    expect(result.content).toContain(
      "Model 'qwen' does not accept audio input."
    );
    expect(result.content).toContain('Models declaring audio input:');
    expect(result.content).toContain('whisper');
    expect(interpretMedia).not.toHaveBeenCalled();
    expect(hasInputModality).not.toHaveBeenCalled();
  });

  it('maps wav-family and mp3 content types to their segment kinds', async (): Promise<void> => {
    const { services, interpretMedia } = makeAnalyzeServices();
    const context = makeContext();
    context.mediaRegistry.set('w1', record('w1', 'audio/wav', 'a.wav'));
    context.mediaRegistry.set('w2', record('w2', 'audio/x-wav', 'b.wav'));
    context.mediaRegistry.set('w3', record('w3', 'audio/vnd.wave', 'c.wav'));
    context.mediaRegistry.set('m1', record('m1', 'audio/mp3', 'd.mp3'));
    context.mediaRegistry.set('v1', record('v1', 'video/mp4', 'e.mp4'));
    const tool = new LlmAnalyzeMediaTool(services);

    const result = await tool.execute(
      { media_ids: ['w1', 'w2', 'w3', 'm1', 'v1'], prompt: 'List.' },
      context
    );

    expect(result.ok).toBe(true);
    expect(interpretMedia).toHaveBeenCalledTimes(1);
    const segments = interpretMedia.mock.calls[0]?.[0] as Array<{
      kind: string;
      mediaType?: string;
    }>;
    expect(segments.map((segment) => segment.kind)).toEqual([
      'audio-wav',
      'audio-wav',
      'audio-wav',
      'audio-mp3',
      'video',
    ]);
    expect(segments[4]).toMatchObject({
      kind: 'video',
      mediaType: 'video/mp4',
    });
  });

  it('derives the audio segment kind from the filename for octet-stream records', async (): Promise<void> => {
    const { services, interpretMedia } = makeAnalyzeServices();
    const context = makeContext();
    context.mediaRegistry.set(
      'song',
      record('song', 'application/octet-stream', 'song.wav')
    );
    const tool = new LlmAnalyzeMediaTool(services);

    const result = await tool.execute(
      { media_ids: ['song'], prompt: 'Listen.' },
      context
    );

    expect(result.ok).toBe(true);
    expect(interpretMedia).toHaveBeenCalledWith(
      [{ kind: 'audio-wav', data: Buffer.from('payload').toString('base64') }],
      'Listen.',
      undefined
    );
  });

  it('rejects a record whose content type maps to no model segment', async (): Promise<void> => {
    const { services, interpretMedia, hasInputModality } =
      makeAnalyzeServices();
    const context = makeContext();
    context.mediaRegistry.set(
      'txt1',
      record('txt1', 'text/plain', 'notes.txt')
    );
    const tool = new LlmAnalyzeMediaTool(services);

    const result = await tool.execute(
      { media_ids: ['txt1'], prompt: 'x' },
      context
    );

    expect(result.ok).toBe(false);
    expect(result.content).toBe(
      "Media 'txt1' (text/plain, notes.txt) does not map to a model input segment; regenerate or convert it."
    );
    expect(interpretMedia).not.toHaveBeenCalled();
    expect(hasInputModality).not.toHaveBeenCalled();
  });

  it('reports missing registry ids', async (): Promise<void> => {
    const { services, interpretMedia } = makeAnalyzeServices();
    const tool = new LlmAnalyzeMediaTool(services);

    const result = await tool.execute(
      { media_ids: ['ghost'], prompt: 'x' },
      makeContext()
    );

    expect(result.ok).toBe(false);
    expect(result.content).toBe(
      "Media id 'ghost' is not registered in this session."
    );
    expect(interpretMedia).not.toHaveBeenCalled();
  });

  it('enforces the media_ids parameter shape', async (): Promise<void> => {
    const { services, interpretMedia } = makeAnalyzeServices();
    const tool = new LlmAnalyzeMediaTool(services);
    const nine = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'];

    const over = await tool.execute({ media_ids: nine }, makeContext());
    expect(over.ok).toBe(false);
    expect(over.content).toBe('At most 8 media ids; received 9.');

    const absent = await tool.execute({}, makeContext());
    expect(absent.ok).toBe(false);
    expect(absent.content).toBe('Provide media_ids (1-8) or legacy media_id.');

    expect(interpretMedia).not.toHaveBeenCalled();
  });

  it('routes the model override through the options bag after validation', async (): Promise<void> => {
    const { services, interpretMedia } = makeAnalyzeServices([
      {
        name: 'vision-model',
        inputModalities: [LlmModality.Image],
        outputModalities: [LlmModality.Text],
      },
    ]);
    const context = makeContext();
    context.mediaRegistry.set('img', record('img', 'image/png', 'shot.png'));
    const tool = new LlmAnalyzeMediaTool(services);

    const analyzed = await tool.execute(
      { media_ids: ['img'], prompt: 'Look.', model: 'vision-model' },
      context
    );
    expect(analyzed.ok).toBe(true);
    expect(interpretMedia).toHaveBeenCalledTimes(1);
    const options = interpretMedia.mock.calls[0]?.[2];
    expect(options).toEqual({ model: 'vision-model' });

    const invalid = await tool.execute(
      { media_ids: ['img'], prompt: 'Look.', model: 'ghost' },
      context
    );
    expect(invalid.ok).toBe(false);
    expect(invalid.content).toBe(
      "Model 'ghost' was not found on any configured host."
    );
    expect(interpretMedia).toHaveBeenCalledTimes(1);
  });
});

describe('LlmSubagentTool', (): void => {
  function makeSubagentServices(
    poolModel: string = 'pool-model',
    configs: ILlmModel[] = []
  ): {
    services: ReturnType<typeof createMockServiceContainer>;
    generate: jest.Mock;
  } {
    const services = createMockServiceContainer();
    services.configurationService.llmHosts = [];
    services.configurationService.llmModels = configs.map(
      (config) => config.name
    );
    services.configurationService.llmModelConfigs = configs;

    const generate = jest.fn(
      (
        _prompt: string,
        _temperature: number | undefined,
        _options?: Record<string, unknown>
      ): Promise<{ response: { content: string } }> =>
        Promise.resolve({ response: { content: 'Subagent answer.' } })
    );
    services.llmClient = {
      model: poolModel,
      generate,
    } as unknown as ILlmClient;

    return { services, generate };
  }

  it('routes a validated pool-model override through the options bag', async (): Promise<void> => {
    const { services, generate } = makeSubagentServices('pool-model', [
      {
        name: 'vision-model',
        inputModalities: [LlmModality.Text],
        outputModalities: [LlmModality.Text],
      },
    ]);
    const tool = new LlmSubagentTool(services);

    const result = await tool.execute(
      { prompt: 'Summarize.', model: 'vision-model' },
      makeContext()
    );

    expect(result.ok).toBe(true);
    expect(result.content).toBe('Subagent answer.');
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate).toHaveBeenCalledWith('Summarize.', undefined, {
      model: 'vision-model',
    });
  });

  it('keeps the pool model when no override is given', async (): Promise<void> => {
    const { services, generate } = makeSubagentServices();
    const tool = new LlmSubagentTool(services);

    const result = await tool.execute({ prompt: 'Summarize.' }, makeContext());

    expect(result.ok).toBe(true);
    expect(generate).toHaveBeenCalledWith('Summarize.', undefined, {
      model: undefined,
    });
  });

  it('rejects an off-catalog override with the existing error string', async (): Promise<void> => {
    const { services, generate } = makeSubagentServices();
    const tool = new LlmSubagentTool(services);

    const result = await tool.execute(
      { prompt: 'Summarize.', model: 'ghost-model' },
      makeContext()
    );

    expect(result.ok).toBe(false);
    expect(result.content).toBe(
      "Model 'ghost-model' was not found on any configured host."
    );
    expect(generate).not.toHaveBeenCalled();
  });

  it('skips the catalog probe for pool-model names', async (): Promise<void> => {
    const { services } = makeSubagentServices('pool-model', [
      {
        name: 'pool-model',
        inputModalities: [LlmModality.Text],
        outputModalities: [LlmModality.Text],
      },
    ]);
    const tool = new LlmSubagentTool(services);
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('unexpected fetch');
    });

    try {
      const result = await tool.execute(
        { prompt: 'Summarize.', model: 'pool-model' },
        makeContext()
      );

      expect(result.ok).toBe(true);
      expect(result.content).toBe('Subagent answer.');
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
