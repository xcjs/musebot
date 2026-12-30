import { LlmAudioContentPart } from './LlmAudioContentPart.js';
import { LlmImageContentPart } from './LlmImageContentPart.js';
import { LlmTextContentPart } from './LlmTextContentPart.js';
import { LlmVideoContentPart } from './LlmVideoContentPart.js';

export type LlmWireContentPart =
  | LlmTextContentPart
  | LlmImageContentPart
  | LlmAudioContentPart
  | LlmVideoContentPart;

export interface LlmWireToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface LlmWireMessage {
  role: string;
  content: string | Array<LlmWireContentPart>;
  tool_calls?: LlmWireToolCall[];
  tool_call_id?: string;
}
