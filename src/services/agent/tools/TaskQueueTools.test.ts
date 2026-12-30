// Tests for the explicit task queue control tools (taskqueue_list,
// taskqueue_enqueue, taskqueue_remove).

import { describe, expect, it, jest } from '@jest/globals';

import { createMockServiceContainer } from '../../../test-utils/mockBotServiceContainer.js';
import { LlmHostFlavor } from '../../clients/llm/enums/LlmHostFlavor.js';
import type { ILlmClient } from '../../clients/llm/ILlmClient.js';
import type { IWorkflow } from '../../clients/media/comfy-ui/models/IWorkflow.js';
import { SerializableRenderRequest } from '../../clients/media/comfy-ui/models/SerializableRenderRequest.js';
import { SupportedFeature } from '../../features/enum/SupportedFeature.js';
import type {
  ITaskQueue,
  ITaskQueueJob,
  ITaskQueueJobFilter,
} from '../../tasks/ITaskQueue.js';
import type { BaseTask, ITaskJobOwner } from '../../tasks/models/BaseTask.js';
import {
  AgentComfyUiJobTask,
  AgentLlmJobTask,
} from '../tasks/AgentJobTasks.js';
import type {
  IAgentMediaStoreHandle,
  IMediaRecord,
  IToolContext,
} from './IAgentTool.js';
import {
  TaskQueueEnqueueTool,
  TaskQueueListTool,
  TaskQueueRemoveTool,
} from './TaskQueueTools.js';

class FakeTaskQueue implements ITaskQueue {
  readonly added: BaseTask<unknown>[] = [];
  readonly jobs = new Map<string, ITaskQueueJob>();
  readonly channels: string[] = [];
  readonly reported: Array<{ jobId: string; resultStoreIds: string[] }> = [];
  readonly listJobsCalls: ITaskQueueJobFilter[] = [];
  readonly removeJobCalls: Array<{
    jobId: string;
    requester: ITaskJobOwner | null | undefined;
  }> = [];
  readonly #settledHandlers: Array<
    (job: ITaskQueueJob, task: BaseTask<unknown>) => void
  > = [];

  get isActive(): boolean {
    return false;
  }

  isChannelActive(_channelName: string): boolean {
    return false;
  }

  hasChannelTasks(_channelName: string): boolean {
    return false;
  }

  hasChannelTaskMatching(
    _channelName: string,
    _predicate: (task: BaseTask<unknown>) => boolean
  ): boolean {
    return false;
  }

  add(task: BaseTask<unknown>): void {
    this.added.push(task);
  }

  listChannels(): string[] {
    return [...this.channels];
  }

  listJobs(filter?: ITaskQueueJobFilter): ITaskQueueJob[] {
    if (filter !== undefined) {
      this.listJobsCalls.push({ ...filter });
    }

    let jobs = Array.from(this.jobs.values()).map((job) => this.#cloneJob(job));
    if (filter !== undefined) {
      jobs = jobs.filter((job) => {
        if (filter.botId !== undefined && job.owner?.botId !== filter.botId) {
          return false;
        }
        if (
          filter.channelId !== undefined &&
          job.owner?.channelId !== filter.channelId
        ) {
          return false;
        }
        if (
          filter.userId !== undefined &&
          job.owner?.userId !== filter.userId
        ) {
          return false;
        }
        if (filter.status !== undefined && job.status !== filter.status) {
          return false;
        }
        return true;
      });
    }

    if (filter?.limit !== undefined && filter.limit >= 0) {
      jobs = jobs.slice(-filter.limit);
    }

    return jobs;
  }

  getJob(jobId: string): ITaskQueueJob | null {
    const job = this.jobs.get(jobId);
    return job === undefined ? null : this.#cloneJob(job);
  }

  removeJob(
    jobId: string,
    requester?: ITaskJobOwner | null
  ): { ok: boolean; error?: string } {
    this.removeJobCalls.push({ jobId, requester });

    const job = this.jobs.get(jobId);
    if (job === undefined) {
      return { ok: false, error: `Job '${jobId}' was not found.` };
    }

    if (requester !== undefined && requester !== null) {
      const owner = job.owner;
      if (
        owner === null ||
        owner.botId !== requester.botId ||
        owner.channelId !== requester.channelId ||
        (requester.userId !== undefined &&
          owner.userId !== undefined &&
          owner.userId !== requester.userId)
      ) {
        return {
          ok: false,
          error: `Job '${jobId}' belongs to another channel or user and cannot be controlled here.`,
        };
      }
    }

    if (
      job.status === 'completed' ||
      job.status === 'failed' ||
      job.status === 'cancelled'
    ) {
      this.jobs.delete(jobId);
      return { ok: true };
    }

    job.cancelRequested = true;
    if (job.status === 'queued') {
      job.status = 'cancelled';
    }
    return { ok: true };
  }

  reportJobResult(jobId: string, resultStoreIds: string[]): void {
    this.reported.push({ jobId, resultStoreIds });
  }

  addJobSettledHandler(
    handler: (job: ITaskQueueJob, task: BaseTask<unknown>) => void
  ): void {
    this.#settledHandlers.push(handler);
  }

  #cloneJob(job: ITaskQueueJob): ITaskQueueJob {
    return {
      ...job,
      owner: job.owner === null ? null : { ...job.owner },
      resultStoreIds: [...job.resultStoreIds],
    };
  }
}

