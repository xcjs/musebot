import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';

import {
  createMockGlobalContainer,
  createMockLogger,
  createMockPostProcessor,
  createMockServiceContainer,
  MockContainer,
  MockGlobalContainer,
} from '../../test-utils/mockBotServiceContainer.js';
import type { IConfigurationService } from '../environment-settings/IConfigurationService.js';
import type { ILogger } from '../ILogger.js';
import type { ITaskChannelPostProcessor } from '../parallelization/ITaskChannelPostProcessor.js';
import { TaskStatus } from './enums/TaskStatus.js';
import type { ITaskQueueJob } from './ITaskQueue.js';
import { BaseTask, ITaskJobOwner } from './models/BaseTask.js';
import { TaskQueue } from './TaskQueue.js';
import { TerminalTaskError } from './TerminalTaskError.js';

class JobMockTask extends BaseTask<unknown> {
  readonly #taskChannelName: string;
  readonly #processMock: () => Promise<void>;

  constructor(
    services: MockContainer,
    taskChannelName: string,
    options: {
      jobKind?: string | null;
      jobLabel?: string | null;
      owner?: ITaskJobOwner | null;
    } = {},
    processMock?: () => Promise<void>
  ) {
    super(services);
    this.#taskChannelName = taskChannelName;
    this.#processMock = processMock ?? ((): Promise<void> => Promise.resolve());
    this.jobKind = options.jobKind ?? null;
    this.jobLabel = options.jobLabel ?? null;
    this.jobOwner = options.owner ?? null;
  }

  get taskChannel(): string {
    return this.#taskChannelName;
  }

  override process(): Promise<void> {
    return this.#processMock();
  }
}

interface IDeferred {
  promise: Promise<void>;
  resolve: () => void;
}

