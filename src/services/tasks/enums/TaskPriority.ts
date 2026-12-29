// Task scheduling priority. Higher values are picked first within a task
// channel; tasks with equal priority keep their creation order.
export enum TaskPriority {
  Background = 0,
  Normal = 1,
}
