import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';

import { createMockServiceContainer } from '../../../test-utils/mockBotServiceContainer.js';
import { ComfyUiListWorkflowsTool, ComfyUiReadWorkflowTool } from '../tools/ComfyUiTools.js';

describe('ComfyUiListWorkflowsTool + ComfyUiReadWorkflowTool', () => {
  let workspace: string;
  let originalCwd: string;

  beforeEach(() => {
    workspace = mkdtempSync(join(tmpdir(), 'musebot-workflow-list-test-'));
    originalCwd = process.cwd();
    // The tools resolve ./workflows against the process CWD.
    process.chdir(workspace);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(workspace, { recursive: true, force: true });
  });

  it('lists catalog workflows from the workflows tree', async () => {
    const dir = join(workspace, 'workflows', 'txt2img');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'portrait.json'), JSON.stringify({
      $musebotDefaults: { prompt: 'a portrait', seed: 1 },
      nodes: {}
    }));
    writeFileSync(join(dir, 'landscape.json'), JSON.stringify({
      $musebotDefaults: { prompt: 'a landscape' }
    }));

    const services = {
      ...createMockServiceContainer(),
      configurationService: { ...createMockServiceContainer().configurationService, botId: '' },
      workflowService: {
        workflows: [
          { name: 'txt2img/portrait', type: 'txt2img', workflowString: '{"nodes":{}}' },
          { name: 'txt2img/landscape', type: 'txt2img', workflowString: '{"nodes":{}}' }
        ]
      }
    } as never;

    const tool = new ComfyUiListWorkflowsTool(services);
    const result = await tool.execute({}, makeContext());

    expect(result.ok).toBe(true);
    expect(result.content).toContain('txt2img/portrait');
    expect(result.content).toContain('txt2img/landscape');
  });

  it('read returns the workflow JSON body and reports missing names', async () => {
    const services = {
      ...createMockServiceContainer(),
      configurationService: { ...createMockServiceContainer().configurationService, botId: '' },
      workflowService: {
        workflows: [
          { name: 'txt2img/portrait', type: 'txt2img', workflowString: '{"prompt":"a portrait"}' }
        ]
      }
    } as never;

    const found = await new ComfyUiReadWorkflowTool(services)
      .execute({ name: 'txt2img/portrait' }, makeContext());
    expect(found.ok).toBe(true);
    expect(found.content).toContain('a portrait');

    const missing = await new ComfyUiReadWorkflowTool(services)
      .execute({ name: 'txt2img/nope' }, makeContext());
    expect(missing.ok).toBe(false);
    expect(missing.content).toContain('not found');
  });
});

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
    comfyUiJobs: []
  };
}
