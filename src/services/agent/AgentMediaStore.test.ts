import { afterEach, describe, expect, it, jest } from '@jest/globals';

import { createMockLogger } from '../../test-utils/mockBotServiceContainer.js';
import type { IConfigurationService } from '../environment-settings/IConfigurationService.js';
import { AgentMediaStore } from './AgentMediaStore.js';
import type { IMediaRecord } from './tools/IAgentTool.js';

interface IStoreLimits {
  agentMediaStoreMaxObjectBytes: number;
  agentMediaStoreMaxChannelBytes: number;
  agentMediaStoreMaxEntriesPerChannel: number;
  agentMediaStoreMaxTotalBytes: number;
  agentMediaStoreIdleTtlMinutes: number;
}

function makeConfig(
  overrides: Partial<IStoreLimits> = {}
): IConfigurationService {
  const limits: IStoreLimits = {
    agentMediaStoreMaxObjectBytes: 100,
    agentMediaStoreMaxChannelBytes: 1000,
    agentMediaStoreMaxEntriesPerChannel: 10,
    agentMediaStoreMaxTotalBytes: 5000,
    agentMediaStoreIdleTtlMinutes: 0,
    ...overrides,
  };
  return limits as unknown as IConfigurationService;
}

function makeRecord(overrides: Partial<IMediaRecord> = {}): IMediaRecord {
  return {
    id: 'placeholder',
    filename: 'file.bin',
    contentType: 'application/octet-stream',
    bytes: Buffer.alloc(1),
    sourceTool: 'test-tool',
    sourceDetail: {},
    ...overrides,
  };
}

function recordWithBytes(
  bytes: number,
  overrides: Partial<IMediaRecord> = {}
): IMediaRecord {
  return makeRecord({ bytes: Buffer.alloc(bytes), ...overrides });
}

afterEach((): void => {
  jest.useRealTimers();
});

describe('AgentMediaStore handles and ids', (): void => {
  it('returns the same handle and map per channel and keeps channels isolated', (): void => {
    const store = new AgentMediaStore(makeConfig());
    const handleA = store.getChannelHandle('channel-a');
    const handleA2 = store.getChannelHandle('channel-a');
    const handleB = store.getChannelHandle('channel-b');

    expect(handleA).toBe(handleA2);
    expect(handleA).not.toBe(handleB);
    expect(handleA.map).toBe(store.getChannelMap('channel-a'));
    expect(handleB.map).toBe(store.getChannelMap('channel-b'));
    expect(handleA.map).not.toBe(handleB.map);

    expect(handleA.allocateId()).toBe('1');
    expect(handleB.allocateId()).toBe('1');
  });

  it('allocates sequential integer ids independent per channel', (): void => {
    const store = new AgentMediaStore(makeConfig());
    const handleA = store.getChannelHandle('a');
    const handleB = store.getChannelHandle('b');

    expect(handleA.allocateId()).toBe('1');
    expect(handleA.allocateId()).toBe('2');
    expect(handleB.allocateId()).toBe('1');
    expect(handleA.allocateId()).toBe('3');
    expect(handleB.allocateId()).toBe('2');
  });

  it('skips ids already present in the channel map', (): void => {
    const store = new AgentMediaStore(makeConfig());
    const handle = store.getChannelHandle('a');
    handle.map.set('2', recordWithBytes(1, { id: '2' }));

    expect(handle.allocateId()).toBe('1');
    expect(handle.allocateId()).toBe('3');
  });
});

