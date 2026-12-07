export interface LlmVideoContentPart {
  type: 'video_url';
  video_url: {
    url: string;
  };
}
