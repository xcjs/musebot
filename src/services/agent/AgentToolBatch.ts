// Batches consecutive parallel-safe tool calls together while keeping
// unsafe/mutating calls sequential at batch boundaries. Preserves the
// original call order for result replay.

export function partitionToolBatches<T>(
  items: readonly T[],
  isParallelSafe: (item: T) => boolean
): T[][] {
  const batches: T[][] = [];
  let safeBatch: T[] = [];

  const flushSafe = (): void => {
    if (safeBatch.length > 0) {
      batches.push(safeBatch);
      safeBatch = [];
    }
  };

  for (const item of items) {
    if (isParallelSafe(item)) {
      safeBatch.push(item);
    } else {
      flushSafe();
      batches.push([item]);
    }
  }
  flushSafe();

  return batches;
}
