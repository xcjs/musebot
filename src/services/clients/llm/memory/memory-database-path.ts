import { join } from 'node:path';

export const MEMORY_DATABASE_DIRECTORY = 'workflows';
export const MEMORY_DATABASE_FILENAME = 'txt2txt/memory.db';

// The long-term memory and web index tables share one per-bot SQLite file.
export function resolveMemoryDatabasePath(botId: string): string {
  return join(MEMORY_DATABASE_DIRECTORY, botId, MEMORY_DATABASE_FILENAME);
}
