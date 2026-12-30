import { LlmRole } from '../enums/LlmRole.js';

export interface LlmToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface LlmMessage {
  role: LlmRole;
  content: string;
  images?: string[];
  audios?: LlmAudioSegment[];
  videos?: LlmVideoSegment[];
  // Assistant tool-call turns carry structured calls; tool results reply with
  // role Tool and the matching toolCallId (OpenAI chat-completions shape).
  toolCalls?: LlmToolCall[];
  toolCallId?: string;
}

// Audio segments on a message ride OpenAI-compatible `input_audio` content
// parts: base64 data plus a wav|mp3 format tag (spec D2).
export interface LlmAudioSegment {
  data: string;
  format: 'wav' | 'mp3';
}

// Video segments ride the vLLM-style `video_url` content part; the media
// type names the container for the data URI (spec D2). Video acceptance is
// host- and model-dependent and gated upstream via hasInputModality().
export interface LlmVideoSegment {
  data: string;
  mediaType: string;
}
