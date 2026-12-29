// Queued agent job tasks (Decisions 109, 112): LLM subagent jobs and ComfyUI
// render jobs run on the shared TaskQueue, park their outputs into the owning
// channel's media store atomically, and report result store ids back to the
// queue for the settlement/completion-event hook.

import { TaskQueueStrategy } from '../../../enums/TaskQueueStrategy.js';
import { MediaCollectionResponse } from '../../clients/media/comfy-ui/extensions/MediaResponse.js';
import { SupportedFeature } from '../../features/enum/SupportedFeature.js';
import { IBotServiceContainer } from '../../IBotServiceContainer.js';
import { ResourceType } from '../../parallelization/ResourceType.js';
import { BaseTask, ITaskJobOwner } from '../../tasks/models/BaseTask.js';
import { TerminalTaskError } from '../../tasks/TerminalTaskError.js';
import { IMediaRecord } from '../tools/IAgentTool.js';
import { resolveContentType } from '../tools/MediaContentType.js';

const MEDIA_FEATURES: SupportedFeature[] = [
  SupportedFeature.ContextualImg2Img,
  SupportedFeature.Img2Img,
  SupportedFeature.Img2Vid,
  SupportedFeature.Txt2Audio,
  SupportedFeature.Txt2Img,
  SupportedFeature.Txt2Music,
  SupportedFeature.Txt2Vid,
];

export interface IComfyJobPayload {
  prompt: unknown;
  workflowName: string;
}

export interface ILlmJobPayload {
  prompt: string;
  model?: string;
  temperature?: number;
}

function ownerRequester(
  owner: ITaskJobOwner | null
): { userId: string; username: string } | null {
  if (owner?.userId === undefined) {
    return null;
  }
  return { userId: owner.userId, username: owner.username ?? owner.userId };
}

export class AgentLlmJobTask extends BaseTask<unknown> {
  override get resourceType(): ResourceType {
    return ResourceType.LargeLanguageModel;
  }

  override get taskChannel(): string {
    return this.parallelizationStrategy.getTaskChannel(
      this.resourceType,
      false,
      this.services.llmClient.host
    );
  }

  readonly #payload: ILlmJobPayload;

  constructor(
    services: IBotServiceContainer,
    payload: ILlmJobPayload,
    owner: ITaskJobOwner
  ) {
    super(services);
    this.logger = services.getLogger('AgentLlmJobTask');
    this.#payload = payload;
    this.jobKind = 'llm_subagent';
    this.jobLabel = `LLM subagent: ${payload.prompt.slice(0, 60)}`;
    this.jobOwner = owner;
  }

  override async preProcess(): Promise<void> {
    await super.preProcess();

    const { configurationService, featureService, comfyUiClient } =
      this.services;
    if (configurationService.taskQueueStrategy !== TaskQueueStrategy.Serial) {
      return;
    }
    if (!MEDIA_FEATURES.some((feature) => featureService.hasFeature(feature))) {
      return;
    }
    if (
      !this.isChild &&
      this.isCompanionChannelBusy(ResourceType.Media, comfyUiClient.host)
    ) {
      this.logger.info(
        'Skipping the ComfyUI free(); a render is currently in progress.'
      );
      return;
    }

    const freed = await comfyUiClient.free();
    if (!freed) {
      throw new Error(
        'ComfyUI VRAM could not be freed; aborting to prevent LLM VRAM contention.'
      );
    }
  }

  override async process(): Promise<void> {
    await super.process();

    const client = this.services.llmClient;
    const options = {
      ...(this.#payload.model !== undefined
        ? { model: this.#payload.model }
        : {}),
      signal: this.abortSignal,
    };
    const exchange = await client.generate(
      this.#payload.prompt,
      this.#payload.temperature,
      options
    );
    if (this.abortSignal.aborted) {
      throw new TerminalTaskError('The queued LLM job was cancelled.');
    }

    const content = exchange.response.content;
    if (content.length === 0) {
      throw new Error('The subagent returned empty content.');
    }

    const owner = this.jobOwner;
    const handle = this.services.agentMediaStore.getChannelHandle(
      owner?.channelId ?? 'unknown'
    );
    const filename = `subagent-${this.id.slice(0, 8)}.txt`;
    const batch = handle.registerBatch([
      {
        filename,
        contentType: 'text/plain',
        bytes: Buffer.from(content.slice(0, 30000), 'utf8'),
        sourceTool: 'taskqueue_enqueue',
        sourceDetail: { kind: 'llm_subagent', jobId: this.id },
        description: 'LLM subagent response.',
        requestedBy: ownerRequester(owner),
      },
    ]);

    if ('error' in batch) {
      throw new TerminalTaskError(`store_overflow: ${batch.error}`);
    }

    const ids = batch.records.map((record) => record.id);
    this.jobResultStoreIds.push(...ids);
    this.services.taskQueue.reportJobResult(this.id, ids);
  }
}

export class AgentComfyUiJobTask extends BaseTask<unknown> {
  override get resourceType(): ResourceType {
    return ResourceType.Media;
  }

