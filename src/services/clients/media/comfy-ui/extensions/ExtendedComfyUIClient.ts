import { ComfyUIClient, Prompt } from 'comfy-ui-client';
import WebSocket from 'ws';

import { ContentType } from '../../../../../enums/ContentType.js';
import { HttpHeader } from '../../../../../enums/HttpHeader.js';
import { HttpMethod } from '../../../../../enums/HttpMethod.js';
import { IFreeMemoryRequest } from '../models/requests/IFreeMemoryRequest.js';
import { ComfyUiMessage, ComfyUiMessageType } from './ComfyUiMessage.js';
import {
  MediaCollectionResponse,
  MediaContainer,
  OutputMedia,
} from './MediaResponse.js';
import { SupportedNode } from './SupportedNode.js';

export const COMFY_HISTORY_POLL_INTERVAL_MS = 5000;

export class ExtendedComfyUIClient extends ComfyUIClient {
  readonly #baseUrl = `http://${this.serverAddress}/`;

  async getMultiMedia(
    prompt: Prompt,
    onPromptId?: (promptId: string) => void
  ): Promise<MediaCollectionResponse> {
    const socket = this.ws;

    if (!socket) {
      throw new Error(
        'WebSocket client is not connected. Please call connect() before interacting.'
      );
    }

    return new Promise<MediaCollectionResponse>((resolve, reject) => {
      let promptId: string | null = null;
      let settled = false;
      let checkingHistory = false;
      let pollTimer: ReturnType<typeof setInterval> | undefined;
      const bufferedMessages: ComfyUiMessage[] = [];

      const cleanup = (): void => {
        if (pollTimer !== undefined) {
          clearInterval(pollTimer);
          pollTimer = undefined;
        }
        socket.off('message', onMessage);
        socket.off('close', onClose);
        socket.off('error', onError);
      };

      const finish = (response: MediaCollectionResponse): void => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        resolve(response);
      };

      const fail = (error: unknown): void => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        reject(
          error instanceof Error
            ? error
            : new Error(
                typeof error === 'string' ? error : 'ComfyUI prompt failed.'
              )
        );
      };

      const collectOutputs =
        async (): Promise<MediaCollectionResponse | null> => {
          const currentPromptId = promptId;

          if (currentPromptId === null || checkingHistory || settled) {
            return null;
          }

          checkingHistory = true;

          try {
            const historyRes = await this.getHistory(currentPromptId);
            const history = historyRes[currentPromptId];

            if (
              history === undefined ||
              history.outputs === null ||
              typeof history.outputs !== 'object'
            ) {
              return null;
            }

            const outputNodes = history.outputs as Record<string, unknown>;

            if (Object.keys(outputNodes).length === 0) {
              return null;
            }

            const multiMediaResponse: MediaCollectionResponse = {};

            for (const nodeId of Object.keys(outputNodes)) {
              const mediaContainer = outputNodes[nodeId];

              if (
                mediaContainer === null ||
                typeof mediaContainer !== 'object'
              ) {
                continue;
              }

              for (const supportedNode of Object.values(SupportedNode)) {
                const outputMedia = (mediaContainer as Record<string, unknown>)[
                  supportedNode.toString()
                ] as OutputMedia[] | undefined;

                if (!Array.isArray(outputMedia)) {
                  continue;
                }

                const mediaContainers: MediaContainer[] = [];

                for (const media of outputMedia) {
                  const blob = await this.getMedia(
                    media.filename,
                    media.subfolder,
                    media.type
                  );

                  mediaContainers.push({
                    blob,
                    media: media,
                  });
                }

                multiMediaResponse[nodeId] = mediaContainers;
              }
            }

            return multiMediaResponse;
          } finally {
            checkingHistory = false;
          }
        };

      const completeFromEvent = (): void => {
        void collectOutputs()
          .then((response) => {
            if (response !== null) {
              finish(response);
            }
          })
          .catch((error: unknown) => {
            fail(error);
          });
      };

      const handleMessage = (message: ComfyUiMessage): void => {
        if (promptId === null) {
          bufferedMessages.push(message);
          return;
        }

        const messageData = message.data;

        if (
          messageData === undefined ||
          messageData === null ||
          messageData.prompt_id !== promptId
        ) {
          return;
        }

        if (
          message.type === ComfyUiMessageType.Executing &&
          messageData.node === null
        ) {
          completeFromEvent();
          return;
        }

        if (message.type === ComfyUiMessageType.ExecutionSuccess) {
          completeFromEvent();
          return;
        }

        if (message.type === ComfyUiMessageType.ExecutionError) {
          fail(
            new Error(
              messageData.exception_message ??
                `ComfyUI execution failed for prompt ${promptId}.`
            )
          );
          return;
        }

        if (message.type === ComfyUiMessageType.ExecutionInterrupted) {
          fail(
            new Error(
              `ComfyUI execution was interrupted for prompt ${promptId}.`
            )
          );
        }
      };

      const onMessage = (data: WebSocket.RawData, isBinary: boolean): void => {
        // Image previews are binary data.
        if (isBinary) {
          return;
        }

        try {
          const message = JSON.parse(
            (data as Buffer).toString()
          ) as ComfyUiMessage;
          handleMessage(message);
        } catch (error) {
          fail(error);
        }
      };

      const onClose = (): void => {
        fail(
          new Error(
            'ComfyUI WebSocket connection closed before the prompt completed.'
          )
        );
      };

      const onError = (error: Error): void => {
        fail(error);
      };

      // Attach listeners before queuePrompt so early completion events are not missed.
      socket.on('message', onMessage);
      socket.on('close', onClose);
      socket.on('error', onError);

      void this.queuePrompt(prompt)
        .then((queue) => {
          promptId = queue.prompt_id;
          onPromptId?.(promptId);

          pollTimer = setInterval(() => {
            if (settled || promptId === null) {
              return;
            }
            void collectOutputs()
              .then((response) => {
                if (response !== null) {
                  finish(response);
                }
              })
              .catch(() => undefined);
          }, COMFY_HISTORY_POLL_INTERVAL_MS);

          const pendingMessages = bufferedMessages.splice(0);

          for (const message of pendingMessages) {
            if (settled) {
              break;
            }
            handleMessage(message);
          }
        })
        .catch((error: unknown) => {
          fail(error);
        });
    });
  }

  async getMedia(
    filename: string,
    subfolder: string,
    type: string
  ): Promise<Blob> {
    const res = await fetch(
      `${this.#baseUrl}view?` +
        new URLSearchParams({
          filename,
          subfolder,
          type,
        }).toString()
    );

    if (!res.ok) {
      throw new Error(
        `Failed to fetch ComfyUI media ${filename}: ${res.status} ${res.statusText}.`
      );
    }

    const blob = await res.blob();
    return blob;
  }

  async free(): Promise<boolean> {
    const requestBody: IFreeMemoryRequest = {
      unload_models: true,
      free_memory: true,
    };

    try {
      await fetch(`${this.#baseUrl}free`, {
        method: HttpMethod.Post,
        headers: {
          [HttpHeader.ContentType]: ContentType.Json,
        },
        body: JSON.stringify(requestBody),
      });
      return true;
    } catch {
      return false;
    }
  }
}
