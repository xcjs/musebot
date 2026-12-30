import { IBotServiceContainer } from '../../../IBotServiceContainer.js';
import { ILogger } from '../../../ILogger.js';
import { ContextMessage } from '../models/ContextMessage.js';
import { IContextService } from './IContextService.js';

export class ContextService<
  ChatMessageType,
  LlmMessageType,
> implements IContextService<ChatMessageType, LlmMessageType> {
  readonly #logger: ILogger;

  #context: ContextMessage<ChatMessageType, LlmMessageType>[] = [];

  constructor(services: IBotServiceContainer) {
    this.#logger = services.getLogger('ContextService');
  }

  addContext(context: ContextMessage<ChatMessageType, LlmMessageType>[]): void {
    context.forEach((newMessage) => {
      this.#logger.info(
        'Adding new context to the channel:',
        newMessage.channelId
      );
      this.#context.push(newMessage);
    });
  }

  getContextByServerId(serverId: string): LlmMessageType[] {
    this.#logger.info('Getting context by server:', serverId);
    return this.#context
      .filter(
        (x) =>
          !x.isPrivate &&
          (x.serverId === null || // Include system or global messages.
            x.serverId === serverId)
      )
      .map((x) => x.llmMessage);
  }

  getContextByChannelId(channelId: string): LlmMessageType[] {
    this.#logger.info('Getting context by channel:', channelId);
    return this.#context
      .filter(
        (x) =>
          (!x.isPrivate &&
            (x.channelId === null || x.channelId === channelId)) ||
          (x.isPrivate && x.channelId === channelId)
      )
      .map((x) => x.llmMessage);
  }

  getContextByUserId(userId: string): LlmMessageType[] {
    this.#logger.info('Getting context by user:', userId);
    return this.#context
      .filter(
        (x) =>
          x.userId === null || // Include system or global messages.
          x.userId === userId
      )
      .map((x) => x.llmMessage);
  }

  clearContext(channelId: string): void {
    this.#context = this.#context.filter(
      (x) => x.isReadOnly || x.channelId !== channelId
    );
  }

  getConversationMessages(
    channelId: string
  ): ContextMessage<ChatMessageType, LlmMessageType>[] {
    return this.#context.filter(
      (message) =>
        !message.isReadOnly &&
        !message.isPrivate &&
        message.channelId === channelId
    );
  }

  replaceChannelContext(
    channelId: string,
    newMessages: ContextMessage<ChatMessageType, LlmMessageType>[]
  ): void {
    this.#context = this.#context.filter(
      (message) =>
        message.isReadOnly ||
        message.isPrivate ||
        message.channelId !== channelId
    );

    for (const message of newMessages) {
      this.#context.push(message);
    }

    this.#logger.info(
      `Replaced context for channel ${channelId} with ${newMessages.length} message(s).`
    );
  }
}