interface ITestFixture {
  services: ReturnType<typeof createMockServiceContainer>;
  queue: FakeTaskQueue;
  workflows: IWorkflow[];
  getWorkflowDefaults: jest.Mock;
  renderWorkflow: jest.Mock;
  renderRequests: SerializableRenderRequest[];
  renderedWorkflows: IWorkflow[];
}

function makeServices(): ITestFixture {
  const services = createMockServiceContainer();
  const queue = new FakeTaskQueue();
  const workflows: IWorkflow[] = [];
  const renderRequests: SerializableRenderRequest[] = [];
  const renderedWorkflows: IWorkflow[] = [];

  const getWorkflowDefaults = jest.fn(
    (_workflow: IWorkflow): SerializableRenderRequest =>
      new SerializableRenderRequest()
  );
  const renderWorkflow = jest.fn(
    (workflow: IWorkflow, request: SerializableRenderRequest): unknown => {
      renderedWorkflows.push(workflow);
      renderRequests.push(request);
      return { rendered: workflow.name };
    }
  );

  services.taskQueue = queue;
  services.workflowService = {
    workflows,
    getWorkflowDefaults,
    renderWorkflow,
  } as never;
  services.comfyUiClient = {
    host: new URL('http://comfy.local'),
    interrupt: jest.fn(() => Promise.resolve()),
  } as never;
  services.llmHostFlavorRegistry = {
    resolve: (): { flavor: LlmHostFlavor; isLocal: boolean } => ({
      flavor: LlmHostFlavor.Generic,
      isLocal: true,
    }),
  } as never;

  return {
    services,
    queue,
    workflows,
    getWorkflowDefaults,
    renderWorkflow,
    renderRequests,
    renderedWorkflows,
  };
}

interface ILlmFixture extends ITestFixture {
  generate: jest.Mock;
}

function makeLlmServices(): ILlmFixture {
  const fixture = makeServices();
  const generate = jest.fn(
    (
      _prompt: string,
      _temperature: number | undefined,
      _options?: Record<string, unknown>
    ): Promise<{ response: { content: string } }> =>
      Promise.resolve({ response: { content: 'Subagent response.' } })
  );
  fixture.services.llmClient = { generate } as unknown as ILlmClient;
  return { ...fixture, generate };
}

function makeContext(overrides: Partial<IToolContext> = {}): IToolContext {
  return {
    services: null as never,
    channelId: 'channel-1',
    guildId: null,
    userId: 'user-1',
    username: 'tester',
    originMessageId: 'message-1',
    mediaRegistry: new Map<string, IMediaRecord>(),
    scratchpad: new Map<string, string>(),
    comfyUiJobs: [],
    ...overrides,
  };
}

function makeMediaContext(
  services: ReturnType<typeof createMockServiceContainer>,
  channelId: string = 'channel-1'
): { context: IToolContext; handle: IAgentMediaStoreHandle } {
  const handle = services.agentMediaStore.getChannelHandle(channelId);
  return {
    context: makeContext({
      channelId,
      mediaRegistry: handle.map,
      mediaStore: handle,
    }),
    handle,
  };
}

function addMedia(
  handle: IAgentMediaStoreHandle,
  id: string,
  payload: string,
  contentType: string = 'image/png',
  filename: string = 'input.png'
): IMediaRecord {
  const record: IMediaRecord = {
    id,
    filename,
    contentType,
    bytes: Buffer.from(payload),
    sourceTool: 'test',
    sourceDetail: {},
  };
  const error = handle.register(record);
  if (error !== null) {
    throw new Error(error);
  }
  return record;
}

function makeJob(
  overrides: Partial<ITaskQueueJob> & { id: string }
): ITaskQueueJob {
  return {
    kind: 'llm_subagent',
    label: 'LLM subagent: test',
    status: 'queued',
    channelName: 'test_channel',
    owner: {
      botId: 'bot-1',
      channelId: 'channel-1',
      userId: 'user-1',
      username: 'tester',
    },
    createdAt: '2026-01-01T00:00:00.000Z',
    attempts: 0,
    resultStoreIds: [],
    cancelRequested: false,
    ...overrides,
  };
}

