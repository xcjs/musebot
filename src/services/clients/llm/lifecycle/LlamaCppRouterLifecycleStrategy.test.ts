import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { LlmModality } from '../enums/LlmModality.js';
import { ILlmHost } from '../models/ILlmHost.js';
import { LlamaCppRouterLifecycleStrategy } from './LlamaCppRouterLifecycleStrategy.js';

const mockLogger = {
  debug: jest.fn(),
  info: jest.fn(),
  success: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  fatal: jest.fn(),
};

function makeHost(url: string, token: string | null = null): ILlmHost {
  return { url: new URL(url), token, isLocal: null };
}

function mockResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status });
}

describe('LlamaCppRouterLifecycleStrategy', () => {
  let strategy: LlamaCppRouterLifecycleStrategy;
  let fetchMock: jest.Mock<typeof fetch>;

  beforeEach((): void => {
    fetchMock = jest.fn<typeof fetch>();
    global.fetch = fetchMock as unknown as typeof fetch;
    strategy = new LlamaCppRouterLifecycleStrategy(
      makeHost('http://localhost:8080'),
      'test-model',
      mockLogger as never
    );
  });

  it('free() posts model to /models/unload', async (): Promise<void> => {
    fetchMock.mockResolvedValue(mockResponse(200, { success: true }));

    expect(await strategy.free()).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url as string)).toBe('http://localhost:8080/models/unload');
    expect(JSON.parse(init.body as string)).toEqual({ model: 'test-model' });
    expect(
      (init.headers as Record<string, string>).Authorization
    ).toBeUndefined();
  });

  it('isModelLoaded() true when /models lists status loaded', async (): Promise<void> => {
    fetchMock.mockResolvedValue(
      mockResponse(200, {
        models: [{ model: 'test-model', status: { value: 'loaded' } }],
      })
    );

    expect(await strategy.isModelLoaded()).toBe(true);
  });

  it('isModelLoaded() true when /models uses the OpenAI-style data catalog', async (): Promise<void> => {
    fetchMock.mockResolvedValue(
      mockResponse(200, {
        data: [{ id: 'test-model', status: { value: 'loaded' } }],
      })
    );

    expect(await strategy.isModelLoaded()).toBe(true);
  });

  it('isModelLoaded() true for a loading model in the OpenAI-style data catalog', async (): Promise<void> => {
    fetchMock.mockResolvedValue(
      mockResponse(200, {
        data: [{ id: 'test-model', status: { value: 'loading' } }],
      })
    );

    expect(await strategy.isModelLoaded()).toBe(true);
  });

  it('isModelLoaded() false when the model is absent from the data catalog', async (): Promise<void> => {
    fetchMock.mockResolvedValue(
      mockResponse(200, {
        data: [{ id: 'other-model', status: { value: 'loaded' } }],
      })
    );

    expect(await strategy.isModelLoaded()).toBe(false);
  });

  it('waitForModelUnload() polls /models until status unloaded', async (): Promise<void> => {
    fetchMock
      .mockResolvedValueOnce(mockResponse(200, { success: true })) // free
      .mockResolvedValueOnce(
        mockResponse(200, {
          models: [{ model: 'test-model', status: { value: 'loaded' } }],
        })
      )
      .mockResolvedValueOnce(
        mockResponse(200, {
          models: [{ model: 'test-model', status: { value: 'unloaded' } }],
        })
      );

    expect(await strategy.waitForModelUnload(10)).toBe(true);
  });

  it('getContextWindow() reads context_length from the models catalog', async (): Promise<void> => {
    fetchMock.mockResolvedValue(
      mockResponse(200, {
        data: [
          { id: 'another-model' },
          { id: 'test-model', context_length: 262144 },
        ],
      })
    );

    expect(await strategy.getContextWindow()).toBe(262144);

    const [url] = fetchMock.mock.calls[0];
    expect(String(url as string)).toBe('http://localhost:8080/models');
  });

  it('getContextWindow() null when the model is absent from the catalog', async (): Promise<void> => {
    fetchMock.mockResolvedValue(
      mockResponse(200, {
        data: [{ id: 'another-model', context_length: 4096 }],
      })
    );

    expect(await strategy.getContextWindow()).toBeNull();
  });

  it('getContextWindow() null when the entry has no context_length', async (): Promise<void> => {
    fetchMock.mockResolvedValue(
      mockResponse(200, { data: [{ id: 'test-model' }] })
    );

    expect(await strategy.getContextWindow()).toBeNull();
  });

  it('getContextWindow() null on failed HTTP response', async (): Promise<void> => {
    fetchMock.mockResolvedValue(mockResponse(500, {}));

    expect(await strategy.getContextWindow()).toBeNull();
  });

  it('getContextWindow() null when fetch rejects', async (): Promise<void> => {
    fetchMock.mockRejectedValue(new Error('connection refused'));

    expect(await strategy.getContextWindow()).toBeNull();
  });

  it('hasInputModality() true for image when the catalog lists image input', async (): Promise<void> => {
    fetchMock.mockResolvedValue(
      mockResponse(200, {
        data: [
          {
            id: 'test-model',
            architecture: { input_modalities: ['text', 'image'] },
          },
        ],
      })
    );

    expect(
      await strategy.hasInputModality('test-model', LlmModality.Image)
    ).toBe(true);
  });

  it('hasInputModality() true for audio when the catalog lists audio input', async (): Promise<void> => {
    fetchMock.mockResolvedValue(
      mockResponse(200, {
        data: [
          {
            id: 'test-model',
            architecture: { input_modalities: ['text', 'audio'] },
          },
        ],
      })
    );

    expect(
      await strategy.hasInputModality('test-model', LlmModality.Audio)
    ).toBe(true);
  });

  it('hasInputModality() true for video when the catalog lists video input', async (): Promise<void> => {
    fetchMock.mockResolvedValue(
      mockResponse(200, {
        data: [
          {
            id: 'test-model',
            architecture: { input_modalities: ['text', 'video'] },
          },
        ],
      })
    );

    expect(
      await strategy.hasInputModality('test-model', LlmModality.Video)
    ).toBe(true);
  });

  it('hasInputModality() false when the catalog lists only text', async (): Promise<void> => {
    fetchMock.mockResolvedValue(
      mockResponse(200, {
        data: [
          { id: 'test-model', architecture: { input_modalities: ['text'] } },
        ],
      })
    );

    expect(
      await strategy.hasInputModality('test-model', LlmModality.Image)
    ).toBe(false);
  });

  it('hasInputModality() false on a failed HTTP response', async (): Promise<void> => {
    fetchMock.mockResolvedValue(mockResponse(500, {}));

    expect(
      await strategy.hasInputModality('test-model', LlmModality.Image)
    ).toBe(false);
  });

  it('freeModel() returns false without any fetch call', async (): Promise<void> => {
    expect(await strategy.freeModel('other-model')).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
