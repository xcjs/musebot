import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';

import { createMockServiceContainer } from '../../../test-utils/mockBotServiceContainer.js';
import { ComfyUiSearchWorkflowsTool } from './ComfyUiTools.js';
import type { IToolContext } from './IAgentTool.js';

function makeContext(): IToolContext {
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

describe('ComfyUiSearchWorkflowsTool', () => {
  let workspace: string;
  let originalCwd: string;
  let services: never;

  beforeEach(() => {
    workspace = mkdtempSync(join(tmpdir(), 'musebot-workflow-search-test-'));
    originalCwd = process.cwd();
    process.chdir(workspace);

    const botRoot = join(workspace, 'workflows', 'bot-1');
    mkdirSync(join(botRoot, 'txt2img'), { recursive: true });
    mkdirSync(join(botRoot, 'img2img', 'contextual', 'deep'), {
      recursive: true,
    });
    mkdirSync(join(botRoot, 'txt2txt', 'skills', 'guide'), { recursive: true });
    mkdirSync(join(workspace, 'workflows', 'other-bot', 'txt2img'), {
      recursive: true,
    });

    writeFileSync(
      join(botRoot, 'txt2img', 'flux-scene.json'),
      JSON.stringify(
        {
          $musebotDefaults: {
            title: 'FLUX Scene',
            metadata: {
              description: [
                'Photo editing with FLUX.1-dev and a KONTEXT adapter.',
              ],
            },
          },
          '1': { class_type: 'KSampler', inputs: { sampler_name: 'euler' } },
        },
        null,
        2
      )
    );
    writeFileSync(
      join(botRoot, 'img2img', 'contextual', 'deep', 'edit.json'),
      JSON.stringify(
        {
          $musebotDefaults: {
            metadata: {
              description: ['Nested contextual Kontext edit workflow.'],
            },
          },
          '1': { class_type: 'ETN_LoadImageBase64' },
        },
        null,
        2
      )
    );
    writeFileSync(
      join(botRoot, 'img2img', 'named-only.json'),
      '{"1":{"class_type":"SaveImage"}}'
    );
    // Sidecars and other bots must not appear in workflow search results.
    writeFileSync(
      join(botRoot, 'txt2img', 'flux-scene.md'),
      'unique-sidecar-secret'
    );
    writeFileSync(
      join(botRoot, 'txt2txt', 'skills', 'guide', 'SKILL.md'),
      'unique-skill-secret'
    );
    writeFileSync(
      join(workspace, 'workflows', 'other-bot', 'txt2img', 'outside.json'),
      '{"secret":"unique-other-bot-secret"}'
    );

    services = {
      ...createMockServiceContainer(),
      configurationService: {
        ...createMockServiceContainer().configurationService,
        botId: 'bot-1',
      },
    } as never;
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(workspace, { recursive: true, force: true });
  });

  it('searches recursively across nested workflow directories with case-insensitive excerpts', async (): Promise<void> => {
    const result = await new ComfyUiSearchWorkflowsTool(services).execute(
      { query: 'kontext' },
      makeContext()
    );

    expect(result.ok).toBe(true);
    expect(result.content).toContain("Workflows matching 'kontext':");
    expect(result.content).toContain(
      '- txt2img/flux-scene.json (1 content match)'
    );
    expect(result.content).toContain(
      '- img2img/contextual/deep/edit.json (1 content match)'
    );
    expect(result.content).toMatch(/line \d+: .*KONTEXT/);
    expect(result.content).not.toContain('other-bot');
  });

  it('matches workflow paths even when the content does not contain the query', async (): Promise<void> => {
    const result = await new ComfyUiSearchWorkflowsTool(services).execute(
      { query: 'named-only' },
      makeContext()
    );

    expect(result.ok).toBe(true);
    expect(result.content).toContain('- img2img/named-only.json (path match)');
  });

  it('excludes sidecar markdown, skill packs, and other bot trees', async (): Promise<void> => {
    const tool = new ComfyUiSearchWorkflowsTool(services);

    for (const query of [
      'unique-sidecar-secret',
      'unique-skill-secret',
      'unique-other-bot-secret',
    ]) {
      const result = await tool.execute({ query }, makeContext());
      expect(result.ok).toBe(true);
      expect(result.content).toBe(`No workflows matched '${query}'.`);
    }
  });

  it('requires a non-empty query', async (): Promise<void> => {
    const result = await new ComfyUiSearchWorkflowsTool(services).execute(
      { query: '   ' },
      makeContext()
    );

    expect(result.ok).toBe(false);
    expect(result.content).toContain('query parameter is required');
  });

  it('is marked parallel-safe', (): void => {
    expect(new ComfyUiSearchWorkflowsTool(services).parallelSafe).toBe(true);
  });
});
