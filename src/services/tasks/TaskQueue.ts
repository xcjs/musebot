import { PromisedSettledResultStatus } from '../../enums/PromisedSettledResultStatus.js';
import { IGlobalServiceContainer } from '../IGlobalServiceContainer.js';
import { TaskStatus } from './enums/TaskStatus.js';
import {
  ITaskQueue,
  ITaskQueueJob,
  ITaskQueueJobFilter,
  TaskQueueJobStatus,
} from './ITaskQueue.js';
import { BaseTask, ITaskJobOwner } from './models/BaseTask.js';
import { TaskChannel } from './models/TaskChannel.js';
import { TerminalTaskError } from './TerminalTaskError.js';

export class TaskQueue implements ITaskQueue {
  readonly #globalServices: IGlobalServiceContainer;
  readonly #channels: TaskChannel[] = [];
  readonly #jobs = new Map<
    string,
    { job: ITaskQueueJob; task: BaseTask<unknown> }
  >();
  readonly #jobSettledHandlers: Array<
    (job: ITaskQueueJob, task: BaseTask<unknown>) => void
  > = [];

  constructor(globalServices: IGlobalServiceContainer) {
    this.#globalServices = globalServices;
  }

  get isActive(): boolean {
    return this.#channels.some((channel) => channel.isActive);
  }

  add(task: BaseTask<unknown>): void {
    this.#globalServices
      .getLogger('TaskQueue')
      .info(`Adding task ${task.id} to the ${task.taskChannel} queue.`);

    let taskChannel: TaskChannel;
    const taskServices = task.services;

    if (
      this.#channels.filter((x) => x.name === task.taskChannel).length === 0
    ) {
      taskChannel = new TaskChannel(taskServices, task.taskChannel);
      this.#channels.push(taskChannel);
    } else {
      const potentialTaskChannel = this.#channels.find(
        (x) => x.name === task.taskChannel
      );

      if (potentialTaskChannel === undefined) {
        taskChannel = new TaskChannel(taskServices, task.taskChannel);
      } else {
        taskChannel = potentialTaskChannel;
      }
    }

    if (!taskChannel.queue.some((x) => x.id === task.id)) {
      taskChannel.queue.push(task);
    }

