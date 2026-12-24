import { describe, expect, it } from '@jest/globals';

import { partitionToolBatches } from './AgentToolBatch.js';

describe('partitionToolBatches', () => {
  it('groups consecutive parallel-safe calls and keeps unsafe calls as boundaries', (): void => {
    const items = [
      { name: 'read-1', safe: true },
      { name: 'read-2', safe: true },
      { name: 'write-1', safe: false },
      { name: 'read-3', safe: true }
    ];

    const batches = partitionToolBatches(items, item => item.safe);

    expect(batches).toEqual([
      [items[0], items[1]],
      [items[2]],
      [items[3]]
    ]);
  });

  it('returns no batches for an empty list', (): void => {
    expect(partitionToolBatches([], () => true)).toEqual([]);
  });
});
