import { EventEmitter } from 'node:events';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import type { QueuePromptResult } from 'comfy-ui-client';

import { ExtendedComfyUIClient } from './ExtendedComfyUIClient.js';

class FakeWebSocket extends EventEmitter {
  close(): void {
    this.emit('close');
  }
}

const flushMicrotasks = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) {
    await Promise.resolve();
  }
};

const withDeadline = async <T>(
  promise: Promise<T>,
  milliseconds = 100
): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;

  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error('test deadline exceeded'));
        }, milliseconds);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
};

const readyHistory = (
  promptId: string
): Record<string, { prompt: unknown[]; outputs: Record<string, unknown> }> => ({
  [promptId]: {
    prompt: [],
    outputs: {
      '9': {
        images: [{ filename: 'out.png', subfolder: '', type: 'output' }],
      },
    },
  },
});

describe('ExtendedComfyUIClient', () => {
  let client: ExtendedComfyUIClient;
  let socket: FakeWebSocket;

  beforeEach((): void => {
    client = new ExtendedComfyUIClient('localhost:8188', 'test-client');
    socket = new FakeWebSocket();
    (client as unknown as { ws: FakeWebSocket }).ws = socket;
  });

  afterEach((): void => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  describe('getMultiMedia()', () => {
    const mockQueuePrompt = (promptId = 'prompt-1'): void => {
      jest.spyOn(client, 'queuePrompt').mockResolvedValue({
        prompt_id: promptId,
        number: 1,
        node_errors: {},
      });
    };

    const mockRenderedMedia = (
      promptId = 'prompt-1'
    ): {
      getHistory: jest.SpiedFunction<ExtendedComfyUIClient['getHistory']>;
      getMedia: jest.SpiedFunction<ExtendedComfyUIClient['getMedia']>;
    } => {
      const getHistory = jest
        .spyOn(client, 'getHistory')
        .mockResolvedValue(readyHistory(promptId));
      const getMedia = jest
        .spyOn(client, 'getMedia')
        .mockResolvedValue(new Blob(['image']));

      return { getHistory, getMedia };
    };

    it('rejects when the websocket closes before the prompt completes', async (): Promise<void> => {
      mockQueuePrompt();

      const promise = client.getMultiMedia({} as never);
      await flushMicrotasks();
      socket.close();

      await expect(withDeadline(promise)).rejects.toThrow(/closed/i);
    });

    it('rejects when the websocket errors before the prompt completes', async (): Promise<void> => {
      mockQueuePrompt();

      const promise = client.getMultiMedia({} as never);
      await flushMicrotasks();
      socket.emit('error', new Error('socket exploded'));

      await expect(withDeadline(promise)).rejects.toThrow('socket exploded');
    });

    it('rejects when ComfyUI reports an execution error for the prompt', async (): Promise<void> => {
      mockQueuePrompt();

      const promise = client.getMultiMedia({} as never);
      await flushMicrotasks();
      socket.emit(
        'message',
        Buffer.from(
          JSON.stringify({
            type: 'execution_error',
            data: {
              node: '3',
              prompt_id: 'prompt-1',
              exception_message: 'CUDA out of memory',
            },
          })
        ),
        false
      );

      await expect(withDeadline(promise)).rejects.toThrow('CUDA out of memory');
    });

    it('does not miss a completion event received before queuePrompt resolves', async (): Promise<void> => {
      let resolveQueue: ((value: QueuePromptResult) => void) | undefined;
      jest.spyOn(client, 'queuePrompt').mockReturnValue(
        new Promise<QueuePromptResult>((resolve) => {
          resolveQueue = resolve;
        })
      );
      const { getMedia } = mockRenderedMedia();

      const promise = client.getMultiMedia({} as never);
      socket.emit(
        'message',
        Buffer.from(
          JSON.stringify({
            type: 'executing',
            data: { node: null, prompt_id: 'prompt-1' },
          })
        ),
        false
      );
      resolveQueue?.({ prompt_id: 'prompt-1', number: 1, node_errors: {} });

      await expect(withDeadline(promise)).resolves.toMatchObject({
        '9': [{ media: { filename: 'out.png' } }],
      });
      expect(getMedia).toHaveBeenCalledWith('out.png', '', 'output');
    });

    it('resolves when execution_success reports the prompt', async (): Promise<void> => {
      mockQueuePrompt();
      const { getHistory } = mockRenderedMedia();

      const promise = client.getMultiMedia({} as never);
      await flushMicrotasks();
      socket.emit(
        'message',
        Buffer.from(
          JSON.stringify({
            type: 'execution_success',
            data: { node: null, prompt_id: 'prompt-1' },
          })
        ),
        false
      );

      await expect(withDeadline(promise)).resolves.toMatchObject({
        '9': [{ media: { filename: 'out.png' } }],
      });
      expect(getHistory).toHaveBeenCalledWith('prompt-1');
    });

    it('finds finished outputs by polling history when the completion event is missed', async (): Promise<void> => {
      jest.useFakeTimers();
      mockQueuePrompt();
      const getHistory = jest
        .spyOn(client, 'getHistory')
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce(readyHistory('prompt-1'));
      jest.spyOn(client, 'getMedia').mockResolvedValue(new Blob(['image']));

      const promise = client.getMultiMedia({} as never);
      await flushMicrotasks();
      await jest.advanceTimersByTimeAsync(10000);

      await expect(withDeadline(promise)).resolves.toMatchObject({
        '9': [{ media: { filename: 'out.png' } }],
      });
      expect(getHistory).toHaveBeenCalledWith('prompt-1');
    });

    it('removes its websocket listeners after resolving', async (): Promise<void> => {
      mockQueuePrompt();
      mockRenderedMedia();

      const promise = client.getMultiMedia({} as never);
      await flushMicrotasks();
      socket.emit(
        'message',
        Buffer.from(
          JSON.stringify({
            type: 'execution_success',
            data: { node: null, prompt_id: 'prompt-1' },
          })
        ),
        false
      );
      await expect(withDeadline(promise)).resolves.toBeDefined();

      expect(socket.listenerCount('message')).toBe(0);
      expect(socket.listenerCount('close')).toBe(0);
      expect(socket.listenerCount('error')).toBe(0);
    });
  });

  describe('getMedia()', () => {
    it('rejects when the media response is not ok', async (): Promise<void> => {
      jest.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: false,
        status: 404,
        statusText: 'Not Found',
        blob: jest.fn(),
      } as unknown as Response);

      await expect(
        withDeadline(client.getMedia('missing.png', '', 'output'))
      ).rejects.toThrow(/404/);
    });
  });
});
