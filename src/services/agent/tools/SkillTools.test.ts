import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';

import { createMockServiceContainer } from '../../../test-utils/mockBotServiceContainer.js';
import {
  SkillCreateTool,
  SkillDeleteTool,
  SkillListTool,
  SkillReadTool,
  SkillSearchTool,
  SkillUpdateTool,
} from './SkillTools.js';
import { resolveSkillsBasePath } from './SkillTools.js';

function makeContext(): import('../tools/IAgentTool.js').IToolContext {
  return {
    services: null as never,
    channelId: 'channel-1',
    guildId: null,
    userId: 'user-1',
    username: 'tester',
    originMessageId: null,
    mediaRegistry: new Map(),
    scratchpad: new Map(),
    comfyUiJobs: [],
  };
}

describe('SkillTools (empty tree + full lifecycle)', () => {
  let workspace: string;
  let originalCwd: string;

  beforeEach(() => {
    workspace = mkdtempSync(join(tmpdir(), 'musebot-skill-tools-test-'));
    originalCwd = process.cwd();
    process.chdir(workspace);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(workspace, { recursive: true, force: true });
  });

  function services(): never {
    return {
      ...createMockServiceContainer(),
      configurationService: {
        ...createMockServiceContainer().configurationService,
        botId: '',
      },
    } as never;
  }

  it('tolerates and reports an empty skills tree', async () => {
    const result = await new SkillListTool(services()).execute(
      {},
      makeContext()
    );
    expect(result.ok).toBe(true);
    expect(result.content).toContain('No skill packs');
  });

  it('create → list → read → update → search round-trips a pack', async () => {
    const container = services();

    const created = await new SkillCreateTool(container).execute(
      {
        name: 'portrait-recipes',
        body: '---\nname: portrait-recipes\ndescription: Sabi and companions\n---\nKeep toffee/golden undertone wording.',
      },
      makeContext()
    );
    expect(created.ok).toBe(true);

    const listed = await new SkillListTool(container).execute(
      {},
      makeContext()
    );
    expect(listed.ok).toBe(true);
    expect(listed.content).toContain('portrait-recipes');
    expect(listed.content).toContain('Sabi and companions');

    const read = await new SkillReadTool(container).execute(
      { name: 'portrait-recipes' },
      makeContext()
    );
    expect(read.ok).toBe(true);
    expect(read.content).toContain('toffee/golden undertone');

    const updated = await new SkillUpdateTool(container).execute(
      {
        name: 'portrait-recipes',
        body: '---\nname: portrait-recipes\n---\nJet-black hair, never chocolate.',
      },
      makeContext()
    );
    expect(updated.ok).toBe(true);

    const search = await new SkillSearchTool(container).execute(
      { query: 'jet-black' },
      makeContext()
    );
    expect(search.ok).toBe(true);
    expect(search.content).toContain('portrait-recipes');

    const noMatch = await new SkillSearchTool(container).execute(
      { query: 'zzz-not-there' },
      makeContext()
    );
    expect(noMatch.ok).toBe(true);
    expect(noMatch.content).toContain('No skill packs matched');
  });

  it('rejects duplicate creation and enforces the 512KiB body cap', async () => {
    const container = services();

    await new SkillCreateTool(container).execute(
      { name: 'dup', body: 'x' },
      makeContext()
    );
    const again = await new SkillCreateTool(container).execute(
      { name: 'dup', body: 'y' },
      makeContext()
    );
    expect(again.ok).toBe(false);

    const oversized = await new SkillCreateTool(container).execute(
      { name: 'huge', body: 'a'.repeat(512 * 1024 + 1) },
      makeContext()
    );
    expect(oversized.ok).toBe(false);
  });

  it('reserves the user-preferences skill name for the preference tools', async () => {
    const container = services();

    const created = await new SkillCreateTool(container).execute(
      { name: 'user-preferences', body: 'x' },
      makeContext()
    );
    expect(created.ok).toBe(false);
    expect(created.content).toContain('reserved');
    expect(created.content).toContain('skill_user_preferences_update');

    const createdMixedCase = await new SkillCreateTool(container).execute(
      { name: 'User-Preferences', body: 'x' },
      makeContext()
    );
    expect(createdMixedCase.ok).toBe(false);
    expect(createdMixedCase.content).toContain('reserved');

    const updated = await new SkillUpdateTool(container).execute(
      { name: 'user-preferences', body: 'y' },
      makeContext()
    );
    expect(updated.ok).toBe(false);
    expect(updated.content).toContain('reserved');

    const deleted = await new SkillDeleteTool(container).execute(
      { name: 'user-preferences' },
      makeContext()
    );
    expect(deleted.ok).toBe(false);
    expect(deleted.content).toContain('reserved');
  });

  it('scopes the skills tree to the configured botId instance only', async () => {
    const globalRoot = resolveSkillsBasePath(null);
    mkdirSync(join(globalRoot, 'global-pack'), { recursive: true });
    writeFileSync(
      join(globalRoot, 'global-pack', 'SKILL.md'),
      'global pack body'
    );

    const botServices = {
      ...createMockServiceContainer(),
      configurationService: {
        ...createMockServiceContainer().configurationService,
        botId: 'bot-1',
      },
    } as never;

    const botRoot = resolveSkillsBasePath('bot-1');
    mkdirSync(join(botRoot, 'bot-pack'), { recursive: true });
    writeFileSync(join(botRoot, 'bot-pack', 'SKILL.md'), 'bot pack body');

    // The botId-less tree is not co-indexed when a botId is configured.
    const listed = await new SkillListTool(botServices).execute(
      {},
      makeContext()
    );
    expect(listed.content).toContain('bot-pack');
    expect(listed.content).not.toContain('global-pack');

    // With no botId, the botId-less root applies (workflow folder fallback
    // convention).
    const rootless = await new SkillListTool(services()).execute(
      {},
      makeContext()
    );
    expect(rootless.content).toContain('global-pack');
  });
});
