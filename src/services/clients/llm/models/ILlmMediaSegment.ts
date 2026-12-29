// Kind-discriminated media segments: the tool-facing shape consumed by
// interpretMedia() and mapped onto LlmMessage fields at request time
// (spec D2/D5).
export interface ILlmImageSegment {
  kind: 'image';
  data: string;
}

export interface ILlmAudioSegment {
  kind: 'audio-wav' | 'audio-mp3';
  data: string;
}

export interface ILlmVideoSegment {
  kind: 'video';
  data: string;
  mediaType: string;
}

export type ILlmMediaSegment =
  ILlmImageSegment | ILlmAudioSegment | ILlmVideoSegment;
