import {
  Agent as UndiciAgent,
  fetch as undiciFetch,
  type Response as UndiciResponse,
} from 'undici';

import { IHttpExchange } from '../../../models/IHttpExchange.js';
import { IHttpExchangeWithAttachedData } from '../../../models/IHttpExchangeWithAttachedData.js';
import {
  getRandomArrayEntry,
  getRandomInt,
} from '../../../utilities/random-utilities.js';
import { trimTrailingJsonContent } from '../../../utilities/string-utilities.js';
import { IConfigurationService } from '../../environment-settings/IConfigurationService.js';
import { IBotServiceContainer } from '../../IBotServiceContainer.js';
import { ILogger } from '../../ILogger.js';
import { LlmHostFlavor } from './enums/LlmHostFlavor.js';
import { LlmModality } from './enums/LlmModality.js';
import { LlmRole } from './enums/LlmRole.js';
import { ILlmClient } from './ILlmClient.js';
import { ILlmLifecycleStrategy } from './lifecycle/ILlmLifecycleStrategy.js';
import { LlamaCppRouterLifecycleStrategy } from './lifecycle/LlamaCppRouterLifecycleStrategy.js';
import { LlamaCppSingleLifecycleStrategy } from './lifecycle/LlamaCppSingleLifecycleStrategy.js';
import { NullLifecycleStrategy } from './lifecycle/NullLifecycleStrategy.js';
import { OllamaLifecycleStrategy } from './lifecycle/OllamaLifecycleStrategy.js';
import { ILlmEmbeddingsRequest } from './models/ILlmEmbeddingsRequest.js';
import { ILlmHost } from './models/ILlmHost.js';
import { ILlmMediaSegment } from './models/ILlmMediaSegment.js';
import { ILlmRequest } from './models/ILlmRequest.js';
import { ILlmRequestOptions } from './models/ILlmRequestOptions.js';
import { ILlmShowRequest } from './models/ILlmShowRequest.js';
import { ILlmStreamTurnOptions } from './models/ILlmStreamTurnOptions.js';
import { IStructuredRequestData } from './models/IStructuredRequestData.js';
import { LlmChatCompletionResponse } from './models/LlmChatCompletionResponse.js';
import { LlmChatResult } from './models/LlmChatResult.js';
import { LlmEmbeddingsResponse } from './models/LlmEmbeddingsResponse.js';
import { LlmGenerateResult } from './models/LlmGenerateResult.js';
import { LlmHttpError } from './models/LlmHttpError.js';
import {
  LlmAudioSegment,
  LlmMessage,
  LlmVideoSegment,
} from './models/LlmMessage.js';
import { LlmShowResponse } from './models/LlmShowResponse.js';
import { LlmStreamChunk } from './models/LlmStreamChunk.js';
import { LlmStreamChunkResponse } from './models/LlmStreamChunkResponse.js';
import { LlmStreamDelta } from './models/LlmStreamDelta.js';
import { LlmWireChatCompletionRequest } from './models/LlmWireChatCompletionRequest.js';
import { LlmWireContentPart, LlmWireMessage } from './models/LlmWireMessage.js';

export class LlmClient implements ILlmClient {
  readonly #configurationService: IConfigurationService;
  readonly #logger: ILogger;

  readonly #host: ILlmHost;
  readonly #model: string;
  readonly #llmDispatcher: UndiciAgent;
  readonly #lifecycleStrategy: ILlmLifecycleStrategy;

  get host(): URL {
    return this.#host.url;
  }

  get hostToken(): string | null {
    return this.#host.token;
  }

  get model(): string {
    return this.#model;
  }

  constructor(services: IBotServiceContainer) {
    this.#configurationService = services.configurationService;

    this.#logger = services.getLogger('LlmClient');

    const host = getRandomArrayEntry(this.#configurationService.llmHosts);

    if (!host) {
      throw new Error('No LLM hosts configured in environment settings.');
    }

    this.#host = host;
    this.#logger.info(`Selected host: ${host.url}`);

    this.#model = this.#selectModel(this.#configurationService.llmModels);

    const timeoutMinutes = this.#configurationService.llmTimeoutMinutes;
    this.#llmDispatcher = this.#buildLlmDispatcher(timeoutMinutes);
    if (timeoutMinutes > 0) {
      this.#logger.info(`LLM request timeout: ${timeoutMinutes} minute(s).`);
    } else {
      this.#logger.info(
        'LLM request timeout: none (wait for non-streamed generations however long they take).'
      );
    }

    this.#lifecycleStrategy = this.#selectStrategy(services, host);
  }

