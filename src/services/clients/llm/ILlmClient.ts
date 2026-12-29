import { IHttpExchange } from '../../../models/IHttpExchange.js';
import { IHttpExchangeWithAttachedData } from '../../../models/IHttpExchangeWithAttachedData.js';
import { LlmModality } from './enums/LlmModality.js';
import { ILlmMediaSegment } from './models/ILlmMediaSegment.js';
import { ILlmRequest } from './models/ILlmRequest.js';
import { ILlmRequestOptions } from './models/ILlmRequestOptions.js';
import { ILlmStreamTurnOptions } from './models/ILlmStreamTurnOptions.js';
import { IStructuredRequestData } from './models/IStructuredRequestData.js';
import { LlmChatResult } from './models/LlmChatResult.js';
import { LlmGenerateResult } from './models/LlmGenerateResult.js';
import { LlmMessage } from './models/LlmMessage.js';
import { LlmShowResponse } from './models/LlmShowResponse.js';
import { LlmStreamChunk } from './models/LlmStreamChunk.js';

export interface ILlmClient {
  readonly host: URL;
  readonly hostToken: string | null;
  readonly model: string;
  generate(
    prompt: string,
    temperature?: number,
    options?: ILlmRequestOptions
  ): Promise<IHttpExchange<ILlmRequest, LlmGenerateResult>>;
  generateStructured<TOutput>(
    prompt: string,
    requestData: IStructuredRequestData
  ): Promise<
    IHttpExchangeWithAttachedData<ILlmRequest, LlmGenerateResult, TOutput>
  >;
  sendMessage(
    prompt: string,
    context: LlmMessage[],
    images?: string[]
  ): Promise<
    IHttpExchangeWithAttachedData<ILlmRequest, LlmChatResult, LlmMessage[]>
  >;
  sendMessageAndGetStream(
    prompt: string,
    context: LlmMessage[],
    images?: string[]
  ): Promise<IHttpExchangeWithAttachedData<
    ILlmRequest,
    AsyncIterable<LlmStreamChunk>,
    LlmMessage[]
  > | null>;
  streamChatTurn(
    messages: LlmMessage[],
    options?: ILlmStreamTurnOptions
  ): Promise<IHttpExchangeWithAttachedData<
    ILlmRequest,
    AsyncIterable<LlmStreamChunk>,
    LlmMessage[]
  > | null>;
  embed(input: string): Promise<number[]>;
  embedBatch(inputs: string[]): Promise<number[][]>;
  interpretImages(images: string[], contextPrompt?: string): Promise<string>;
  interpretMedia(
    segments: ILlmMediaSegment[],
    prompt: string,
    options?: ILlmRequestOptions
  ): Promise<string>;
  free(): Promise<boolean>;
  isModelLoaded(): Promise<boolean>;
  waitForModelUnload(intervalMs?: number): Promise<boolean>;
  getContextWindow(): Promise<number | null>;
  hasVisionCapability(model?: string): Promise<boolean>;
  hasInputModality(model: string, modality: LlmModality): Promise<boolean>;
  show(model?: string): Promise<LlmShowResponse>;
}
