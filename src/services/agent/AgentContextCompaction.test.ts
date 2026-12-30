import { describe, expect, it } from '@jest/globals';

import { LlmRole } from '../clients/llm/enums/LlmRole.js';
import { LlmMessage } from '../clients/llm/models/LlmMessage.js';
import {
  COMPACTION_MARKER_PREFIX,
  compactLoopContext,
  estimateContextChars,
  estimateContextTokens,
} from './AgentContextCompaction.js';

function toolResult(tool: string, result: string): LlmMessage {
  return {
    role: LlmRole.Tool,
    toolCallId: 'call_0',
    content: JSON.stringify({ tool, ok: true, result }),
  };
}

describe('AgentContextCompaction', () => {
  it('leaves contexts under budget unchanged', (): void => {
    const messages: LlmMessage[] = [
      { role: LlmRole.System, content: 'system' },
      toolResult('web_fetch', 'short'),
    ];

    const result = compactLoopContext(messages, 10_000);

    expect(result.compactedCount).toBe(0);
    expect(result.messages).toEqual(messages);
    expect(estimateContextChars(result.messages)).toBeGreaterThan(0);
  });

  it('compacts the oldest tool results while preserving system and the latest messages', (): void => {
    const messages: LlmMessage[] = [
      { role: LlmRole.System, content: 'system prompt' },
      toolResult('web_fetch', 'a'.repeat(500)),
      toolResult('web_crawl', 'b'.repeat(500)),
      { role: LlmRole.Assistant, content: 'earlier assistant turn' },
      { role: LlmRole.User, content: 'earlier user turn' },
      { role: LlmRole.Assistant, content: 'latest assistant turn' },
      { role: LlmRole.User, content: 'latest user turn' },
    ];

    const originalEstimate = estimateContextChars(messages);
    const result = compactLoopContext(messages, 300);

    expect(result.compactedCount).toBeGreaterThan(0);
    expect(result.savedChars).toBeGreaterThan(0);
    expect(result.messages[0]).toEqual({
      role: LlmRole.System,
      content: 'system prompt',
    });
    expect(result.messages.at(-1)).toEqual({
      role: LlmRole.User,
      content: 'latest user turn',
    });
    const compacted = JSON.parse(result.messages[1]?.content ?? '{}') as {
      result: string;
      compacted: boolean;
      originalResultChars: number;
    };
    expect(compacted.compacted).toBe(true);
    expect(compacted.originalResultChars).toBe(500);
    expect(compacted.result.startsWith(COMPACTION_MARKER_PREFIX)).toBe(true);
    expect(estimateContextChars(result.messages)).toBeLessThan(
      originalEstimate
    );
  });

  it('compacts large non-tool envelopes and reports a token estimate', (): void => {
    const messages: LlmMessage[] = [
      { role: LlmRole.System, content: 'system' },
      {
        role: LlmRole.User,
        content: JSON.stringify({
          type: 'user_message',
          from: 'tester',
          text: 'u'.repeat(1000),
        }),
      },
      {
        role: LlmRole.User,
        content: JSON.stringify({
          type: 'recent_channel',
          messages: [{ text: 'r'.repeat(1000) }],
        }),
      },
      { role: LlmRole.Assistant, content: 'latest assistant' },
      { role: LlmRole.User, content: 'latest user 1' },
      { role: LlmRole.Assistant, content: 'latest assistant 2' },
      { role: LlmRole.User, content: 'latest user 2' },
    ];

    const originalChars = estimateContextChars(messages);
    const result = compactLoopContext(messages, 300);

    expect(result.compactedCount).toBeGreaterThan(0);
    expect(result.messages[1]?.content).toContain('[compacted message');
    expect(result.messages[2]?.content).toContain('[compacted message');
    expect(estimateContextChars(result.messages)).toBeLessThan(originalChars);
    expect(estimateContextTokens(result.messages)).toBe(
      Math.ceil(estimateContextChars(result.messages) / 4)
    );
  });

  it('disables compaction when maxChars is zero', (): void => {
    const messages: LlmMessage[] = [
      { role: LlmRole.System, content: 'system' },
      toolResult('web_fetch', 'x'.repeat(1000)),
    ];

    const result = compactLoopContext(messages, 0);

    expect(result.compactedCount).toBe(0);
    expect(result.messages).toEqual(messages);
  });
});
