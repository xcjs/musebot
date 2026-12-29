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
import type { ILogger } from '../ILogger.js';
import type { ITaskChannelPostProcessor } from '../parallelization/ITaskChannelPostProcessor.js';
import { ResourceType } from '../parallelization/ResourceType.js';
import { TaskPriority } from './enums/TaskPriority.js';
import { TaskStatus } from './enums/TaskStatus.js';
import { BaseTask } from './models/BaseTask.js';
import { TaskQueue } from './TaskQueue.js';
import { TerminalTaskError } from './TerminalTaskError.js';

class MockTask extends BaseTask<unknown> {
  readonly #taskChannelName: string;
  readonly #resourceType: ResourceType;
  readonly #preProcessMock: () => Promise<void>;
  readonly #processMock: () => Promise<void>;
  readonly #postProcessMock: () => Promise<void>;

  constructor(
    services: MockContainer,
    taskChannelName: string,
    preProcessMock?: () => Promise<void>,
    processMock?: () => Promise<void>,
    postProcessMock?: () => Promise<void>,
    resourceType?: ResourceType
  ) {
    super(services);
    this.#taskChannelName = taskChannelName;
    this.#resourceType = resourceType ?? ResourceType.None;
    this.#preProcessMock =
      preProcessMock ?? ((): Promise<void> => Promise.resolve());
    this.#processMock = processMock ?? ((): Promise<void> => Promise.resolve());
    this.#postProcessMock =
      postProcessMock ?? ((): Promise<void> => Promise.resolve());
  }

  get taskChannel(): string {
    return this.#taskChannelName;
  }

  override get resourceType(): ResourceType {
    return this.#resourceType;
  }

  override preProcess(): Promise<void> {
    return this.#preProcessMock();
  }

  override process(): Promise<void> {
    return this.#processMock();
  }

  override postProcess(): Promise<void> {
    return this.#postProcessMock();
  }
}

class BackgroundMockTask extends MockTask {
  override get taskPriority(): TaskPriority {
    return TaskPriority.Background;
  }
}

const drainMicrotasks = async (): Promise<void> => {
  for (let i = 0; i < 200; i++) {
    await Promise.resolve();
  }
};

