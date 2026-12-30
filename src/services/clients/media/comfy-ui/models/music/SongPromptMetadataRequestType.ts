import { JavaScriptType } from '../../../../../../enums/JavaScriptType.js';
import { IStructuredRequestData } from '../../../../llm/models/IStructuredRequestData.js';
import { KeyScale } from './KeyScale.js';
import { TimeSignature } from './TimeSignature.js';

export const songPromptMetadataRequestData: IStructuredRequestData = {
  systemPrompt:
    'You assist with building a song from a prompt. The prompt contains a song style (descriptive tags) and song lyrics, separated by a double newline. ' +
    'The prompt may contain only a song style. ' +
    'Unless an instrumental song is requested or lyrics are already provided, write and include lyrics. ' +
    'Return only valid JSON.',
  schema: {
    type: 'object',
    properties: {
      tags: {
        type: 'array',
        items: {
          type: 'string',
        },
        description:
          'Short descriptive tags for the song style. Do not include lyrics here.',
      },
      lyrics: {
        type: 'string',
        description: 'The song lyrics. Do not include song tags here.',
      },
      keyScale: {
        enum: Object.values(KeyScale),
        description:
          'The musical key and scale (major or minor). Common keys (C, G, D, Am, Em) are most stable.',
      },
      bpm: {
        type: 'number',
        description:
          'Tempo in beats per minute. Slow songs: 60-80, mid-tempo: 90-120, fast: 130-180.',
      },
      timeSignature: {
        enum: Object.values(TimeSignature).filter(
          (x) => typeof x === JavaScriptType.Number.toString()
        ),
        description:
          'Time signature as beats per measure: 4 (common time, most reliable), 3 (waltz), or 6 (swing feel).',
      },
    },
    required: ['tags', 'lyrics', 'keyScale', 'bpm', 'timeSignature'],
  },
};

export type SongPromptMetadata = {
  tags: string[];
  lyrics: string;
  keyScale: KeyScale;
  bpm: number;
  timeSignature: TimeSignature;
};