describe('AgentMediaStore register', (): void => {
  it('stores a record, stamps lifecycle timestamps, and logs debug output', (): void => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const logger = createMockLogger();
    const store = new AgentMediaStore(makeConfig(), logger);
    const handle = store.getChannelHandle('channel-1');

    const record = recordWithBytes(4, { id: '1' });

    expect(handle.register(record)).toBeNull();
    expect(handle.map.get('1')).toBe(record);
    expect(record.createdAt).toBe('2026-01-01T00:00:00.000Z');
    expect(record.lastAccessedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(record.kind).toBe('application');
    expect(store.totalBytes).toBe(4);
    expect(logger.debug).toHaveBeenCalledWith(
      expect.stringContaining('Stored media #1 (4 bytes) in channel channel-1.')
    );
  });

  it('preserves a pre-existing createdAt stamp', (): void => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-02T03:04:05.000Z'));
    const store = new AgentMediaStore(makeConfig());
    const handle = store.getChannelHandle('channel-1');
    const record = recordWithBytes(2, {
      id: '1',
      createdAt: '2025-05-06T00:00:00.000Z',
    });

    expect(handle.register(record)).toBeNull();
    expect(record.createdAt).toBe('2025-05-06T00:00:00.000Z');
    expect(record.lastAccessedAt).toBe('2026-01-02T03:04:05.000Z');
  });

  it('rejects an object over the per-object cap', (): void => {
    const store = new AgentMediaStore(
      makeConfig({ agentMediaStoreMaxObjectBytes: 5 })
    );
    const handle = store.getChannelHandle('channel-1');

    expect(handle.register(recordWithBytes(6, { id: '1' }))).toBe(
      'The stored object is 6 bytes, over the 5 byte per-object cap.'
    );
    expect(handle.map.size).toBe(0);
    expect(store.totalBytes).toBe(0);
  });

  it('rejects a new entry when the channel entry cap is reached but allows replacing an existing id', (): void => {
    const store = new AgentMediaStore(
      makeConfig({ agentMediaStoreMaxEntriesPerChannel: 2 })
    );
    const handle = store.getChannelHandle('channel-1');

    expect(handle.register(recordWithBytes(1, { id: '1' }))).toBeNull();
    expect(handle.register(recordWithBytes(1, { id: '2' }))).toBeNull();
    expect(handle.register(recordWithBytes(1, { id: '3' }))).toBe(
      'The channel media store already holds 2 entries; release unused entries with media_release first.'
    );
    expect(handle.map.size).toBe(2);

    // Replacing an existing id is not a new entry and does not trip the cap.
    expect(handle.register(recordWithBytes(2, { id: '1' }))).toBeNull();
    expect(handle.map.size).toBe(2);
    expect(handle.map.get('1')?.bytes.length).toBe(2);
  });

  it('treats zero entries per channel as an unlimited entry cap', (): void => {
    const store = new AgentMediaStore(
      makeConfig({ agentMediaStoreMaxEntriesPerChannel: 0 })
    );
    const handle = store.getChannelHandle('channel-1');

    expect(handle.register(recordWithBytes(1, { id: '1' }))).toBeNull();
    expect(handle.register(recordWithBytes(1, { id: '2' }))).toBeNull();
    expect(handle.register(recordWithBytes(1, { id: '3' }))).toBeNull();
    expect(handle.map.size).toBe(3);
  });

  it('rejects a record that would exceed the per-channel byte cap', (): void => {
    const store = new AgentMediaStore(
      makeConfig({
        agentMediaStoreMaxChannelBytes: 10,
        agentMediaStoreMaxTotalBytes: 100,
      })
    );
    const handle = store.getChannelHandle('channel-1');

    expect(handle.register(recordWithBytes(6, { id: '1' }))).toBeNull();
    expect(handle.register(recordWithBytes(5, { id: '2' }))).toBe(
      'The channel media store would exceed its 10 byte budget (holding 6, adding 5). ' +
        'Release entries with media_release first.'
    );
    expect(Array.from(handle.map.keys())).toEqual(['1']);
    expect(store.totalBytes).toBe(6);
  });

  it('evicts least-recently-used entries in another channel to satisfy the global total cap', (): void => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const store = new AgentMediaStore(
      makeConfig({
        agentMediaStoreMaxTotalBytes: 10,
        agentMediaStoreMaxChannelBytes: 100,
      })
    );
    const handleA = store.getChannelHandle('channel-a');
    const handleB = store.getChannelHandle('channel-b');

    expect(handleA.register(recordWithBytes(6, { id: '1' }))).toBeNull();
    jest.setSystemTime(new Date('2026-01-01T00:01:00.000Z'));
    expect(handleB.register(recordWithBytes(6, { id: '1' }))).toBeNull();

    expect(handleA.map.size).toBe(0);
    expect(handleB.map.has('1')).toBe(true);
    expect(store.totalBytes).toBe(6);
  });

  it('rejects a record when the global total cap cannot be met due to pinned entries', (): void => {
    const store = new AgentMediaStore(
      makeConfig({
        agentMediaStoreMaxTotalBytes: 10,
        agentMediaStoreMaxChannelBytes: 100,
      })
    );
    const handleA = store.getChannelHandle('channel-a');
    const handleB = store.getChannelHandle('channel-b');

    expect(handleA.register(recordWithBytes(6, { id: '1' }))).toBeNull();
    expect(handleA.pin('1', 'job-1')).toBeNull();

    expect(handleB.register(recordWithBytes(6, { id: '1' }))).toBe(
      'The bot media store would exceed its 10 byte total across channels; ' +
        'release entries with media_release first.'
    );
    expect(handleB.map.size).toBe(0);
    expect(handleA.map.size).toBe(1);
    expect(store.totalBytes).toBe(6);
  });
});

