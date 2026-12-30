// Pins the chat_reply chunk budget math: a chunk cut mid-fence grows by one
// newline separator plus the closing fence, so the budget (limit minus that
// growth) must let the repaired chunk land at exactly Discord's limit —
// clamping would strip the fence repair the budget exists to protect.
import { describe, expect, it } from '@jest/globals';

import { DiscordConstants } from '../clients/chat/discord/enums/DiscordConstants.js';
import { CODE_FENCE } from '../clients/chat/discord/filters/DiscordCodeBlockSplitFilter.js';
import { breakIntoChatReplyChunks } from './AgentReplyFormatting.js';

describe('breakIntoChatReplyChunks', () => {
  it('lets a fence-repaired chunk reach exactly the content limit', async (): Promise<void> => {
    // No spaces or newlines except the trailing fence: the first split window
    // hard-cuts mid-block, forcing the worst-case fence repair.
    const chunks = await breakIntoChatReplyChunks(
      `\`\`\`js${'x'.repeat(2500)}\n\`\`\``
    );

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(
        DiscordConstants.ContentMaxLength
      );
    }
    // Exactly-at-limit proves the budget is break-even, not over-conservative.
    expect(chunks[0]?.length).toBe(DiscordConstants.ContentMaxLength);
    expect(chunks[0]?.endsWith(CODE_FENCE)).toBe(true);
  });
});
