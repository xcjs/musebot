import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';

import { BufferEncoding } from '../../../enums/BufferEncoding.js';
import { createMockServiceContainer } from '../../../test-utils/mockBotServiceContainer.js';
import {
  sanitizePreferenceUserId,
  UserPreferencesReadTool,
  UserPreferencesUpdateTool,
} from './UserPreferencesTools.js';

function makeContext(
  userId = 'user-1'
): import('./IAgentTool.js').IToolContext {
  return {
    services: null as never,
    channelId: 'channel-1',
    guildId: null,
    userId,
    username: 'tester',
    originMessageId: null,
    mediaRegistry: new Map(),
    scratchpad: new Map(),
    comfyUiJobs: [],
  };
}

describe('UserPreferencesTools', () => {
  let workspace: string;
  let originalCwd: string;

  beforeEach(() => {
    workspace = mkdtempSync(join(tmpdir(), 'musebot-user-prefs-test-'));
    originalCwd = process.cwd();
    process.chdir(workspace);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(workspace, { recursive: true, force: true });
  });

  function services(): never {
    const base = createMockServiceContainer();
    return {
      ...base,
      configurationService: {
        ...base.configurationService,
        botId: 'bot-1',
      },
    } as never;
  }

  function storePath(): string {
    return join(
      workspace,
      'workflows',
      'bot-1',
      'txt2txt',
      'skills',
      'user-preferences'
    );
  }

  it('exposes the preferences tools under the skills namespace with expected flags', () => {
    const read = new UserPreferencesReadTool(services());
    const update = new UserPreferencesUpdateTool(services());

    expect(read.name).toBe('skill_user_preferences_read');
    expect(read.parallelSafe).toBe(true);
    expect(update.name).toBe('skill_user_preferences_update');
    expect(update.write).toBe(true);
  });

  it('reads empty preferences without creating the store', async () => {
    const container = services();
    const result = await new UserPreferencesReadTool(container).execute(
      {},
      makeContext('user-1')
    );

    expect(result.ok).toBe(true);
    expect(result.content).toContain('No saved preferences');
    expect(existsSync(storePath())).toBe(false);
  });

  it('creates the store and SKILL.md on update, then reads the active user file', async () => {
    const container = services();

    const saved = await new UserPreferencesUpdateTool(container).execute(
      { preferences: 'Use short bullet points.' },
      makeContext('user-1')
    );
    expect(saved.ok).toBe(true);
    expect(saved.content).toContain('Saved preferences for the active user');
    expect(existsSync(join(storePath(), 'SKILL.md'))).toBe(true);
    expect(
      readFileSync(join(storePath(), 'user-1.md'), BufferEncoding.UTF8)
    ).toBe('Use short bullet points.');

    const read = await new UserPreferencesReadTool(container).execute(
      {},
      makeContext('user-1')
    );
    expect(read.ok).toBe(true);
    expect(read.content).toBe('Use short bullet points.');
  });

  it('keeps each active user scoped to their own file', async () => {
    const container = services();

    await new UserPreferencesUpdateTool(container).execute(
      { preferences: 'User one prefers brief answers.' },
      makeContext('user-1')
    );
    await new UserPreferencesUpdateTool(container).execute(
      { preferences: 'User two prefers detailed examples.' },
      makeContext('user-2')
    );

    const userTwoRead = await new UserPreferencesReadTool(container).execute(
      {},
      makeContext('user-2')
    );
    expect(userTwoRead.content).toBe('User two prefers detailed examples.');
    expect(
      readFileSync(join(storePath(), 'user-1.md'), BufferEncoding.UTF8)
    ).toBe('User one prefers brief answers.');
  });

  it('clears the readonly flag when saving preferences', async () => {
    const container = services();
    await new UserPreferencesUpdateTool(container).execute(
      { preferences: 'First preference.' },
      makeContext('user-1')
    );
    const skillPath = join(storePath(), 'SKILL.md');
    const preferencePath = join(storePath(), 'user-1.md');
    chmodSync(skillPath, 0o444);
    chmodSync(preferencePath, 0o444);

    const updated = await new UserPreferencesUpdateTool(container).execute(
      { preferences: 'Updated preference.' },
      makeContext('user-1')
    );
    expect(updated.ok).toBe(true);
    expect(readFileSync(preferencePath, BufferEncoding.UTF8)).toBe(
      'Updated preference.'
    );
    expect(statSync(skillPath).mode & 0o222).not.toBe(0);
    expect(statSync(preferencePath).mode & 0o222).not.toBe(0);
  });

  it('sanitizes unsafe user ids and rejects invalid input', async () => {
    expect(sanitizePreferenceUserId('../evil/id')).toBe('---evil-id');

    const container = services();
    const empty = await new UserPreferencesUpdateTool(container).execute(
      { preferences: '   ' },
      makeContext('user-1')
    );
    expect(empty.ok).toBe(false);

    const oversized = await new UserPreferencesUpdateTool(container).execute(
      { preferences: 'a'.repeat(64 * 1024 + 1) },
      makeContext('user-1')
    );
    expect(oversized.ok).toBe(false);

    const missingUser = await new UserPreferencesUpdateTool(container).execute(
      { preferences: 'Hi' },
      makeContext('')
    );
    expect(missingUser.ok).toBe(false);
    expect(missingUser.content).toContain('active user id is unavailable');
  });
});