describe('AgentMediaStore registerBatch', (): void => {
  it('returns an empty batch without consuming ids', (): void => {
    const store = new AgentMediaStore(makeConfig());
    const handle = store.getChannelHandle('channel-1');

    expect(handle.registerBatch([])).toEqual({ records: [] });
    expect(handle.map.size).toBe(0);
    expect(handle.allocateId()).toBe('1');
  });

  it('registers all records with allocated ids and shared timestamps', (): void => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const store = new AgentMediaStore(makeConfig());
    const handle = store.getChannelHandle('channel-1');

    const result = handle.registerBatch([
      recordWithBytes(2, { filename: 'one.bin' }),
      recordWithBytes(3, { filename: 'two.bin' }),
    ]);

    expect('records' in result).toBe(true);
    if (!('records' in result)) {
      return;
    }
    expect(result.records).toHaveLength(2);
    expect(result.records.map((record) => record.id)).toEqual(['1', '2']);
    expect(result.records.map((record) => record.filename)).toEqual([
      'one.bin',
      'two.bin',
    ]);
    for (const record of result.records) {
      expect(record.createdAt).toBe('2026-01-01T00:00:00.000Z');
      expect(record.lastAccessedAt).toBe('2026-01-01T00:00:00.000Z');
    }
    expect(handle.map.size).toBe(2);
    expect(store.totalBytes).toBe(5);
    expect(handle.allocateId()).toBe('3');
  });

  it('is atomic when one record exceeds the per-object cap', (): void => {
    const store = new AgentMediaStore(
      makeConfig({ agentMediaStoreMaxObjectBytes: 5 })
    );
    const handle = store.getChannelHandle('channel-1');

    const result = handle.registerBatch([
      recordWithBytes(2),
      recordWithBytes(6),
    ]);

    expect(result).toEqual({
      error: 'One output is 6 bytes, over the 5 byte per-object cap.',
    });
    expect(handle.map.size).toBe(0);
    expect(store.totalBytes).toBe(0);
    expect(handle.allocateId()).toBe('1');
  });

  it('is atomic when the channel entry cap would be exceeded', (): void => {
    const store = new AgentMediaStore(
      makeConfig({ agentMediaStoreMaxEntriesPerChannel: 2 })
    );
    const handle = store.getChannelHandle('channel-1');

    expect(handle.register(recordWithBytes(1, { id: '1' }))).toBeNull();
    const result = handle.registerBatch([
      recordWithBytes(1),
      recordWithBytes(1),
    ]);

    expect(result).toEqual({
      error:
        'The channel media store would exceed 2 entries; release unused entries with media_release first.',
    });
    expect(Array.from(handle.map.keys())).toEqual(['1']);
    expect(handle.allocateId()).toBe('2');
  });

  it('is atomic when the channel byte cap would be exceeded', (): void => {
    const store = new AgentMediaStore(
      makeConfig({
        agentMediaStoreMaxChannelBytes: 10,
        agentMediaStoreMaxTotalBytes: 100,
      })
    );
    const handle = store.getChannelHandle('channel-1');

    const result = handle.registerBatch([
      recordWithBytes(6),
      recordWithBytes(5),
    ]);

    expect(result).toEqual({
      error:
        'The channel media store would exceed its 10 byte budget; release entries with media_release first.',
    });
    expect(handle.map.size).toBe(0);
    expect(store.totalBytes).toBe(0);
  });

  it('evicts LRU entries from other channels to satisfy the global total cap', (): void => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const store = new AgentMediaStore(
      makeConfig({
        agentMediaStoreMaxTotalBytes: 10,
        agentMediaStoreMaxChannelBytes: 100,
      })
    );
    const handleA = store.getChannelHandle('channel-a');
    const handleB = store.getChannelHandle('channel-b');

    expect(handleA.register(recordWithBytes(6, { id: '1' }))).toBeNull();
    jest.setSystemTime(new Date('2026-01-01T00:01:00.000Z'));
    const result = handleB.registerBatch([
      recordWithBytes(2),
      recordWithBytes(3),
    ]);

    expect('records' in result).toBe(true);
    expect(handleA.map.size).toBe(0);
    expect(handleB.map.size).toBe(2);
    expect(store.totalBytes).toBe(5);
  });

  it('fails atomically when the global total cap cannot be met due to pinned entries', (): void => {
    const store = new AgentMediaStore(
      makeConfig({
        agentMediaStoreMaxTotalBytes: 10,
        agentMediaStoreMaxChannelBytes: 100,
      })
    );
    const handleA = store.getChannelHandle('channel-a');
    const handleB = store.getChannelHandle('channel-b');

    expect(handleA.register(recordWithBytes(6, { id: '1' }))).toBeNull();
    expect(handleA.pin('1', 'job-1')).toBeNull();

    const result = handleB.registerBatch([recordWithBytes(6)]);

    expect(result).toEqual({
      error:
        'The bot media store would exceed its 10 byte total across channels; ' +
        'release entries with media_release first.',
    });
    expect(handleB.map.size).toBe(0);
    expect(handleB.allocateId()).toBe('1');
    expect(store.totalBytes).toBe(6);
  });
});

