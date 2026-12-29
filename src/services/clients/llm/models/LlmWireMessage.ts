import { LlmAudioContentPart } from './LlmAudioContentPart.js';
import { LlmImageContentPart } from './LlmImageContentPart.js';
import { LlmTextContentPart } from './LlmTextContentPart.js';
import { LlmVideoContentPart } from './LlmVideoContentPart.js';

export type LlmWireContentPart =
  | LlmTextContentPart
  | LlmImageContentPart
  | LlmAudioContentPart
  | LlmVideoContentPart;

export interface LlmWireMessage {
  role: string;
  content: string | Array<LlmWireContentPart>;
}
