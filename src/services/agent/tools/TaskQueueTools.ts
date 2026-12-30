// Explicit task queue control tools (Decisions 109, 112): taskqueue_list,
// taskqueue_enqueue, taskqueue_remove. Enqueue returns immediately with a job
// id; outputs park into the owning workspace media store and a completion
// event is forwarded to the originating conversation's agent context when the
// job settles.

import { IWorkflow } from '../../clients/media/comfy-ui/models/IWorkflow.js';
import { SerializableRenderRequest } from '../../clients/media/comfy-ui/models/SerializableRenderRequest.js';
import { SupportedFeature } from '../../features/enum/SupportedFeature.js';
import { IBotServiceContainer } from '../../IBotServiceContainer.js';
import { ITaskQueueJob, TaskQueueJobStatus } from '../../tasks/ITaskQueue.js';
import { ITaskJobOwner } from '../../tasks/models/BaseTask.js';
import {
  AgentComfyUiJobTask,
  AgentLlmJobTask,
} from '../tasks/AgentJobTasks.js';
import {
  createReservedLookup,
  renderDeferredTemplate,
} from '../templating/TemplateEngine.js';
import {
  ambiguousWorkflowError,
  resolveCatalogWorkflow,
} from './ComfyUiTools.js';
import {
  collectMediaStoreReferences,
  getMediaRecord,
  IAgentTool,
  IToolContext,
  IToolParameters,
  IToolResult,
} from './IAgentTool.js';
import { LlmListModelsTool } from './LlmTools.js';

function ownerFor(
  context: IToolContext,
  services: IBotServiceContainer
): ITaskJobOwner {
  return {
    botId: services.configurationService.botId,
    channelId: context.channelId,
    workspaceChannelId: context.workspaceChannelId ?? context.channelId,
    originChannelId: context.originChannelId ?? context.channelId,
    originThreadId: context.channelId,
    userId: context.userId,
    username: context.username,
    originMessageId: context.originMessageId,
  };
}

function safeString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export class TaskQueueListTool implements IAgentTool {
  readonly name = 'taskqueue_list';
  readonly parallelSafe = true;
  readonly description =
    'List queued, running, and settled agent jobs for this conversation/thread (job id, kind, status, attempts, result store ids, error). Results are parked in the channel workspace media store and referenced with {{ mediaStore.<id>.* }}.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      status: {
        type: 'string',
        enum: [
          'queued',
          'running',
          'cancelling',
          'completed',
          'failed',
          'cancelled',
        ],
        description: 'Optional status filter.',
      },
      limit: {
        type: 'number',
        description: 'Maximum number of jobs to return (default 20).',
      },
    },
    required: [],
    additionalProperties: false,
  };

  readonly #services: IBotServiceContainer;

  constructor(services: IBotServiceContainer) {
    this.#services = services;
  }

  execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const queue = this.#services.taskQueue;
    const status =
      typeof input['status'] === 'string' ? input['status'] : undefined;
    const validStatuses: TaskQueueJobStatus[] = [
      'queued',
      'running',
      'cancelling',
      'completed',
      'failed',
      'cancelled',
    ];
    if (
      status !== undefined &&
      !validStatuses.includes(status as TaskQueueJobStatus)
    ) {
      return Promise.resolve({
        ok: false,
        content:
          'The status filter must be queued, running, cancelling, completed, failed, or cancelled.',
      });
    }
    const rawLimit =
      typeof input['limit'] === 'number' && Number.isFinite(input['limit'])
        ? Math.floor(input['limit'])
        : 20;
    const limit = Math.max(1, Math.min(100, rawLimit));

    const botId = this.#services.configurationService.botId;
    const jobs = queue.listJobs({
      botId,
      channelId: context.channelId,
      ...(status !== undefined ? { status: status as TaskQueueJobStatus } : {}),
      limit,
    });
    const channels = queue.listChannels();

    if (jobs.length === 0) {
      return Promise.resolve({
        ok: true,
        content: `No agent jobs are tracked for this conversation. (Queue channels: ${channels.join(', ') || 'none'})`,
      });
    }

    const lines = jobs.map((job) => this.#formatJob(job));
    lines.push(`(Queue channels: ${channels.join(', ') || 'none'})`);
    return Promise.resolve({ ok: true, content: lines.join('\n') });
  }

  #formatJob(job: ITaskQueueJob): string {
    const parts = [
      `${job.id}:`,
      `kind=${job.kind}`,
      `label=${job.label}`,
      `status=${job.status}`,
      `attempts=${job.attempts}`,
      `store=[${job.resultStoreIds.join(', ')}]`,
    ];
    if (job.error !== undefined && job.error.length > 0) {
      parts.push(`error=${job.error}`);
    }
    if (
      job.cancelRequested &&
      (job.status === 'running' || job.status === 'cancelling')
    ) {
      parts.push('cancel-requested=true');
    }
    return parts.join(' ');
  }
}

