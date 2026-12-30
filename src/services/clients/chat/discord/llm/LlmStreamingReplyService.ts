import { IBotServiceContainer } from '../../../../IBotServiceContainer.js';
import { ILogger } from '../../../../ILogger.js';
import { IChatMessage } from '../../IChatMessage.js';
import { IChatMessageFactory } from '../../IChatMessageFactory.js';
import { IOutputChatMessageFilter } from '../../IOutputChatMessageFilter.js';
import { DiscordConstants } from '../enums/DiscordConstants.js';
import { DiscordMessageSplitFilter } from '../filters/DiscordMessageSplitFilter.js';
import { IReplyTarget } from './DiscordChatMessageFactory.js';

export class LlmStreamingReplyService {
  readonly #services: IBotServiceContainer;
  readonly #logger: ILogger;
  readonly #filters: IOutputChatMessageFilter[];
  readonly #factory: IChatMessageFactory<IReplyTarget>;
  readonly #splitFilter = new DiscordMessageSplitFilter();

  #replies: IReplyTarget[] = [];
  #accumulatedContent = '';

  constructor(services: IBotServiceContainer) {
    this.#services = services;
    this.#logger = services.getLogger('LlmStreamingReplyService');
    this.#filters = services.getChatMessageFilters();
    this.#factory = services.getChatMessageFactory<IReplyTarget>();
  }

  async reply(
    message: IReplyTarget,
    responseBatch: string,
    done: boolean
  ): Promise<IReplyTarget[]> {
    this.#accumulatedContent += responseBatch;

    let chatMessages: IChatMessage[] = [
      {
        content: this.#accumulatedContent,
        attachments: [],
      },
    ];

    for (const filter of this.#filters) {
      chatMessages = await filter.processStreaming(chatMessages, done);
    }

    this.#logger.info(`Processing ${chatMessages.length} messages.`);

    this.#replies = await this.#factory.updateMessages(
      message,
      this.#replies,
      chatMessages
    );

    return this.#replies;
  }

  // Agent-mode streaming appends multiple assistant iterations into the same
  // accumulated answer. Separate iterations with a paragraph break so text
  // from consecutive tool-call turns does not run together (e.g. a preamble
  // sentence followed directly by the final answer).
  beginTurn(): void {
    if (
      this.#accumulatedContent.length === 0 ||
      this.#accumulatedContent.endsWith('\n\n')
    ) {
      return;
    }
    this.#accumulatedContent += this.#accumulatedContent.endsWith('\n')
      ? '\n'
      : '\n\n';
  }

  // Reasoning-capable models stream their thinking before the answer. The
  // reasoning view is ephemeral: it is shown in place of the answer message
  // and is fully replaced once answer content starts flowing (reply()
  // accumulates answer content from zero and rewrites the same messages).
  // Nothing accumulates here and no output filters run — the view is
  // display-only.
  async showReasoning(message: IReplyTarget, view: string): Promise<void> {
    // Long views split across the message chain (each part ≤ Discord's limit)
    // instead of relying on the factory's safety clamp, which would silently
    // drop text. Only the split filter runs — table/code-block rendering
    // would corrupt a display view.
    const chatMessages = await this.#splitFilter.process([
      { content: view, attachments: [] },
    ]);

    this.#replies = await this.#factory.updateMessages(
      message,
      this.#replies,
      chatMessages
    );
  }

  // Display-only status for agent streaming (Decision 83): reasoning
  // views mid-loop and 🛠️ tool status lines while tools execute. Shown in
  // place of the live tail message; when a multi-message stream is open
  // only the tail is substituted (earlier messages stay visible). The next
  // content flush rewrites the tail from the accumulated answer, so nothing
  // shown here persists. With no replies yet, the view is replied directly,
  // like showReasoning. Nothing accumulates and no output filters run.
  async showStatus(message: IReplyTarget, view: string): Promise<void> {
    // Status views are transient tail indicators; they never split into new
    // messages, so oversized views are clamped rather than split.
    const chatMessages: IChatMessage[] = [
      {
        content: view.slice(0, DiscordConstants.ContentMaxLength),
        attachments: [],
      },
    ];

    if (this.#replies.length > 0) {
      await this.#factory.updateMessages(
        message,
        [this.#replies[this.#replies.length - 1]],
        chatMessages
      );
      return;
    }

    this.#replies = await this.#factory.updateMessages(
      message,
      this.#replies,
      chatMessages
    );
  }

  // Clear or restore a transient status message (Thinking/Running) when the
  // task finishes without streaming answer content into the tail. If answer
  // content was already displayed, restore it into the tail; otherwise delete
  // the status-only reply target(s).
  async clearStatus(message: IReplyTarget): Promise<void> {
    if (this.#replies.length === 0) {
      return;
    }

    if (this.#accumulatedContent.length > 0) {
      await this.reply(message, '', true);
      return;
    }

    this.#replies = await this.#factory.updateMessages(
      message,
      this.#replies,
      []
    );
  }

  // A retried attempt re-renders into the same Discord messages. Clear the
  // accumulated answer so the retry streams fresh content into those
  // messages in place, instead of appending the aborted attempt's text onto
  // it. The existing reply messages are kept as the edit targets.
  resetAccumulation(): void {
    this.#accumulatedContent = '';
  }

  clearState(): void {
    this.#replies = [];
    this.#accumulatedContent = '';
  }
}