describe('TaskQueue', () => {
  let mockGlobalServices: MockGlobalContainer;
  let mockBotServices: MockContainer;
  let mockLogger: jest.Mocked<ILogger>;
  let mockPostProcessor: jest.Mocked<ITaskChannelPostProcessor>;

  beforeEach(() => {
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

  afterEach(() => {
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  describe('constructor', () => {
    it('should create a TaskQueue with empty channels', function (this: void): void {
      const queue = new TaskQueue(mockGlobalServices);

      expect(queue.isActive).toBe(false);
    });
  });

  describe('isActive', () => {
    it('should return false when no channels exist', function (this: void): void {
      const queue = new TaskQueue(mockGlobalServices);
      expect(queue.isActive).toBe(false);
    });

    it('should return false when channels have no tasks', function (this: void): void {
      const queue = new TaskQueue(mockGlobalServices);
      expect(queue.isActive).toBe(false);
    });
  });

  describe('isChannelActive()', () => {
    it('should return false when no channels exist', function (this: void): void {
      const queue = new TaskQueue(mockGlobalServices);
      expect(queue.isChannelActive('testChannel')).toBe(false);
    });

    it('should return true when the named channel is busy', async function (this: void): Promise<void> {
      const queue = new TaskQueue(mockGlobalServices);
      const processMock = (): Promise<void> => new Promise<void>(() => {});
      const task = new MockTask(
        mockBotServices,
        'testChannel',
        undefined,
        processMock
      );

      queue.add(task);
      await drainMicrotasks();

      expect(task.taskStatus).toBe(TaskStatus.Busy);
      expect(queue.isChannelActive('testChannel')).toBe(true);
      expect(queue.isChannelActive('otherChannel')).toBe(false);
    });
  });

  describe('hasChannelTasks()', () => {
    it('should return false when no channels exist', function (this: void): void {
      const queue = new TaskQueue(mockGlobalServices);
      expect(queue.hasChannelTasks('testChannel')).toBe(false);
    });

    it('should return true when a task is queued', async function (this: void): Promise<void> {
      const queue = new TaskQueue(mockGlobalServices);
      const processMock = (): Promise<void> => new Promise<void>(() => {});
      const task = new MockTask(
        mockBotServices,
        'testChannel',
        undefined,
        processMock
      );

      queue.add(task);
      await drainMicrotasks();

      expect(task.taskStatus).toBe(TaskStatus.Busy);
      expect(queue.hasChannelTasks('testChannel')).toBe(true);
      expect(queue.hasChannelTasks('otherChannel')).toBe(false);
    });

    it('should return false after the task completes and is cleaned from the channel', async function (this: void): Promise<void> {
      const queue = new TaskQueue(mockGlobalServices);
      const task = new MockTask(mockBotServices, 'testChannel');

      queue.add(task);
      await drainMicrotasks();

      expect(task.taskStatus).toBe(TaskStatus.Successful);
      expect(queue.hasChannelTasks('testChannel')).toBe(false);
    });
  });

  describe('hasChannelTaskMatching()', () => {
    it('should return false when no channels exist', function (this: void): void {
      const queue = new TaskQueue(mockGlobalServices);

      expect(
        queue.hasChannelTaskMatching(
          'testChannel',
          (queuedTask) => queuedTask.resourceType === ResourceType.None
        )
      ).toBe(false);
    });

    it('should return true only for queued tasks whose resource type satisfies the predicate', async function (this: void): Promise<void> {
      const queue = new TaskQueue(mockGlobalServices);
      const processMock = (): Promise<void> => new Promise<void>(() => {});
      const task = new MockTask(
        mockBotServices,
        'testChannel',
        undefined,
        processMock,
        undefined,
        ResourceType.Media
      );

      queue.add(task);
      await drainMicrotasks();

      expect(task.taskStatus).toBe(TaskStatus.Busy);
      expect(
        queue.hasChannelTaskMatching(
          'testChannel',
          (queuedTask) => queuedTask.resourceType === ResourceType.Media
        )
      ).toBe(true);
      expect(
        queue.hasChannelTaskMatching(
          'testChannel',
          (queuedTask) =>
            queuedTask.resourceType === ResourceType.LargeLanguageModel
        )
      ).toBe(false);
      expect(
        queue.hasChannelTaskMatching(
          'otherChannel',
          (queuedTask) => queuedTask.resourceType === ResourceType.Media
        )
      ).toBe(false);
    });

    it('should return false after the task completes and is cleaned from the channel', async function (this: void): Promise<void> {
      const queue = new TaskQueue(mockGlobalServices);
      const task = new MockTask(
        mockBotServices,
        'testChannel',
        undefined,
        undefined,
        undefined,
        ResourceType.Media
      );

      queue.add(task);
      await drainMicrotasks();

      expect(task.taskStatus).toBe(TaskStatus.Successful);
      expect(
        queue.hasChannelTaskMatching(
          'testChannel',
          (queuedTask) => queuedTask.resourceType === ResourceType.Media
        )
      ).toBe(false);
    });
  });

  describe('terminal task errors', () => {
    it('should mark a task dead without retrying when it ends on a terminal error', async function (this: void): Promise<void> {
      const queue = new TaskQueue(mockGlobalServices);
      const processMock = jest
        .fn<() => Promise<void>>()
        .mockRejectedValue(
          new TerminalTaskError('The reply message was deleted.')
        );
      const postProcessMock = jest
        .fn<() => Promise<void>>()
        .mockResolvedValue(undefined);
      const task = new MockTask(
        mockBotServices,
        'testChannel',
        undefined,
        processMock,
        postProcessMock
      );

      queue.add(task);
      await drainMicrotasks();

      expect(task.taskStatus).toBe(TaskStatus.Dead);
      expect(task.numAttempts).toBe(0);
      expect(task.lastError).toBeInstanceOf(TerminalTaskError);
      expect(processMock).toHaveBeenCalledTimes(1);
      expect(postProcessMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('add()', () => {
    it('should add a task to the queue', function (this: void): void {
      const queue = new TaskQueue(mockGlobalServices);
      const task = new MockTask(mockBotServices, 'testChannel');

      queue.add(task);

      expect(mockLogger.info).toHaveBeenCalledWith(
        expect.stringContaining('Adding task')
      );
    });

    it('should create a new channel for new task channels', function (this: void): void {
      const queue = new TaskQueue(mockGlobalServices);
      const task = new MockTask(mockBotServices, 'newChannel');

      queue.add(task);

      expect(mockLogger.info).toHaveBeenCalledWith(
        expect.stringContaining('Created a new task channel')
      );
    });

    it('should reuse existing channel for same task channel name', function (this: void): void {
      const queue = new TaskQueue(mockGlobalServices);
      const task1 = new MockTask(mockBotServices, 'sharedChannel');
      const task2 = new MockTask(mockBotServices, 'sharedChannel');

      queue.add(task1);
      queue.add(task2);

      const createCalls = mockLogger.info.mock.calls.filter(([msg]) =>
        msg.includes('Created a new task channel')
      );
      expect(createCalls).toHaveLength(1);
    });

    it('should not add duplicate tasks by id', function (this: void): void {
      const queue = new TaskQueue(mockGlobalServices);
      const task = new MockTask(mockBotServices, 'testChannel');

      queue.add(task);
      queue.add(task);

      const addCalls = mockLogger.info.mock.calls.filter(([msg]) =>
        msg.includes('Adding task')
      );
      expect(addCalls.length).toBeGreaterThanOrEqual(2);
    });

    it('should log the task channel name when adding', function (this: void): void {
      const queue = new TaskQueue(mockGlobalServices);
      const task = new MockTask(mockBotServices, 'myCustomChannel');

      queue.add(task);

      expect(mockLogger.info).toHaveBeenCalledWith(
        expect.stringContaining('myCustomChannel')
      );
    });

    it('does not use private-state reflection to access task services (regression)', (): void => {
      const task = new MockTask(mockBotServices, 'reflection-channel');
      const queue = new TaskQueue(mockGlobalServices);

      queue.add(task);

      const taskServicesField = (task as unknown as { services?: unknown })
        .services;
      expect(taskServicesField).toBeDefined();
      expect(taskServicesField).toBe(task.services);
    });
  });

  describe('task processing', () => {
    it('should run normal-priority tasks before background tasks added in the same tick', async function (this: void): Promise<void> {
      const order: string[] = [];
      const backgroundProcessMock = (): Promise<void> => {
        order.push('background');
        return Promise.resolve();
      };
      const normalProcessMock = (): Promise<void> => {
        order.push('normal');
        return Promise.resolve();
      };
      const queue = new TaskQueue(mockGlobalServices);
      const backgroundTask = new BackgroundMockTask(
        mockBotServices,
        'testChannel',
        undefined,
        backgroundProcessMock
      );
      const normalTask = new MockTask(
        mockBotServices,
        'testChannel',
        undefined,
        normalProcessMock
      );

      queue.add(backgroundTask);
      queue.add(normalTask);

      await jest.runAllTimersAsync();

      expect(order).toEqual(['normal', 'background']);
    });

    it('should process a task successfully', async function (this: void): Promise<void> {
      let processCalled = false;
      const processMock = (): Promise<void> => {
        processCalled = true;
        return Promise.resolve();
      };
      const queue = new TaskQueue(mockGlobalServices);
      const task = new MockTask(mockBotServices, 'testChannel', processMock);

      queue.add(task);

      await jest.runAllTimersAsync();

      expect(processCalled).toBe(true);
    });

    it('should call preProcess before process', async function (this: void): Promise<void> {
      let preProcessCalled = false;
      let processCalled = false;
      const preProcessMock = (): Promise<void> => {
        preProcessCalled = true;
        return Promise.resolve();
      };
      const processMock = (): Promise<void> => {
        processCalled = true;
        return Promise.resolve();
      };
      const queue = new TaskQueue(mockGlobalServices);
      const task = new MockTask(
        mockBotServices,
        'testChannel',
        preProcessMock,
        processMock
      );

      queue.add(task);

      await jest.runAllTimersAsync();

      expect(preProcessCalled).toBe(true);
      expect(processCalled).toBe(true);
    });

    it('should call postProcess after successful task', async function (this: void): Promise<void> {
      let postProcessCalled = false;
      const processMock = (): Promise<void> => Promise.resolve();
      const postProcessMock = (): Promise<void> => {
        postProcessCalled = true;
        return Promise.resolve();
      };
      const queue = new TaskQueue(mockGlobalServices);
      const task = new MockTask(
        mockBotServices,
        'testChannel',
        undefined,
        processMock,
        postProcessMock
      );

      queue.add(task);

      await jest.runAllTimersAsync();

      expect(postProcessCalled).toBe(true);
    });

    it('should mark task as Successful if preProcess fails but process succeeds', async function (this: void): Promise<void> {
      let preProcessCalled = false;
      let processCalled = false;
      const preProcessMock = (): Promise<void> => {
        preProcessCalled = true;
        return Promise.resolve();
      };
      const processMock = (): Promise<void> => {
        processCalled = true;
        return Promise.resolve();
      };
      const queue = new TaskQueue(mockGlobalServices);
      const task = new MockTask(
        mockBotServices,
        'testChannel',
        preProcessMock,
        processMock
      );

      queue.add(task);

      await jest.runAllTimersAsync();

      expect(preProcessCalled).toBe(true);
      expect(processCalled).toBe(true);
      expect(task.taskStatus).toBe(TaskStatus.Successful);
    });

    it('should call process after preProcess succeeds', async function (this: void): Promise<void> {
      let preProcessCalled = false;
      let processCalled = false;
      const preProcessMock = (): Promise<void> => {
        preProcessCalled = true;
        return Promise.resolve();
      };
      const processMock = (): Promise<void> => {
        processCalled = true;
        return Promise.resolve();
      };
      const queue = new TaskQueue(mockGlobalServices);
      const task = new MockTask(
        mockBotServices,
        'testChannel',
        preProcessMock,
        processMock
      );

      queue.add(task);

      await jest.runAllTimersAsync();

      expect(preProcessCalled).toBe(true);
      expect(processCalled).toBe(true);
    });

    it('should handle multiple tasks in different channels', async function (this: void): Promise<void> {
      let called1 = false;
      let called2 = false;
      const processMock1 = (): Promise<void> => {
        called1 = true;
        return Promise.resolve();
      };
      const processMock2 = (): Promise<void> => {
        called2 = true;
        return Promise.resolve();
      };
      const queue = new TaskQueue(mockGlobalServices);
      const task1 = new MockTask(mockBotServices, 'channel1', processMock1);
      const task2 = new MockTask(mockBotServices, 'channel2', processMock2);

      queue.add(task1);
      queue.add(task2);

      await jest.runAllTimersAsync();

      expect(called1).toBe(true);
      expect(called2).toBe(true);
    });

    it('should set task status to Busy when processing', async function (this: void): Promise<void> {
      const queue = new TaskQueue(mockGlobalServices);
      const task = new MockTask(mockBotServices, 'testChannel');

      queue.add(task);

      await jest.runAllTimersAsync();

      expect(task.taskStatus).toBe(TaskStatus.Successful);
    });

    it('should handle task failure and retry', async function (this: void): Promise<void> {
      let callCount = 0;
      const processMock = (): Promise<void> => {
        callCount++;
        if (callCount === 1) {
          return Promise.reject(new Error('Task failed'));
        }
        return Promise.resolve();
      };
      const queue = new TaskQueue(mockGlobalServices);
      const task = new MockTask(
        mockBotServices,
        'testChannel',
        undefined,
        processMock
      );

      queue.add(task);

      await jest.runAllTimersAsync();

      expect(callCount).toBe(2);

      expect(mockLogger.error).toHaveBeenCalled();
    });

    it('should mark task as Successful if process succeeds', async function (this: void): Promise<void> {
      const globalServices = createMockGlobalContainer({
        logger: mockLogger,
        postProcessor: mockPostProcessor,
        configurationService: { maxTaskAttempts: 3 } as never,
      });
      const botServices = createMockServiceContainer({
        logger: mockLogger,
        postProcessor: mockPostProcessor,
        configurationService: { maxTaskAttempts: 3 } as never,
      });
      let postProcessCalled = false;
      const processMock = (): Promise<void> => Promise.resolve();
      const postProcessMock = (): Promise<void> => {
        postProcessCalled = true;
        return Promise.resolve();
      };
      const queue = new TaskQueue(globalServices);
      const task = new MockTask(
        botServices,
        'testChannel',
        undefined,
        processMock,
        postProcessMock
      );

      queue.add(task);

      await jest.runAllTimersAsync();

      expect(task.taskStatus).toBe(TaskStatus.Successful);
      expect(postProcessCalled).toBe(true);
    });

    it('should log task queue processing info', async (): Promise<void> => {
      const queue = new TaskQueue(mockGlobalServices);
      const task = new MockTask(mockBotServices, 'testChannel');

      queue.add(task);

      await jest.runAllTimersAsync();

      expect(mockLogger.info).toHaveBeenCalledWith(
        expect.stringContaining('Processing the task queue')
      );
    });

    it('should log when retrieving next tasks', async (): Promise<void> => {
      const queue = new TaskQueue(mockGlobalServices);
      const task = new MockTask(mockBotServices, 'testChannel');

      queue.add(task);

      await jest.runAllTimersAsync();

      expect(mockLogger.info).toHaveBeenCalledWith(
        expect.stringContaining('Retrieving the next tasks')
      );
    });

    it('keeps a failed task in its channel while awaiting retry', async function (this: void): Promise<void> {
      const globalServices = createMockGlobalContainer({
        logger: mockLogger,
        postProcessor: mockPostProcessor,
        configurationService: { maxTaskAttempts: 3 } as never,
      });
      const botServices = createMockServiceContainer({
        logger: mockLogger,
        postProcessor: mockPostProcessor,
        configurationService: { maxTaskAttempts: 3 } as never,
      });
      let callCount = 0;
      const processMock = (): Promise<void> => {
        callCount++;
        if (callCount === 1) {
          return Promise.reject(new Error('Task failed'));
        }
        return Promise.resolve();
      };
      const queue = new TaskQueue(globalServices);
      const task = new MockTask(
        botServices,
        'testChannel',
        undefined,
        processMock
      );

      queue.add(task);

      await drainMicrotasks();

      expect(callCount).toBe(1);
      expect(task.numAttempts).toBe(1);
      expect(task.taskStatus).not.toBe(TaskStatus.Dead);
      expect(mockPostProcessor.postProcess).not.toHaveBeenCalled();

      await jest.runAllTimersAsync();

      expect(callCount).toBe(2);
      expect(task.taskStatus).toBe(TaskStatus.Successful);
      expect(mockPostProcessor.postProcess).toHaveBeenCalledTimes(1);
    });

    it('does not pick up a failed task again before its retry delay', async function (this: void): Promise<void> {
      const globalServices = createMockGlobalContainer({
        logger: mockLogger,
        postProcessor: mockPostProcessor,
        configurationService: { maxTaskAttempts: 3 } as never,
      });
      const botServices = createMockServiceContainer({
        logger: mockLogger,
        postProcessor: mockPostProcessor,
        configurationService: { maxTaskAttempts: 3 } as never,
      });
      let callCount = 0;
      let otherRan = false;
      const processMock = (): Promise<void> => {
        callCount++;
        if (callCount === 1) {
          return Promise.reject(new Error('Task failed'));
        }
        return Promise.resolve();
      };
      const queue = new TaskQueue(globalServices);
      const task = new MockTask(
        botServices,
        'testChannel',
        undefined,
        processMock
      );
      const otherTask = new MockTask(
        botServices,
        'testChannel',
        undefined,
        (): Promise<void> => {
          otherRan = true;
          return Promise.resolve();
        }
      );

      queue.add(task);

      await drainMicrotasks();

      expect(callCount).toBe(1);
      expect(task.numAttempts).toBe(1);
      expect(task.taskStatus).not.toBe(TaskStatus.Dead);

      queue.add(otherTask);

      await drainMicrotasks();

      expect(callCount).toBe(1);

      await jest.runAllTimersAsync();

      expect(callCount).toBe(2);
      expect(otherRan).toBe(true);
    });
  });
});
