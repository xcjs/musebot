import { describe, expect, it } from '@jest/globals';

import { songPromptMetadataRequestData } from './SongPromptMetadataRequestType.js';

describe('SongPromptMetadataRequestType', (): void => {
  const schema = songPromptMetadataRequestData.schema as {
    properties: {
      timeSignature: {
        enum: number[];
      };
    };
  };

  describe('timeSignature schema', (): void => {
    it('should only offer the documented time signature values', (): void => {
      expect(schema.properties.timeSignature.enum).toEqual([3, 4, 6]);
    });
  });
});
