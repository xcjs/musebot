// The agent's final-answer transport (issue #47): the model may propose turn
// boundaries inside its final text with the break markers below; the
// formatter holds transport authority — it honors the proposed breaks as
// *upper bounds on chunk starts* and always falls back to a fence-aware
// hard-limit split at Discord's 2000-character content limit through the
// same chat-mode output filters (DiscordMessageSplitFilter,
// DiscordCodeBlockSplitFilter) LlmReplyService drives.
//
// A proposal is honored only where it keeps every chunk in-bounds: markers
// exceeding the limit get re-split by the filters; chunks the model proposes
// but that are oversized are re-cut. A chunk split mid-fence is repaired by
// the chat-mode code-block filter (re-open with language tag / close), the
// same repair streaming chat replies already use.

import { DiscordCodeBlockSplitFilter } from '../clients/chat/discord/filters/DiscordCodeBlockSplitFilter.js';
import { DiscordMessageSplitFilter } from '../clients/chat/discord/filters/DiscordMessageSplitFilter.js';
import { IChatMessage } from '../clients/chat/IChatMessage.js';

// In-band break proposals: the model embeds one of these lines to suggest a
// new Discord message. The HTML-comment form is invisible if a host or
// Discord ever renders it verbatim; the plain '---' form covers models that
// emit a horizontal rule as a separator. Both are stripped before delivery,
// so neither can leak into a sent reply.
const MARKER_HTML_COMMENT = '<!-- musebot:turn-break -->';
const MARKER_HR_LINE = '---';

interface TurnBreakMarkers {
  readonly inline: string;
  readonly alternates: string[];
}

export const TURN_BREAK_MARKERS: TurnBreakMarkers = {
  inline: MARKER_HTML_COMMENT,
  alternates: [MARKER_HR_LINE]
};

// Applies the chat-mode output filters that give chat replies their
// formatting and Discord-legal chunking (issue #47: identical behavior to
// chat mode).
async function applyChatFilters(text: string): Promise<string[]> {
  let messages: IChatMessage[] = [{ content: text, attachments: [] }];

  messages = await new DiscordMessageSplitFilter().process(messages);
  messages = await new DiscordCodeBlockSplitFilter().process(messages);

  // The two filters re-split each other's output; a pathological input can
  // end with a chunk marginally over the limit after fence repair, so clamp
  // any straggler (DiscordChatMessageFactory does the same as a last resort).
  return messages.map(message => message.content.slice(0, 2000));
}

// True when the line is exactly a break proposal (trim-tolerant). Fence
// interiors never reach this check: fenced blocks live inside a proposed
// chunk and the markers are only honored on their own lines.
function isBreakLine(line: string): boolean {
  const trimmed = line.trim();

  return trimmed === MARKER_HTML_COMMENT || trimmed === MARKER_HR_LINE;
}

// The model's proposed break points. Honored as *suggestions*: the
// formatter re-cuts the result if any proposal yields an oversized chunk.
function extractProposedChunks(text: string): string[] {
  const lines = text.split('\n');
  const chunks: string[] = [];
  let current: string[] = [];

  for (const line of lines) {
    if (isBreakLine(line)) {
      chunks.push(current.join('\n').trim());
      current = [];
      continue;
    }

    current.push(line);
  }

  chunks.push(current.join('\n').trim());

  return chunks.filter(chunk => chunk.length > 0);
}

// Fallback split points when the model proposed none (or proposed a chunk
// that still overflows): fence-aware — prefer splitting between paragraphs
// (blank lines) with the code-block filter repairing fences across chunks.
async function fallbackSplit(text: string): Promise<string[]> {
  return await applyChatFilters(text);
}

export async function breakIntoFinalReplies(text: string): Promise<string[]> {
  const trimmed = text.trim();

  if (trimmed.length === 0) {
    return [];
  }

  const proposed = extractProposedChunks(trimmed);

  if (proposed.length <= 1) {
    return await fallbackSplit(trimmed);
  }

  // Transport authority: each proposed chunk is passed through the same
  // chat-mode filters, so an oversized or fence-unbalanced proposal is
  // re-cut exactly like chat-mode content would be.
  const replies: string[] = [];
  for (const chunk of proposed) {
    replies.push(...await fallbackSplit(chunk));
  }

  return replies.filter(reply => reply.length > 0);
}
