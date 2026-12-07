import { existsSync, mkdirSync, mkdtempSync, readFileSync,rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';

import { createMockServiceContainer } from '../../../test-utils/mockBotServiceContainer.js';
import { FileMarkReadonlyTool } from './ComfyUiTools.js';
import { guessContentType, resolveContentType } from './MediaContentType.js';
import { resolveSkillsBasePath, SkillDeleteTool } from './SkillTools.js';

describe('FileMarkReadonlyTool', () => {
  let workspace: string;
  let originalCwd: string;

  beforeEach(() => {
    workspace = mkdtempSync(join(tmpdir(), 'musebot-readonly-test-'));
    originalCwd = process.cwd();
    process.chdir(workspace);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(workspace, { recursive: true, force: true });
  });

  it('locks a workflow after a successful run (validation gate)', async () => {
    const botId = 'bot-1';
    const dir = join(workspace, 'workflows', botId, 'txt2img');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'test.json'), '{"a":1}');

    expect(existsSync(join(dir, 'test.json'))).toBe(true);

    const tool = new FileMarkReadonlyTool({
      ...createMockServiceContainer(),
      configurationService: { ...createMockServiceContainer().configurationService, botId }
    } as never);

    // No run yet: rejected.
    const blocked = await tool.execute({ path: 'txt2img/test.json' }, makeContext());
    expect(blocked.ok).toBe(false);
    expect(existsSync(join(dir, '.test.json.readonly'))).toBe(false);

    // Ledger a successful run for the catalog name.
    const { estimateLedger } = await import('./ComfyUiTools.js');
    estimateLedger.set(`txt2img/test.json`, [120000]);

    const result = await tool.execute({ path: 'txt2img/test.json' }, makeContext());
    expect(result.ok).toBe(true);
    expect(existsSync(join(dir, '.test.json.readonly'))).toBe(true);
  });

  it('rejects unknown paths and files outside the tree', async () => {
    const tool = new FileMarkReadonlyTool(createMockServiceContainer() as never);

    const missing = await tool.execute({ path: 'bot-1/txt2img/nope.json' }, makeContext());
    expect(missing.ok).toBe(false);

    const escape = await tool.execute({ path: '../outside.json' }, makeContext());
    expect(escape.ok).toBe(false);
  });
});

describe('readonly guards (create/update/delete)', () => {
  let workspace: string;
  let originalCwd: string;

  beforeEach(() => {
    workspace = mkdtempSync(join(tmpdir(), 'musebot-workflow-guard-test-'));
    originalCwd = process.cwd();
    process.chdir(workspace);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(workspace, { recursive: true, force: true });
  });

  it('rejects updating or deleting a workflow with a readonly marker', async () => {
    const botId = 'bot-1';
    const services = {
      ...createMockServiceContainer(),
      configurationService: { ...createMockServiceContainer().configurationService, botId },
      workflowService: { loadWorkflows: (): Promise<void> => Promise.resolve(undefined) }
    } as never;

    const dir = join(workspace, 'workflows', botId, 'txt2img');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'locked.json'), '{"a":1}');
    writeFileSync(join(dir, '.locked.json.readonly'), '');

    const update = await new (await import('./ComfyUiTools.js')).ComfyUiUpdateWorkflowTool(services)
      .execute({ name: `txt2img/locked.json`, content: '{"b":2}' }, makeContext());
    expect(update.ok).toBe(false);
    expect(readFileSync(join(dir, 'locked.json'), 'utf8')).toBe('{"a":1}');

    const remove = await new (await import('./ComfyUiTools.js')).ComfyUiDeleteWorkflowTool(services)
      .execute({ name: `txt2img/locked.json` }, makeContext());
    expect(remove.ok).toBe(false);
    expect(existsSync(join(dir, 'locked.json'))).toBe(true);
  });

  it('locks a skill pack and then blocks its deletion', async () => {
    const botId = 'bot-1';
    const services = { ...createMockServiceContainer(),
      configurationService: { ...createMockServiceContainer().configurationService, botId } } as never;

    const skillsRoot = resolveSkillsBasePath(botId);
    const packDir = join(skillsRoot, 'my-pack');
    mkdirSync(packDir, { recursive: true });
    writeFileSync(join(packDir, 'SKILL.md'), '---\nname: my-pack\n---\nbody');

    const lock = await new FileMarkReadonlyTool(services)
      .execute({ path: 'skills/my-pack' }, makeContext());
    expect(lock.ok).toBe(true);
    expect(existsSync(join(packDir, '.SKILL.md.readonly'))).toBe(true);

    const remove = await new SkillDeleteTool(services).execute({ name: 'my-pack' }, makeContext());
    expect(remove.ok).toBe(false);
    expect(existsSync(join(packDir, 'SKILL.md'))).toBe(true);
  });
});

describe('media content types', () => {
  it('maps audio extensions', (): void => {
    expect(guessContentType('song.wav')).toBe('audio/wav');
    expect(guessContentType('song.flac')).toBe('audio/flac');
    expect(guessContentType('song.ogg')).toBe('audio/ogg');
    expect(guessContentType('song.m4a')).toBe('audio/mp4');
  });

  it('keeps the existing image, video, and audio maps', (): void => {
    expect(guessContentType('render.png')).toBe('image/png');
    expect(guessContentType('photo.jpeg')).toBe('image/jpeg');
    expect(guessContentType('clip.webp')).toBe('image/webp');
    expect(guessContentType('frame.gif')).toBe('image/gif');
    expect(guessContentType('voice.mp3')).toBe('audio/mpeg');
    expect(guessContentType('clip.mp4')).toBe('video/mp4');
    expect(guessContentType('clip.webm')).toBe('video/webm');
  });

  it('derives the type from the filename when the blob type is empty or generic', (): void => {
    expect(resolveContentType('application/octet-stream', 'clip.mp4')).toBe('video/mp4');
    expect(resolveContentType('', 'voice.wav')).toBe('audio/wav');
  });

  it('passes a real content type through untouched', (): void => {
    expect(resolveContentType('image/png', 'x.wav')).toBe('image/png');
    expect(resolveContentType('audio/ogg', 'clip.wav')).toBe('audio/ogg');
  });

  it('falls back to application/octet-stream for unmappable files', (): void => {
    expect(resolveContentType('application/octet-stream', 'mystery.bin')).toBe('application/octet-stream');
    expect(resolveContentType('', 'archive.bin')).toBe('application/octet-stream');
  });
});

// Minimal IToolContext: the readonly/file tools never touch Discord or ComfyUI.
function makeContext(): import('./IAgentTool.js').IToolContext {
  return {
    services: null as never,
    channelId: 'channel-1',
    guildId: null,
    userId: 'user-1',
    username: 'tester',
    originMessageId: null,
    mediaRegistry: new Map()
  };
}
