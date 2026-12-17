// The agent's final-answer transport (issue #47): the same chat-mode output
// filters (DiscordMessageSplitFilter, DiscordCodeBlockSplitFilter) that chat
// replies use give the final answer its formatting and Discord-legal
// chunking. Chunk layout is the formatter's authority: the text is split
// fence-aware at Discord's 2000-character content limit, with mid-fence cuts
// repaired by the code-block filter (re-open with language tag / close).
//
// (Decision 67's model-proposed `<!-- musebot:turn-break -->` break markers
// were removed: they were never enforceable on streamed finals, they leaked
// verbatim into streamed replies, and the `---` alternate stripped
// legitimate horizontal rules.)

import { DiscordCodeBlockSplitFilter } from '../clients/chat/discord/filters/DiscordCodeBlockSplitFilter.js';
import { DiscordMessageSplitFilter } from '../clients/chat/discord/filters/DiscordMessageSplitFilter.js';
import { IChatMessage } from '../clients/chat/IChatMessage.js';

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

export async function breakIntoFinalReplies(text: string): Promise<string[]> {
  const trimmed = text.trim();

  if (trimmed.length === 0) {
    return [];
  }

  return await applyChatFilters(trimmed);
}
