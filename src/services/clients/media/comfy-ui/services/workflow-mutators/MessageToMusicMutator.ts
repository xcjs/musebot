import {
  Attachment,
  AttachmentBuilder,
  ButtonInteraction,
  Message,
  MessageReaction,
} from 'discord.js';

import { BotInteraction } from '../../../../../../enums/BotInteraction.js';
import { IHttpExchangeWithAttachedData } from '../../../../../../models/IHttpExchangeWithAttachedData.js';
import {
  getRandomArrayEntry,
  getRandomInt,
} from '../../../../../../utilities/random-utilities.js';
import { SupportedFeature } from '../../../../../features/enum/SupportedFeature.js';
import { IFeatureService } from '../../../../../features/IFeatureService.js';
import { IBotServiceContainer } from '../../../../../IBotServiceContainer.js';
import { ITaskQueue } from '../../../../../tasks/ITaskQueue.js';
import { BaseTask } from '../../../../../tasks/models/BaseTask.js';
import { IReplyService } from '../../../../chat/IReplyService.js';
import { ILlmRequest } from '../../../../llm/models/ILlmRequest.js';
import { IStructuredRequestData } from '../../../../llm/models/IStructuredRequestData.js';
import { LlmGenerateResult } from '../../../../llm/models/LlmGenerateResult.js';
import { IWorkflow } from '../../models/IWorkflow.js';
import { BpmConstants } from '../../models/music/BpmConstants.js';
import { KeyScale } from '../../models/music/KeyScale.js';
import {
  SongPromptMetadata,
  songPromptMetadataRequestData,
} from '../../models/music/SongPromptMetadataRequestType.js';
import { SongPromptType } from '../../models/music/SongPromptType.js';
import {
  SongPromptRequestType,
  songPromptTypeRequestTypeData,
} from '../../models/music/SongPromptTypeRequestType.js';
import { TimeSignature } from '../../models/music/TimeSignature.js';
import { SerializableRenderRequest } from '../../models/SerializableRenderRequest.js';
import { IWorkflowMutator } from './IWorkflowMutator.js';

export class MessageToMusicMutator implements IWorkflowMutator {
  get interactions(): BotInteraction[] {
    return [BotInteraction.Message];
  }

  get types(): SupportedFeature[] {
    return [SupportedFeature.Txt2Music];
  }

  get contentMessage(): string {
    return '';
  }

  get additionalAttachments(): AttachmentBuilder[] {
    return [];
  }

  readonly #services: IBotServiceContainer;
  readonly #featureService: IFeatureService;
  readonly #taskQueue: ITaskQueue;
  readonly #replyService: IReplyService<
    Message,
    MessageReaction,
    Attachment,
    Message | ButtonInteraction
  >;

  constructor(services: IBotServiceContainer) {
    this.#services = services;
    this.#featureService = services.featureService;
    this.#taskQueue = services.taskQueue;
    this.#replyService = services.getReplyService();
  }

  async mutate(
    renderRequest: SerializableRenderRequest,
    interaction: Message,
    workflow: IWorkflow
  ): Promise<SerializableRenderRequest> {
    const prompt = this.#replyService.getMessageWithoutBotMentions(interaction);

    const mutatedRequest =
      SerializableRenderRequest.fromSerializableRenderRequest(renderRequest);

    const songRequestType = await this.#getSongPromptType(prompt);
    const songPromptMetadata = await this.#getSongPromptMetadata(
      prompt,
      songRequestType,
      workflow.skillString
    );

    mutatedRequest.prompt = songPromptMetadata.tags.join(', ');
    mutatedRequest.prompt2 = songPromptMetadata.lyrics;

    mutatedRequest.bpm = songPromptMetadata.bpm;
    mutatedRequest.keyScale = songPromptMetadata.keyScale;
    mutatedRequest.timeSignature = songPromptMetadata.timeSignature;

    if (
      mutatedRequest.durationMin !== undefined &&
      mutatedRequest.durationMax !== undefined
    ) {
      mutatedRequest.duration = getRandomInt(
        mutatedRequest.durationMin,
        mutatedRequest.durationMax
      );
    }

    mutatedRequest.workflow = workflow.name;
    mutatedRequest.refreshSeed();