function createDeferred(): IDeferred {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const drainMicrotasks = async (): Promise<void> => {
  for (let i = 0; i < 200; i++) {
    await Promise.resolve();
  }
};

describe('TaskQueue job APIs', () => {
  let mockGlobalServices: MockGlobalContainer;
  let mockBotServices: MockContainer;
  let mockLogger: jest.Mocked<ILogger>;
  let mockPostProcessor: jest.Mocked<ITaskChannelPostProcessor>;

  const owner: ITaskJobOwner = {
    botId: 'bot-1',
    channelId: 'channel-a',
    userId: 'user-1',
    username: 'Tester',
  };

  function createBotServices(
    overrides: Partial<IConfigurationService> = {}
  ): MockContainer {
    const base = createMockServiceContainer({
      logger: mockLogger,
      postProcessor: mockPostProcessor,
    });
    const configurationService = {
      ...base.configurationService,
      ...overrides,
    } as IConfigurationService;
    return createMockServiceContainer({
      logger: mockLogger,
      postProcessor: mockPostProcessor,
      configurationService,
    });
  }

  beforeEach((): void => {
    mockLogger = createMockLogger();
    mockPostProcessor = createMockPostProcessor();
    mockGlobalServices = createMockGlobalContainer({
      logger: mockLogger,
      postProcessor: mockPostProcessor,
    });
    mockBotServices = createMockServiceContainer({
      logger: mockLogger,
      postProcessor: mockPostProcessor,
    });
    jest.useFakeTimers();
  });

  afterEach((): void => {
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  describe('job registration', () => {
    it('registers a job on add only when jobKind is set', async (): Promise<void> => {
      const queue = new TaskQueue(mockGlobalServices);
      const unregistered = new JobMockTask(mockBotServices, 'internal', {});
      queue.add(unregistered);
      await drainMicrotasks();

      expect(queue.getJob(unregistered.id)).toBeNull();
      expect(queue.listJobs()).toEqual([]);
      expect(queue.listChannels()).toEqual(['internal']);

      const blockerDeferred = createDeferred();
      const blocker = new JobMockTask(
        mockBotServices,
        'shared',
        {},
        () => blockerDeferred.promise
      );
      queue.add(blocker);

      const job = new JobMockTask(mockBotServices, 'shared', {
        jobKind: 'llm_subagent',
        jobLabel: 'LLM subagent: test',
        owner,
      });
      queue.add(job);

      expect(queue.getJob(job.id)).toEqual({
        id: job.id,
        kind: 'llm_subagent',
        label: 'LLM subagent: test',
        status: 'queued',
        channelName: 'shared',
        owner,
        createdAt: job.createdTime.toISOString(),
        attempts: 0,
        resultStoreIds: [],
        cancelRequested: false,
      });

      const fallbackLabelJob = new JobMockTask(mockBotServices, 'shared', {
        jobKind: 'comfyui_render',
        owner,
      });
      queue.add(fallbackLabelJob);

      expect(queue.getJob(fallbackLabelJob.id)?.label).toBe('comfyui_render');
      expect(queue.listChannels()).toEqual(['internal', 'shared']);

      const returnedJob = queue.getJob(job.id);
      expect(returnedJob).not.toBeNull();
      returnedJob?.resultStoreIds.push('mutated-id');
      if (returnedJob?.owner !== null && returnedJob?.owner !== undefined) {
        returnedJob.owner.channelId = 'mutated-channel';
      }
      expect(queue.getJob(job.id)?.resultStoreIds).toEqual([]);
      expect(queue.getJob(job.id)?.owner?.channelId).toBe(owner.channelId);
      expect(queue.getJob('missing-job')).toBeNull();

      blockerDeferred.resolve();
      await drainMicrotasks();
    });
  });

  describe('listChannels() and listJobs()', () => {
    it('returns channel names and filters jobs by owner, status, and limit', async (): Promise<void> => {
      const queue = new TaskQueue(mockGlobalServices);
      const ownerA: ITaskJobOwner = {
        botId: 'bot-1',
        channelId: 'channel-a',
        userId: 'user-1',
        username: 'One',
      };
      const ownerB: ITaskJobOwner = {
        botId: 'bot-1',
        channelId: 'channel-a',
        userId: 'user-2',
        username: 'Two',
      };
      const ownerC: ITaskJobOwner = {
        botId: 'bot-1',
        channelId: 'channel-b',
        userId: 'user-1',
        username: 'One',
      };
      const ownerD: ITaskJobOwner = {
        botId: 'bot-2',
        channelId: 'channel-a',
        userId: 'user-1',
        username: 'One',
      };

      const jobA = new JobMockTask(mockBotServices, 'shared', {
        jobKind: 'llm_subagent',
        owner: ownerA,
      });
      const jobB = new JobMockTask(
        mockBotServices,
        'shared',
        { jobKind: 'comfyui_render', owner: ownerB },
        (): Promise<void> =>
          Promise.reject(new TerminalTaskError('render failed'))
      );
      const jobC = new JobMockTask(mockBotServices, 'other', {
        jobKind: 'llm_subagent',
        owner: ownerC,
      });
      queue.add(jobA);
      await drainMicrotasks();
      queue.add(jobB);
      await drainMicrotasks();
      queue.add(jobC);
      await drainMicrotasks();

      const deferredD = createDeferred();
      const jobD = new JobMockTask(
        mockBotServices,
        'third',
        { jobKind: 'comfyui_render', owner: ownerD },
        () => deferredD.promise
      );
      queue.add(jobD);
      await drainMicrotasks();

      const ids = (filter?: Parameters<TaskQueue['listJobs']>[0]): string[] =>
        queue.listJobs(filter).map((job) => job.id);

      expect(queue.listChannels()).toEqual(['shared', 'other', 'third']);
      expect(ids()).toEqual([jobA.id, jobB.id, jobC.id, jobD.id]);
      expect(ids({ botId: 'bot-1' })).toEqual([jobA.id, jobB.id, jobC.id]);
      expect(ids({ channelId: 'channel-a' })).toEqual([
        jobA.id,
        jobB.id,
        jobD.id,
      ]);
      expect(ids({ userId: 'user-1' })).toEqual([jobA.id, jobC.id, jobD.id]);
      expect(
        ids({ botId: 'bot-1', channelId: 'channel-a', userId: 'user-1' })
      ).toEqual([jobA.id]);
      expect(ids({ status: 'completed' })).toEqual([jobA.id, jobC.id]);
      expect(ids({ status: 'failed' })).toEqual([jobB.id]);
      expect(ids({ status: 'running' })).toEqual([jobD.id]);
      expect(ids({ status: 'queued' })).toEqual([]);
      expect(ids({ limit: 2 })).toEqual([jobC.id, jobD.id]);
      expect(ids({ botId: 'bot-1', limit: 1 })).toEqual([jobC.id]);

      expect(queue.getJob(jobB.id)).toMatchObject({
        status: 'failed',
        error: 'render failed',
      });
      expect(queue.getJob(jobD.id)).toMatchObject({
        status: 'running',
        attempts: 1,
      });

      deferredD.resolve();
      await drainMicrotasks();
    });
  });

  describe('removeJob()', () => {
    it('refuses jobs owned by another bot, channel, or user', async (): Promise<void> => {
      const queue = new TaskQueue(mockGlobalServices);
      const task = new JobMockTask(mockBotServices, 'shared', {
        jobKind: 'llm_subagent',
        owner,
      });
      queue.add(task);
      await drainMicrotasks();

      const refusal = `Job '${task.id}' belongs to another channel or user and cannot be controlled here.`;
      expect(
        queue.removeJob(task.id, {
          botId: 'bot-2',
          channelId: 'channel-a',
          userId: 'user-1',
        })
      ).toEqual({ ok: false, error: refusal });
      expect(
        queue.removeJob(task.id, {
          botId: 'bot-1',
          channelId: 'channel-b',
          userId: 'user-1',
        })
      ).toEqual({ ok: false, error: refusal });
      expect(
        queue.removeJob(task.id, {
          botId: 'bot-1',
          channelId: 'channel-a',
          userId: 'user-2',
        })
      ).toEqual({ ok: false, error: refusal });
      expect(queue.getJob(task.id)).not.toBeNull();

      const ownerless = new JobMockTask(mockBotServices, 'shared', {
        jobKind: 'llm_subagent',
        owner: null,
      });
      queue.add(ownerless);
      await drainMicrotasks();
      expect(queue.removeJob(ownerless.id, owner)).toEqual({
        ok: false,
        error: `Job '${ownerless.id}' belongs to another channel or user and cannot be controlled here.`,
      });

      expect(queue.removeJob(task.id, owner)).toEqual({ ok: true });
      expect(queue.getJob(task.id)).toBeNull();
      expect(queue.removeJob(task.id, owner)).toEqual({
        ok: false,
        error: `Job '${task.id}' was not found.`,
      });
    });

    it('cancels a queued job immediately and records its cancellation settlement', async (): Promise<void> => {
      const queue = new TaskQueue(mockGlobalServices);
      const handler =
        jest.fn<(job: ITaskQueueJob, task: BaseTask<unknown>) => void>();
      queue.addJobSettledHandler(handler);

      const blockerDeferred = createDeferred();
      const blocker = new JobMockTask(
        mockBotServices,
        'shared',
        {},
        () => blockerDeferred.promise
      );
      queue.add(blocker);
      const queuedTask = new JobMockTask(mockBotServices, 'shared', {
        jobKind: 'llm_subagent',
        owner,
      });
      queue.add(queuedTask);

      expect(queue.getJob(queuedTask.id)?.status).toBe('queued');
      expect(queue.listJobs({ status: 'queued' }).map((job) => job.id)).toEqual(
        [queuedTask.id]
      );
      expect(queue.removeJob(queuedTask.id, owner)).toEqual({ ok: true });

      expect(queuedTask.taskStatus).toBe(TaskStatus.Cancelled);
      const cancelled = queue.getJob(queuedTask.id);
      expect(cancelled).toMatchObject({
        status: 'cancelled',
        cancelRequested: true,
      });
      expect(cancelled?.finishedAt).toBeDefined();
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler.mock.calls[0]?.[0]).toMatchObject({
        id: queuedTask.id,
        status: 'cancelled',
        cancelRequested: true,
      });
      expect(handler.mock.calls[0]?.[1]).toBe(queuedTask);
      expect(
        queue.hasChannelTaskMatching(
          'shared',
          (queuedTaskMatch) => queuedTaskMatch.id === queuedTask.id
        )
      ).toBe(false);

      expect(queue.removeJob(queuedTask.id, owner)).toEqual({ ok: true });
      expect(queue.getJob(queuedTask.id)).toBeNull();

      blockerDeferred.resolve();
      await drainMicrotasks();
    });

    it('cancels a running job cooperatively and settles it as cancelled once it finishes', async (): Promise<void> => {
      const queue = new TaskQueue(mockGlobalServices);
      const handler =
        jest.fn<(job: ITaskQueueJob, task: BaseTask<unknown>) => void>();
      queue.addJobSettledHandler(handler);

      const deferred = createDeferred();
      const onCancel = jest.fn<() => void>();
      const task = new JobMockTask(
        mockBotServices,
        'shared',
        { jobKind: 'comfyui_render', owner },
        () => deferred.promise
      );
      task.onCancel = onCancel;
      queue.add(task);
      await drainMicrotasks();

      expect(queue.getJob(task.id)).toMatchObject({
        status: 'running',
        attempts: 1,
      });
      expect(queue.removeJob(task.id, owner)).toEqual({ ok: true });
      expect(task.isCancelRequested).toBe(true);
      expect(task.abortSignal.aborted).toBe(true);
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(queue.getJob(task.id)).toMatchObject({
        status: 'cancelling',
        cancelRequested: true,
      });
      expect(handler).not.toHaveBeenCalled();

      deferred.resolve();
      await drainMicrotasks();

      expect(task.taskStatus).toBe(TaskStatus.Cancelled);
      expect(queue.getJob(task.id)).toMatchObject({
        status: 'cancelled',
        cancelRequested: true,
      });
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler.mock.calls[0]?.[0]).toMatchObject({
        id: task.id,
        status: 'cancelled',
        cancelRequested: true,
      });
    });

    it('does not retry a rejected running job when cancellation was requested', async (): Promise<void> => {
      const queue = new TaskQueue(mockGlobalServices);
      let rejectProcess!: (error: Error) => void;
      const processPromise = new Promise<void>((_, reject) => {
        rejectProcess = reject;
      });
      const task = new JobMockTask(
        mockBotServices,
        'shared',
        { jobKind: 'comfyui_render', owner },
        () => processPromise
      );
      queue.add(task);
      await drainMicrotasks();

      expect(queue.removeJob(task.id, owner)).toEqual({ ok: true });
      rejectProcess(new Error('interrupted'));
      await drainMicrotasks();

      expect(task.taskStatus).toBe(TaskStatus.Cancelled);
      expect(queue.getJob(task.id)).toMatchObject({
        status: 'cancelled',
        cancelRequested: true,
        attempts: 1,
      });
    });
  });

  describe('reportJobResult()', () => {
    it('deduplicates reported result store ids and ignores unknown jobs', async (): Promise<void> => {
      const queue = new TaskQueue(mockGlobalServices);
      const deferred = createDeferred();
      const task = new JobMockTask(
        mockBotServices,
        'shared',
        { jobKind: 'llm_subagent', owner },
        () => deferred.promise
      );
      queue.add(task);

      queue.reportJobResult(task.id, ['1', '2']);
      queue.reportJobResult(task.id, ['2', '3', '1']);
      queue.reportJobResult('missing-job', ['9']);

      expect(queue.getJob(task.id)?.resultStoreIds).toEqual(['1', '2', '3']);
      expect(task.jobResultStoreIds).toEqual(['1', '2', '3']);

      deferred.resolve();
      await drainMicrotasks();

      expect(queue.getJob(task.id)).toMatchObject({
        status: 'completed',
        resultStoreIds: ['1', '2', '3'],
      });
    });
  });

  describe('job settlement handlers', () => {
    it('invokes handlers with an isolated settlement snapshot and the task', async (): Promise<void> => {
      const queue = new TaskQueue(mockGlobalServices);
      const handler =
        jest.fn<(job: ITaskQueueJob, task: BaseTask<unknown>) => void>();
      queue.addJobSettledHandler(handler);

      const task = new JobMockTask(mockBotServices, 'shared', {
        jobKind: 'llm_subagent',
        jobLabel: 'settled label',
        owner,
      });
      queue.add(task);
      queue.reportJobResult(task.id, ['3']);
      await drainMicrotasks();

      expect(handler).toHaveBeenCalledTimes(1);
      const snapshot = handler.mock.calls[0]?.[0];
      expect(handler.mock.calls[0]?.[1]).toBe(task);
      expect(snapshot).toMatchObject({
        id: task.id,
        kind: 'llm_subagent',
        label: 'settled label',
        status: 'completed',
        channelName: 'shared',
        owner,
        attempts: 1,
        resultStoreIds: ['3'],
        cancelRequested: false,
      });
      expect(snapshot?.startedAt).toBeDefined();
      expect(snapshot?.finishedAt).toBeDefined();

      snapshot?.resultStoreIds.push('99');
      if (snapshot?.owner !== null && snapshot?.owner !== undefined) {
        snapshot.owner.channelId = 'mutated-channel';
      }
      expect(queue.getJob(task.id)).toMatchObject({
        owner,
        resultStoreIds: ['3'],
      });
    });

    it('logs handler failures and still invokes later handlers', async (): Promise<void> => {
      const queue = new TaskQueue(mockGlobalServices);
      const failingHandler = jest.fn<
        (job: ITaskQueueJob, task: BaseTask<unknown>) => void
      >(() => {
        throw new Error('handler boom');
      });
      const healthyHandler =
        jest.fn<(job: ITaskQueueJob, task: BaseTask<unknown>) => void>();
      queue.addJobSettledHandler(failingHandler);
      queue.addJobSettledHandler(healthyHandler);

      const task = new JobMockTask(mockBotServices, 'shared', {
        jobKind: 'llm_subagent',
        owner,
      });
      queue.add(task);
      await drainMicrotasks();

      expect(healthyHandler).toHaveBeenCalledTimes(1);
      expect(mockLogger.error).toHaveBeenCalledWith(
        'A job-settled handler failed:',
        expect.any(Error)
      );
    });

    it('reports terminal task failures in the settlement snapshot', async (): Promise<void> => {
      const queue = new TaskQueue(mockGlobalServices);
      const handler =
        jest.fn<(job: ITaskQueueJob, task: BaseTask<unknown>) => void>();
      queue.addJobSettledHandler(handler);

      const task = new JobMockTask(
        mockBotServices,
        'shared',
        { jobKind: 'comfyui_render', owner },
        (): Promise<void> =>
          Promise.reject(new TerminalTaskError('render failed'))
      );
      queue.add(task);
      await drainMicrotasks();

      expect(queue.getJob(task.id)).toMatchObject({
        status: 'failed',
        error: 'render failed',
      });
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler.mock.calls[0]?.[0]).toMatchObject({
        id: task.id,
        status: 'failed',
        error: 'render failed',
      });
    });
  });

  describe('job history pruning', () => {
    it('prunes the oldest settled jobs per bot and channel according to agentJobMaxHistoryPerChannel', async (): Promise<void> => {
      const services = createBotServices({
        agentJobMaxHistoryPerChannel: 2,
        botId: 'bot-1',
      });
      const queue = new TaskQueue(mockGlobalServices);
      const channelOwner: ITaskJobOwner = {
        botId: 'bot-1',
        channelId: 'channel-a',
        userId: 'user-1',
      };
      const otherChannelOwner: ITaskJobOwner = {
        botId: 'bot-1',
        channelId: 'channel-b',
        userId: 'user-1',
      };

      let now = Date.parse('2026-12-01T00:00:00.000Z');
      const advanceTime = (): void => {
        now += 1000;
        jest.setSystemTime(new Date(now));
      };
      advanceTime();

      const addJob = async (
        taskChannel: string,
        jobOwner: ITaskJobOwner
      ): Promise<JobMockTask> => {
        const task = new JobMockTask(services, taskChannel, {
          jobKind: 'llm_subagent',
          owner: jobOwner,
        });
        queue.add(task);
        await drainMicrotasks();
        advanceTime();
        return task;
      };

      const job1 = await addJob('channel-a', channelOwner);
      const otherJob1 = await addJob('channel-b', otherChannelOwner);
      const job2 = await addJob('channel-a', channelOwner);
      const job3 = await addJob('channel-a', channelOwner);

      expect(queue.getJob(job1.id)).toBeNull();
      expect(queue.getJob(otherJob1.id)).not.toBeNull();
      expect(queue.getJob(job2.id)).not.toBeNull();
      expect(queue.getJob(job3.id)).not.toBeNull();
    });

    it('keeps all settled jobs when the history limit is disabled', async (): Promise<void> => {
      const services = createBotServices({
        agentJobMaxHistoryPerChannel: 0,
        botId: 'bot-1',
      });
      const queue = new TaskQueue(mockGlobalServices);

      const jobs: JobMockTask[] = [];
      for (let i = 0; i < 3; i++) {
        const task = new JobMockTask(services, `channel-${i}`, {
          jobKind: 'llm_subagent',
          owner: { botId: 'bot-1', channelId: 'channel-a', userId: 'user-1' },
        });
        queue.add(task);
        await drainMicrotasks();
        jobs.push(task);
      }

      for (const job of jobs) {
        expect(queue.getJob(job.id)).not.toBeNull();
      }
    });
  });

  describe('retries', () => {
    it('parks reported results and settles only when a retried job succeeds', async (): Promise<void> => {
      const queue = new TaskQueue(mockGlobalServices);
      const handler =
        jest.fn<(job: ITaskQueueJob, task: BaseTask<unknown>) => void>();
      queue.addJobSettledHandler(handler);

      let attempts = 0;
      let taskId = '';
      const task = new JobMockTask(
        mockBotServices,
        'shared',
        { jobKind: 'llm_subagent', owner },
        (): Promise<void> => {
          attempts++;
          if (attempts === 1) {
            return Promise.reject(new Error('transient failure'));
          }
          queue.reportJobResult(taskId, ['42']);
          return Promise.resolve();
        }
      );
      taskId = task.id;

      queue.add(task);
      await drainMicrotasks();

      expect(attempts).toBe(1);
      expect(queue.getJob(task.id)).toMatchObject({
        status: 'queued',
        error: 'transient failure',
        resultStoreIds: [],
      });
      expect(task.jobResultStoreIds).toEqual([]);
      expect(handler).not.toHaveBeenCalled();

      await jest.runAllTimersAsync();

      expect(attempts).toBe(2);
      expect(queue.getJob(task.id)).toMatchObject({
        status: 'completed',
        resultStoreIds: ['42'],
      });
      expect(task.jobResultStoreIds).toEqual(['42']);
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler.mock.calls[0]?.[0]).toMatchObject({
        id: task.id,
        status: 'completed',
        resultStoreIds: ['42'],
      });
    });
  });
});