const expectedOwner = (): ITaskJobOwner => ({
  botId: 'bot-1',
  channelId: 'channel-1',
  workspaceChannelId: 'channel-1',
  userId: 'user-1',
  username: 'tester',
  originMessageId: 'message-1',
  originChannelId: 'channel-1',
  originThreadId: 'channel-1',
});

describe('TaskQueueListTool', () => {
  it('rejects an invalid status filter', async (): Promise<void> => {
    const { services, queue } = makeServices();
    const tool = new TaskQueueListTool(services);

    const result = await tool.execute({ status: 'paused' }, makeContext());

    expect(result).toEqual({
      ok: false,
      content:
        'The status filter must be queued, running, cancelling, completed, failed, or cancelled.',
    });
    expect(queue.listJobsCalls).toHaveLength(0);
  });

  it('reports an empty job list with queue channel names', async (): Promise<void> => {
    const { services, queue } = makeServices();
    const tool = new TaskQueueListTool(services);

    const empty = await tool.execute({}, makeContext());
    expect(empty).toEqual({
      ok: true,
      content:
        'No agent jobs are tracked for this conversation. (Queue channels: none)',
    });
    expect(queue.listJobsCalls[0]).toEqual({
      botId: 'bot-1',
      channelId: 'channel-1',
      limit: 20,
    });

    queue.channels.push('llm_channel', 'media_channel');
    const withChannels = await tool.execute({}, makeContext());
    expect(withChannels).toEqual({
      ok: true,
      content:
        'No agent jobs are tracked for this conversation. (Queue channels: llm_channel, media_channel)',
    });
  });

  it('formats job fields, errors, cancellation requests, and queue channels', async (): Promise<void> => {
    const { services, queue } = makeServices();
    queue.channels.push('test_channel', 'other_channel');
    queue.jobs.set(
      'job-1',
      makeJob({
        id: 'job-1',
        kind: 'llm_subagent',
        label: 'LLM subagent: hi',
        status: 'completed',
        attempts: 1,
        resultStoreIds: ['1', '2'],
      })
    );
    queue.jobs.set(
      'job-2',
      makeJob({
        id: 'job-2',
        kind: 'comfyui_render',
        label: 'ComfyUI render: txt2img/portrait',
        status: 'running',
        attempts: 2,
        error: 'network down',
        cancelRequested: true,
      })
    );
    queue.jobs.set(
      'job-3',
      makeJob({
        id: 'job-3',
        label: 'finished job',
        status: 'completed',
        attempts: 3,
        error: '',
        cancelRequested: true,
      })
    );

    const result = await new TaskQueueListTool(services).execute(
      {},
      makeContext()
    );

    expect(result.ok).toBe(true);
    expect(result.content).toBe(
      [
        'job-1: kind=llm_subagent label=LLM subagent: hi status=completed attempts=1 store=[1, 2]',
        'job-2: kind=comfyui_render label=ComfyUI render: txt2img/portrait status=running attempts=2 store=[] error=network down cancel-requested=true',
        'job-3: kind=llm_subagent label=finished job status=completed attempts=3 store=[]',
        '(Queue channels: test_channel, other_channel)',
      ].join('\n')
    );
  });

  it('filters jobs by status', async (): Promise<void> => {
    const { services, queue } = makeServices();
    queue.jobs.set('job-ok', makeJob({ id: 'job-ok', status: 'completed' }));
    queue.jobs.set(
      'job-failed',
      makeJob({ id: 'job-failed', status: 'failed' })
    );
    queue.jobs.set(
      'job-running',
      makeJob({ id: 'job-running', status: 'running' })
    );

    const result = await new TaskQueueListTool(services).execute(
      { status: 'failed' },
      makeContext()
    );

    expect(result.ok).toBe(true);
    expect(result.content).toContain('job-failed:');
    expect(result.content).not.toContain('job-ok:');
    expect(result.content).not.toContain('job-running:');
    expect(queue.listJobsCalls[0]).toEqual({
      botId: 'bot-1',
      channelId: 'channel-1',
      status: 'failed',
      limit: 20,
    });
  });

  it('scopes job listing to the conversation thread rather than the workspace channel', async (): Promise<void> => {
    const { services, queue } = makeServices();
    queue.jobs.set(
      'job-thread',
      makeJob({
        id: 'job-thread',
        owner: {
          botId: 'bot-1',
          channelId: 'thread-1',
          workspaceChannelId: 'channel-1',
          userId: 'user-1',
          username: 'tester',
        },
      })
    );
    queue.jobs.set(
      'job-other',
      makeJob({
        id: 'job-other',
        owner: {
          botId: 'bot-1',
          channelId: 'thread-2',
          workspaceChannelId: 'channel-1',
          userId: 'user-1',
          username: 'tester',
        },
      })
    );

    const result = await new TaskQueueListTool(services).execute(
      {},
      makeContext({
        channelId: 'thread-1',
        workspaceChannelId: 'channel-1',
        originChannelId: 'channel-1',
      })
    );

    expect(result.ok).toBe(true);
    expect(result.content).toContain('job-thread:');
    expect(result.content).not.toContain('job-other:');
    expect(queue.listJobsCalls[0]).toEqual({
      botId: 'bot-1',
      channelId: 'thread-1',
      limit: 20,
    });
  });

  it('applies the limit and clamps request limits into 1-100 with defaults', async (): Promise<void> => {
    const { services, queue } = makeServices();
    for (const id of ['job-1', 'job-2', 'job-3', 'job-4']) {
      queue.jobs.set(id, makeJob({ id }));
    }
    const tool = new TaskQueueListTool(services);

    const limited = await tool.execute({ limit: 2 }, makeContext());
    expect(limited.content.split('\n')[0]).toContain('job-3:');
    expect(limited.content.split('\n')[1]).toContain('job-4:');
    expect(limited.content).not.toContain('job-1:');
    expect(queue.listJobsCalls[0]?.limit).toBe(2);

    const cases: Array<{ input: unknown; limit: number }> = [
      { input: 0, limit: 1 },
      { input: -5, limit: 1 },
      { input: 500, limit: 100 },
      { input: 3.9, limit: 3 },
      { input: Number.NaN, limit: 20 },
      { input: '5', limit: 20 },
    ];
    for (const testCase of cases) {
      await tool.execute({ limit: testCase.input }, makeContext());
      expect(queue.listJobsCalls[queue.listJobsCalls.length - 1]?.limit).toBe(
        testCase.limit
      );
    }
  });
});

