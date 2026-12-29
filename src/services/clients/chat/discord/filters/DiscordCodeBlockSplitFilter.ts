import { splitText } from '../../../../../utilities/string-utilities.js';
import { IChatMessage } from '../../IChatMessage.js';
import { IOutputChatMessageFilter } from '../../IOutputChatMessageFilter.js';
import { DiscordConstants } from '../enums/DiscordConstants.js';

// The plain code fence (```). Exported so consumers can derive the cost of
// fence repair from the fence itself instead of duplicating magic numbers.
export const CODE_FENCE = '```';

export class DiscordCodeBlockSplitFilter implements IOutputChatMessageFilter {
  readonly #codeFence = CODE_FENCE;
  readonly #codeFenceLength = CODE_FENCE.length;

  process(messages: IChatMessage[]): Promise<IChatMessage[]> {
    if (messages.length === 0) {
      return Promise.resolve(messages);
    }

    const attachments = messages.flatMap((m) => m.attachments);
    let inCodeBlock = false;
    let languageTag = '';
    const result: IChatMessage[] = [];

    for (let i = 0; i < messages.length; i++) {
      const isLast = i === messages.length - 1;
      let content = messages[i].content;

      if (inCodeBlock) {
        content = this.#openCodeBlock(content, languageTag);
      }

      const fenceState = this.#getFenceState(content);
      inCodeBlock = fenceState.inCodeBlock;
      languageTag = fenceState.languageTag;

      if (inCodeBlock && !isLast) {
        content = this.#closeCodeBlock(content);
      }

      result.push({
        content,
        attachments: isLast ? attachments : [],
      });
    }

    return Promise.resolve(result);
  }

  async processStreaming(
    messages: IChatMessage[],
    _isDone: boolean
  ): Promise<IChatMessage[]> {
    return await this.process(messages);
  }

  #openCodeBlock(content: string, languageTag: string): string {
    let fencePrefix = `${this.#codeFence}${languageTag}\n`;

    // A split can land mid-line, making the opening fence's 'language tag'
    // arbitrarily long. The prefix must never crowd out the re-opened code
    // block, so fall back to a bare fence when it eats the whole budget.
    if (fencePrefix.length >= DiscordConstants.ContentMaxLength) {
      fencePrefix = `${this.#codeFence}\n`;
    }

    if (
      content.length + fencePrefix.length <=
      DiscordConstants.ContentMaxLength
    ) {
      return `${fencePrefix}${content}`;
    }

    return `${fencePrefix}${this.#trimToFit(content, DiscordConstants.ContentMaxLength - fencePrefix.length)}`;
  }

  #closeCodeBlock(content: string): string {
    // The closing fence may be appended with a newline separator, so both
    // characters must fit inside the limit or the result overflows by one
    // and Discord rejects the message with 50035.
    if (
      content.length + this.#codeFenceLength + 1 <=
      DiscordConstants.ContentMaxLength
    ) {
      return content.endsWith('\n')
        ? `${content}${this.#codeFence}`
        : `${content}\n${this.#codeFence}`;
    }

    const trimmed = this.#trimToFit(
      content,
      DiscordConstants.ContentMaxLength - this.#codeFenceLength - 1
    );
    return `${trimmed}\n${this.#codeFence}`;
  }

  #trimToFit(content: string, maxLength: number): string {
    // A non-positive budget (possible when a fence prefix consumes the whole
    // limit) would send splitText into an endless loop of empty splits.
    if (maxLength <= 0) {
      return '';
    }

    if (content.length <= maxLength) {
      return content;
    }

    const trimmed = splitText(content, maxLength);

    return trimmed[0];
  }

  #getFenceState(content: string): {
    inCodeBlock: boolean;
    languageTag: string;
  } {
    const lines = content.split('\n');
    let inCodeBlock = false;
    let languageTag = '';

    for (const line of lines) {
      const trimmed = line.trimStart();

      if (trimmed.startsWith(this.#codeFence)) {
        if (inCodeBlock) {
          inCodeBlock = false;
          languageTag = '';
        } else {
          inCodeBlock = true;
          languageTag = trimmed.slice(this.#codeFenceLength).trim();
        }
      }
    }

    return { inCodeBlock, languageTag };
  }
}
