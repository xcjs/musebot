import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { LlmModality } from '../enums/LlmModality.js';
import { ILlmHost } from '../models/ILlmHost.js';
import { OllamaLifecycleStrategy } from './OllamaLifecycleStrategy.js';

// Production code imports fetch from the undici module rather than globalThis
// (undici#5360: a streaming fetch and its dispatcher must come from the same
// undici module), so the mock must intercept the module export, not global.fetch.
const fetchMock = jest.fn<typeof fetch>();

jest.mock('undici', (): unknown => {
  const actual = jest.requireActual<Record<string, unknown>>('undici');
  return {
    ...actual,
    fetch: (...args: Parameters<typeof fetch>): Promise<Response> =>
      fetchMock(...args),
  };
});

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

describe('OllamaLifecycleStrategy', () => {
  let strategy: OllamaLifecycleStrategy;

  beforeEach((): void => {
    fetchMock.mockReset();
    strategy = new OllamaLifecycleStrategy(
      makeHost('http://localhost:11434'),
      'test-model',
      mockLogger as never,
      10
    );
  });

  it('free() posts keep_alive: 0 to /api/generate', async (): Promise<void> => {
    fetchMock.mockResolvedValue(mockResponse(200, {}));

    const result = await strategy.free();

    expect(result).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url as string)).toBe('http://localhost:11434/api/generate');
    expect(JSON.parse(init.body as string)).toEqual({
      model: 'test-model',
      keep_alive: 0,
    });
    expect(
      (init.headers as Record<string, string>).Authorization
    ).toBeUndefined();
  });

  it('freeModel() posts the requested model with keep_alive: 0 to /api/generate', async (): Promise<void> => {
    fetchMock.mockResolvedValue(mockResponse(200, {}));

    const result = await strategy.freeModel('other-model');

    expect(result).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url as string)).toBe('http://localhost:11434/api/generate');
    expect(JSON.parse(init.body as string)).toEqual({
      model: 'other-model',
      keep_alive: 0,
    });
  });

  it('sends Authorization header only when token present', async (): Promise<void> => {
    const authed = new OllamaLifecycleStrategy(
      makeHost('http://localhost:11434', 'secret-token'),
      'test-model',
      mockLogger as never,
      10
    );
    fetchMock.mockResolvedValue(mockResponse(200, {}));

    await authed.free();

    const [, init] = fetchMock.mock.calls[0];
    expect((init.headers as Record<string, string>).Authorization).toBe(
      'Bearer secret-token'
    );
  });

  it('isModelLoaded() returns true when model present in /api/ps', async (): Promise<void> => {
    fetchMock.mockResolvedValue(
      mockResponse(200, { models: [{ name: 'test-model' }] })
    );

    expect(await strategy.isModelLoaded()).toBe(true);
    expect(String(fetchMock.mock.calls[0][0] as string)).toBe(
      'http://localhost:11434/api/ps'
    );
  });

  it('waitForModelUnload() polls /api/ps until model absent, then true', async (): Promise<void> => {
    fetchMock
      .mockResolvedValueOnce(mockResponse(200, {})) // free
      .mockResolvedValueOnce(
        mockResponse(200, { models: [{ name: 'test-model' }] })
      ) // still loaded
      .mockResolvedValueOnce(mockResponse(200, { models: [] })); // gone

    const result = await strategy.waitForModelUnload(10);

    expect(result).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('getContextWindow() reads *.context_length from /api/show model_info', async (): Promise<void> => {
    fetchMock.mockResolvedValue(
      mockResponse(200, {
        model_info: { 'gemma.context_length': 100000 },
      })
    );

    expect(await strategy.getContextWindow()).toBe(100000);
  });

  it('hasInputModality() true for image when capabilities includes vision', async (): Promise<void> => {
    fetchMock.mockResolvedValue(
      mockResponse(200, { capabilities: ['vision'] })
    );

    expect(
      await strategy.hasInputModality('test-model', LlmModality.Image)
    ).toBe(true);
  });

  it('hasInputModality() returns false for audio and video without any fetch call', async (): Promise<void> => {
    expect(
      await strategy.hasInputModality('test-model', LlmModality.Audio)
    ).toBe(false);
    expect(
      await strategy.hasInputModality('test-model', LlmModality.Video)
    ).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('every request carries an undici dispatcher resolved from timeoutMinutes (0 = disabled)', async (): Promise<void> => {
    fetchMock.mockResolvedValue(mockResponse(200, {}));

    const zero = new OllamaLifecycleStrategy(
      makeHost('http://localhost:11434'),
      'm',
      mockLogger as never,
      10,
      0
    );
    const capped = new OllamaLifecycleStrategy(
      makeHost('http://localhost:11434'),
      'm',
      mockLogger as never,
      10,
      7
    );

    await zero.free();
    await capped.isModelLoaded();
    await zero.getContextWindow();

    expect(fetchMock).toHaveBeenCalledTimes(3);
    for (const call of fetchMock.mock.calls) {
      const init = call[1] as RequestInit & {
        dispatcher?: { constructor: { name: string } };
      };
      expect(init.dispatcher).toBeDefined();
      expect(init.dispatcher.constructor.name).toBe('Agent');
    }
  });
});
