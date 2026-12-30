// Memory tools (Decisions 7, 32, 36, 39, 40): search over the existing
// memory DB plus author-scoped CRUD entries. Search reuses the over-fetch /
// re-rank vector query with a user filter (Builder check: schema has
// LlmChatMessageRecord.userId + consent). CRUD entries store as user-scoped
// rows in the same database (builder call: dedicated MEMORY_ENTRY table via
// MemoryDatabase).

import { MemoryDatabase } from '../../clients/llm/memory/MemoryDatabase.js';
import { MemoryService } from '../../clients/llm/memory/MemoryService.js';
import { IBotServiceContainer } from '../../IBotServiceContainer.js';
import {
  IAgentTool,
  IToolContext,
  IToolParameters,
  IToolResult,
} from './IAgentTool.js';

async function requireConsent(
  services: IBotServiceContainer,
  userId: string
): Promise<boolean> {
  const memoryService = services.getMemoryService();
  return await memoryService.hasConsent(userId);
}

export class MemorySearchTool implements IAgentTool {
  readonly name = 'memory_search';
  readonly parallelSafe = true;
  readonly description =
    "Search the asker's long-term memories by similarity (ranked). Requires the asker's LTM consent.";
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'The similarity query.' },
      top_k: {
        type: 'number',
        description: 'Maximum results (default from config, cap 20).',
      },
    },
    required: ['query'],
    additionalProperties: false,
  };

  readonly #services: IBotServiceContainer;

  constructor(services: IBotServiceContainer) {
    this.#services = services;
  }

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    if (!(await requireConsent(this.#services, context.userId))) {
      return {
        ok: false,
        content:
          'This user has not consented to long-term memory (use the /memory slash command).',
      };
    }

    const query = (
      typeof input['query'] === 'string' ? input['query'] : ''
    ).trim();
    if (query.length === 0) {
      return { ok: false, content: 'The query parameter is required.' };
    }

    const topK = Math.min(Math.max(Number(input['top_k'] ?? 5), 1), 20);

    try {
      const memoryService: MemoryService =
        this.#services.getMemoryService() as MemoryService;
      const searchResults = await memoryService.searchUserMemories(
        query,
        context.userId,
        topK
      );

      if (searchResults.length === 0) {
        return { ok: true, content: 'No memories matched.' };
      }

      return {
        ok: true,
        content: searchResults
          .map((result) => `#${result.id} (${result.datetime}): ${result.text}`)
          .join('\n'),
      };
    } catch (error) {
      return {
        ok: false,
        content: `Memory search failed: ${(error as Error).message}`,
      };
    }
  }
}

export class MemoryReadTool implements IAgentTool {
  readonly name = 'memory_read';
  readonly parallelSafe = true;
  readonly description = 'Fetch stored memory entries by id (author-scoped).';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      ids: {
        type: 'array',
        items: { type: 'number' },
        description: 'Entry ids from memory_search/memory_create.',
      },
    },
    required: ['ids'],
    additionalProperties: false,
  };

  readonly #services: IBotServiceContainer;

  constructor(services: IBotServiceContainer) {
    this.#services = services;
  }

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    if (!(await requireConsent(this.#services, context.userId))) {
      return {
        ok: false,
        content: 'This user has not consented to long-term memory.',
      };
    }

    const ids = Array.isArray(input['ids'])
      ? (input['ids'] as unknown[])
          .map((id) => Number(id))
          .filter((id) => Number.isInteger(id) && id > 0)
          .slice(0, 20)
      : [];

    if (ids.length === 0) {
      return { ok: false, content: 'Provide entry ids.' };
    }

    const database = await this.#getDatabase(context);
    const entries = database.getMemoryEntriesById(ids, context.userId);

    if (entries.length === 0) {
      return {
        ok: false,
        content: 'No matching entries belong to you with those ids.',
      };
    }

    return {
      ok: true,
      content: entries.map((e) => `#${e.id}: ${e.text}`).join('\n\n'),
    };
  }

  async #getDatabase(context: IToolContext): Promise<MemoryDatabase> {
    const memoryService = context.services.getMemoryService() as MemoryService;
    return memoryService.getDatabaseForTools();
  }
}

