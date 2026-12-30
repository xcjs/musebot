import { ITaskQueue } from '../tasks/ITaskQueue.js';
import { IParallelizationStrategy } from './IParallelizationStrategy.js';
import { ResourceType } from './ResourceType.js';

/**
 * Gets the names of the channels that could hold tasks for the given
 * resource type and URL — both the parent and the child channel variants.
 */
export function getCompanionChannelNames(
  parallelizationStrategy: IParallelizationStrategy,
  resourceType: ResourceType,
  resourceUrl: URL
): string[] {
  return [
    parallelizationStrategy.getTaskChannel(resourceType, false, resourceUrl),
    parallelizationStrategy.getTaskChannel(resourceType, true, resourceUrl),
  ];
}

/**
 * Determines whether any channel that could hold tasks for the given resource
 * type and URL currently has tasks for that same resource — idle, busy, or
 * scheduled. Tasks without a recorded resource type are conservatively
 * treated as matching.
 */
export function hasCompanionChannelTasks(
  taskQueue: ITaskQueue,
  parallelizationStrategy: IParallelizationStrategy,
  resourceType: ResourceType,
  resourceUrl: URL
): boolean {
  return getCompanionChannelNames(
    parallelizationStrategy,
    resourceType,
    resourceUrl
  ).some((channelName) =>
    taskQueue.hasChannelTaskMatching(
      channelName,
      (task) =>
        task.resourceType === ResourceType.None ||
        task.resourceType === resourceType
    )
  );
}
