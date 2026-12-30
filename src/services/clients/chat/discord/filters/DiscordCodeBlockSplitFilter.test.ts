import { describe, expect, it } from '@jest/globals';

import { IChatMessage } from '../../IChatMessage.js';
import { DiscordCodeBlockSplitFilter } from './DiscordCodeBlockSplitFilter.js';

describe('DiscordCodeBlockSplitFilter', (): void => {
  it('keeps reopened code-block continuations within the Discord message length limit', async (): Promise<void> => {
    // A code block straddling a split boundary: the continuation chunk is
    // long enough that prepending the reopened fence pushes it past
    // DiscordConstants.ContentMaxLength (1997 + 14 = 2011 chars).
    const filter = new DiscordCodeBlockSplitFilter();
    const messages: IChatMessage[] = [
      { content: '```typescript\n' + 'x'.repeat(1990), attachments: [] },
      { content: 'y'.repeat(1997), attachments: [] },
    ];

    const result = await filter.process(messages);

    for (const message of result) {
      expect(message.content.length).toBeLessThanOrEqual(2000);
    }
  });

  it('falls back to a bare fence when a split lands mid language tag', async (): Promise<void> => {
    // A fence line longer than the entire message limit is split mid 'tag';
    // the captured language tag alone is longer than any possible content
    // budget. The reopened block must degrade to a bare fence instead of
    // driving the trimmer into a non-positive-length loop.
    const filter = new DiscordCodeBlockSplitFilter();
    const messages: IChatMessage[] = [
      { content: '```' + 'y'.repeat(2000), attachments: [] },
      { content: 'body', attachments: [] },
    ];

    const result = await filter.process(messages);

    expect(result[1].content).toBe('```\nbody');
  });

  it('still trims continuations at the exact reachable prefix boundary', async (): Promise<void> => {
    // The largest language tag the previous chunk can leave behind makes the
    // reopened fence prefix occupy all but two characters of the limit; the
    // body trim must then stop exactly at those two characters.
    const filter = new DiscordCodeBlockSplitFilter();
    const messages: IChatMessage[] = [
      { content: '```' + 'y'.repeat(1993) + 'z', attachments: [] },
      { content: 'body', attachments: [] },
    ];

    const result = await filter.process(messages);

    expect(result[1].content.length).toBe(2000);
    expect(result[1].content.startsWith('```' + 'y')).toBe(true);
    expect(result[0].content.length).toBeLessThanOrEqual(2000);
  });

  it('budgets the newline separator when closing an open block', async (): Promise<void> => {
    // A chunk ending inside a code block used to pass the length check
    // (content + 3 <= 2000) and then append '\n' + '```', producing a
    // 2001-char message that Discord rejects with 50035 for inputs of
    // 1997-2000 characters. The close must budget the newline separator
    // and trim through splitText when the budget is already full.
    const filter = new DiscordCodeBlockSplitFilter();
    const messages: IChatMessage[] = [
      {
        content: '```yaml\n' + ('c'.repeat(15) + '\n').repeat(125),
        attachments: [],
      },
      { content: 'body', attachments: [] },
    ];

    const result = await filter.process(messages);

    expect(result[0].content.length).toBeLessThanOrEqual(2000);
    expect(result[0].content.endsWith('```')).toBe(true);
  });
});
