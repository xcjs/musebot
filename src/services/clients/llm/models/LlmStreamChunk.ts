import { LlmStreamToolCall } from './LlmStreamToolCall.js';

export interface LlmStreamChunk {
  content: string;
  done: boolean;
  reasoning?: string;
  toolCalls?: LlmStreamToolCall[];
  promptTokens?: number;
  completionTokens?: number;
}
