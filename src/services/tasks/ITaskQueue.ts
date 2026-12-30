import { BaseTask, ITaskJobOwner } from './models/BaseTask.js';

export type TaskQueueJobStatus =
  'queued' | 'running' | 'cancelling' | 'completed' | 'failed' | 'cancelled';

export interface ITaskQueueJob {
  id: string;
  kind: string;
  label: string;
  status: TaskQueueJobStatus;
  channelName: string;
  owner: ITaskJobOwner | null;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  attempts: number;
  error?: string;
  resultStoreIds: string[];
  cancelRequested: boolean;
}

export interface ITaskQueueJobFilter {
  botId?: string;
  channelId?: string;
  userId?: string;
  status?: TaskQueueJobStatus;
  limit?: number;
}

export interface ITaskQueue {
  isActive: boolean;
  isChannelActive(channelName: string): boolean;
  hasChannelTasks(channelName: string): boolean;
  hasChannelTaskMatching(
    channelName: string,
    predicate: (task: BaseTask<unknown>) => boolean
  ): boolean;
  add(task: BaseTask<unknown>): void;
  listChannels(): string[];
  listJobs(filter?: ITaskQueueJobFilter): ITaskQueueJob[];
  getJob(jobId: string): ITaskQueueJob | null;
  removeJob(
    jobId: string,
    requester?: ITaskJobOwner | null
  ): { ok: boolean; error?: string };
  reportJobResult(jobId: string, resultStoreIds: string[]): void;
  addJobSettledHandler(
    handler: (job: ITaskQueueJob, task: BaseTask<unknown>) => void
  ): void;
}