    return await Promise.resolve(mutatedRequest);
  }

  async #getSongPromptType(
    prompt: string
  ): Promise<SongPromptRequestType & { tags: string[]; lyrics: string }> {
    // Music models can contain up to two prompts - one for music
    // genre/style and one for lyrics.
    const promptSeparator = '\n\n';
    let tags: string[] = [];
    let lyrics = '';

    let promptHasTags = false;
    let promptHasLyrics = false;

    if (prompt.indexOf(promptSeparator) > 0) {
      tags = prompt
        .split(promptSeparator)[0]
        .split(',')
        .map((x) => x.trim());
      lyrics = prompt
        .substring(prompt.indexOf(promptSeparator), prompt.length)
        .trim();
    } else {
      tags = prompt.split(',').map((x) => x.trim());
    }

    promptHasTags = tags.length > 0;
    promptHasLyrics = lyrics.length > 0;

    if (
      this.#featureService.hasFeature(SupportedFeature.Txt2Txt) &&
      (!promptHasTags || !promptHasLyrics)
    ) {
      return new Promise((resolve, reject) => {
        const task =
          this.#services.getLlmGenerateStructuredTask<SongPromptRequestType>(
            prompt,
            songPromptTypeRequestTypeData
          );
        task.isChild = true;

        const callback = (
          payload: IHttpExchangeWithAttachedData<
            ILlmRequest,
            LlmGenerateResult,
            SongPromptRequestType
          >
        ): void => {
          resolve({
            ...payload.data,
            tags,
            lyrics,
          });
        };

        task.onSuccess = callback;
        task.onFailure = reject;
        this.#taskQueue.add(task as BaseTask<unknown>);
      });
    } else {
      return {
        songPromptType: promptHasLyrics
          ? SongPromptType.Lyrical
          : SongPromptType.Instrumental,
        promptHasTags: tags.length > 0,
        promptHasLyrics,
        tags,
        lyrics,
      };
    }
  }

  async #getSongPromptMetadata(
    prompt: string,
    songPromptRequestType: SongPromptRequestType & {
      tags: string[];
      lyrics: string;
    },
    skillString: string | undefined
  ): Promise<SongPromptMetadata> {
    if (this.#featureService.hasFeature(SupportedFeature.Txt2Txt)) {
      return new Promise((resolve, reject) => {
        const metadataPrompt = `The song should be ${songPromptRequestType.songPromptType === SongPromptType.Lyrical ? 'lyrical (with lyrics)' : 'instrumental (no lyrics)'}.\n${prompt}`;

        // A workflow skill file, when present, supplies model-specific prompting
        // instructions that are appended to the base song metadata instructions.
        const requestData: IStructuredRequestData = {
          schema: songPromptMetadataRequestData.schema,
          systemPrompt: skillString
            ? `${songPromptMetadataRequestData.systemPrompt}\n\n${skillString}`
            : songPromptMetadataRequestData.systemPrompt,
        };

        const task =
          this.#services.getLlmGenerateStructuredTask<SongPromptMetadata>(
            metadataPrompt,
            requestData
          );
        task.isChild = true;

        const callback = (
          payload: IHttpExchangeWithAttachedData<
            ILlmRequest,
            LlmGenerateResult,
            SongPromptMetadata
          >
        ): void => {
          // If user-provided lyrics are present, prioritize those over what
          // the LLM generates. This allows "weird" lyrical prompts to
          // function as expected.
          if (
            songPromptRequestType.promptHasLyrics &&
            songPromptRequestType.lyrics !== payload.data.lyrics
          ) {
            payload.data.lyrics = songPromptRequestType.lyrics;
          }

          resolve(payload.data);
        };

        task.onSuccess = callback;
        task.onFailure = reject;
        this.#taskQueue.add(task as BaseTask<unknown>);
      });
    } else {
      return {
        timeSignature: getRandomArrayEntry(
          Object.values(TimeSignature)
        ) as TimeSignature,
        bpm: getRandomInt(BpmConstants.min, BpmConstants.max),
        keyScale:
          getRandomArrayEntry(Object.values(KeyScale)) || KeyScale.EMajor,
        tags: songPromptRequestType.tags,
        lyrics: songPromptRequestType.lyrics,
      };
    }
  }
}
