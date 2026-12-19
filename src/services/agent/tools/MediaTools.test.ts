// Tests for the media registry toolset (media_list / media_describe /
// media_release) and the shared registration budget guard.

import { describe, expect, it } from '@jest/globals';

import { tryRegisterMedia } from './IAgentTool.js';
import { IMediaRecord, IToolContext } from './IAgentTool.js';
import { MediaDescribeTool, MediaListTool, MediaReleaseTool } from './MediaTools.js';

const MAX_MEDIA_TOTAL_BYTES = 96 * 1024 * 1024;

function makeContext(registry: Map<string, IMediaRecord> = new Map<string, IMediaRecord>()): IToolContext {
  return {
    services: null as never,
    channelId: 'channel-1',
    guildId: null,
    userId: 'user-1',
    username: 'tester',
    originMessageId: null,
    mediaRegistry: registry,
    scratchpad: new Map(),
    comfyUiJobs: []
  };
}

function makeRecord(id: string, bytes: number): IMediaRecord {
  return {
    id,
    filename: `${id}.bin`,
    contentType: 'application/octet-stream',
    bytes: Buffer.alloc(bytes),
    sourceTool: 'test',
    sourceDetail: {}
  };
}

describe('media registry tools', () => {
  it('keeps delivered and requestedBy on the registered record', () => {
    const context = makeContext();
    const record = { id: 'r-9', filename: 'a.png', contentType: 'image/png', bytes: Buffer.from('x'), sourceTool: 'comfyui_execute_workflow', sourceDetail: {}, delivered: null, requestedBy: { userId: 'user-1', username: 'tester' } };
    expect(tryRegisterMedia(context, record)).toBeNull();
    expect(context.mediaRegistry.get('r-9')?.delivered).toBeNull();
    expect(context.mediaRegistry.get('r-9')?.requestedBy).toEqual({ userId: 'user-1', username: 'tester' });
    record.delivered = true;
    expect(context.mediaRegistry.get('r-9')?.delivered).toBe(true);
  });

  it('media_list reports held records, descriptions, and the budget', async () => {
    const registry = new Map<string, IMediaRecord>();
    registry.set('a-1', { ...makeRecord('a-1', 10), description: 'A test image.' });
    registry.set('a-2', makeRecord('a-2', 20));

    const result = await new MediaListTool().execute({}, makeContext(registry));
    expect(result.ok).toBe(true);
    expect(result.content).toContain('a-1: a-1.bin (application/octet-stream, 10 bytes)');
    expect(result.content).toContain('description: A test image.');
    expect(result.content).toContain('description: (none)');
    expect(result.content).toContain('total: 2 record(s), 30 bytes');
    expect(result.content).toContain(`session budget ${MAX_MEDIA_TOTAL_BYTES}`);
  });

  it('media_list is empty-tolerant', async () => {
    const result = await new MediaListTool().execute({}, makeContext());
    expect(result.ok).toBe(true);
    expect(result.content).toBe('No media is currently held in memory.');
  });

  it('media_describe updates filename and description', async () => {
    const registry = new Map<string, IMediaRecord>();
    registry.set('a-1', makeRecord('a-1', 10));

    const update = await new MediaDescribeTool()
      .execute({ id: 'a-1', name: 'cat.png', description: 'A picture of a cat.' }, makeContext(registry));
    expect(update.ok).toBe(true);

    const record = registry.get('a-1');
    expect(record?.filename).toBe('cat.png');
    expect(record?.description).toBe('A picture of a cat.');
  });

  it('media_describe rejects unknown ids and empty updates', async () => {
    const context = makeContext();

    const missing = await new MediaDescribeTool().execute({ id: 'nope', description: 'x' }, context);
    expect(missing.ok).toBe(false);

    const empty = await new MediaDescribeTool().execute({ id: 'a-1' }, context);
    expect(empty.ok).toBe(false);
  });

  it('media_release drops specific ids and reports the missing ones', async () => {
    const registry = new Map<string, IMediaRecord>();
    registry.set('a-1', makeRecord('a-1', 10));
    registry.set('a-2', makeRecord('a-2', 20));

    const result = await new MediaReleaseTool().execute({ ids: 'a-1, gone' }, makeContext(registry));
    expect(result.ok).toBe(true);
    expect(result.content).toContain('Released 1 media record(s); 10 bytes freed.');
    expect(result.content).toContain('Not held in memory: gone.');
    expect(registry.has('a-2')).toBe(true);
  });

  it('media_release "all" clears the registry', async () => {
    const registry = new Map<string, IMediaRecord>();
    registry.set('a-1', makeRecord('a-1', 10));
    registry.set('a-2', makeRecord('a-2', 20));

    const result = await new MediaReleaseTool().execute({ ids: 'all' }, makeContext(registry));
    expect(result.ok).toBe(true);
    expect(result.content).toContain('Released 2 media record(s); 30 bytes freed.');
    expect(registry.size).toBe(0);
  });
});

describe('tryRegisterMedia budget guard', () => {
  it('registers under the budget and rejects over it', () => {
    const registry = new Map<string, IMediaRecord>();
    const context = makeContext(registry);

    expect(tryRegisterMedia(context, makeRecord('r-1', 10), 100)).toBeNull();
    expect(registry.has('r-1')).toBe(true);

    const reject = tryRegisterMedia(context, makeRecord('r-2', 91), 100);
    expect(reject).toContain('total budget');
    expect(reject).toContain('media_release');
    expect(registry.has('r-2')).toBe(false);
  });
});
