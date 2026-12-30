// Per-user response preferences live in one skill store under the bot's skills
// tree: workflows/<botId>/txt2txt/skills/user-preferences/. Each active user's
// preferences are stored in <userId>.md; the tools only expose the active
// caller's file and never accept another user's id.

import fs from 'node:fs/promises';
import path from 'node:path';

import { BufferEncoding } from '../../../enums/BufferEncoding.js';
import {
  IAgentTool,
  IToolContext,
  IToolParameters,
  IToolResult,
} from './IAgentTool.js';
import {
  resolveSkillsBasePath,
  USER_PREFERENCES_SKILL_NAME,
} from './SkillTools.js';

export { USER_PREFERENCES_SKILL_NAME } from './SkillTools.js';
export const USER_PREFERENCES_SKILL_FILE = 'SKILL.md';
export const MAX_USER_PREFERENCES_BYTES = 64 * 1024;

const DEFAULT_USER_PREFERENCES_SKILL = `---
name: user-preferences
description: Durable per-user response preferences, one markdown file per Discord user id.
---
This skill pack is the single store for durable per-user response preferences.

Each \`<userId>.md\` file contains only that user's preferences (tone, format,
length, form of address, recurring behavior). Use \`skill_user_preferences_read\`
and \`skill_user_preferences_update\` to access the active user's file; never
store secrets, credentials, or transient task details here.
`;

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function resolveUserPreferencesStorePath(botId: string | null): string {
  return path.join(resolveSkillsBasePath(botId), USER_PREFERENCES_SKILL_NAME);
}

export function sanitizePreferenceUserId(userId: string): string {
  return userId.trim().replaceAll(/[^A-Za-z0-9_-]/gu, '-');
}

function preferenceFilePath(storePath: string, userId: string): string | null {
  const safeUserId = sanitizePreferenceUserId(userId);
  if (safeUserId.length === 0) {
    return null;
  }
  return path.join(storePath, `${safeUserId}.md`);
}

async function ensureUserPreferencesStore(storePath: string): Promise<void> {
  await fs.mkdir(storePath, { recursive: true });
  const skillPath = path.join(storePath, USER_PREFERENCES_SKILL_FILE);
  try {
    await fs.access(skillPath);
  } catch {
    await fs.writeFile(
      skillPath,
      DEFAULT_USER_PREFERENCES_SKILL,
      BufferEncoding.UTF8
    );
  }
}

export class UserPreferencesReadTool implements IAgentTool {
  readonly name = 'skill_user_preferences_read';
  readonly parallelSafe = true;
  readonly description =
    "Read the active user's saved response preferences from the single user-preferences skill store (<userId>.md).";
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
    context: IToolContext
  ): Promise<IToolResult> {
    const botId = this.#services.configurationService.botId || null;
    const storePath = resolveUserPreferencesStorePath(botId);
    const filePath = preferenceFilePath(storePath, context.userId);

    if (filePath === null) {
      return { ok: false, content: 'The active user id is unavailable.' };
    }

    try {
      const content = await fs.readFile(filePath, BufferEncoding.UTF8);
      return { ok: true, content };
    } catch {
      return {
        ok: true,
        content: 'No saved preferences for the active user yet.',
      };
    }
  }
}

export class UserPreferencesUpdateTool implements IAgentTool {
  readonly name = 'skill_user_preferences_update';
  readonly write = true;
  readonly description =
    "Create or replace the active user's response preferences in the single user-preferences skill store (<userId>.md). Creates the store if missing; read and merge existing preferences before updating. Never store secrets, credentials, or transient task details.";
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      preferences: {
        type: 'string',
        description:
          "Full markdown content for the active user's preference file.",
      },
    },
    required: ['preferences'],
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
    context: IToolContext
  ): Promise<IToolResult> {
    const preferences = asString(input['preferences']);
    if (
      preferences.trim().length === 0 ||
      preferences.length > MAX_USER_PREFERENCES_BYTES
    ) {
      return {
        ok: false,
        content: `Preferences must be 1-${MAX_USER_PREFERENCES_BYTES} bytes.`,
      };
    }

    const botId = this.#services.configurationService.botId || null;
    const storePath = resolveUserPreferencesStorePath(botId);
    const filePath = preferenceFilePath(storePath, context.userId);
    if (filePath === null) {
      return { ok: false, content: 'The active user id is unavailable.' };
    }

    await ensureUserPreferencesStore(storePath);
    // Preference updates clear any readonly flag instead of exempting the
    // store from the skill readonly rule.
    await fs.chmod(storePath, 0o755).catch((): void => undefined);
    await fs
      .chmod(path.join(storePath, USER_PREFERENCES_SKILL_FILE), 0o644)
      .catch((): void => undefined);
    await fs.chmod(filePath, 0o644).catch((): void => undefined);
    await fs.writeFile(filePath, preferences, BufferEncoding.UTF8);

    return {
      ok: true,
      content: `Saved preferences for the active user in the ${USER_PREFERENCES_SKILL_NAME} skill store.`,
    };
  }
}