describe('AgentMediaStore touch', (): void => {
  it('updates lastAccessedAt and ignores unknown ids', (): void => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const store = new AgentMediaStore(makeConfig());
    const handle = store.getChannelHandle('channel-1');
    const record = recordWithBytes(3, { id: '1' });

    expect(handle.register(record)).toBeNull();
    jest.setSystemTime(new Date('2026-01-01T00:00:05.000Z'));

    handle.touch('1');
    expect(record.lastAccessedAt).toBe('2026-01-01T00:00:05.000Z');
    expect(record.createdAt).toBe('2026-01-01T00:00:00.000Z');

    handle.touch('missing');
    expect(handle.map.size).toBe(1);
    expect(record.lastAccessedAt).toBe('2026-01-01T00:00:05.000Z');
  });
});

describe('AgentMediaStore pinning and release', (): void => {
  it('pins and unpins by job id with multiple jobs per media id', (): void => {
    const store = new AgentMediaStore(makeConfig());
    const handle = store.getChannelHandle('channel-1');
    expect(handle.register(recordWithBytes(4, { id: '1' }))).toBeNull();

    expect(handle.isPinned('1')).toBe(false);
    expect(handle.pin('1', 'job-1')).toBeNull();
    expect(handle.pin('1', 'job-2')).toBeNull();
    expect(handle.isPinned('1')).toBe(true);

    handle.unpinByJob('job-1');
    expect(handle.isPinned('1')).toBe(true);
    expect(handle.release('1')).toEqual({
      ok: false,
      error:
        'Media id 1 is pinned by job(s) job-2; wait for them to settle or cancel them with taskqueue_remove first.',
    });

    handle.unpinByJob('job-2');
    expect(handle.isPinned('1')).toBe(false);
    expect(handle.release('1')).toEqual({ ok: true });
    expect(handle.map.size).toBe(0);
  });

  it('reports an error when pinning a missing id', (): void => {
    const store = new AgentMediaStore(makeConfig());
    const handle = store.getChannelHandle('channel-1');

    expect(handle.pin('missing', 'job-1')).toBe(
      'Media id missing is not held in memory (see media_list).'
    );
    expect(handle.isPinned('missing')).toBe(false);
  });

  it('lists all pinning jobs in the release refusal and rejects missing ids', (): void => {
    const store = new AgentMediaStore(makeConfig());
    const handle = store.getChannelHandle('channel-1');
    expect(handle.register(recordWithBytes(4, { id: '1' }))).toBeNull();
    expect(handle.register(recordWithBytes(4, { id: '2' }))).toBeNull();

    expect(handle.release('missing')).toEqual({
      ok: false,
      error: 'Media id missing is not held in memory (see media_list).',
    });

    expect(handle.pin('1', 'job-a')).toBeNull();
    expect(handle.pin('1', 'job-b')).toBeNull();
    expect(handle.release('1')).toEqual({
      ok: false,
      error:
        'Media id 1 is pinned by job(s) job-a, job-b; ' +
        'wait for them to settle or cancel them with taskqueue_remove first.',
    });
    expect(handle.release('2')).toEqual({ ok: true });
    expect(Array.from(handle.map.keys())).toEqual(['1']);
  });

  it('tracks pins per channel independently', (): void => {
    const store = new AgentMediaStore(makeConfig());
    const handleA = store.getChannelHandle('channel-a');
    const handleB = store.getChannelHandle('channel-b');
    expect(handleA.register(recordWithBytes(4, { id: '1' }))).toBeNull();
    expect(handleB.register(recordWithBytes(4, { id: '1' }))).toBeNull();

    expect(handleA.pin('1', 'job-1')).toBeNull();
    expect(handleA.isPinned('1')).toBe(true);
    expect(handleB.isPinned('1')).toBe(false);
    expect(handleB.release('1')).toEqual({ ok: true });
    expect(handleA.map.has('1')).toBe(true);
  });

  it('unpinByJob only removes that job from each pin set', (): void => {
    const store = new AgentMediaStore(makeConfig());
    const handle = store.getChannelHandle('channel-1');
    expect(handle.register(recordWithBytes(1, { id: '1' }))).toBeNull();
    expect(handle.register(recordWithBytes(1, { id: '2' }))).toBeNull();
    expect(handle.pin('1', 'job-1')).toBeNull();
    expect(handle.pin('1', 'job-2')).toBeNull();
    expect(handle.pin('2', 'job-2')).toBeNull();

    handle.unpinByJob('job-1');
    expect(handle.isPinned('1')).toBe(true);
    expect(handle.isPinned('2')).toBe(true);

    handle.unpinByJob('job-2');
    expect(handle.isPinned('1')).toBe(false);
    expect(handle.isPinned('2')).toBe(false);

    // Unpinning an unknown job is a no-op.
    handle.unpinByJob('job-unknown');
    expect(handle.isPinned('1')).toBe(false);
  });

  it('releaseAll releases unpinned entries and reports blocked pinned ids', (): void => {
    const store = new AgentMediaStore(makeConfig());
    const handle = store.getChannelHandle('channel-1');
    expect(handle.register(recordWithBytes(3, { id: '1' }))).toBeNull();
    expect(handle.register(recordWithBytes(5, { id: '2' }))).toBeNull();
    expect(handle.register(recordWithBytes(2, { id: '3' }))).toBeNull();
    expect(handle.pin('2', 'job-a')).toBeNull();
    expect(handle.pin('3', 'job-b')).toBeNull();
    expect(handle.pin('3', 'job-c')).toBeNull();

    expect(handle.releaseAll()).toEqual({
      released: 1,
      freed: 3,
      blocked: ['2', '3'],
    });
    expect(Array.from(handle.map.keys())).toEqual(['2', '3']);
    expect(store.totalBytes).toBe(7);

    handle.unpinByJob('job-a');
    expect(handle.releaseAll()).toEqual({
      released: 1,
      freed: 5,
      blocked: ['3'],
    });
    expect(handle.map.has('2')).toBe(false);
    expect(handle.map.has('3')).toBe(true);
    expect(store.totalBytes).toBe(2);
  });
});