describe('TaskQueueRemoveTool', () => {
  it('requires a non-empty job_id', async (): Promise<void> => {
    const { services, queue } = makeServices();
    const tool = new TaskQueueRemoveTool(services);

    expect(await tool.execute({}, makeContext())).toEqual({
      ok: false,
      content: 'The job_id parameter is required.',
    });
    expect(await tool.execute({ job_id: '   ' }, makeContext())).toEqual({
      ok: false,
      content: 'The job_id parameter is required.',
    });
    expect(queue.removeJobCalls).toHaveLength(0);
  });

  it('reports a missing job', async (): Promise<void> => {
    const { services } = makeServices();
    const result = await new TaskQueueRemoveTool(services).execute(
      { job_id: 'ghost' },
      makeContext()
    );

    expect(result).toEqual({
      ok: false,
      content: "Job 'ghost' was not found.",
    });
  });

  it('passes the channel owner to removeJob and rejects jobs owned by another channel or user', async (): Promise<void> => {
    const { services, queue } = makeServices();
    queue.jobs.set(
      'job-other-channel',
      makeJob({
        id: 'job-other-channel',
        owner: {
          botId: 'bot-1',
          channelId: 'channel-2',
          userId: 'user-1',
          username: 'tester',
        },
      })
    );
    queue.jobs.set(
      'job-other-user',
      makeJob({
        id: 'job-other-user',
        owner: {
          botId: 'bot-1',
          channelId: 'channel-1',
          userId: 'user-2',
          username: 'other',
        },
      })
    );
    const tool = new TaskQueueRemoveTool(services);

    const otherChannel = await tool.execute(
      { job_id: 'job-other-channel' },
      makeContext()
    );
    expect(otherChannel).toEqual({
      ok: false,
      content:
        "Job 'job-other-channel' belongs to another channel or user and cannot be controlled here.",
    });
    expect(queue.jobs.has('job-other-channel')).toBe(true);

    const otherUser = await tool.execute(
      { job_id: 'job-other-user' },
      makeContext()
    );
    expect(otherUser).toEqual({
      ok: false,
      content:
        "Job 'job-other-user' belongs to another channel or user and cannot be controlled here.",
    });
    expect(queue.removeJobCalls[0]).toEqual({
      jobId: 'job-other-channel',
      requester: expectedOwner(),
    });
  });

  it.each(['completed', 'failed', 'cancelled'] as const)(
    'deletes a settled %s job from history',
    async (status): Promise<void> => {
      const { services, queue } = makeServices();
      const id = `job-${status}`;
      queue.jobs.set(id, makeJob({ id, status }));

      const result = await new TaskQueueRemoveTool(services).execute(
        { job_id: id },
        makeContext()
      );

      expect(result).toEqual({
        ok: true,
        content: `Removed ${status} job ${id} from job history.`,
      });
      expect(queue.jobs.has(id)).toBe(false);
    }
  );

  it('cancels a queued job and reports cancellation', async (): Promise<void> => {
    const { services, queue } = makeServices();
    queue.jobs.set(
      'job-queued',
      makeJob({ id: 'job-queued', status: 'queued' })
    );

    const result = await new TaskQueueRemoveTool(services).execute(
      { job_id: 'job-queued' },
      makeContext()
    );

    expect(result).toEqual({
      ok: true,
      content: 'Cancelled queued job job-queued.',
    });
    expect(queue.jobs.get('job-queued')?.status).toBe('cancelled');
    expect(queue.jobs.get('job-queued')?.cancelRequested).toBe(true);
  });

  it('requests cancellation for a running job', async (): Promise<void> => {
    const { services, queue } = makeServices();
    queue.jobs.set(
      'job-running',
      makeJob({ id: 'job-running', status: 'running' })
    );

    const result = await new TaskQueueRemoveTool(services).execute(
      { job_id: 'job-running' },
      makeContext()
    );

    expect(result).toEqual({
      ok: true,
      content:
        'Cancellation requested for running job job-running; it will settle as cancelled.',
    });
    expect(queue.jobs.get('job-running')?.cancelRequested).toBe(true);
  });

  it('falls back to a generic message when removeJob fails without an error', async (): Promise<void> => {
    const { services, queue } = makeServices();
    queue.jobs.set('job-x', makeJob({ id: 'job-x' }));
    jest.spyOn(queue, 'removeJob').mockReturnValue({ ok: false });

    const result = await new TaskQueueRemoveTool(services).execute(
      { job_id: 'job-x' },
      makeContext()
    );

    expect(result).toEqual({
      ok: false,
      content: "Could not remove job 'job-x'.",
    });
  });
});

