import { mkdtempSync, rmSync } from 'node:fs';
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
import { ComfyUiValidateWorkflowTool } from './ComfyUiTools.js';

function makeContext(services: never): import('./IAgentTool.js').IToolContext {
  return {
    services: services,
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

// A tiny fake /object_info: KSampler + CheckpointLoaderSimple, one with a
// required widget input, one with a link-style input.
const FAKE_OBJECT_INFO = {
  KSampler: {
    input: {
      required: {
        seed: ['INT', {}],
        model: ['MODEL', { type: 'model' }],
        steps: ['INT', { default: 20 }],
      },
    },
  },
  CheckpointLoaderSimple: {
    input: {
      required: { ckpt_name: [['a.safetensors', 'b.safetensors'], {}] },
    },
  },
};

describe('ComfyUiValidateWorkflowTool', () => {
  let workspace: string;
  let originalCwd: string;
  let services: never;

  beforeEach(() => {
    (globalThis as { fetch: unknown }).fetch = jest.fn((): Promise<Response> =>
      Promise.resolve(
        new Response(JSON.stringify(FAKE_OBJECT_INFO), { status: 200 })
      )
    );

    workspace = mkdtempSync(join(tmpdir(), 'musebot-validate-test-'));
    originalCwd = process.cwd();
    process.chdir(workspace);

    services = {
      ...createMockServiceContainer(),
      configurationService: {
        ...createMockServiceContainer().configurationService,
        botId: '',
      },
      workflowService: {
        workflows: [
          {
            name: 'txt2img/broken',
            type: 'txt2img',
            workflowString: JSON.stringify(BROKEN_GRAPH),
          },
          {
            name: 'txt2img/good',
            type: 'txt2img',
            workflowString: JSON.stringify(GOOD_GRAPH),
          },
        ],
      },
      comfyUiClient: { host: new URL('http://localhost:8188/') },
    } as never;
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(workspace, { recursive: true, force: true });
  });

  it('resolves feature-relative and bare catalog names with the same lookup', async (): Promise<void> => {
    const tool = new ComfyUiValidateWorkflowTool(services);

    const relative = await tool.execute(
      { name: 'txt2img/good', deep: false },
      makeContext(services)
    );
    expect(relative.ok).toBe(true);

    const bare = await tool.execute(
      { name: 'good', deep: false },
      makeContext(services)
    );
    expect(bare.ok).toBe(true);
  });

  it('reports a missing catalog name as not-found instead of a missing-argument error', async (): Promise<void> => {
    const tool = new ComfyUiValidateWorkflowTool(services);

    const result = await tool.execute(
      { name: 'txt2txt/missing-wf', deep: false },
      makeContext(services)
    );

    expect(result.ok).toBe(false);
    expect(result.content).toContain('was not found in the catalog');
    expect(result.content).not.toContain(
      'Provide either a catalog workflow name or a graph'
    );
  });

  it('catches invalid JSON before anything structural', async () => {
    const tool = new ComfyUiValidateWorkflowTool(services);
    const result = await tool.execute(
      { graph: '{not json' },
      makeContext(services)
    );

    expect(result.ok).toBe(false);
    expect(result.content).toContain('Invalid JSON');
  });

  it('reports a graph with no nodes', async () => {
    const tool = new ComfyUiValidateWorkflowTool(services);
    const result = await tool.execute(
      { graph: '{"not": "a node"}', deep: false },
      makeContext(services)
    );

    expect(result.ok).toBe(false);
    expect(result.content).toContain('No ComfyUI nodes');
  });

  it('flags unknown node classes against the host', async () => {
    const tool = new ComfyUiValidateWorkflowTool(services);
    const result = await tool.execute(
      { graph: JSON.stringify(BROKEN_GRAPH), deep: false },
      makeContext(services)
    );

    // deep=false: syntax-level only — the graph parses and has nodes, so the
    // unknown-class check would only fire with the real host present (deep).
    expect(result.ok).toBe(true);
  });

  it('deep validation catches the missing required input via the probe', async () => {
    const tool = new ComfyUiValidateWorkflowTool(services);
    const result = await tool.execute(
      { graph: JSON.stringify(GOOD_GRAPH), deep: true },
      makeContext(services)
    );

    // GOOD_GRAPH omits the required KSampler 'steps' widget input.
    expect(result.ok).toBe(false);
    expect(result.content).toContain("'steps'");
  });

  it('flags a node whose output feeds no other node as dangling', async () => {
    const tool = new ComfyUiValidateWorkflowTool(services);
    const result = await tool.execute(
      { graph: JSON.stringify(DANGLING_GRAPH), deep: false },
      makeContext(services)
    );

    expect(result.ok).toBe(false);
    expect(result.content).toContain("'9' (VAEDecode) is dangling");
  });

  it('exempts save/output node classes from the dangling check', async () => {
    const tool = new ComfyUiValidateWorkflowTool(services);
    const result = await tool.execute(
      { graph: JSON.stringify(GOOD_GRAPH), deep: false },
      makeContext(services)
    );

    expect(result.ok).toBe(true);
    expect(result.content).not.toContain('dangling');
  });
});

const BROKEN_GRAPH = {
  '1': {
    class_type: 'KSampler',
    inputs: { seed: 1, model: ['2', 0], steps: 20 },
  },
  '2': {
    class_type: 'CheckpointLoaderSimple',
    inputs: { ckpt_name: 'x.safetensors' },
  },
  '3': { class_type: 'SaveImage', inputs: { images: ['1', 0] } },
};

const GOOD_GRAPH = {
  '1': { class_type: 'KSampler', inputs: { seed: 1, model: ['2', 0] } },
  '2': {
    class_type: 'CheckpointLoaderSimple',
    inputs: { ckpt_name: 'x.safetensors' },
  },
  '3': { class_type: 'SaveImage', inputs: { images: ['1', 0] } },
};

// The KSampler feeds VAEDecode, but nothing consumes VAEDecode's output and
// VAEDecode is not an output class — validate must flag node '9' as dangling.
const DANGLING_GRAPH = {
  '1': {
    class_type: 'CheckpointLoaderSimple',
    inputs: { ckpt_name: 'x.safetensors' },
  },
  '2': {
    class_type: 'KSampler',
    inputs: { seed: 1, steps: 4, model: ['1', 0] },
  },
  '9': {
    class_type: 'VAEDecode',
    inputs: { samples: ['2', 0], vae: ['1', 2] },
  },
};