describe('AgentMediaStore cleanupNudge and limitsDescription', (): void => {
  it('describes configured limits', (): void => {
    const store = new AgentMediaStore(
      makeConfig({
        agentMediaStoreMaxObjectBytes: 100,
        agentMediaStoreMaxChannelBytes: 1000,
        agentMediaStoreMaxEntriesPerChannel: 10,
      })
    );
    const handle = store.getChannelHandle('channel-1');

    expect(handle.limitsDescription()).toBe(
      'per-object cap 100 bytes, channel cap 1000 bytes, max 10 entries'
    );
  });

  it('reports an empty channel', (): void => {
    const store = new AgentMediaStore(
      makeConfig({
        agentMediaStoreMaxObjectBytes: 100,
        agentMediaStoreMaxChannelBytes: 1000,
        agentMediaStoreMaxEntriesPerChannel: 10,
      })
    );
    const handle = store.getChannelHandle('channel-1');

    expect(handle.cleanupNudge()).toBe(
      'Cleanup check: 0 entries, 0 bytes held in this channel ' +
        '(per-object cap 100 bytes, channel cap 1000 bytes, max 10 entries).'
    );
  });

  it('uses singular entry wording for one record and lists it as oldest, largest, and undelivered', (): void => {
    const store = new AgentMediaStore(
      makeConfig({
        agentMediaStoreMaxObjectBytes: 100,
        agentMediaStoreMaxChannelBytes: 1000,
        agentMediaStoreMaxEntriesPerChannel: 10,
      })
    );
    const handle = store.getChannelHandle('channel-1');
    expect(handle.register(recordWithBytes(4, { id: '1' }))).toBeNull();

    expect(handle.cleanupNudge()).toBe(
      'Cleanup check: 1 entry, 4 bytes held in this channel ' +
        '(per-object cap 100 bytes, channel cap 1000 bytes, max 10 entries). ' +
        'Candidates: #1 (oldest, 4 bytes), #1 (largest, 4 bytes), #1 (undelivered). ' +
        'Release unused entries with media_release.'
    );
  });

  it('identifies distinct oldest, largest, and undelivered candidates', (): void => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const store = new AgentMediaStore(
      makeConfig({
        agentMediaStoreMaxObjectBytes: 100,
        agentMediaStoreMaxChannelBytes: 1000,
        agentMediaStoreMaxEntriesPerChannel: 10,
      })
    );
    const handle = store.getChannelHandle('channel-1');

    expect(
      handle.register(recordWithBytes(2, { id: '1', delivered: true }))
    ).toBeNull();
    jest.setSystemTime(new Date('2026-01-01T00:01:00.000Z'));
    expect(
      handle.register(recordWithBytes(5, { id: '2', delivered: true }))
    ).toBeNull();
    jest.setSystemTime(new Date('2026-01-01T00:02:00.000Z'));
    expect(
      handle.register(recordWithBytes(1, { id: '3', delivered: false }))
    ).toBeNull();

    const nudge = handle.cleanupNudge();

    expect(nudge).toContain(
      'Cleanup check: 3 entries, 8 bytes held in this channel'
    );
    expect(nudge).toContain(
      'Candidates: #1 (oldest, 2 bytes), #2 (largest, 5 bytes), #3 (undelivered).'
    );
    expect(nudge.endsWith('Release unused entries with media_release.')).toBe(
      true
    );
  });

  it('omits the undelivered candidate when every record is delivered', (): void => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const store = new AgentMediaStore(makeConfig());
    const handle = store.getChannelHandle('channel-1');

    expect(
      handle.register(recordWithBytes(2, { id: '1', delivered: true }))
    ).toBeNull();
    jest.setSystemTime(new Date('2026-01-01T00:01:00.000Z'));
    expect(
      handle.register(recordWithBytes(4, { id: '2', delivered: true }))
    ).toBeNull();

    const nudge = handle.cleanupNudge();

    expect(nudge).toContain(
      'Candidates: #1 (oldest, 2 bytes), #2 (largest, 4 bytes).'
    );
    expect(nudge).not.toContain('(undelivered)');
  });
});

