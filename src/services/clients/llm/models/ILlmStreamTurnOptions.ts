import { ILlmToolDefinition } from './ILlmToolDefinition.js';

// Options for a streamed agent turn (LlmClient.streamChatTurn): the wire
// tool definitions ride on the request body (no tool_choice), and the
// signal bounds the whole attempt when the caller manages a timeout.
export interface ILlmStreamTurnOptions {
  tools?: ILlmToolDefinition[];
  signal?: AbortSignal;
}
