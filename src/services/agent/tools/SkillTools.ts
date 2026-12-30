// Skill pack tools (Decisions 8, 14, 18-19, 26, 37-38, 41): markdown data,
// tool-only access, progressive disclosure. Tree: workflows/<botId>/txt2txt/skills/
// (instance-scoped; `workflows/txt2txt/skills/` only when no botId is configured).
// Bundled packs and read-only packs (filesystem read-only attribute on
// SKILL.md) are protected from delete/update.

import fs from 'node:fs/promises';
import path from 'node:path';

import { BufferEncoding } from '../../../enums/BufferEncoding.js';
import {
  IAgentTool,
  IToolContext,
  IToolParameters,
  IToolResult,
} from './IAgentTool.js';

const SKILL_FILE = 'SKILL.md';
export const USER_PREFERENCES_SKILL_NAME = 'user-preferences';

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function isReservedSkillName(name: string): boolean {
  const normalized = name
    .trim()
    .replaceAll('\\', '/')
    .replace(/(^\/|\/$)/gu, '')
    .toLowerCase();
  return normalized === USER_PREFERENCES_SKILL_NAME;
}
const MAX_SKILL_BYTES = 512 * 1024;

export function resolveSkillsBasePath(botId: string | null): string {
  return botId
    ? path.resolve('./workflows', botId, 'txt2txt', 'skills')
    : path.resolve('./workflows', 'txt2txt', 'skills');
}

async function isReadonly(filePath: string): Promise<boolean> {
  try {
    const stats = await fs.stat(filePath);
    return (stats.mode & 0o222) === 0;
  } catch {
    return false;
  }
}

interface ISkillIndexEntry {
  name: string;
  dir: string;
  filePath: string;
  frontMatter: string;
}

// Walks the skills tree and indexes packs (SKILL.md files inside their own
// directories). Empty-tolerant (Decision 19).
export async function indexSkills(
  botId: string | null
): Promise<ISkillIndexEntry[]> {
  // Decision 14 (amended): the skills tree is instance-scoped — exactly one
  // root applies. The per-bot `workflows/<botId>/txt2txt/skills/` tree when
  // botId is configured; the botId-less `workflows/txt2txt/skills/` root otherwise (mirroring
  // the workflow folder fallback convention). The botId-less tree is never
  // co-indexed when a per-bot tree exists.
  return await indexSkillsTree(resolveSkillsBasePath(botId));
}

async function indexSkillsTree(basePath: string): Promise<ISkillIndexEntry[]> {
  const entries: ISkillIndexEntry[] = [];

  async function walk(dir: string): Promise<void> {
    let dirents: import('node:fs').Dirent[];
    try {
      dirents = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const dirent of dirents) {
      if (dirent.isDirectory()) {
        await walk(path.join(dir, dirent.name));
        continue;
      }

      if (dirent.isFile() && dirent.name === SKILL_FILE) {
        const filePath = path.join(dir, dirent.name);
        try {
          const stat = await fs.stat(filePath);
          if (stat.size > MAX_SKILL_BYTES) {
            continue;
          }

          const content = await fs.readFile(filePath, BufferEncoding.UTF8);
          entries.push({
            name: path.relative(basePath, dir).replaceAll('\\', '/'),
            dir,
            filePath,
            frontMatter: extractFrontMatter(content),
          });
        } catch {
          continue;
        }
      }
    }
  }

  await walk(basePath);
  return entries;
}

function extractFrontMatter(content: string): string {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(content);
  return match?.[1] ?? '';
}

function findSkill(
  entries: ISkillIndexEntry[],
  name: string
): ISkillIndexEntry | undefined {
  const needle = name.replaceAll('\\', '/').replace(/(^\/|\/$)/gu, '');
  return entries.find(
    (entry) =>
      entry.name === needle ||
      entry.name === `${needle}/${SKILL_FILE.replace('.md', '')}`
  );
}