    if (task.jobKind !== null) {
      const existing = this.#jobs.get(task.id);
      if (existing !== undefined) {
        existing.task = task;
        existing.job.status = 'queued';
        existing.job.channelName = task.taskChannel;
        existing.job.owner = task.jobOwner;
      } else {
        this.#jobs.set(task.id, {
          task,
          job: {
            id: task.id,
            kind: task.jobKind,
            label: task.jobLabel ?? task.jobKind,
            status: 'queued',
            channelName: task.taskChannel,
            owner: task.jobOwner,
            createdAt: task.createdTime.toISOString(),
            attempts: 0,
            resultStoreIds: [],
            cancelRequested: false,
          },
        });
      }
    }

    // Start on a microtask so tasks queued in the same tick are sorted by
    // priority before any of them is marked busy. Use a plain promise
    // microtask instead of queueMicrotask so fake timers in tests do not
    // hold the queue start back.
    void Promise.resolve().then(() => this.#processQueue());
  }

  listChannels(): string[] {
    return this.#channels.map((channel) => channel.name);
  }

  listJobs(filter?: ITaskQueueJobFilter): ITaskQueueJob[] {
    let jobs = Array.from(this.#jobs.values()).map((entry) =>
      this.#cloneJob(entry.job)
    );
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
    const entry = this.#jobs.get(jobId);
    return entry === undefined ? null : this.#cloneJob(entry.job);
  }

  removeJob(
    jobId: string,
    requester?: ITaskJobOwner | null
  ): { ok: boolean; error?: string } {
    const entry = this.#jobs.get(jobId);
    if (entry === undefined) {
      return { ok: false, error: `Job '${jobId}' was not found.` };
    }

    const job = entry.job;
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
      this.#jobs.delete(jobId);
      return { ok: true };
    }

    job.cancelRequested = true;

    if (job.status === 'queued') {
      for (const channel of this.#channels) {
        channel.queue.splice(
          0,
          channel.queue.length,
          ...channel.queue.filter((task) => task.id !== jobId)
        );
      }
      entry.task.taskStatus = TaskStatus.Cancelled;
      this.#finishJob(entry.task, 'cancelled');
      this.#cleanChannels();
      return { ok: true };
    }

    if (job.status === 'running') {
      job.status = 'cancelling';
    }
    entry.task.cancel();
    return { ok: true };
  }

  reportJobResult(jobId: string, resultStoreIds: string[]): void {
    const entry = this.#jobs.get(jobId);
    if (entry === undefined) {
      return;
    }
    for (const id of resultStoreIds) {
      if (!entry.job.resultStoreIds.includes(id)) {
        entry.job.resultStoreIds.push(id);
      }
      if (!entry.task.jobResultStoreIds.includes(id)) {
        entry.task.jobResultStoreIds.push(id);
      }
    }
  }

  addJobSettledHandler(
    handler: (job: ITaskQueueJob, task: BaseTask<unknown>) => void
  ): void {
    this.#jobSettledHandlers.push(handler);
  }

  #cloneJob(job: ITaskQueueJob): ITaskQueueJob {
    return {
      ...job,
      owner: job.owner === null ? null : { ...job.owner },
      resultStoreIds: [...job.resultStoreIds],
    };
  }

  #markRunning(task: BaseTask<unknown>): void {
    const entry = this.#jobs.get(task.id);
    if (entry === undefined) {
      return;
    }
    entry.job.status = 'running';
    entry.job.startedAt ??= new Date().toISOString();
    entry.job.attempts++;
  }

  #finishJob(
    task: BaseTask<unknown>,
    status: TaskQueueJobStatus,
    error?: string
  ): void {
    const entry = this.#jobs.get(task.id);
    if (entry === undefined) {
      return;
    }
    const job = entry.job;
    if (
      job.status === 'completed' ||
      job.status === 'failed' ||
      job.status === 'cancelled'
    ) {
      return;
    }
    for (const id of task.jobResultStoreIds) {
      if (!job.resultStoreIds.includes(id)) {
        job.resultStoreIds.push(id);
      }
    }
    job.status = status;
    job.finishedAt = new Date().toISOString();
    if (error !== undefined && error.length > 0) {
      job.error = error;
    }
    if (task.isCancelRequested) {
      job.cancelRequested = true;
    }
    const snapshot = this.#cloneJob(job);
    for (const handler of this.#jobSettledHandlers) {
      try {
        handler(snapshot, task);
      } catch (error) {
        this.#globalServices
          .getLogger('TaskQueue')
          .error('A job-settled handler failed:', error);
      }
    }
    this.#pruneJobs(task);
  }

  #pruneJobs(task: BaseTask<unknown>): void {
    try {
      const limit =
        task.services.configurationService.agentJobMaxHistoryPerChannel;
      if (limit <= 0) {
        return;
      }
      const botId =
        task.jobOwner?.botId ?? task.services.configurationService.botId;
      const channelId = task.jobOwner?.channelId;
      if (channelId === undefined) {
        return;
      }
      const settled = Array.from(this.#jobs.entries())
        .filter(
          ([, entry]) =>
            entry.job.owner?.botId === botId &&
            entry.job.owner?.channelId === channelId &&
            (entry.job.status === 'completed' ||
              entry.job.status === 'failed' ||
              entry.job.status === 'cancelled')
        )
        .sort(
          (a, b) =>
            Date.parse(a[1].job.finishedAt ?? '') -
            Date.parse(b[1].job.finishedAt ?? '')
        );
      while (settled.length > limit) {
        const oldest = settled.shift();
        if (oldest !== undefined) {
          this.#jobs.delete(oldest[0]);
        }
      }
    } catch {
      // Pruning is best-effort; never fail a task over history retention.
    }
  }

  isChannelActive(channelName: string): boolean {
    return this.#channels.some(
      (channel) => channel.name === channelName && channel.isActive
    );
  }

  hasChannelTasks(channelName: string): boolean {
    return this.#channels.some(
      (channel) => channel.name === channelName && channel.hasTasks
    );
  }

  hasChannelTaskMatching(
    channelName: string,
    predicate: (task: BaseTask<unknown>) => boolean
  ): boolean {
    return this.#channels.some(
      (channel) =>
        channel.name === channelName && channel.hasMatchingTask(predicate)
    );
  }

  async #prepareTransitions(): Promise<void> {
    await Promise.allSettled(
      this.#channels
        .filter((channel) => channel.hasTasks && !channel.isActive)
        .map((channel) => channel.beforeNextTask())
    );
  }

  async #processQueue(): Promise<void> {
    let tasks = this.#getNextTasks();

    while (tasks.length > 0) {
      const numChannels = this.#channels.length;
      const numTasks = this.#channels
        .map((channel) => channel.queue.length)
        .reduce((accumulator, value) => accumulator + value);

      this.#globalServices
        .getLogger('TaskQueue')
        .info(
          `Processing the task queue with ${numChannels} channel(s) and ${numTasks} task(s).`
        );

      try {
        tasks.forEach((task) => {
          task.taskStatus = TaskStatus.Busy;
          this.#markRunning(task);
        });

        const preProcessPromises = tasks.map((x) => {
          return x.preProcess();
        });

        await Promise.allSettled(preProcessPromises);

        const processPromises = tasks.map((x) => {
          return x.process();
        });

        const processPromisesResults =
          await Promise.allSettled(processPromises);

        const postProcessingPromises = processPromisesResults.map(
          (promise, i) => {
            const task = tasks[i];

            if (
              promise.status ===
              PromisedSettledResultStatus.Fulfilled.toString()
            ) {
              if (task.isCancelRequested) {
                task.taskStatus = TaskStatus.Cancelled;
                this.#finishJob(task, 'cancelled');
              } else {
                task.taskStatus = TaskStatus.Successful;
                this.#finishJob(task, 'completed');
              }
              return task.postProcess();
            }

            if (
              promise.status === PromisedSettledResultStatus.Rejected.toString()
            ) {
              const reason: unknown = (promise as PromiseRejectedResult).reason;
              const jobEntry = this.#jobs.get(task.id);
              const cancelRequested =
                task.isCancelRequested ||
                (jobEntry?.job.cancelRequested ?? false);

              if (cancelRequested) {
                task.taskStatus = TaskStatus.Cancelled;
                this.#finishJob(task, 'cancelled');
                return task.postProcess();
              }

              if (reason instanceof TerminalTaskError) {
                task.taskStatus = TaskStatus.Dead;
                task.lastError = reason;
                this.#globalServices
                  .getLogger('TaskQueue')
                  .error(
                    `Task ${task.id} failed terminally; not retrying:`,
                    task,
                    reason
                  );
                this.#finishJob(task, 'failed', reason.message);

                return task.postProcess();
              }

              task.taskStatus = TaskStatus.Failed;
              this.#globalServices
                .getLogger('TaskQueue')
                .error(
                  `Task ${task.id} was rejected ${task.numAttempts} time(s):`,
                  task,
                  (promise as PromiseRejectedResult).reason
                );

              if (
                task.numAttempts >=
                this.#globalServices.globalConfiguration.taskQueue.numAttempts
              ) {
                const reason: unknown = (promise as PromiseRejectedResult)
                  .reason;
                task.lastError =
                  reason instanceof Error
                    ? reason
                    : new Error(
                        typeof reason === 'string' ? reason : '[object Object]'
                      );
                this.#finishJob(task, 'failed', task.lastError.message);
                return task.postProcess();
              } else {
                const reasonError =
                  reason instanceof Error
                    ? reason
                    : new Error(
                        typeof reason === 'string' ? reason : '[object Object]'
                      );
                if (jobEntry !== undefined) {
                  jobEntry.job.status = 'queued';
                  jobEntry.job.error = reasonError.message;
                }
                this.#globalServices
                  .getLogger('TaskQueue')
                  .info('Scheduling a failed task to be resumed:', task.id);

                setTimeout(() => {
                  task.taskStatus = TaskStatus.Idle;
                  this.add(task);
                }, this.#globalServices.globalConfiguration.taskQueue.retryDelayMs);
              }
            }
          }
        );

        await Promise.allSettled(postProcessingPromises);
      } catch (error) {
        this.#globalServices
          .getLogger('TaskQueue')
          .error('An exception occurred while processing a task:', error);
      }

      this.#cleanChannels();
      await this.#prepareTransitions();
      tasks = this.#getNextTasks(false);
    }
  }

  #getNextTasks(clean: boolean = true): BaseTask<unknown>[] {
    this.#globalServices
      .getLogger('TaskQueue')
      .info('Retrieving the next tasks...');

    if (clean) {
      this.#cleanChannels();
    }

    const tasks = this.#channels
      .filter((channel) => channel.queue.length > 0 && !channel.isActive)
      .map((channel) => channel.queue[0]);

    tasks.forEach((task) => {
      this.#globalServices
        .getLogger('TaskQueue')
        .info(`Adding task ${task.id} to the queue from ${task.taskChannel}.`);
    });

    return tasks;
  }

  #cleanChannels(): void {
    this.#channels.forEach((channel) => {
      channel.cleanQueue();
    });
  }
}
