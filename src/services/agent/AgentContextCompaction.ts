// Deterministic loop-context compaction (hardening Decision 130): when the
// serialized conversation exceeds bots[].agent.maxContextChars, compact the
// oldest tool_result envelopes to short markers until the context fits.
// System messages and the most recent turns are preserved.

import { LlmRole } from '../clients/llm/enums/LlmRole.js';
import { LlmMessage } from '../clients/llm/models/LlmMessage.js';

export const COMPACTION_MARKER_PREFIX = '[compacted tool result';
const PRESERVE_RECENT_MESSAGES = 4;
const MIN_COMPACTABLE_RESULT_CHARS = 80;

export interface IContextCompactionResult {
  messages: LlmMessage[];
  compactedCount: number;
  savedChars: number;
}

interface ToolResultEnvelope {
  type?: unknown;
  tool?: unknown;
  ok?: unknown;
  result?: unknown;
  [key: string]: unknown;
}

export function estimateContextChars(messages: readonly LlmMessage[]): number {
  try {
    return JSON.stringify(messages).length;
  } catch {
    return messages.reduce((total, message) => total + (message.content?.length ?? 0), 0);
  }
}

function compactToolResultMessage(message: LlmMessage): { message: LlmMessage; savedChars: number } | null {
  if (message.role !== LlmRole.User) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(message.content);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return null;
  }

  const envelope = parsed as ToolResultEnvelope;
  if (envelope.type !== 'tool_result' || typeof envelope.result !== 'string') {
    return null;
  }
  if (envelope.result.length < MIN_COMPACTABLE_RESULT_CHARS
    || envelope.result.startsWith(COMPACTION_MARKER_PREFIX)) {
    return null;
  }

  const originalChars = envelope.result.length;
  const toolName = typeof envelope.tool === 'string' ? envelope.tool : 'unknown';
  const marker = `${COMPACTION_MARKER_PREFIX}: ${originalChars} characters omitted from earlier result for '${toolName}'.]`;
  const compactedEnvelope: ToolResultEnvelope = {
    ...envelope,
    result: marker,
    compacted: true,
    originalResultChars: originalChars
  };
  const content = JSON.stringify(compactedEnvelope);
  const savedChars = message.content.length - content.length;
  if (savedChars <= 0) {
    return null;
  }

  return {
    message: { ...message, content },
    savedChars
  };
}

export function compactLoopContext(messages: readonly LlmMessage[], maxChars: number): IContextCompactionResult {
  if (maxChars <= 0 || estimateContextChars(messages) <= maxChars) {
    return { messages: [...messages], compactedCount: 0, savedChars: 0 };
  }

  const compacted = [...messages];
  const preserveFrom = Math.max(1, compacted.length - PRESERVE_RECENT_MESSAGES);
  let compactedCount = 0;
  let savedChars = 0;

  for (let index = 1; index < preserveFrom && estimateContextChars(compacted) > maxChars; index++) {
    const candidate = compactToolResultMessage(compacted[index]);
    if (candidate === null) {
      continue;
    }
    compacted[index] = candidate.message;
    compactedCount++;
    savedChars += candidate.savedChars;
  }

  return { messages: compacted, compactedCount, savedChars };
}
