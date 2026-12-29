import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';

import type { ILogger } from '../../../../ILogger.js';
import { WorkflowService } from './WorkflowService.js';

function createMockLogger(): jest.Mocked<ILogger> {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    success: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    fatal: jest.fn(),
  };
}

describe('WorkflowService', () => {
  let tmpRoot: string;
  let mockLogger: jest.Mocked<ILogger>;

  beforeEach(async (): Promise<void> => {
    tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'workflow-skills-'));
    mockLogger = createMockLogger();

    const musicDir = path.join(tmpRoot, 'workflows', 'testbot', 'txt2music');
    const imgDir = path.join(tmpRoot, 'workflows', 'testbot', 'txt2img');
    await mkdir(musicDir, { recursive: true });
    await mkdir(imgDir, { recursive: true });

    await writeFile(path.join(musicDir, 'alpha.json'), '{"note":"alpha"}');
    await writeFile(path.join(musicDir, 'alpha.md'), 'Skill alpha content.');
    await writeFile(path.join(musicDir, 'beta.json'), '{"note":"beta"}');
    await writeFile(
      path.join(musicDir, 'gamma.md'),
      'orphan skill with no workflow'
    );
    await writeFile(path.join(musicDir, 'epsilon.json'), '{"note":"epsilon"}');
    await writeFile(path.join(musicDir, 'epsilon.md'), '');
    await writeFile(path.join(musicDir, 'zeta.json'), '{"note":"zeta"}');
    await mkdir(path.join(musicDir, 'zeta.md'));
    await writeFile(path.join(imgDir, 'delta.json'), '{"note":"delta"}');
    await writeFile(path.join(imgDir, 'delta.md'), 'Image skill content.');
  });

  afterEach(async (): Promise<void> => {
    await rm(tmpRoot, { recursive: true, force: true });
  });

  it('loads a sibling skill file when present', async (): Promise<void> => {
    const service = new WorkflowService(
      mockLogger,
      'testbot',
      path.join(tmpRoot, 'workflows')
    );

    await service.loadWorkflows();

    const alpha = service.workflows.find((x) =>
      x.name.endsWith('txt2music/alpha.json')
    );
    expect(alpha).toBeDefined();
    expect(alpha?.skillString).toBe('Skill alpha content.');
  });

  it('loads a workflow without a skill file with no skillString', async (): Promise<void> => {
    const service = new WorkflowService(
      mockLogger,
      'testbot',
      path.join(tmpRoot, 'workflows')
    );

    await service.loadWorkflows();

    const beta = service.workflows.find((x) =>
      x.name.endsWith('txt2music/beta.json')
    );
    expect(beta).toBeDefined();
    expect(beta?.skillString).toBeUndefined();
  });

  it('ignores .md files without a .json sibling', async (): Promise<void> => {
    const service = new WorkflowService(
      mockLogger,
      'testbot',
      path.join(tmpRoot, 'workflows')
    );

    await service.loadWorkflows();

    expect(service.workflows).toHaveLength(5);
    expect(
      service.workflows.find((x) => x.name.endsWith('gamma.md'))
    ).toBeUndefined();
  });

  it('loads skill files for non-music feature types', async (): Promise<void> => {
    const service = new WorkflowService(
      mockLogger,
      'testbot',
      path.join(tmpRoot, 'workflows')
    );

    await service.loadWorkflows();

    const delta = service.workflows.find((x) =>
      x.name.endsWith('txt2img/delta.json')
    );
    expect(delta).toBeDefined();
    expect(delta?.skillString).toBe('Image skill content.');
  });

  it('treats an empty skill file as an empty string', async (): Promise<void> => {
    const service = new WorkflowService(
      mockLogger,
      'testbot',
      path.join(tmpRoot, 'workflows')
    );

    await service.loadWorkflows();

    const epsilon = service.workflows.find((x) =>
      x.name.endsWith('txt2music/epsilon.json')
    );
    expect(epsilon).toBeDefined();
    expect(epsilon?.skillString).toBe('');
  });

  it('warns when a skill file exists but cannot be read', async (): Promise<void> => {
    const service = new WorkflowService(
      mockLogger,
      'testbot',
      path.join(tmpRoot, 'workflows')
    );

    await service.loadWorkflows();

    const zeta = service.workflows.find((x) =>
      x.name.endsWith('txt2music/zeta.json')
    );
    expect(zeta).toBeDefined();
    expect(zeta?.skillString).toBeUndefined();
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.stringContaining('zeta.md'),
      expect.anything()
    );
  });
});