  override get taskChannel(): string {
    return this.parallelizationStrategy.getTaskChannel(
      this.resourceType,
      false,
      this.#client.host
    );
  }

  readonly #payload: IComfyJobPayload;
  readonly #client: IBotServiceContainer['comfyUiClient'];

  constructor(
    services: IBotServiceContainer,
    payload: IComfyJobPayload,
    owner: ITaskJobOwner
  ) {
    super(services);
    this.logger = services.getLogger('AgentComfyUiJobTask');
    this.#payload = payload;
    this.#client = services.comfyUiClient;
    this.jobKind = 'comfyui_render';
    this.jobLabel = `ComfyUI render: ${payload.workflowName}`;
    this.jobOwner = owner;
    this.onCancel = (): void => {
      void this.#client.interrupt().catch((error: unknown) => {
        this.logger.warn(
          `Failed to interrupt cancelled ComfyUI job ${this.id}: ${(error as Error).message}`
        );
      });
    };
  }

  override async preProcess(): Promise<void> {
    await super.preProcess();

    const { configurationService, featureService, llmClient } = this.services;
    if (
      configurationService.taskQueueStrategy !== TaskQueueStrategy.Serial ||
      !featureService.hasFeature(SupportedFeature.Txt2Txt)
    ) {
      return;
    }
    if (
      this.isCompanionChannelBusy(
        ResourceType.LargeLanguageModel,
        llmClient.host
      )
    ) {
      this.logger.info(
        'Waiting for the LLM response to finish before starting this render.'
      );
      await this.waitForCompanionChannelDrain(
        ResourceType.LargeLanguageModel,
        llmClient.host
      );
    }

    const freed = await llmClient.free();
    if (!freed) {
      throw new Error(
        'LLM VRAM could not be freed; aborting to prevent ComfyUI VRAM contention.'
      );
    }
  }

  override async process(): Promise<void> {
    await super.process();

    const started = Date.now();
    const mediaCollection: MediaCollectionResponse = await this.#client.render([
      this.#payload.prompt as never,
    ]);
    if (this.abortSignal.aborted) {
      throw new TerminalTaskError('The queued ComfyUI job was cancelled.');
    }

    const inputs: Array<Omit<IMediaRecord, 'id'>> = [];
    for (const containers of Object.values(mediaCollection)) {
      for (const container of containers) {
        const filename = container.media.filename ?? 'output';
        const bytes = Buffer.from(await container.blob.arrayBuffer());
        inputs.push({
          filename,
          contentType: resolveContentType(container.blob.type, filename),
          bytes,
          sourceTool: 'taskqueue_enqueue',
          sourceDetail: {
            kind: 'comfyui_render',
            workflow: this.#payload.workflowName,
            jobId: this.id,
          },
          description: `Render output of workflow ${this.#payload.workflowName}.`,
          requestedBy: ownerRequester(this.jobOwner),
        });
      }
    }

    if (inputs.length === 0) {
      throw new Error('The render completed with no fetchable outputs.');
    }

    const owner = this.jobOwner;
    const handle = this.services.agentMediaStore.getChannelHandle(
      owner?.channelId ?? 'unknown'
    );
    const batch = handle.registerBatch(inputs);
    if ('error' in batch) {
      throw new TerminalTaskError(`store_overflow: ${batch.error}`);
    }

    const ids = batch.records.map((record) => record.id);
    this.jobResultStoreIds.push(...ids);
    this.services.taskQueue.reportJobResult(this.id, ids);
    this.logger.info(
      `Queued render ${this.#payload.workflowName} completed in ${Math.round((Date.now() - started) / 1000)}s; parked media ${ids.join(', ')}.`
    );
  }
}
