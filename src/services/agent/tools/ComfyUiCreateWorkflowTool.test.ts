import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';

import { createMockServiceContainer } from '../../../test-utils/mockBotServiceContainer.js';
import {
  ComfyUiCreateWorkflowTool,
  ComfyUiUpdateWorkflowTool,
  ComfyUiValidateWorkflowTool,
} from './ComfyUiTools.js';

function makeContext(): import('./IAgentTool.js').IToolContext {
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

describe('ComfyUiCreateWorkflowTool', () => {
  let workspace: string;
  let originalCwd: string;
  let services: never;

  beforeEach(() => {
    workspace = mkdtempSync(join(tmpdir(), 'musebot-workflow-create-test-'));
    originalCwd = process.cwd();
    process.chdir(workspace);

    services = {
      ...createMockServiceContainer(),
      configurationService: {
        ...createMockServiceContainer().configurationService,
        botId: '',
      },
      workflowService: {
        loadWorkflows: (): Promise<void> => Promise.resolve(undefined),
      },
    } as never;
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(workspace, { recursive: true, force: true });
  });

  it('declares raw workflow template parameters so Handlebars placeholders survive the loop pass', () => {
    expect(new ComfyUiUpdateWorkflowTool(services).rawParameters).toEqual([
      'content',
    ]);
    expect(new ComfyUiValidateWorkflowTool(services).rawParameters).toEqual([
      'graph',
    ]);
  });

  it('scaffolds a $musebotDefaults template and rejects duplicates/unknown types', async () => {
    const tool = new ComfyUiCreateWorkflowTool(services);

    const created = await tool.execute(
      {
        name: 'my-portrait-lora',
        featureType: 'txt2img',
        defaults: { prompt: 'a cozy portrait', steps: 24 },
      },
      makeContext()
    );

    expect(created.ok).toBe(true);

    const filePath = join(
      workspace,
      'workflows',
      'txt2img',
      'my-portrait-lora.json'
    );
    const scaffold = JSON.parse(readFileSync(filePath, 'utf8')) as {
      $musebotDefaults: {
        prompt: string;
        workflow: string;
        steps: number;
        metadata: {
          description: string[];
          bestFor: string[];
          tags: string[];
          samplerSettings: unknown[];
        };
      };
    };

    expect(scaffold.$musebotDefaults.prompt).toBe('a cozy portrait');
    expect(scaffold.$musebotDefaults.workflow).toBe('txt2img/my-portrait-lora');
    expect(scaffold.$musebotDefaults.steps).toBe(24);
    expect(scaffold.$musebotDefaults.metadata).toEqual({
      description: [],
      bestFor: [],
      tags: [],
      samplerSettings: [],
    });

    const duplicate = await tool.execute(
      { name: 'my-portrait-lora', featureType: 'txt2img' },
      makeContext()
    );
    expect(duplicate.ok).toBe(false);
    expect(duplicate.content).toContain('already exists');

    const unknownType = await tool.execute(
      { name: 'other', featureType: 'not-a-feature' },
      makeContext()
    );
    expect(unknownType.ok).toBe(false);
  });

  it('rejects path-like names instead of silently sanitizing them', async () => {
    const tool = new ComfyUiCreateWorkflowTool(services);

    const relative = await tool.execute(
      { name: 'txt2img/evil', featureType: 'txt2img' },
      makeContext()
    );
    expect(relative.ok).toBe(false);
    expect(relative.content).toContain('plain file name');
    expect(
      existsSync(join(workspace, 'workflows', 'txt2img', 'txt2img-evil.json'))
    ).toBe(false);

    const listed = await tool.execute(
      { name: 'workflows/txt2img/evil.json', featureType: 'txt2img' },
      makeContext()
    );
    expect(listed.ok).toBe(false);
    expect(listed.content).toContain('plain file name');
    expect(
      existsSync(
        join(
          workspace,
          'workflows',
          'txt2img',
          'workflows-txt2img-evil-json.json'
        )
      )
    ).toBe(false);
  });

  it('tolerates a supplied .json extension and creates the plain file name', async () => {
    const tool = new ComfyUiCreateWorkflowTool(services);

    const created = await tool.execute(
      { name: 'my-scene.json', featureType: 'txt2img' },
      makeContext()
    );
    expect(created.ok).toBe(true);
    expect(
      existsSync(join(workspace, 'workflows', 'txt2img', 'my-scene.json'))
    ).toBe(true);
  });

  it('reloads the catalog after writing so the scaffold resolves immediately', async (): Promise<void> => {
    const loadWorkflows = jest
      .fn<() => Promise<void>>()
      .mockResolvedValue(undefined);
    const base = createMockServiceContainer();
    const withSpy = {
      ...base,
      configurationService: { ...base.configurationService, botId: '' },
      workflowService: { loadWorkflows },
    } as never;
    const tool = new ComfyUiCreateWorkflowTool(withSpy);

    const created = await tool.execute(
      { name: 'probe-reload', featureType: 'txt2img' },
      makeContext()
    );

    expect(created.ok).toBe(true);
    expect(loadWorkflows).toHaveBeenCalled();
    expect(created.content).toContain('txt2img/probe-reload.json');
    expect(created.content).toContain('catalog reloaded');
  });
});
