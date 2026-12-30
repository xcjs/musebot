import { IBotServiceContainer } from '../../IBotServiceContainer.js';
import { ILogger } from '../../ILogger.js';
import { ITaskChannelPostProcessor } from '../../parallelization/ITaskChannelPostProcessor.js';
import { TaskStatus } from '../enums/TaskStatus.js';
import { BaseTask } from './BaseTask.js';

export class TaskChannel {
  readonly #services: IBotServiceContainer;

  readonly #logger: ILogger;

  readonly #name: string;
  #queue: BaseTask<unknown>[] = [];
  #postProcessor: ITaskChannelPostProcessor | null = null;
  #isTransitioning = false;

  get name(): string {
    return this.#name;
  }

  get queue(): BaseTask<unknown>[] {
    return this.#queue;
  }

  get isActive(): boolean {
    if (this.#isTransitioning) {
      return true;
    }
    const numBusyTasks = this.#queue.filter(
      (x) => x.taskStatus === TaskStatus.Busy
    ).length;
    return numBusyTasks > 0;
  }

  get hasTasks(): boolean {
    return this.#queue.length > 0;
  }

  hasMatchingTask(predicate: (task: BaseTask<unknown>) => boolean): boolean {
    return this.#queue.some(predicate);
  }

  constructor(services: IBotServiceContainer, name: string) {
    this.#services = services;

    this.#logger = services.getLogger('TaskChannel');

    this.#name = name;

    this.#logger.info(`Created a new task channel called ${name}.`);
  }

  cleanQueue(): void {
    this.#logger.info(
      `Removing completed or dead entries from the ${this.#name} channel...`
    );

    if (this.hasTasks && this.#postProcessor === null) {
      this.#postProcessor = this.#services.getTaskChannelPostProcessor(
        this.#queue[0].taskChannel
      );
    }

    const incompleteTasks = this.#queue.filter((task) => {
      if (
        task.taskStatus === TaskStatus.Idle ||
        task.taskStatus === TaskStatus.Busy
      ) {
        return task;
      }
    });

    incompleteTasks.sort((a, b) => this.#compareTasks(a, b));
    this.#queue = incompleteTasks;

    if (!this.hasTasks && this.#postProcessor !== null) {
      void this.#postProcessor.postProcess();
    }
  }

  async beforeNextTask(): Promise<void> {
    const nextTask = this.#queue[0];
    const processor = this.#postProcessor;
    if (nextTask === undefined || processor === null) {
      return;
    }
    if (typeof processor.beforeNextTask !== 'function') {
      return;
    }
    this.#isTransitioning = true;
    try {
      await processor.beforeNextTask(nextTask);
    } finally {
      this.#isTransitioning = false;
    }
  }

  #compareTasks(a: BaseTask<unknown>, b: BaseTask<unknown>): number {
    if (a.taskPriority !== b.taskPriority) {
      return b.taskPriority - a.taskPriority;
    }

    return this.#compareByDate(a, b);
  }

  #compareByDate(a: BaseTask<unknown>, b: BaseTask<unknown>): number {
    if (a.createdTime < b.createdTime) {
      return -1;
    } else {
      return 1;
    }
  }
}