export class TaskQueueEnqueueTool implements IAgentTool {
  readonly name = 'taskqueue_enqueue';
  readonly description =
    'Enqueue an asynchronous agent job (ComfyUI render or LLM subagent) on the task queue and return its job id immediately. For ComfyUI: pass a catalog workflow name (from comfyui_list_workflows) or a workflow/graph JSON (for image edits, bind the source image with media_id and include a "{{{ image }}}" node input or equivalent graph binding; workflow templates use Handlebars {{{ prompt }}}/{{{ image }}}/{{{ seed }}} placeholders that are preserved). Use {{ mediaStore.<id>.<accessor> }} references in string inputs or stored graph/workflow text to pull stored objects; they are expanded once when enqueued, while unknown workflow placeholders pass through. Outputs are parked into the channel workspace media store under new integer ids; when the job settles a job_event with resultStoreIds is forwarded into the originating conversation thread automatically.';
  readonly rawParameters = ['graph', 'workflow'];
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      kind: {
        type: 'string',
        enum: ['comfyui_render', 'llm_subagent'],
        description: 'Job kind.',
      },
      workflow: {
        type: 'string',
        description:
          'ComfyUI: catalog workflow name (exact name from comfyui_list_workflows preferred; a feature-relative or unique bare name also resolves) or workflow/graph JSON text (raw; mediaStore/scratchpad references resolve at enqueue; Handlebars placeholders are preserved).',
      },
      graph: {
        type: 'string',
        description:
          'ComfyUI: full workflow graph JSON text (raw; e.g. {{ mediaStore.<id>.text }} pulls a stored graph). Handlebars placeholders like {{{ prompt }}} and {{{ image }}} are preserved for render time.',
      },
      prompt: {
        type: 'string',
        description: 'ComfyUI render prompt override, or LLM subagent prompt.',
      },
      seed: { type: 'number', description: 'ComfyUI seed override.' },
      width: { type: 'number', description: 'ComfyUI width override.' },
      height: { type: 'number', description: 'ComfyUI height override.' },
      steps: { type: 'number', description: 'ComfyUI steps override.' },
      cfgScale: { type: 'number', description: 'ComfyUI CFG scale override.' },
      media_id: {
        type: 'string',
        description:
          'ComfyUI: media store id to bind as a base64 image input (pinned until the job settles).',
      },
      model: {
        type: 'string',
        description: 'LLM subagent optional model override.',
      },
      temperature: {
        type: 'number',
        description: 'LLM subagent optional sampling temperature.',
      },
    },
    required: ['kind'],
    additionalProperties: false,
  };

  readonly #services: IBotServiceContainer;

  constructor(services: IBotServiceContainer) {
    this.#services = services;
  }

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const kind = input['kind'];
    if (kind !== 'comfyui_render' && kind !== 'llm_subagent') {
      return {
        ok: false,
        content:
          'The kind parameter must be "comfyui_render" or "llm_subagent".',
      };
    }

    const owner = ownerFor(context, this.#services);
    if (kind === 'llm_subagent') {
      return await this.#enqueueLlm(input, context, owner);
    }
    return this.#enqueueComfy(input, context, owner);
  }

  async #enqueueLlm(
    input: Record<string, unknown>,
    context: IToolContext,
    owner: ITaskJobOwner
  ): Promise<IToolResult> {
    const prompt = safeString(input['prompt']).trim();
    if (prompt.length === 0) {
      return {
        ok: false,
        content: 'The prompt parameter is required for llm_subagent.',
      };
    }
    const model =
      typeof input['model'] === 'string' && input['model'].length > 0
        ? input['model']
        : undefined;
    if (model !== undefined) {
      const validationError = await this.#validateModel(model, context);
      if (validationError !== null) {
        return { ok: false, content: validationError };
      }
    }
    const temperature =
      typeof input['temperature'] === 'number'
        ? input['temperature']
        : undefined;
    const task = new AgentLlmJobTask(
      this.#services,
      { prompt, model, temperature },
      owner
    );
    const pinError = this.#pinReferences(
      task.id,
      context.referencedMediaIds ?? [],
      context
    );
    if (pinError !== null) {
      return { ok: false, content: pinError };
    }
    this.#services.taskQueue.add(task);
    return {
      ok: true,
      content: `Job queued: ${task.id}\nkind: llm_subagent\nstatus: queued\nA completion job_event will be forwarded into this conversation's context when it settles; outputs will park in the workspace media store.`,
    };
  }

  #enqueueComfy(
    input: Record<string, unknown>,
    context: IToolContext,
    owner: ITaskJobOwner
  ): IToolResult {
    const rawWorkflow = safeString(input['workflow']).trim();
    const rawGraph = safeString(input['graph']).trim();
    let graphText = rawGraph;
    let workflowName: string | null =
      rawWorkflow.length > 0 ? rawWorkflow : null;

    if (workflowName !== null && workflowName.trimStart().startsWith('{')) {
      graphText = workflowName;
      workflowName = null;
    }
    if (workflowName === null && graphText.length === 0) {
      return {
        ok: false,
        content:
          'Provide a catalog workflow name, workflow JSON, or graph JSON.',
      };
    }
    const graphTextForPins = graphText;

    let workflow: IWorkflow | null = null;
    if (workflowName !== null) {
      const catalog = resolveCatalogWorkflow(
        this.#services.workflowService.workflows,
        workflowName
      );
      if (catalog.status === 'ambiguous') {
        return {
          ok: false,
          content: ambiguousWorkflowError(workflowName, catalog.candidates),
        };
      }
      workflow = catalog.status === 'resolved' ? catalog.workflow : null;
      if (workflow === null) {
        return {
          ok: false,
          content: `Workflow '${workflowName}' was not found in the catalog.`,
        };
      }
    }

    const renderRequest =
      workflow !== null
        ? this.#services.workflowService.getWorkflowDefaults(workflow)
        : new SerializableRenderRequest();

    if (workflow !== null) {
      // Canonical name (the comfyui_list_workflows form), even when the call
      // used a feature-relative or bare alias.
      renderRequest.workflow = workflow.name;
    }
    if (typeof input['prompt'] === 'string') {
      renderRequest.prompt = input['prompt'];
    }
    for (const key of [
      'seed',
      'width',
      'height',
      'steps',
      'cfgScale',
    ] as const) {
      if (typeof input[key] === 'number') {
        renderRequest[key] = input[key];
      }
    }

    const mediaId =
      typeof input['media_id'] === 'string' && input['media_id'].length > 0
        ? input['media_id']
        : null;
    if (mediaId !== null) {
      const record = getMediaRecord(context, mediaId);
      if (record === undefined) {
        return {
          ok: false,
          content: `Media id '${mediaId}' is not held in memory (see media_list).`,
        };
      }
      renderRequest.image = record.bytes.toString('base64');
    }

    if (workflow === null) {
      graphText = this.#expandDeferredGraph(graphText, context);
      if (graphText.startsWith('Error: ')) {
        return { ok: false, content: graphText };
      }
      try {
        JSON.parse(graphText);
      } catch (error) {
        return {
          ok: false,
          content: `Graph JSON is invalid: ${(error as Error).message}`,
        };
      }
      let graph = graphText;
      if (typeof renderRequest.prompt === 'string') {
        graph = graph.replaceAll('${prompt}', renderRequest.prompt);
      }
      workflow = {
        name: 'agent/adhoc-graph',
        type: SupportedFeature.Txt2Img,
        workflowString: graph,
      };
    }

    let prompt: unknown;
    try {
      prompt = this.#services.workflowService.renderWorkflow(
        workflow,
        renderRequest
      );
    } catch (error) {
      return {
        ok: false,
        content: `Could not prepare the workflow: ${(error as Error).message}`,
      };
    }

    const task = new AgentComfyUiJobTask(
      this.#services,
      { prompt, workflowName: workflow.name },
      owner
    );

    const pinIds = this.#referencedGraphIds(graphTextForPins, context);
    if (mediaId !== null) {
      pinIds.add(mediaId);
    }
    const pinError = this.#pinReferences(task.id, Array.from(pinIds), context);
    if (pinError !== null) {
      return { ok: false, content: pinError };
    }

    this.#services.taskQueue.add(task);
    return {
      ok: true,
      content: `Job queued: ${task.id}\nkind: comfyui_render\nworkflow: ${workflow.name}\nstatus: queued\nA completion job_event will be forwarded into this conversation's context when it settles; outputs will park in the workspace media store.`,
    };
  }

  #referencedGraphIds(graphText: string, context: IToolContext): Set<string> {
    const handle =
      context.mediaStore ??
      this.#services.agentMediaStore.getChannelHandle(
        context.workspaceChannelId ?? context.channelId
      );
    const ids = new Set<string>([
      ...(context.referencedMediaIds ?? []),
      ...collectMediaStoreReferences(graphText),
    ]);
    const queue = Array.from(ids);
    const visited = new Set<string>();
    while (queue.length > 0) {
      const id = queue.shift();
      if (id === undefined || visited.has(id)) {
        continue;
      }
      visited.add(id);
      const record = handle.map.get(id);
      if (record === undefined) {
        continue;
      }
      for (const nested of collectMediaStoreReferences(
        record.bytes.toString('utf8')
      )) {
        if (!ids.has(nested)) {
          ids.add(nested);
          queue.push(nested);
        }
      }
    }
    return ids;
  }

  #pinReferences(
    jobId: string,
    ids: string[],
    context: IToolContext
  ): string | null {
    if (ids.length === 0) {
      return null;
    }
    const handle =
      context.mediaStore ??
      this.#services.agentMediaStore.getChannelHandle(
        context.workspaceChannelId ?? context.channelId
      );
    for (const id of ids) {
      const pinError = handle.pin(id, jobId);
      if (pinError !== null) {
        handle.unpinByJob(jobId);
        return pinError;
      }
    }
    return null;
  }

  // Deferred expansion (Decision 112): a stored workflow/graph text may itself
  // contain reserved references (for example a base64-load node input). Resolve
  // them here with a bounded nesting depth and output cap.
  #expandDeferredGraph(graphText: string, context: IToolContext): string {
    if (!graphText.includes('{{')) {
      return graphText;
    }
    const handle =
      context.mediaStore ??
      this.#services.agentMediaStore.getChannelHandle(
        context.workspaceChannelId ?? context.channelId
      );
    const reserved = createReservedLookup(handle, context.scratchpad, {
      errorOnMissing: true,
    });
    // Unknown roots are workflow template placeholders (Handlebars
    // {{{ prompt }}} etc.): leave them verbatim for renderWorkflow, while
    // reserved mediaStore/scratchpad references still resolve or error.
    const lookup = (
      path: string[]
    ): { found: boolean; value?: unknown; error?: string } => {
      if (path[0] === 'mediaStore' || path[0] === 'scratchpad') {
        return reserved(path);
      }
      return { found: false };
    };
    try {
      return renderDeferredTemplate(graphText, lookup, {
        strict: true,
        preserveUnknown: true,
      }).output;
    } catch (error) {
      return `Error: Graph template expansion failed: ${(error as Error).message}`;
    }
  }

  async #validateModel(
    model: string,
    context: IToolContext
  ): Promise<string | null> {
    if (this.#services.configurationService.llmModels.includes(model)) {
      return null;
    }
    try {
      const catalog = await new LlmListModelsTool(this.#services).execute(
        {},
        context
      );
      if (!catalog.content.split('\n').some((line) => line.includes(model))) {
        return `Model '${model}' was not found on any configured host.`;
      }
    } catch {
      return `Model '${model}' could not be validated (host catalog unreachable).`;
    }
    return null;
  }
}