describe('TaskQueueEnqueueTool', () => {
  it('validates the kind parameter', async (): Promise<void> => {
    const { services, queue } = makeServices();
    const tool = new TaskQueueEnqueueTool(services);
    const context = makeContext();

    expect(await tool.execute({}, context)).toEqual({
      ok: false,
      content: 'The kind parameter must be "comfyui_render" or "llm_subagent".',
    });
    expect(await tool.execute({ kind: 'video' }, context)).toEqual({
      ok: false,
      content: 'The kind parameter must be "comfyui_render" or "llm_subagent".',
    });
    expect(queue.added).toHaveLength(0);
  });

  describe('llm_subagent', () => {
    it('requires a non-empty prompt', async (): Promise<void> => {
      const { services, queue } = makeServices();
      const tool = new TaskQueueEnqueueTool(services);
      const context = makeContext();

      expect(await tool.execute({ kind: 'llm_subagent' }, context)).toEqual({
        ok: false,
        content: 'The prompt parameter is required for llm_subagent.',
      });
      expect(
        await tool.execute({ kind: 'llm_subagent', prompt: '   ' }, context)
      ).toEqual({
        ok: false,
        content: 'The prompt parameter is required for llm_subagent.',
      });
      expect(queue.added).toHaveLength(0);
    });

    it('queues a trimmed prompt with owner metadata and default model/temperature', async (): Promise<void> => {
      const { services, queue, generate } = makeLlmServices();
      const tool = new TaskQueueEnqueueTool(services);

      const result = await tool.execute(
        { kind: 'llm_subagent', prompt: '  Summarize this  ' },
        makeContext()
      );

      expect(result.ok).toBe(true);
      expect(queue.added).toHaveLength(1);
      const task = queue.added[0];
      expect(task).toBeInstanceOf(AgentLlmJobTask);
      expect(task.jobKind).toBe('llm_subagent');
      expect(task.jobLabel).toBe('LLM subagent: Summarize this');
      expect(task.jobOwner).toEqual(expectedOwner());
      expect(result.content).toContain(`Job queued: ${task.id}`);
      expect(result.content).toContain(
        "kind: llm_subagent\nstatus: queued\nA completion job_event will be forwarded into this conversation's context when it settles; outputs will park in the workspace media store."
      );

      await task.process();
      expect(generate).toHaveBeenCalledWith(
        'Summarize this',
        undefined,
        expect.objectContaining({ signal: expect.anything() })
      );
    });

    it('stamps conversation and workspace ids separately for thread jobs', async (): Promise<void> => {
      const { services, queue } = makeLlmServices();
      const tool = new TaskQueueEnqueueTool(services);

      const result = await tool.execute(
        { kind: 'llm_subagent', prompt: 'Hi' },
        makeContext({
          channelId: 'thread-1',
          workspaceChannelId: 'channel-1',
          originChannelId: 'channel-1',
        })
      );

      expect(result.ok).toBe(true);
      const task = queue.added[0];
      expect(task.jobOwner).toMatchObject({
        channelId: 'thread-1',
        workspaceChannelId: 'channel-1',
        originThreadId: 'thread-1',
        originChannelId: 'channel-1',
      });
    });

    it('passes a validated configured-pool model and temperature to the queued task', async (): Promise<void> => {
      const { services, queue, generate } = makeLlmServices();
      services.configurationService.llmModels = ['custom-model'];
      const tool = new TaskQueueEnqueueTool(services);

      const result = await tool.execute(
        {
          kind: 'llm_subagent',
          prompt: 'Hi',
          model: 'custom-model',
          temperature: 0.4,
        },
        makeContext()
      );

      expect(result.ok).toBe(true);
      const task = queue.added[0];
      expect(task).toBeInstanceOf(AgentLlmJobTask);
      await task.process();
      expect(generate).toHaveBeenCalledWith(
        'Hi',
        0.4,
        expect.objectContaining({ model: 'custom-model' })
      );
    });

    it('rejects a model not present in config or host catalogs', async (): Promise<void> => {
      const { services, queue } = makeServices();
      services.configurationService.llmModels = ['pool-model'];
      const tool = new TaskQueueEnqueueTool(services);

      const result = await tool.execute(
        { kind: 'llm_subagent', prompt: 'Hi', model: 'ghost-model' },
        makeContext()
      );

      expect(result).toEqual({
        ok: false,
        content: "Model 'ghost-model' was not found on any configured host.",
      });
      expect(queue.added).toHaveLength(0);
    });

    it('validates a model from a configured host catalog', async (): Promise<void> => {
      const { services, queue } = makeServices();
      services.configurationService.llmHosts = [
        {
          url: new URL('http://llm.test/v1'),
          token: null,
          isLocal: true,
        },
      ];
      const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: true,
        json: (): Promise<{ data: Array<{ id: string }> }> =>
          Promise.resolve({ data: [{ id: 'catalog-model' }] }),
      } as unknown as Response);

      try {
        const result = await new TaskQueueEnqueueTool(services).execute(
          { kind: 'llm_subagent', prompt: 'Hi', model: 'catalog-model' },
          makeContext()
        );

        expect(result.ok).toBe(true);
        expect(queue.added).toHaveLength(1);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it('rejects a model when the host catalog cannot be queried', async (): Promise<void> => {
      const { services, queue } = makeServices();
      services.configurationService.llmModels = [];
      services.configurationService.llmHosts = null as never;

      const result = await new TaskQueueEnqueueTool(services).execute(
        { kind: 'llm_subagent', prompt: 'Hi', model: 'unchecked-model' },
        makeContext()
      );

      expect(result).toEqual({
        ok: false,
        content:
          "Model 'unchecked-model' could not be validated (host catalog unreachable).",
      });
      expect(queue.added).toHaveLength(0);
    });
  });

  describe('comfyui_render', () => {
    it('requires a workflow name, workflow JSON, or graph JSON', async (): Promise<void> => {
      const { services, queue } = makeServices();
      const result = await new TaskQueueEnqueueTool(services).execute(
        { kind: 'comfyui_render' },
        makeContext()
      );

      expect(result).toEqual({
        ok: false,
        content:
          'Provide a catalog workflow name, workflow JSON, or graph JSON.',
      });
      expect(queue.added).toHaveLength(0);
    });

    it('enqueues a catalog workflow using defaults and config overrides', async (): Promise<void> => {
      const {
        services,
        queue,
        workflows,
        getWorkflowDefaults,
        renderWorkflow,
        renderRequests,
      } = makeServices();
      const catalogWorkflow: IWorkflow = {
        name: 'txt2img/portrait',
        type: SupportedFeature.Txt2Img,
        workflowString: '{"nodes":{}}',
      };
      workflows.push(catalogWorkflow);
      const defaults = new SerializableRenderRequest();
      defaults.prompt = 'default prompt';
      defaults.workflow = 'default-workflow';
      defaults.seed = 1;
      defaults.width = 256;
      defaults.height = 256;
      defaults.steps = 10;
      defaults.cfgScale = 5;
      getWorkflowDefaults.mockReturnValue(defaults);

      const result = await new TaskQueueEnqueueTool(services).execute(
        {
          kind: 'comfyui_render',
          workflow: 'txt2img/portrait',
          prompt: 'a cat',
          seed: 42,
          width: 512,
          height: 768,
          steps: 25,
          cfgScale: 7.5,
        },
        makeContext()
      );

      expect(result.ok).toBe(true);
      expect(getWorkflowDefaults).toHaveBeenCalledWith(catalogWorkflow);
      expect(renderWorkflow).toHaveBeenCalledTimes(1);
      expect(renderWorkflow).toHaveBeenCalledWith(catalogWorkflow, defaults);
      expect(renderRequests[0]).toMatchObject({
        workflow: 'txt2img/portrait',
        prompt: 'a cat',
        seed: 42,
        width: 512,
        height: 768,
        steps: 25,
        cfgScale: 7.5,
      });
      expect(queue.added).toHaveLength(1);
      const task = queue.added[0];
      expect(task).toBeInstanceOf(AgentComfyUiJobTask);
      expect(task.jobKind).toBe('comfyui_render');
      expect(task.jobLabel).toBe('ComfyUI render: txt2img/portrait');
      expect(task.jobOwner).toEqual(expectedOwner());
      expect(result.content).toContain(`Job queued: ${task.id}`);
      expect(result.content).toContain(
        'kind: comfyui_render\nworkflow: txt2img/portrait\nstatus: queued\n'
      );
    });

    it('rejects an unknown catalog workflow', async (): Promise<void> => {
      const { services, queue, getWorkflowDefaults, renderWorkflow } =
        makeServices();
      const result = await new TaskQueueEnqueueTool(services).execute(
        { kind: 'comfyui_render', workflow: 'missing/flow' },
        makeContext()
      );

      expect(result).toEqual({
        ok: false,
        content: "Workflow 'missing/flow' was not found in the catalog.",
      });
      expect(getWorkflowDefaults).not.toHaveBeenCalled();
      expect(renderWorkflow).not.toHaveBeenCalled();
      expect(queue.added).toHaveLength(0);
    });

    it('accepts inline graph JSON as an adhoc workflow and substitutes ${prompt}', async (): Promise<void> => {
      const {
        services,
        queue,
        getWorkflowDefaults,
        renderWorkflow,
        renderedWorkflows,
        renderRequests,
      } = makeServices();

      const result = await new TaskQueueEnqueueTool(services).execute(
        {
          kind: 'comfyui_render',
          graph: '{"nodes":{"text":"${prompt}"}}',
          prompt: 'a cat',
          seed: 7,
        },
        makeContext()
      );

      expect(result.ok).toBe(true);
      expect(getWorkflowDefaults).not.toHaveBeenCalled();
      expect(renderWorkflow).toHaveBeenCalledTimes(1);
      expect(renderedWorkflows[0]).toEqual({
        name: 'agent/adhoc-graph',
        type: SupportedFeature.Txt2Img,
        workflowString: '{"nodes":{"text":"a cat"}}',
      });
      expect(renderRequests[0]?.prompt).toBe('a cat');
      expect(renderRequests[0]?.seed).toBe(7);
      expect(queue.added).toHaveLength(1);
      expect(queue.added[0]).toBeInstanceOf(AgentComfyUiJobTask);
      expect(result.content).toContain('workflow: agent/adhoc-graph');
    });

    it('treats a workflow parameter containing JSON text as an adhoc graph', async (): Promise<void> => {
      const { services, renderWorkflow, renderedWorkflows } = makeServices();

      const result = await new TaskQueueEnqueueTool(services).execute(
        { kind: 'comfyui_render', workflow: '  {"nodes":{}}  ' },
        makeContext()
      );

      expect(result.ok).toBe(true);
      expect(renderWorkflow).toHaveBeenCalledTimes(1);
      expect(renderedWorkflows[0]).toEqual({
        name: 'agent/adhoc-graph',
        type: SupportedFeature.Txt2Img,
        workflowString: '{"nodes":{}}',
      });
    });

    it('rejects invalid graph JSON', async (): Promise<void> => {
      const { services, queue, renderWorkflow } = makeServices();

      const result = await new TaskQueueEnqueueTool(services).execute(
        { kind: 'comfyui_render', graph: '{not-json' },
        makeContext()
      );

      expect(result.ok).toBe(false);
      expect(result.content).toMatch(/^Graph JSON is invalid: /);
      expect(renderWorkflow).not.toHaveBeenCalled();
      expect(queue.added).toHaveLength(0);
    });

    it('expands deferred mustache references in a stored graph and nested media references', async (): Promise<void> => {
      const { services, renderWorkflow, renderedWorkflows } = makeServices();
      const { context, handle } = makeMediaContext(services);
      addMedia(
        handle,
        '1',
        '{"nodes":{"load":"{{ mediaStore.2.base64 }}"}}',
        'text/plain',
        'graph.json'
      );
      addMedia(handle, '2', 'HELLO');

      const result = await new TaskQueueEnqueueTool(services).execute(
        { kind: 'comfyui_render', graph: '{{ mediaStore.1.text }}' },
        context
      );

      expect(result.ok).toBe(true);
      expect(renderWorkflow).toHaveBeenCalledTimes(1);
      expect(renderedWorkflows[0]).toEqual({
        name: 'agent/adhoc-graph',
        type: SupportedFeature.Txt2Img,
        workflowString: '{"nodes":{"load":"SEVMTE8="}}',
      });
      expect(handle.isPinned('1')).toBe(true);
      expect(handle.isPinned('2')).toBe(true);
    });

    it('preserves Handlebars workflow placeholders while expanding stored media references', async (): Promise<void> => {
      const { services, renderWorkflow, renderedWorkflows } = makeServices();
      const { context, handle } = makeMediaContext(services);
      addMedia(handle, '1', 'HELLO');

      const graph =
        '{"nodes":{"load":"{{ mediaStore.1.base64 }}","image":"{{{ image }}}","text":"{{{ prompt }}}"}}';
      const result = await new TaskQueueEnqueueTool(services).execute(
        { kind: 'comfyui_render', graph },
        context
      );

      expect(result.ok).toBe(true);
      expect(renderWorkflow).toHaveBeenCalledTimes(1);
      expect(renderedWorkflows[0]).toEqual({
        name: 'agent/adhoc-graph',
        type: SupportedFeature.Txt2Img,
        workflowString:
          '{"nodes":{"load":"SEVMTE8=","image":"{{{ image }}}","text":"{{{ prompt }}}"}}',
      });
      expect(handle.isPinned('1')).toBe(true);
    });

    it('keeps enqueue workflow/graph parameters raw for the loop template pass', () => {
      expect(new TaskQueueEnqueueTool({} as never).rawParameters).toEqual([
        'graph',
        'workflow',
      ]);
    });

    it('reports deferred graph template expansion errors', async (): Promise<void> => {
      const { services, queue, renderWorkflow } = makeServices();
      const { context } = makeMediaContext(services);

      const result = await new TaskQueueEnqueueTool(services).execute(
        {
          kind: 'comfyui_render',
          graph: '{"nodes":{"load":"{{ mediaStore.999.text }}"}}',
        },
        context
      );

      expect(result.ok).toBe(false);
      expect(result.content).toContain(
        'Error: Graph template expansion failed:'
      );
      expect(result.content).toContain('Media id 999 is not held in memory');
      expect(renderWorkflow).not.toHaveBeenCalled();
      expect(queue.added).toHaveLength(0);
    });

    it('binds a media_id as a base64 image input and pins it to the queued job', async (): Promise<void> => {
      const { services, queue, renderRequests } = makeServices();
      const { context, handle } = makeMediaContext(services);
      addMedia(handle, '7', 'IMG');

      const result = await new TaskQueueEnqueueTool(services).execute(
        { kind: 'comfyui_render', graph: '{"nodes":{}}', media_id: '7' },
        context
      );

      expect(result.ok).toBe(true);
      expect(renderRequests[0]?.image).toBe(
        Buffer.from('IMG').toString('base64')
      );
      expect(handle.isPinned('7')).toBe(true);
      const task = queue.added[0];
      expect(result.content).toContain(`Job queued: ${task.id}`);
      const release = handle.release('7');
      expect(release.ok).toBe(false);
      expect(release.error).toContain(task.id);
    });

    it('rejects a missing media_id', async (): Promise<void> => {
      const { services, queue, renderWorkflow } = makeServices();
      const { context } = makeMediaContext(services);

      const result = await new TaskQueueEnqueueTool(services).execute(
        { kind: 'comfyui_render', graph: '{"nodes":{}}', media_id: 'missing' },
        context
      );

      expect(result).toEqual({
        ok: false,
        content: "Media id 'missing' is not held in memory (see media_list).",
      });
      expect(renderWorkflow).not.toHaveBeenCalled();
      expect(queue.added).toHaveLength(0);
    });

    it('surfaces a pin error when the media record is absent from the persistent store', async (): Promise<void> => {
      const { services, queue } = makeServices();
      const context = makeContext();
      context.mediaRegistry.set('bare', {
        id: 'bare',
        filename: 'input.png',
        contentType: 'image/png',
        bytes: Buffer.from('IMG'),
        sourceTool: 'test',
        sourceDetail: {},
      });

      const result = await new TaskQueueEnqueueTool(services).execute(
        { kind: 'comfyui_render', graph: '{"nodes":{}}', media_id: 'bare' },
        context
      );

      expect(result).toEqual({
        ok: false,
        content: 'Media id bare is not held in memory (see media_list).',
      });
      expect(queue.added).toHaveLength(0);
    });

    it('reports workflow preparation errors', async (): Promise<void> => {
      const { services, queue, renderWorkflow } = makeServices();
      renderWorkflow.mockImplementation((): never => {
        throw new Error('render boom');
      });

      const result = await new TaskQueueEnqueueTool(services).execute(
        { kind: 'comfyui_render', graph: '{"nodes":{}}' },
        makeContext()
      );

      expect(result).toEqual({
        ok: false,
        content: 'Could not prepare the workflow: render boom',
      });
      expect(queue.added).toHaveLength(0);
    });
  });
});
