import { afterEach, describe, expect, it, jest } from '@jest/globals';

import { IMediaRecord, IToolContext } from './IAgentTool.js';
import { TimeNowTool } from './TimeTools.js';

function makeContext(): IToolContext {
  return {
    services: null as never,
    channelId: 'channel-1',
    guildId: null,
    userId: 'user-1',
    username: 'tester',
    originMessageId: null,
    mediaRegistry: new Map<string, IMediaRecord>(),
    scratchpad: new Map(),
    comfyUiJobs: [],
  };
}

describe('TimeNowTool', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('reports UTC, epoch, and the default timezone', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-19T15:04:05.678Z'));

    const result = await new TimeNowTool().execute({}, makeContext());
    expect(result.ok).toBe(true);
    expect(result.content).toContain('UTC: 2026-12-19T15:04:05.678Z');
    expect(result.content).toContain('UTC: 2026-12-19 15:04:05 (Saturday)');
    expect(result.content).toContain(
      'Unix epoch: 1797692645 seconds (1797692645678 ms)'
    );
  });

  it('formats the wall clock in a requested IANA timezone', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-19T15:04:05.000Z'));

    const result = await new TimeNowTool().execute(
      { timezone: 'America/New_York' },
      makeContext()
    );
    expect(result.ok).toBe(true);
    expect(result.content).toContain(
      'America/New_York: 2026-12-19 10:04:05 (Saturday)'
    );
  });

  it('rejects unknown timezones with a hint', async () => {
    const result = await new TimeNowTool().execute(
      { timezone: 'Mars/Olympus' },
      makeContext()
    );
    expect(result.ok).toBe(false);
    expect(result.content).toContain("Unknown timezone 'Mars/Olympus'");
    expect(result.content).toContain('IANA');
  });
});