export class SkillListTool implements IAgentTool {
  readonly name = 'skill_list';
  readonly parallelSafe = true;
  readonly description =
    'List available skill packs with their front matter (name, description, metadata). Full bodies are only read via skill_read.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false,
  };

  readonly #services: import('../../IBotServiceContainer.js').IBotServiceContainer;

  constructor(
    services: import('../../IBotServiceContainer.js').IBotServiceContainer
  ) {
    this.#services = services;
  }

  async execute(
    _input: Record<string, unknown>,
    _context: IToolContext
  ): Promise<IToolResult> {
    const botId = this.#services.configurationService.botId || null;
    const entries = await indexSkills(botId);

    if (entries.length === 0) {
      return {
        ok: true,
        content: 'No skill packs installed under the skills tree.',
      };
    }

    const lines = entries.map((entry) =>
      entry.frontMatter.length > 0
        ? `- ${entry.name}\n${entry.frontMatter
            .split('\n')
            .map((line) => `  ${line}`)
            .join('\n')}`
        : `- ${entry.name}`
    );

    return { ok: true, content: lines.join('\n').slice(0, 20000) };
  }
}

export class SkillReadTool implements IAgentTool {
  readonly name = 'skill_read';
  readonly parallelSafe = true;
  readonly description = "Read a skill pack's full markdown body (SKILL.md).";
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Skill pack name from skill_list.' },
    },
    required: ['name'],
    additionalProperties: false,
  };

  readonly #services: import('../../IBotServiceContainer.js').IBotServiceContainer;

  constructor(
    services: import('../../IBotServiceContainer.js').IBotServiceContainer
  ) {
    this.#services = services;
  }

  async execute(
    input: Record<string, unknown>,
    _context: IToolContext
  ): Promise<IToolResult> {
    const botId = this.#services.configurationService.botId || null;
    const entries = await indexSkills(botId);
    const entry = findSkill(entries, asString(input['name']));

    if (entry === undefined) {
      return {
        ok: false,
        content: `Skill '${asString(input['name'])}' was not found. Use skill_list first.`,
      };
    }

    const content = await fs.readFile(entry.filePath, BufferEncoding.UTF8);
    return { ok: true, content: content.slice(0, 60000) };
  }
}

export class SkillSearchTool implements IAgentTool {
  readonly name = 'skill_search';
  readonly parallelSafe = true;
  readonly description =
    'Search skill packs (names, front matter, bodies) for a text match; returns matching packs and excerpts.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Case-insensitive text to match.' },
    },
    required: ['query'],
    additionalProperties: false,
  };

  readonly #services: import('../../IBotServiceContainer.js').IBotServiceContainer;

  constructor(
    services: import('../../IBotServiceContainer.js').IBotServiceContainer
  ) {
    this.#services = services;
  }

  async execute(
    input: Record<string, unknown>,
    _context: IToolContext
  ): Promise<IToolResult> {
    const query = asString(input['query']).toLowerCase();
    if (query.length === 0) {
      return { ok: false, content: 'The query parameter is required.' };
    }

    const botId = this.#services.configurationService.botId || null;
    const entries = await indexSkills(botId);

    const lines: string[] = [];
    for (const entry of entries) {
      const content = await fs.readFile(entry.filePath, BufferEncoding.UTF8);
      const haystack =
        `${entry.name}\n${entry.frontMatter}\n${content}`.toLowerCase();

      const index = haystack.indexOf(query);
      if (index === -1) {
        continue;
      }

      const start = Math.max(0, index - 80);
      const excerpt = content.slice(start, index + 160).replaceAll('\n', ' ');
      lines.push(`- ${entry.name}: …${excerpt}…`);
    }

    if (lines.length === 0) {
      return { ok: true, content: 'No skill packs matched the query.' };
    }

    return { ok: true, content: lines.join('\n') };
  }
}

export class SkillCreateTool implements IAgentTool {
  readonly name = 'skill_create';
  readonly write = true;
  readonly description =
    'Create a new skill pack (SKILL.md name + markdown body) under the skills tree.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        description: 'Pack directory name (letters, digits, dashes).',
      },
      body: {
        type: 'string',
        description: 'The full SKILL.md markdown body (front matter optional).',
      },
    },
    required: ['name', 'body'],
    additionalProperties: false,
  };

  readonly #services: import('../../IBotServiceContainer.js').IBotServiceContainer;

  constructor(
    services: import('../../IBotServiceContainer.js').IBotServiceContainer
  ) {
    this.#services = services;
  }

  async execute(
    input: Record<string, unknown>,
    _context: IToolContext
  ): Promise<IToolResult> {
    const name = asString(input['name']).replaceAll(/[^A-Za-z0-9_-]/gu, '-');
    const body = asString(input['body']);

    if (name.length === 0) {
      return { ok: false, content: 'A pack name is required.' };
    }
    if (isReservedSkillName(name)) {
      return {
        ok: false,
        content: `The '${USER_PREFERENCES_SKILL_NAME}' skill name is reserved. Use skill_user_preferences_update to manage user preferences.`,
      };
    }
    if (body.length === 0 || body.length > MAX_SKILL_BYTES) {
      return { ok: false, content: `Body must be 1-${MAX_SKILL_BYTES} bytes.` };
    }

    const botId = this.#services.configurationService.botId || null;
    const dir = path.join(resolveSkillsBasePath(botId), name);
    const filePath = path.join(dir, SKILL_FILE);

    if (await isReadonly(filePath)) {
      return {
        ok: false,
        content: 'A readonly pack already occupies that name.',
      };
    }

    try {
      await fs.access(filePath);
      return {
        ok: false,
        content: `Skill '${name}' already exists. Use skill_update to edit it.`,
      };
    } catch {
      // New pack.
    }

    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(filePath, body, BufferEncoding.UTF8);

    return {
      ok: true,
      content: `Skill pack '${name}' created at ${dir}/${SKILL_FILE}.`,
    };
  }
}

