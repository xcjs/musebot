import { LlmRole } from '../enums/LlmRole.js';

export interface LlmMessage {
  role: LlmRole;
  content: string;
  images?: string[];
  audios?: LlmAudioSegment[];
  videos?: LlmVideoSegment[];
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
