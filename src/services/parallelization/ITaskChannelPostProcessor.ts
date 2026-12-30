import type { BaseTask } from '../tasks/models/BaseTask.js';

export interface ITaskChannelPostProcessor {
  postProcess(): Promise<void>;
  beforeNextTask?(nextTask: BaseTask<unknown>): Promise<void>;
}
