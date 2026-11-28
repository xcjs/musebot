import { BaseTask } from './models/BaseTask.js';

export interface ITaskQueue {
  isActive: boolean;
  isChannelActive(channelName: string): boolean;
  hasChannelTasks(channelName: string): boolean;
  hasChannelTaskMatching(channelName: string,
    predicate: (task: BaseTask<unknown>) => boolean): boolean;
  add(task: BaseTask<unknown>): void;
}
