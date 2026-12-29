import { LlmRole } from '../clients/llm/enums/LlmRole.js';
import { LlmMessage } from '../clients/llm/models/LlmMessage.js';

// Deterministic context compaction (Decisions 130, 132): when the serialized
// conversation exceeds bots[].agent.maxContextChars, replace the oldest large
// non-system envelopes (tool results first) with explicit compaction markers
// until the context fits. The system prompt and the latest turns are preserved;
// no extra model call is made.
export const COMPACTION_MARKER_PREFIX = '[compacted tool result';
export const COMPACTED_MESSAGE_PREFIX = '[compacted message';
export const PRESERVE_RECENT_MESSAGES = 4;
export const MIN_COMPACTABLE_RESULT_CHARS = 80;
export const MIN_COMPACTABLE_CONTENT_CHARS = 200;
export const MAX_ENVELOPE_CHARS = 20000;

export interface IContextCompactionResult {
  messages: LlmMessage[];
  compactedCount: number;
  savedChars: number;
}

export function estimateContextChars(messages: readonly LlmMessage[]): number {
  try {
    return JSON.stringify(messages).length;
  } catch {
    return messages.reduce(
      (total, message) => total + message.content.length,
      0
    );
  }
}

// Approximate token budget (roughly four characters per token), used for
// observability and token-oriented checks alongside the char budget.
export function estimateContextTokens(messages: readonly LlmMessage[]): number {
  return Math.ceil(estimateContextChars(messages) / 4);
}

function compactToolResultMessage(message: LlmMessage): {
  compacted: boolean;
  savedChars: number;
} {
  if (message.role !== LlmRole.User) {
    return { compacted: false, savedChars: 0 };
  }
  let parsed: Record<string, unknown>;
  try {
    const value = JSON.parse(message.content) as unknown;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return { compacted: false, savedChars: 0 };
    }
    parsed = value as Record<string, unknown>;
  } catch {
    return { compacted: false, savedChars: 0 };
  }

  if (
    parsed['type'] !== 'tool_result' ||
    typeof parsed['result'] !== 'string'
  ) {
    return { compacted: false, savedChars: 0 };
  }
  const result = parsed['result'];
  if (
    result.length < MIN_COMPACTABLE_RESULT_CHARS ||
    result.startsWith(COMPACTION_MARKER_PREFIX)
  ) {
    return { compacted: false, savedChars: 0 };
  }

  const toolName =
    typeof parsed['tool'] === 'string' ? parsed['tool'] : 'unknown';
  const originalChars = result.length;
  const marker = `${COMPACTION_MARKER_PREFIX}: ${originalChars} characters omitted from earlier result for '${toolName}'.]`;
  const next = {
    ...parsed,
    result: marker,
    compacted: true,
    originalResultChars: originalChars,
  };
  const nextContent = JSON.stringify(next);
  const savedChars = message.content.length - nextContent.length;
  if (savedChars <= 0) {
    return { compacted: false, savedChars: 0 };
  }
  message.content = nextContent;
  return { compacted: true, savedChars };
}

function compactOtherMessage(message: LlmMessage): {
  compacted: boolean;
  savedChars: number;
} {
  if (message.role === LlmRole.System) {
    return { compacted: false, savedChars: 0 };
  }
  if (
    message.content.length < MIN_COMPACTABLE_CONTENT_CHARS ||
    message.content.startsWith(COMPACTED_MESSAGE_PREFIX)
  ) {
    return { compacted: false, savedChars: 0 };
  }

  let label = 'message';
  try {
    const parsed = JSON.parse(message.content) as unknown;
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed)
    ) {
      const type = (parsed as Record<string, unknown>)['type'];
      if (typeof type === 'string' && type.length > 0) {
        label = type;
      }
    }
  } catch {
    label = message.role;
  }

  const originalChars = message.content.length;
  const marker = `${COMPACTED_MESSAGE_PREFIX}: ${originalChars} characters omitted from earlier ${label}.]`;
  const savedChars = originalChars - marker.length;
  if (savedChars <= 0) {
    return { compacted: false, savedChars: 0 };
  }
  message.content = marker;
  return { compacted: true, savedChars };
}

function compactEnvelopeCap(message: LlmMessage): {
  compacted: boolean;
  savedChars: number;
} {
  if (
    message.role === LlmRole.System ||
    message.content.length <= MAX_ENVELOPE_CHARS
  ) {
    return { compacted: false, savedChars: 0 };
  }
  const originalChars = message.content.length;
  message.content = `${message.content.slice(0, MAX_ENVELOPE_CHARS)}\n[truncated ${originalChars - MAX_ENVELOPE_CHARS} characters from a large ${message.role} message.]`;
  return {
    compacted: true,
    savedChars: originalChars - message.content.length,
  };
}

export function compactLoopContext(
  messages: readonly LlmMessage[],
  maxChars: number
): IContextCompactionResult {
  if (maxChars <= 0 || estimateContextChars(messages) <= maxChars) {
    return { messages: messages.slice(), compactedCount: 0, savedChars: 0 };
  }

  const compacted = messages.map((message) => ({ ...message }));
  let compactedCount = 0;
  let savedChars = 0;

  const preserveFrom = Math.max(1, compacted.length - PRESERVE_RECENT_MESSAGES);

  const tryCompactAt = (index: number): boolean => {
    const message = compacted[index];
    if (message === undefined || message.role === LlmRole.System) {
      return false;
    }
    let change = compactToolResultMessage(message);
    if (!change.compacted) {
      change = compactOtherMessage(message);
    }
    if (!change.compacted) {
      return false;
    }
    compactedCount++;
    savedChars += change.savedChars;
    return true;
  };

  while (estimateContextChars(compacted) > maxChars) {
    let changed = false;
    for (let index = 1; index < preserveFrom; index++) {
      if (tryCompactAt(index)) {
        changed = true;
        break;
      }
    }
    if (!changed) {
      break;
    }
  }

  if (estimateContextChars(compacted) > maxChars) {
    for (let index = 0; index < compacted.length; index++) {
      const message = compacted[index];
      if (message === undefined) {
        continue;
      }
      const change = compactEnvelopeCap(message);
      if (change.compacted) {
        compactedCount++;
        savedChars += change.savedChars;
      }
    }
  }

  return { messages: compacted, compactedCount, savedChars };
}