  async generate(
    prompt: string,
    temperature: number | undefined = undefined,
    options?: ILlmRequestOptions
  ): Promise<IHttpExchange<ILlmRequest, LlmGenerateResult>> {
    const request: ILlmRequest = this.#buildChatRequest(
      [{ role: LlmRole.User, content: prompt }],
      temperature,
      options
    );

    this.#logger.info(`Calling the LLM API with the prompt: ${prompt}`);

    try {
      const body = await this.#postChat(request, options?.signal);
      await this.#maybeUnloadOverride(options);
      return { request, response: this.#toGenerateResult(body) };
    } catch (error) {
      this.#logger.error('Failed to generate a response from the LLM:', error);
      throw new Error('Failed to generate a response from the LLM.', {
        cause: error,
      });
    }
  }

  async generateStructured<TOutput>(
    prompt: string,
    requestData: IStructuredRequestData
  ): Promise<
    IHttpExchangeWithAttachedData<ILlmRequest, LlmGenerateResult, TOutput>
  > {
    const messages: LlmMessage[] = [
      { role: LlmRole.System, content: requestData.systemPrompt },
      { role: LlmRole.User, content: prompt },
    ];

    const request: ILlmRequest = {
      ...this.#buildChatRequest(messages),
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'result',
          schema: requestData.schema,
        },
      },
    };

    this.#logger.info(`Calling the LLM API with the prompt: ${prompt}`);

    try {
      const body = await this.#postChat({ ...request, stream: false });

      const rawContent = body.choices?.[0]?.message?.content ?? '';
      const parsed = JSON.parse(trimTrailingJsonContent(rawContent)) as TOutput;

      return {
        exchange: {
          request,
          response: this.#toGenerateResult(body),
        },
        data: parsed,
      };
    } catch (error) {
      this.#logger.error('Failed to send the LLM a structured request:', error);
      throw new Error('Failed to send the LLM a structured request.', {
        cause: error,
      });
    }
  }

  async sendMessage(
    prompt: string,
    context: LlmMessage[],
    images: string[] = []
  ): Promise<
    IHttpExchangeWithAttachedData<ILlmRequest, LlmChatResult, LlmMessage[]>
  > {
    const userMessage = this.#buildUserMessage(prompt, images);
    const messages = [...context, userMessage];

    const request = this.#buildChatRequest(messages);

    this.#logger.info('Calling the LLM API with the prompt:', prompt);

    if (context.length > 0) {
      this.#logger.info(
        `A context of ${context.length} message(s) is provided.`
      );
    }

    if (images.length > 0) {
      this.#logger.info(
        `Attaching ${images.length} image(s) to the LLM request.`
      );
    }

    try {
      const body = await this.#postChat({ ...request, stream: false });

      const assistantMessage: LlmMessage = {
        role: LlmRole.Assistant,
        content: body.choices?.[0]?.message?.content ?? '',
      };
      context.push(assistantMessage);

      return {
        exchange: {
          request,
          response: this.#toChatResult(body),
        },
        data: context,
      };
    } catch (error) {
      this.#logger.error('Failed to send the LLM a message:', error);
      throw new Error('Failed to send the LLM a message.', { cause: error });
    }
  }

  async sendMessageAndGetStream(
    prompt: string,
    context: LlmMessage[],
    images: string[] = []
  ): Promise<IHttpExchangeWithAttachedData<
    ILlmRequest,
    AsyncIterable<LlmStreamChunk>,
    LlmMessage[]
  > | null> {
    const userMessage = this.#buildUserMessage(prompt, images);
    const messages = [...context, userMessage];

    const request: ILlmRequest = {
      ...this.#buildChatRequest(messages),
      stream: true,
      stream_options: { include_usage: true },
    };

    this.#logger.info(`Calling the LLM API with the prompt: ${prompt}`);

    if (context.length > 0) {
      this.#logger.info(
        `A context of ${context.length} message(s) is provided.`
      );
    }

    if (images.length > 0) {
      this.#logger.info(
        `Attaching ${images.length} image(s) to the LLM request.`
      );
    }

    try {
      const path = '/chat/completions';
      const response = await this.#fetchResponse(
        path,
        this.#toWireRequest(request)
      );

      if (!response.ok) {
        throw new LlmHttpError(
          response.status,
          await this.#statusMessage(`${this.#endpointBase}${path}`, response)
        );
      }

      if (response.body === null) {
        return null;
      }

      return {
        exchange: {
          request,
          response: this.#streamChunks(
            response.body.getReader() as import('node:stream/web').ReadableStreamDefaultReader<Uint8Array>
          ),
        },
        data: context,
      };
    } catch (error) {
      this.#logger.error(
        'An error occurred while sending the LLM a message and retrieving a stream:',
        error
      );
      throw new Error(
        'Failed to send the LLM a message and retrieve a stream.',
        { cause: error }
      );
    }
  }

  // One streamed agent turn (Decision 83): the message list is complete (the
  // agent loop shapes every entry, including tool replay), `tools` rides on
  // the body, and the optional signal bounds the attempt (Decision 82 —
  // agents retry per turn, not per generation). Unlike the chat stream
  // methods this rethrows transport errors unwrapped, so the caller can
  // classify them (LlmHttpError status, AbortError) for its retry policy.
  async streamChatTurn(
    messages: LlmMessage[],
    options?: ILlmStreamTurnOptions
  ): Promise<IHttpExchangeWithAttachedData<
    ILlmRequest,
    AsyncIterable<LlmStreamChunk>,
    LlmMessage[]
  > | null> {
    const request: ILlmRequest = {
      ...this.#buildChatRequest(messages),
      stream: true,
      stream_options: { include_usage: true },
      ...(options?.tools !== undefined && options.tools.length > 0
        ? { tools: options.tools }
        : {}),
    };

    this.#logger.info(
      `Calling the LLM API for a streamed agent turn with ${messages.length} message(s).`
    );

    const path = '/chat/completions';
    const response = await this.#fetchResponse(
      path,
      this.#toWireRequest(request),
      options?.signal
    );

    if (!response.ok) {
      throw new LlmHttpError(
        response.status,
        await this.#statusMessage(`${this.#endpointBase}${path}`, response)
      );
    }

    if (response.body === null) {
      return null;
    }

    return {
      exchange: {
        request,
        response: this.#streamChunks(
          response.body.getReader() as import('node:stream/web').ReadableStreamDefaultReader<Uint8Array>
        ),
      },
      data: messages,
    };
  }

  async embed(input: string): Promise<number[]> {
    const embeddingModel = this.#configurationService.llmEmbeddingModel;

    if (!embeddingModel) {
      throw new Error('No embedding model configured.');
    }

    const request: ILlmEmbeddingsRequest = { model: embeddingModel, input };

    try {
      const body = await this.#postJson<LlmEmbeddingsResponse>(
        '/embeddings',
        request
      );
      return this.#toEmbeddings(body)[0] ?? [];
    } catch (error) {
      this.#logger.error('Failed to request embeddings from the LLM:', error);
      throw new Error('Failed to request embeddings from the LLM.', {
        cause: error,
      });
    }
  }

  async embedBatch(inputs: string[]): Promise<number[][]> {
    if (inputs.length === 0) {
      return [];
    }

    const embeddingModel = this.#configurationService.llmEmbeddingModel;

    if (!embeddingModel) {
      throw new Error('No embedding model configured.');
    }

    const request: ILlmEmbeddingsRequest = {
      model: embeddingModel,
      input: inputs,
    };

    try {
      const body = await this.#postJson<LlmEmbeddingsResponse>(
        '/embeddings',
        request
      );
      return this.#toEmbeddings(body);
    } catch (error) {
      this.#logger.error('Failed to request embeddings from the LLM:', error);
      throw new Error('Failed to request embeddings from the LLM.', {
        cause: error,
      });
    }
  }

  async interpretImages(
    images: string[],
    contextPrompt: string = ''
  ): Promise<string> {
    if (images.length === 0) {
      return '';
    }

    const prompt =
      'You are a visual assistant. Describe what you see in the attached image(s)' +
      ' concisely and factually, as plain text. Focus on subjects, scene, colors, and any visible text.' +
      ' If multiple images are attached, describe each in order.' +
      (contextPrompt.length > 0
        ? `\n\nContext for these images:\n${contextPrompt}`
        : '');

    const request: ILlmRequest = this.#buildChatRequest([
      this.#buildUserMessage(prompt, images),
    ]);

    this.#logger.info(
      `Calling the LLM API to interpret ${images.length} image(s).`
    );

    try {
      const body = await this.#postChat(request);
      return (body.choices?.[0]?.message?.content ?? '').trim();
    } catch (error) {
      this.#logger.error('Failed to interpret image(s) via the LLM:', error);
      throw new Error('Failed to interpret image(s) via the LLM.', {
        cause: error,
      });
    }
  }

  async interpretMedia(
    segments: ILlmMediaSegment[],
    prompt: string,
    options?: ILlmRequestOptions
  ): Promise<string> {
    if (segments.length === 0) {
      return '';
    }

    const request: ILlmRequest = this.#buildChatRequest(
      [this.#buildMediaMessage(prompt, segments)],
      undefined,
      options
    );

    this.#logger.info(
      `Calling the LLM API to interpret ${segments.length} media segment(s).`
    );

    try {
      const body = await this.#postChat(request);
      await this.#maybeUnloadOverride(options);
      return (body.choices?.[0]?.message?.content ?? '').trim();
    } catch (error) {
      this.#logger.error('Failed to interpret media via the LLM:', error);
      throw new Error('Failed to interpret media via the LLM.', {
        cause: error,
      });
    }
  }

  // Spec D1 (partner call): a one-shot call with a model override can leave
  // a second model resident on an Ollama-flavored host (default keep_alive
  // of ~5 minutes) beside ComfyUI renders, so the override is unloaded
  // best-effort after the call completes. The unload is skipped when no
  // override was given or the override equals the pool model, and a failed
  // unload never fails the completed call.
  async #maybeUnloadOverride(options?: ILlmRequestOptions): Promise<void> {
    const overrideModel = options?.model;
    if (overrideModel === undefined || overrideModel === this.#model) {
      return;
    }

    try {
      const didUnload = await this.#lifecycleStrategy.freeModel(overrideModel);
      this.#logger.debug(
        `Best-effort unload of the override model returned: ${didUnload}`
      );
    } catch (error) {
      this.#logger.debug(
        'Best-effort unload of the override model failed:',
        error
      );
    }
  }

  #buildMediaMessage(prompt: string, segments: ILlmMediaSegment[]): LlmMessage {
    const message: LlmMessage = { role: LlmRole.User, content: prompt };
    const images: string[] = [];
    const audios: LlmAudioSegment[] = [];
    const videos: LlmVideoSegment[] = [];

    for (const segment of segments) {
      if (segment.kind === 'image') {
        images.push(segment.data);
      } else if (segment.kind === 'audio-wav') {
        audios.push({ data: segment.data, format: 'wav' });
      } else if (segment.kind === 'audio-mp3') {
        audios.push({ data: segment.data, format: 'mp3' });
      } else if (segment.kind === 'video') {
        videos.push({ data: segment.data, mediaType: segment.mediaType });
      }
    }

    if (images.length > 0) {
      message.images = images;
    }

    if (audios.length > 0) {
      message.audios = audios;
    }

    if (videos.length > 0) {
      message.videos = videos;
    }

    return message;
  }

  async free(): Promise<boolean> {
    return await this.#lifecycleStrategy.free();
  }

  async isModelLoaded(): Promise<boolean> {
    return await this.#lifecycleStrategy.isModelLoaded();
  }

  async waitForModelUnload(intervalMs?: number): Promise<boolean> {
    return await this.#lifecycleStrategy.waitForModelUnload(intervalMs);
  }

  async getContextWindow(): Promise<number | null> {
    return await this.#lifecycleStrategy.getContextWindow();
  }

  async hasInputModality(
    model: string,
    modality: LlmModality
  ): Promise<boolean> {
    const declared = this.#configurationService.llmModelConfigs.find(
      (config) => config.name === model
    );

    if (declared !== undefined) {
      return declared.inputModalities.includes(modality);
    }

    return await this.#lifecycleStrategy.hasInputModality(model, modality);
  }

  async hasVisionCapability(model: string = this.#model): Promise<boolean> {
    return await this.hasInputModality(model, LlmModality.Image);
  }

  async show(model: string = this.#model): Promise<LlmShowResponse> {
    const request: ILlmShowRequest = { model };

    try {
      const showUrl = new URL('/api/show', this.#host.url);
      const response = await undiciFetch(showUrl, {
        method: 'POST',
        headers: this.#headers(),
        body: JSON.stringify(request),
        dispatcher: this.#llmDispatcher,
      });

      if (!response.ok) {
        throw new LlmHttpError(
          response.status,
          await this.#statusMessage(showUrl.href, response)
        );
      }

      return (await response.json()) as LlmShowResponse;
    } catch (error) {
      this.#logger.error(
        `Failed to query the LLM for model details for '${model}':`,
        error
      );
      throw new Error(
        `Failed to query the LLM for model details for '${model}'.`,
        { cause: error }
      );
    }
  }

  async *#streamChunks(
    reader: import('node:stream/web').ReadableStreamDefaultReader<Uint8Array>
  ): AsyncGenerator<LlmStreamChunk> {
    const decoder = new TextDecoder();
    let buffer = '';
    let promptTokens: number | undefined;
    let completionTokens: number | undefined;
    let sawDoneFrame = false;

    while (true) {
      const { done, value } = await reader.read();

      if (done) {
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split('\n\n');
      buffer = events.pop() ?? '';

      for (const event of events) {
        for (const line of event.split('\n')) {
          if (!line.startsWith('data:')) {
            continue;
          }

          const payload = line.slice(5).trim();

          if (payload.length === 0) {
            continue;
          }

          if (payload === '[DONE]') {
            sawDoneFrame = true;
            yield { content: '', done: true, promptTokens, completionTokens };
            return;
          }

          try {
            const parsed = JSON.parse(payload) as LlmStreamChunkResponse;
            const delta = parsed.choices?.[0]?.delta;
            const content = delta?.content ?? '';
            const reasoning = this.#extractStreamReasoning(delta);
            const toolCalls = (delta?.tool_calls ?? []).map((call) => {
              // Streamed tool_call fragments (Decision 83): the id and
              // function name appear in the first fragment of a call, and
              // the JSON arguments arrive incrementally. The assembling
              // caller (AgentLoopTask) folds them by `index`.
              return {
                index: call.index ?? 0,
                ...(call.id !== undefined ? { id: call.id } : {}),
                ...(call.function?.name !== undefined
                  ? { name: call.function.name }
                  : {}),
                ...(call.function?.arguments !== undefined
                  ? { argumentsDelta: call.function.arguments }
                  : {}),
              };
            });

            if (parsed.usage !== undefined) {
              promptTokens = parsed.usage.prompt_tokens;
              completionTokens = parsed.usage.completion_tokens;
            }

            if (
              content.length === 0 &&
              reasoning.length === 0 &&
              toolCalls.length === 0
            ) {
              continue;
            }

            yield {
              content,
              done: false,
              promptTokens,
              completionTokens,
              ...(reasoning.length > 0 ? { reasoning } : {}),
              ...(toolCalls.length > 0 ? { toolCalls } : {}),
            };
          } catch (error) {
            this.#logger.warn(
              'Failed to parse an SSE chunk from the LLM stream:',
              error
            );
          }
        }
      }
    }

    if (!sawDoneFrame) {
      yield { content: '', done: true, promptTokens, completionTokens };
    }
  }

  // Reasoning-capable models stream their thinking outside of `content`, as
  // delta.reasoning_content (llama.cpp / DeepSeek convention) or
  // delta.reasoning (OpenRouter convention).
  #extractStreamReasoning(delta: LlmStreamDelta | undefined): string {
    const reasoningContent = delta?.reasoning_content;

    if (typeof reasoningContent === 'string' && reasoningContent.length > 0) {
      return reasoningContent;
    }

    const reasoning = delta?.reasoning;

    if (typeof reasoning === 'string' && reasoning.length > 0) {
      return reasoning;
    }

    return '';
  }

  #toWireRequest(request: ILlmRequest): LlmWireChatCompletionRequest {
    return {
      ...request,
      messages: this.#toWireMessages(
        this.#consolidateSystemMessages(request.messages)
      ),
    };
  }

  #consolidateSystemMessages(messages: LlmMessage[]): LlmMessage[] {
    const systemMessages = messages.filter(
      (message) => message.role === LlmRole.System
    );

    if (
      systemMessages.length === 0 ||
      (systemMessages.length === 1 && messages[0].role === LlmRole.System)
    ) {
      return messages;
    }

    const nonSystemMessages = messages.filter(
      (message) => message.role !== LlmRole.System
    );
    const mergedContent = systemMessages
      .map((message) => message.content)
      .filter((content) => content.trim().length > 0)
      .join('\n\n');

    if (systemMessages.length > 1) {
      this.#logger.debug(
        `Consolidated ${systemMessages.length} system messages into one leading system message.`
      );
    }

    return [
      { role: LlmRole.System, content: mergedContent },
      ...nonSystemMessages,
    ];
  }

  #toWireMessages(messages: LlmMessage[]): LlmWireMessage[] {
    return messages.map((message): LlmWireMessage => {
      const wire: LlmWireMessage = {
        role: message.role,
        content: message.content,
      };

      if (
        (message.images !== undefined && message.images.length > 0) ||
        (message.audios !== undefined && message.audios.length > 0) ||
        (message.videos !== undefined && message.videos.length > 0)
      ) {
        wire.content = this.#buildContentParts(message);
      }

      if (message.toolCalls !== undefined && message.toolCalls.length > 0) {
        wire.tool_calls = message.toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: {
            name: call.name,
            arguments: JSON.stringify(call.arguments),
          },
        }));
      }

      if (message.toolCallId !== undefined) {
        wire.tool_call_id = message.toolCallId;
      }

      return wire;
    });
  }

  // Content parts serialize in the stable order text → images → audios →
  // videos (spec D2): models read the prompt first, then each media kind.
  #buildContentParts(message: LlmMessage): Array<LlmWireContentPart> {
    const parts: Array<LlmWireContentPart> = [
      { type: 'text', text: message.content },
    ];

    for (const image of message.images ?? []) {
      parts.push({
        type: 'image_url',
        image_url: { url: `data:image/jpeg;base64,${image}` },
      });
    }

    for (const audio of message.audios ?? []) {
      parts.push({
        type: 'input_audio',
        input_audio: { data: audio.data, format: audio.format },
      });
    }

    for (const video of message.videos ?? []) {
      parts.push({
        type: 'video_url',
        video_url: { url: `data:${video.mediaType};base64,${video.data}` },
      });
    }

    return parts;
  }

  async #postChat(
    request: ILlmRequest,
    signal?: AbortSignal
  ): Promise<LlmChatCompletionResponse> {
    return await this.#postJson<LlmChatCompletionResponse>(
      '/chat/completions',
      this.#toWireRequest(request),
      signal
    );
  }

  async #postJson<TResponse>(
    path: string,
    request: ILlmEmbeddingsRequest | LlmWireChatCompletionRequest,
    signal?: AbortSignal
  ): Promise<TResponse> {
    const response = await this.#fetchResponse(path, request, signal);

    if (!response.ok) {
      throw new LlmHttpError(
        response.status,
        await this.#statusMessage(`${this.#endpointBase}${path}`, response)
      );
    }

    return (await response.json()) as TResponse;
  }

  /**
   * Builds an error message for a non-OK LLM response, including a truncated
   * copy of the response body: hosts (Ollama, llama.cpp, ...) explain why a
   * request was rejected there. The body is capped to keep HTML/JSON error
   * pages from flooding the log.
   */
  async #statusMessage(url: string, response: UndiciResponse): Promise<string> {
    let body: string;
    try {
      body = (await response.text()).slice(0, 500);
    } catch (error) {
      this.#logger.debug(
        'The LLM response body could not be read for the error message:',
        error
      );
      body = '<response body unreadable>';
    }

    return `The LLM API at ${url} responded with status ${response.status}: ${body}`;
  }

  async #fetchResponse(
    path: string,
    request:
      ILlmEmbeddingsRequest | LlmWireChatCompletionRequest | ILlmShowRequest,
    signal?: AbortSignal
  ): Promise<UndiciResponse> {
    // Non-streamed completions produce no response headers until the entire
    // generation finishes (llama.cpp and similar hosts), which can take
    // arbitrarily long for reasoning models. undici's default ~300 s
    // headers/body timeouts would abort the request mid-generation
    // (TypeError: fetch failed) while the server keeps burning tokens —
    // so Musebot waits for the response (llm.timeoutMinutes, default 0 =
    // wait indefinitely; 0 genuinely disables both undici timeouts).
    return await undiciFetch(`${this.#endpointBase}${path}`, {
      method: 'POST',
      headers: this.#headers(),
      body: JSON.stringify(request),
      dispatcher: this.#llmDispatcher,
      ...(signal !== undefined ? { signal } : {}),
    });
  }

  // Undici Agent for LLM calls with headers+body timeouts resolved from
  // llm.timeoutMinutes (default 0 = no timeout: wait however long the
  // generation takes). Scoped per-request; the global dispatcher is untouched.
  #buildLlmDispatcher(timeoutMinutes: number): UndiciAgent {
    return new UndiciAgent({
      headersTimeout: timeoutMinutes > 0 ? timeoutMinutes * 60 * 1000 : 0,
      bodyTimeout: timeoutMinutes > 0 ? timeoutMinutes * 60 * 1000 : 0,
    });
  }

  get #endpointBase(): string {
    const href = this.#host.url.href;
    return href.endsWith('/') ? href.slice(0, -1) : href;
  }

  #headers(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    if (this.#host.token !== null) {
      headers['Authorization'] = `Bearer ${this.#host.token}`;
    }

    return headers;
  }

  #buildChatRequest(
    messages: LlmMessage[],
    temperature: number | undefined = undefined,
    options?: ILlmRequestOptions
  ): ILlmRequest {
    // No override keeps the byte-for-byte pool-model body (spec D1).
    const request: ILlmRequest = {
      model: options?.model ?? this.#model,
      messages,
    };

    if (temperature !== undefined) {
      request.temperature = temperature;
    }

    return request;
  }

  #buildUserMessage(prompt: string, images: string[]): LlmMessage {
    const message: LlmMessage = { role: LlmRole.User, content: prompt };

    if (images.length > 0) {
      message.images = images;
    }

    return message;
  }

  #toEmbeddings(body: LlmEmbeddingsResponse): number[][] {
    return (body.data ?? [])
      .slice()
      .sort((left, right) => (left.index ?? 0) - (right.index ?? 0))
      .map((entry) => entry.embedding ?? []);
  }

  #toGenerateResult(body: LlmChatCompletionResponse): LlmGenerateResult {
    return {
      content: body.choices?.[0]?.message?.content ?? '',
      totalTokens: body.usage?.total_tokens,
      promptTokens: body.usage?.prompt_tokens,
      completionTokens: body.usage?.completion_tokens,
    };
  }

  #toChatResult(body: LlmChatCompletionResponse): LlmChatResult {
    return {
      message: {
        role: LlmRole.Assistant,
        content: body.choices?.[0]?.message?.content ?? '',
      },
      totalTokens: body.usage?.total_tokens,
      promptTokens: body.usage?.prompt_tokens,
      completionTokens: body.usage?.completion_tokens,
    };
  }

  #selectModel(models: Array<string>): string {
    const model = models[getRandomInt(0, models.length - 1)];

    this.#logger.info(`Selected model: ${model}`);

    return model;
  }

  #selectStrategy(
    services: IBotServiceContainer,
    host: ILlmHost
  ): ILlmLifecycleStrategy {
    const classification = services.llmHostFlavorRegistry.resolve(host);

    if (classification.isLocal === false) {
      return new NullLifecycleStrategy(host, this.#model, this.#logger);
    }

    switch (classification.flavor) {
      case LlmHostFlavor.Ollama:
        return new OllamaLifecycleStrategy(
          host,
          this.#model,
          this.#logger,
          this.#configurationService.taskRetryDelayMilliseconds,
          this.#configurationService.llmTimeoutMinutes
        );
      case LlmHostFlavor.LlamaCppRouter:
        return new LlamaCppRouterLifecycleStrategy(
          host,
          this.#model,
          this.#logger
        );
      case LlmHostFlavor.LlamaCppSingle:
        return new LlamaCppSingleLifecycleStrategy(
          host,
          this.#model,
          this.#logger
        );
      default:
        return new NullLifecycleStrategy(host, this.#model, this.#logger);
    }
  }
}