export class SkillUpdateTool implements IAgentTool {
  readonly name = 'skill_update';
  readonly write = true;
  readonly description =
    'Edit an existing pack in place (body and/or front matter). Readonly packs are rejected.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Pack name from skill_list.' },
      body: { type: 'string', description: 'The full new SKILL.md content.' },
    },
    required: ['name', 'body'],
    additionalProperties: false,
  };

  readonly #services: import('../../IBotServiceContainer.js').IBotServiceContainer;

  constructor(
    services: import('../../IBotServiceContainer.js').IBotServiceContainer
  ) {
    this.#services = services;
  }

  async execute(
    input: Record<string, unknown>,
    _context: IToolContext
  ): Promise<IToolResult> {
    if (isReservedSkillName(asString(input['name']))) {
      return {
        ok: false,
        content: `The '${USER_PREFERENCES_SKILL_NAME}' skill name is reserved. Use skill_user_preferences_update to manage user preferences.`,
      };
    }

    const botId = this.#services.configurationService.botId || null;
    const entries = await indexSkills(botId);
    const entry = findSkill(entries, asString(input['name']));

    if (entry === undefined) {
      return {
        ok: false,
        content: `Skill '${asString(input['name'])}' was not found.`,
      };
    }

    if (await isReadonly(entry.filePath)) {
      return {
        ok: false,
        content: 'This pack is readonly and cannot be updated.',
      };
    }

    await fs.writeFile(
      entry.filePath,
      asString(input['body']),
      BufferEncoding.UTF8
    );

    return { ok: true, content: `Skill pack '${entry.name}' updated.` };
  }
}

export class SkillDeleteTool implements IAgentTool {
  readonly name = 'skill_delete';
  readonly destructive = true;
  readonly description =
    'Delete a skill pack directory. Readonly packs (bundled or locked) are rejected.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Pack name from skill_list.' },
    },
    required: ['name'],
    additionalProperties: false,
  };

  readonly #services: import('../../IBotServiceContainer.js').IBotServiceContainer;

  constructor(
    services: import('../../IBotServiceContainer.js').IBotServiceContainer
  ) {
    this.#services = services;
  }

  async execute(
    input: Record<string, unknown>,
    _context: IToolContext
  ): Promise<IToolResult> {
    if (isReservedSkillName(asString(input['name']))) {
      return {
        ok: false,
        content: `The '${USER_PREFERENCES_SKILL_NAME}' skill name is reserved. Use skill_user_preferences_update to manage user preferences.`,
      };
    }

    const botId = this.#services.configurationService.botId || null;
    const entries = await indexSkills(botId);
    const entry = findSkill(entries, asString(input['name']));

    if (entry === undefined) {
      return {
        ok: false,
        content: `Skill '${asString(input['name'])}' was not found.`,
      };
    }

    if (await isReadonly(entry.filePath)) {
      return {
        ok: false,
        content: 'This pack is readonly and cannot be deleted.',
      };
    }

    // Remove the SKILL.md; if the pack dir is empty
    // after, prune it. Siblings (extra files) stay — the tree is
    // user-authorable.
    await fs.rm(entry.filePath);

    try {
      const remaining = await fs.readdir(entry.dir);
      if (remaining.length === 0) {
        await fs.rmdir(entry.dir);
      }
    } catch {
      // Directory listing failure is non-fatal.
    }

    return { ok: true, content: `Skill pack '${entry.name}' deleted.` };
  }
}