describe('AgentMediaStore evictIdle', (): void => {
  it('evicts entries untouched beyond the idle TTL but skips touched and pinned entries', (): void => {
    jest.useFakeTimers();
    const t0 = new Date('2026-01-01T00:00:00.000Z').getTime();
    jest.setSystemTime(t0);
    const store = new AgentMediaStore(
      makeConfig({ agentMediaStoreIdleTtlMinutes: 10 })
    );
    const handle = store.getChannelHandle('channel-1');

    expect(handle.register(recordWithBytes(4, { id: '1' }))).toBeNull();
    expect(handle.register(recordWithBytes(4, { id: '2' }))).toBeNull();
    expect(handle.pin('2', 'job-1')).toBeNull();

    jest.setSystemTime(t0 + 6 * 60_000);
    handle.touch('1');

    // At 11 minutes: id 1 was touched at 6 minutes (within TTL); id 2 is pinned.
    jest.setSystemTime(t0 + 11 * 60_000);
    expect(store.evictIdle()).toBe(0);
    expect(Array.from(handle.map.keys())).toEqual(['1', '2']);

    // At 17 minutes: id 1 was last touched at 6 minutes (cutoff 7 minutes) -> evicted.
    jest.setSystemTime(t0 + 17 * 60_000);
    expect(store.evictIdle()).toBe(1);
    expect(handle.map.has('1')).toBe(false);
    expect(handle.map.has('2')).toBe(true);
    expect(store.totalBytes).toBe(4);
  });

  it('skips idle eviction entirely when TTL is zero', (): void => {
    jest.useFakeTimers();
    const t0 = new Date('2026-01-01T00:00:00.000Z').getTime();
    jest.setSystemTime(t0);
    const store = new AgentMediaStore(
      makeConfig({ agentMediaStoreIdleTtlMinutes: 0 })
    );
    const handle = store.getChannelHandle('channel-1');

    expect(handle.register(recordWithBytes(4, { id: '1' }))).toBeNull();
    jest.setSystemTime(t0 + 1000 * 60_000);

    expect(store.evictIdle()).toBe(0);
    expect(handle.map.has('1')).toBe(true);
  });

  it('evicts across all channels and accepts an explicit now timestamp', (): void => {
    jest.useFakeTimers();
    const t0 = new Date('2026-01-01T00:00:00.000Z').getTime();
    jest.setSystemTime(t0);
    const store = new AgentMediaStore(
      makeConfig({ agentMediaStoreIdleTtlMinutes: 10 })
    );
    const handleA = store.getChannelHandle('channel-a');
    const handleB = store.getChannelHandle('channel-b');

    expect(handleA.register(recordWithBytes(3, { id: '1' }))).toBeNull();
    expect(handleB.register(recordWithBytes(2, { id: '1' }))).toBeNull();

    expect(store.evictIdle(t0 + 11 * 60_000)).toBe(2);
    expect(store.totalBytes).toBe(0);
    expect(handleA.map.size).toBe(0);
    expect(handleB.map.size).toBe(0);
  });

  it('is triggered at register time and frees space for the incoming record', (): void => {
    jest.useFakeTimers();
    const t0 = new Date('2026-01-01T00:00:00.000Z').getTime();
    jest.setSystemTime(t0);
    const store = new AgentMediaStore(
      makeConfig({
        agentMediaStoreIdleTtlMinutes: 10,
        agentMediaStoreMaxChannelBytes: 10,
        agentMediaStoreMaxEntriesPerChannel: 1,
      })
    );
    const handle = store.getChannelHandle('channel-1');

    expect(handle.register(recordWithBytes(6, { id: '1' }))).toBeNull();

    jest.setSystemTime(t0 + 11 * 60_000);
    expect(handle.register(recordWithBytes(6, { id: '2' }))).toBeNull();
    expect(Array.from(handle.map.keys())).toEqual(['2']);
    expect(store.totalBytes).toBe(6);
  });
});

