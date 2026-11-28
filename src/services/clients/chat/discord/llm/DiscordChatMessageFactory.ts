import { AttachmentBuilder, Message } from 'discord.js';

import { IBotServiceContainer } from '../../../../IBotServiceContainer.js';
import { isUnknownMessageError,TerminalTaskError } from '../../../../tasks/TerminalTaskError.js';
import { IChatMessage } from '../../IChatMessage.js';
import { IChatMessageAttachment } from '../../IChatMessageAttachment.js';
import { IChatMessageFactory } from '../../IChatMessageFactory.js';
import { ChatActionRow } from '../components/buttonRows/ChatActionRow.js';

export class DiscordChatMessageFactory implements IChatMessageFactory<Message> {
  readonly #services: IBotServiceContainer;

  constructor(services: IBotServiceContainer) {
    this.#services = services;
  }

  async createMessages(target: Message, messages: IChatMessage[]): Promise<Message[]> {
    const replies: Message[] = [];

    for (let i = 0; i < messages.length; i++) {
      replies.push(await this.#replyOrEdit(target, undefined, messages[i], i === messages.length - 1));
    }

    return replies;
  }

  async updateMessages(target: Message, messages: Message[], chatMessages: IChatMessage[]): Promise<Message[]> {
    const updated: Message[] = [];

    for (let i = 0; i < chatMessages.length; i++) {
      const chatMessage = chatMessages[i];

      updated.push(await this.#replyOrEdit(target, messages[i], chatMessage, i === chatMessages.length - 1));
    }

    return updated;
  }

  // A reply edit against a message the user has deleted cannot ever succeed:
  // Discord rejects edits and replies with 'Unknown Message' (code 10008).
  // Retrying the owning task would only produce another terminal failure, so
  // the error is rethrown as a TerminalTaskError that the task queue honors
  // by marking the task dead instead of scheduling another attempt.
  async #replyOrEdit(target: Message,
    existing: Message | undefined,
    chatMessage: IChatMessage,
    isLast: boolean): Promise<Message> {
    const payload = {
      content: chatMessage.content,
      components: isLast ? new ChatActionRow(this.#services).build() : [],
      files: this.#toAttachmentBuilders(chatMessage.attachments)
    };

    try {
      return existing !== undefined
        ? await existing.edit(payload)
        : await target.reply(payload);
    } catch (error) {
      if (isUnknownMessageError(error)) {
        throw new TerminalTaskError(`Reply message was deleted while responding: ${target.id}`, { cause: error });
      }

      throw error;
    }
  }

  #toAttachmentBuilders(attachments: IChatMessageAttachment[]): AttachmentBuilder[] {
    return attachments.map(a => new AttachmentBuilder(a.data, { name: a.name, description: a.description }));
  }
}