export class TaskQueueRemoveTool implements IAgentTool {
  readonly name = 'taskqueue_remove';
  readonly destructive = true;
  readonly description =
    'Remove an owned job from the task queue, or cancel it if it is queued or running. Settled jobs are deleted from the job history; queued jobs cancel immediately; running jobs receive cooperative cancellation (and an owned ComfyUI render is interrupted).';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      job_id: {
        type: 'string',
        description: 'Job id from taskqueue_enqueue or taskqueue_list.',
      },
    },
    required: ['job_id'],
    additionalProperties: false,
  };

  readonly #services: IBotServiceContainer;

  constructor(services: IBotServiceContainer) {
    this.#services = services;
  }

  execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const jobId = safeString(input['job_id']).trim();
    if (jobId.length === 0) {
      return Promise.resolve({
        ok: false,
        content: 'The job_id parameter is required.',
      });
    }

    const queue = this.#services.taskQueue;
    const existing = queue.getJob(jobId);
    if (existing === null) {
      return Promise.resolve({
        ok: false,
        content: `Job '${jobId}' was not found.`,
      });
    }

    const result = queue.removeJob(jobId, ownerFor(context, this.#services));
    if (!result.ok) {
      return Promise.resolve({
        ok: false,
        content: result.error ?? `Could not remove job '${jobId}'.`,
      });
    }

    if (
      existing.status === 'completed' ||
      existing.status === 'failed' ||
      existing.status === 'cancelled'
    ) {
      return Promise.resolve({
        ok: true,
        content: `Removed ${existing.status} job ${jobId} from job history.`,
      });
    }
    if (existing.status === 'queued') {
      return Promise.resolve({
        ok: true,
        content: `Cancelled queued job ${jobId}.`,
      });
    }
    return Promise.resolve({
      ok: true,
      content: `Cancellation requested for running job ${jobId}; it will settle as cancelled.`,
    });
  }
}