describe('AgentMediaStore evictLruFor', (): void => {
  it('evicts the least-recently-accessed unpinned entries across channels until the needed bytes fit', (): void => {
    jest.useFakeTimers();
    const t0 = new Date('2026-01-01T00:00:00.000Z').getTime();
    jest.setSystemTime(t0);
    const store = new AgentMediaStore(
      makeConfig({
        agentMediaStoreMaxTotalBytes: 10,
        agentMediaStoreMaxChannelBytes: 100,
      })
    );
    const handleA = store.getChannelHandle('channel-a');
    const handleB = store.getChannelHandle('channel-b');

    expect(handleA.register(recordWithBytes(6, { id: '1' }))).toBeNull();
    jest.setSystemTime(t0 + 60_000);
    expect(handleB.register(recordWithBytes(4, { id: '1' }))).toBeNull();
    expect(store.totalBytes).toBe(10);

    store.evictLruFor(5);

    expect(handleA.map.size).toBe(0);
    expect(handleB.map.has('1')).toBe(true);
    expect(store.totalBytes).toBe(4);

    store.evictLruFor(7);

    expect(handleB.map.size).toBe(0);
    expect(store.totalBytes).toBe(0);
  });

  it('does nothing when the needed bytes already fit under the total cap', (): void => {
    const store = new AgentMediaStore(
      makeConfig({ agentMediaStoreMaxTotalBytes: 10 })
    );
    const handle = store.getChannelHandle('channel-1');
    expect(handle.register(recordWithBytes(4, { id: '1' }))).toBeNull();

    store.evictLruFor(6);

    expect(handle.map.has('1')).toBe(true);
    expect(store.totalBytes).toBe(4);
  });

  it('never evicts pinned entries even when nothing else can be freed', (): void => {
    jest.useFakeTimers();
    const t0 = new Date('2026-01-01T00:00:00.000Z').getTime();
    jest.setSystemTime(t0);
    const store = new AgentMediaStore(
      makeConfig({
        agentMediaStoreMaxTotalBytes: 10,
        agentMediaStoreMaxChannelBytes: 100,
      })
    );
    const handleA = store.getChannelHandle('channel-a');
    const handleB = store.getChannelHandle('channel-b');

    expect(handleA.register(recordWithBytes(8, { id: '1' }))).toBeNull();
    expect(handleA.pin('1', 'job-1')).toBeNull();
    jest.setSystemTime(t0 + 60_000);
    expect(handleB.register(recordWithBytes(2, { id: '1' }))).toBeNull();

    store.evictLruFor(5);

    expect(handleA.map.has('1')).toBe(true);
    expect(handleB.map.size).toBe(0);
    expect(store.totalBytes).toBe(8);
  });

  it('uses lastAccessedAt when choosing LRU order', (): void => {
    jest.useFakeTimers();
    const t0 = new Date('2026-01-01T00:00:00.000Z').getTime();
    jest.setSystemTime(t0);
    const store = new AgentMediaStore(
      makeConfig({
        agentMediaStoreMaxTotalBytes: 10,
        agentMediaStoreMaxChannelBytes: 100,
      })
    );
    const handle = store.getChannelHandle('channel-1');

    expect(handle.register(recordWithBytes(5, { id: '1' }))).toBeNull();
    jest.setSystemTime(t0 + 60_000);
    expect(handle.register(recordWithBytes(5, { id: '2' }))).toBeNull();
    jest.setSystemTime(t0 + 120_000);
    // Touch the older id 1 so id 2 becomes the least-recently-accessed entry.
    handle.touch('1');

    store.evictLruFor(5);

    expect(handle.map.has('1')).toBe(true);
    expect(handle.map.has('2')).toBe(false);
    expect(store.totalBytes).toBe(5);
  });
});

describe('AgentMediaStore totalBytes', (): void => {
  it('sums bytes across all channels and reflects removals', (): void => {
    const store = new AgentMediaStore(makeConfig());
    const handleA = store.getChannelHandle('channel-a');
    const handleB = store.getChannelHandle('channel-b');

    expect(store.totalBytes).toBe(0);
    expect(handleA.register(recordWithBytes(3, { id: '1' }))).toBeNull();
    expect(handleB.register(recordWithBytes(7, { id: '1' }))).toBeNull();
    expect(store.totalBytes).toBe(10);

    expect(handleA.release('1')).toEqual({ ok: true });
    expect(store.totalBytes).toBe(7);

    expect(handleB.releaseAll()).toEqual({
      released: 1,
      freed: 7,
      blocked: [],
    });
    expect(store.totalBytes).toBe(0);
  });
});

