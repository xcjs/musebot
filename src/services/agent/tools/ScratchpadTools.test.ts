import { describe, expect, it } from '@jest/globals';

import { IMediaRecord, IToolContext } from './IAgentTool.js';
import {
  MAX_SCRATCHPAD_TOTAL_CHARS,
  MAX_SCRATCHPAD_VALUE_CHARS,
  ScratchpadClearTool,
  ScratchpadReadTool,
  ScratchpadWriteTool,
} from './ScratchpadTools.js';

function makeContext(
  scratchpad: Map<string, string> = new Map<string, string>()
): IToolContext {
  return {
    services: null as never,
    channelId: 'channel-1',
    guildId: null,
    userId: 'user-1',
    username: 'tester',
    originMessageId: null,
    mediaRegistry: new Map<string, IMediaRecord>(),
    scratchpad,
    comfyUiJobs: [],
  };
}

describe('scratchpad tools', () => {
  it('writes, reads, overwrites, and lists notes', async () => {
    const context = makeContext();
    const write = new ScratchpadWriteTool();
    const read = new ScratchpadReadTool();

    const writePlan = await write.execute(
      { key: 'plan', value: 'step one' },
      context
    );
    expect(writePlan.content).toContain(
      "Wrote scratchpad note 'plan' (8 chars)."
    );
    expect(writePlan.content).toContain(
      'Cleanup check: 1/20 notes, 8/8192 chars.'
    );
    expect(
      (await write.execute({ key: 'result-1', value: '42' }, context)).ok
    ).toBe(true);

    expect((await read.execute({ key: 'plan' }, context)).content).toBe(
      'step one'
    );
    const list = await read.execute({}, context);
    expect(list.content).toContain('plan: step one\nresult-1: 42');
    expect(list.content).toContain('Cleanup check: 2/20 notes, 10/8192 chars.');

    await write.execute({ key: 'plan', value: 'step two' }, context);
    expect((await read.execute({ key: 'plan' }, context)).content).toBe(
      'step two'
    );
  });

  it('reports an empty scratchpad and missing keys', async () => {
    const context = makeContext();
    expect((await new ScratchpadReadTool().execute({}, context)).content).toBe(
      'The scratchpad is empty.'
    );
    expect(
      (await new ScratchpadReadTool().execute({ key: 'nope' }, context)).ok
    ).toBe(false);
    expect(
      (await new ScratchpadClearTool().execute({ key: 'nope' }, context)).ok
    ).toBe(false);
  });

  it('clears one note or the whole pad', async () => {
    const context = makeContext();
    const write = new ScratchpadWriteTool();
    const clear = new ScratchpadClearTool();

    await write.execute({ key: 'a', value: '1' }, context);
    await write.execute({ key: 'b', value: '2' }, context);

    expect((await clear.execute({ key: 'a' }, context)).content).toBe(
      "Cleared scratchpad note 'a'."
    );
    expect(Array.from(context.scratchpad.keys())).toEqual(['b']);
    expect((await clear.execute({}, context)).content).toBe(
      'Cleared scratchpad (1 note(s)).'
    );
    expect(context.scratchpad.size).toBe(0);
  });

  it('validates keys, values, entry count, and total size', async () => {
    const context = makeContext();
    const write = new ScratchpadWriteTool();

    expect(
      (await write.execute({ key: 'bad key!', value: 'x' }, context)).ok
    ).toBe(false);
    expect((await write.execute({ key: 'ok', value: '' }, context)).ok).toBe(
      false
    );
    expect(
      (
        await write.execute(
          { key: 'ok', value: 'x'.repeat(MAX_SCRATCHPAD_VALUE_CHARS + 1) },
          context
        )
      ).ok
    ).toBe(false);
    const maxContext = makeContext();
    expect(
      (
        await write.execute(
          { key: 'ok', value: 'x'.repeat(MAX_SCRATCHPAD_VALUE_CHARS) },
          maxContext
        )
      ).ok
    ).toBe(true);
    expect(maxContext.scratchpad.get('ok')?.length).toBe(4096);

    for (let index = 0; index < 20; index++) {
      expect(
        (await write.execute({ key: `k${index}`, value: 'v' }, context)).ok
      ).toBe(true);
    }
    expect(
      (await write.execute({ key: 'k20', value: 'v' }, context)).content
    ).toContain('already holds 20 notes');
    expect(
      (await write.execute({ key: 'k0', value: 'replacement' }, context)).ok
    ).toBe(true);

    const bigContext = makeContext(
      new Map([
        ['big', 'x'.repeat(MAX_SCRATCHPAD_VALUE_CHARS)],
        ['big2', 'y'.repeat(MAX_SCRATCHPAD_VALUE_CHARS)],
      ])
    );
    const tooBig = await write.execute(
      { key: 'extra', value: 'z' },
      bigContext
    );
    expect(tooBig.ok).toBe(false);
    expect(tooBig.content).toContain(String(MAX_SCRATCHPAD_TOTAL_CHARS));
  });
});
