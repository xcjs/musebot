import { AttachmentBuilder, BaseMessageOptions, Message } from 'discord.js';

import { BotMode } from '../../../../../enums/BotMode.js';
import { IBotServiceContainer } from '../../../../IBotServiceContainer.js';
import { ILogger } from '../../../../ILogger.js';
import {
  isUnknownMessageError,
  TerminalTaskError,
} from '../../../../tasks/TerminalTaskError.js';
import { IChatMessage } from '../../IChatMessage.js';
import { IChatMessageAttachment } from '../../IChatMessageAttachment.js';
import { IChatMessageFactory } from '../../IChatMessageFactory.js';
import { ChatActionRow } from '../components/buttonRows/ChatActionRow.js';
import { DiscordConstants } from '../enums/DiscordConstants.js';

// Minimal reply surface for the streaming renderer: a Discord message replies
// to itself; a thread adapter forwards replies to thread.send so an agent turn
// can render into its per-turn thread without widening the chat pipeline.
export interface IReplyTarget {
  id: string;
  reply(payload: BaseMessageOptions): Promise<Message>;
}

export class DiscordChatMessageFactory implements IChatMessageFactory<IReplyTarget> {
  readonly #services: IBotServiceContainer;
  readonly #logger: ILogger;

  constructor(services: IBotServiceContainer) {
    this.#services = services;
    this.#logger = services.getLogger('DiscordChatMessageFactory');
  }

  async createMessages(
    target: IReplyTarget,
    messages: IChatMessage[]
  ): Promise<Message[]> {
    const replies: Message[] = [];

    for (let i = 0; i < messages.length; i++) {
      replies.push(
        await this.#replyOrEdit(
          target,
          undefined,
          messages[i],
          i === messages.length - 1
        )
      );
    }

    return replies;
  }

  async updateMessages(
    target: IReplyTarget,
    messages: Message[],
    chatMessages: IChatMessage[]
  ): Promise<Message[]> {
    const updated: Message[] = [];

    for (let i = 0; i < chatMessages.length; i++) {
      const chatMessage = chatMessages[i];

      updated.push(
        await this.#replyOrEdit(
          target,
          messages[i],
          chatMessage,
          i === chatMessages.length - 1
        )
      );
    }

    // The chat message list can shrink (a reasoning view splits into fewer
    // messages than a previous render, or a retry streams fresh and shorter
    // content). Surplus reply targets would otherwise keep stale text on
    // screen forever, so remove them. A failed delete must not abort the
    // reply flow — log it and continue.
    for (let i = chatMessages.length; i < messages.length; i++) {
      const stale = messages[i];
      try {
        await stale?.delete();
      } catch (error) {
        this.#logger.warn(
          `Failed to delete stale reply ${stale?.id}: ${(error as Error).message}`
        );
      }
    }

    return updated;
  }

  // A reply edit against a message the user has deleted cannot ever succeed:
  // Discord rejects edits and replies with 'Unknown Message' (code 10008).
  // Retrying the owning task would only produce another terminal failure, so
  // the error is rethrown as a TerminalTaskError that the task queue honors
  // by marking the task dead instead of scheduling another attempt.
  async #replyOrEdit(
    target: IReplyTarget,
    existing: Message | undefined,
    chatMessage: IChatMessage,
    isLast: boolean
  ): Promise<Message> {
    const payload = {
      content: chatMessage.content,
      components:
        isLast &&
        this.#services.configurationService.botFunction === BotMode.Chat
          ? new ChatActionRow(this.#services).build()
          : [],
      files: this.#toAttachmentBuilders(chatMessage.attachments),
    };

    // Discord rejects any message whose content exceeds 2000 characters
    // (50035 BASE_TYPE_MAX_LENGTH). Every upstream filter is supposed to
    // enforce that bound, but a single violation aborts the whole task and
    // burns all of its retries, so clamp here and log the evidence needed to
    // trace the oversized source.
    if (payload.content.length > DiscordConstants.ContentMaxLength) {
      this.#logger.error(
        'Reply content exceeded the Discord message length limit',
        payload.content.length,
        payload.content.slice(0, 100)
      );
      payload.content = payload.content.slice(
        0,
        DiscordConstants.ContentMaxLength
      );
    }

    try {
      return existing !== undefined
        ? await existing.edit(payload)
        : await target.reply(payload);
    } catch (error) {
      if (isUnknownMessageError(error)) {
        throw new TerminalTaskError(
          `Reply message was deleted while responding: ${target.id}`,
          { cause: error }
        );
      }

      throw error;
    }
  }

  #toAttachmentBuilders(
    attachments: IChatMessageAttachment[]
  ): AttachmentBuilder[] {
    return attachments.map(
      (a) =>
        new AttachmentBuilder(a.data, {
          name: a.name,
          description: a.description,
        })
    );
  }
}