describe('AgentMediaStore job event inbox', (): void => {
  it('appends events with incrementing ids and ISO timestamps', (): void => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const store = new AgentMediaStore(makeConfig());

    const first = store.appendJobEvent('channel-a', {
      jobId: 'job-1',
      kind: 'image',
      status: 'completed',
      resultStoreIds: ['1'],
    });
    jest.setSystemTime(new Date('2026-01-01T00:01:00.000Z'));
    const second = store.appendJobEvent('channel-b', {
      jobId: 'job-2',
      kind: 'video',
      status: 'failed',
      resultStoreIds: [],
      error: 'boom',
      requester: {
        botId: 'bot-1',
        channelId: 'channel-b',
        userId: 'user-1',
        username: 'tester',
      },
    });

    expect(first).toEqual({
      id: 'event-1',
      jobId: 'job-1',
      kind: 'image',
      status: 'completed',
      resultStoreIds: ['1'],
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(second).toEqual({
      id: 'event-2',
      jobId: 'job-2',
      kind: 'video',
      status: 'failed',
      resultStoreIds: [],
      error: 'boom',
      requester: {
        botId: 'bot-1',
        channelId: 'channel-b',
        userId: 'user-1',
        username: 'tester',
      },
      createdAt: '2026-01-01T00:01:00.000Z',
    });
  });

  it('peeks without draining and returns a defensive copy', (): void => {
    const store = new AgentMediaStore(makeConfig());
    store.appendJobEvent('channel-a', {
      jobId: 'job-1',
      kind: 'image',
      status: 'completed',
      resultStoreIds: ['1'],
    });

    const peeked = store.peekJobEvents('channel-a');
    expect(peeked).toHaveLength(1);
    peeked.push({
      id: 'injected',
      jobId: 'job-x',
      kind: 'image',
      status: 'failed',
      resultStoreIds: [],
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    expect(store.peekJobEvents('channel-a')).toHaveLength(1);
    expect(store.peekJobEvents('channel-a')[0].id).toBe('event-1');
  });

  it('drains events in order and empties the inbox', (): void => {
    const store = new AgentMediaStore(makeConfig());
    store.appendJobEvent('channel-a', {
      jobId: 'job-1',
      kind: 'image',
      status: 'completed',
      resultStoreIds: [],
    });
    store.appendJobEvent('channel-a', {
      jobId: 'job-2',
      kind: 'image',
      status: 'failed',
      resultStoreIds: [],
    });

    const drained = store.drainJobEvents('channel-a');
    expect(drained.map((event) => event.jobId)).toEqual(['job-1', 'job-2']);
    expect(store.peekJobEvents('channel-a')).toEqual([]);
    expect(store.drainJobEvents('channel-a')).toEqual([]);
  });

  it('keeps inboxes separate per channel', (): void => {
    const store = new AgentMediaStore(makeConfig());
    store.appendJobEvent('channel-a', {
      jobId: 'job-a',
      kind: 'image',
      status: 'completed',
      resultStoreIds: [],
    });
    store.appendJobEvent('channel-b', {
      jobId: 'job-b',
      kind: 'image',
      status: 'completed',
      resultStoreIds: [],
    });

    expect(
      store.peekJobEvents('channel-a').map((event) => event.jobId)
    ).toEqual(['job-a']);
    expect(
      store.peekJobEvents('channel-b').map((event) => event.jobId)
    ).toEqual(['job-b']);
    expect(
      store.drainJobEvents('channel-a').map((event) => event.jobId)
    ).toEqual(['job-a']);
    expect(store.peekJobEvents('channel-a')).toEqual([]);
    expect(
      store.peekJobEvents('channel-b').map((event) => event.jobId)
    ).toEqual(['job-b']);
  });

  it('keeps every pending event without an upper bound', (): void => {
    const store = new AgentMediaStore(makeConfig());

    for (let index = 1; index <= 60; index++) {
      store.appendJobEvent('channel-a', {
        jobId: `job-${index}`,
        kind: 'image',
        status: 'completed',
        resultStoreIds: [],
      });
    }

    const pending = store.peekJobEvents('channel-a');
    expect(pending).toHaveLength(60);
    expect(pending[0]?.jobId).toBe('job-1');
    expect(pending[59]?.jobId).toBe('job-60');
    expect(store.drainJobEvents('channel-a')).toHaveLength(60);
  });
});