export class MemoryListTool implements IAgentTool {
  readonly name = 'memory_list';
  readonly parallelSafe = true;
  readonly description =
    "List the asker's stored memory entries, most recent first (author-scoped, no query needed).";
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      limit: {
        type: 'number',
        description: 'Maximum entries to return (default 20, cap 50).',
      },
    },
    required: [],
    additionalProperties: false,
  };

  readonly #services: IBotServiceContainer;

  constructor(services: IBotServiceContainer) {
    this.#services = services;
  }

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    if (!(await requireConsent(this.#services, context.userId))) {
      return {
        ok: false,
        content: 'This user has not consented to long-term memory.',
      };
    }

    const rawLimit = Math.floor(Number(input['limit'] ?? 20));
    const limit = Number.isFinite(rawLimit)
      ? Math.min(Math.max(rawLimit, 1), 50)
      : 20;

    try {
      const memoryService: MemoryService =
        this.#services.getMemoryService() as MemoryService;
      const entries = (
        await memoryService.getDatabaseForTools()
      ).listMemoryEntries(context.userId, limit);

      if (entries.length === 0) {
        return { ok: true, content: 'No memory entries stored yet.' };
      }

      return {
        ok: true,
        content: entries
          .map((entry) => `#${entry.id} (${entry.createdAt}): ${entry.text}`)
          .join('\n'),
      };
    } catch (error) {
      return {
        ok: false,
        content: `Memory list failed: ${(error as Error).message}`,
      };
    }
  }
}

export class MemoryCreateTool implements IAgentTool {
  readonly name = 'memory_create';
  readonly write = true;
  readonly description =
    "Store a new entry in the asker's memory space (returns its id).";
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      text: { type: 'string', description: 'The memory text.' },
    },
    required: ['text'],
    additionalProperties: false,
  };

  readonly #services: IBotServiceContainer;

  constructor(services: IBotServiceContainer) {
    this.#services = services;
  }

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    if (!(await requireConsent(this.#services, context.userId))) {
      return {
        ok: false,
        content: 'This user has not consented to long-term memory.',
      };
    }

    const text = (
      typeof input['text'] === 'string' ? input['text'] : ''
    ).trim();
    if (text.length === 0 || text.length > 8000) {
      return { ok: false, content: 'Memory text must be 1-8000 characters.' };
    }

    const database = await (
      context.services.getMemoryService() as MemoryService
    ).getDatabaseForTools();
    const entryId = database.createMemoryEntry(
      context.userId,
      context.guildId,
      text
    );

    return { ok: true, content: `Stored memory entry #${entryId}.` };
  }
}

export class MemoryUpdateTool implements IAgentTool {
  readonly name = 'memory_update';
  readonly write = true;
  readonly description = "Edit an entry's text. Own entries only.";
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      id: { type: 'number', description: 'The entry id.' },
      text: { type: 'string', description: 'The new text.' },
    },
    required: ['id', 'text'],
    additionalProperties: false,
  };

  readonly #services: IBotServiceContainer;

  constructor(services: IBotServiceContainer) {
    this.#services = services;
  }

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    if (!(await requireConsent(this.#services, context.userId))) {
      return {
        ok: false,
        content: 'This user has not consented to long-term memory.',
      };
    }

    const id = Number(input['id'] ?? 0);
    const text = (
      typeof input['text'] === 'string' ? input['text'] : ''
    ).trim();

    if (!Number.isInteger(id) || id <= 0) {
      return { ok: false, content: 'Provide a valid entry id.' };
    }
    if (text.length === 0 || text.length > 8000) {
      return { ok: false, content: 'Memory text must be 1-8000 characters.' };
    }

    const database = await (
      context.services.getMemoryService() as MemoryService
    ).getDatabaseForTools();
    const updated = database.updateMemoryEntry(id, context.userId, text);

    if (!updated) {
      return {
        ok: false,
        content: `Entry #${id} was not found in your memory space.`,
      };
    }

    return { ok: true, content: `Updated memory entry #${id}.` };
  }
}

export class MemoryDeleteTool implements IAgentTool {
  readonly name = 'memory_delete';
  readonly destructive = true;
  readonly description = 'Remove an entry. Own entries only.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      id: { type: 'number', description: 'The entry id.' },
    },
    required: ['id'],
    additionalProperties: false,
  };

  readonly #services: IBotServiceContainer;

  constructor(services: IBotServiceContainer) {
    this.#services = services;
  }

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    if (!(await requireConsent(this.#services, context.userId))) {
      return {
        ok: false,
        content: 'This user has not consented to long-term memory.',
      };
    }

    const id = Number(input['id'] ?? 0);
    if (!Number.isInteger(id) || id <= 0) {
      return { ok: false, content: 'Provide a valid entry id.' };
    }

    const database = await (
      context.services.getMemoryService() as MemoryService
    ).getDatabaseForTools();
    const deleted = database.deleteMemoryEntry(id, context.userId);

    if (!deleted) {
      return {
        ok: false,
        content: `Entry #${id} was not found in your memory space.`,
      };
    }

    return { ok: true, content: `Deleted memory entry #${id}.` };
  }
}
