import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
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
import { SerializableRenderRequest } from '../../clients/media/comfy-ui/models/SerializableRenderRequest.js';
import { RandomPromptMutator } from '../../clients/media/comfy-ui/services/workflow-mutators/RandomPromptMutator.js';
import {
  ComfyUiCreateWorkflowTool,
  ComfyUiDeleteWorkflowTool,
  ComfyUiExecuteWorkflowTool,
  ComfyUiFetchResultsTool,
  ComfyUiListJobsTool,
  ComfyUiListModelsTool,
  ComfyUiListNodesTool,
  ComfyUiReadWorkflowTool,
  ComfyUiUpdateWorkflowTool,
  FileMarkReadonlyTool,
} from './ComfyUiTools.js';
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
      configurationService: {
        ...createMockServiceContainer().configurationService,
        botId,
      },
    } as never);

    // No run yet: rejected.
    const blocked = await tool.execute(
      { path: 'txt2img/test.json' },
      makeContext()
    );
    expect(blocked.ok).toBe(false);
    expect(statSync(join(dir, 'test.json')).mode & 0o222).not.toBe(0);

    // Ledger a successful run for the catalog name.
    const { estimateLedger } = await import('./ComfyUiTools.js');
    estimateLedger.set(`txt2img/test.json`, [120000]);

    const result = await tool.execute(
      { path: 'txt2img/test.json' },
      makeContext()
    );
    expect(result.ok).toBe(true);
    expect(statSync(join(dir, 'test.json')).mode & 0o222).toBe(0);
    chmodSync(join(dir, 'test.json'), 0o666);
  });

  it('rejects unknown paths and files outside the tree', async () => {
    const tool = new FileMarkReadonlyTool(
      createMockServiceContainer() as never
    );

    const missing = await tool.execute(
      { path: 'bot-1/txt2img/nope.json' },
      makeContext()
    );
    expect(missing.ok).toBe(false);

    const escape = await tool.execute(
      { path: '../outside.json' },
      makeContext()
    );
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

  it('rejects updating or deleting a readonly workflow', async () => {
    const botId = 'bot-1';
    const services = {
      ...createMockServiceContainer(),
      configurationService: {
        ...createMockServiceContainer().configurationService,
        botId,
      },
      workflowService: {
        loadWorkflows: (): Promise<void> => Promise.resolve(undefined),
      },
    } as never;

    const dir = join(workspace, 'workflows', botId, 'txt2img');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'locked.json'), '{"a":1}');
    chmodSync(join(dir, 'locked.json'), 0o444);

    const update = await new (
      await import('./ComfyUiTools.js')
    ).ComfyUiUpdateWorkflowTool(services).execute(
      { name: `txt2img/locked.json`, content: '{"b":2}' },
      makeContext()
    );
    expect(update.ok).toBe(false);
    expect(readFileSync(join(dir, 'locked.json'), 'utf8')).toBe('{"a":1}');

    const remove = await new (
      await import('./ComfyUiTools.js')
    ).ComfyUiDeleteWorkflowTool(services).execute(
      { name: `txt2img/locked.json` },
      makeContext()
    );
    expect(remove.ok).toBe(false);
    expect(existsSync(join(dir, 'locked.json'))).toBe(true);
    chmodSync(join(dir, 'locked.json'), 0o666);
  });

  it('accepts the listed catalog name for update and delete after agent creation', async () => {
    const botId = 'bot-1';
    const services = {
      ...createMockServiceContainer(),
      configurationService: {
        ...createMockServiceContainer().configurationService,
        botId,
      },
      workflowService: {
        workflows: [
          {
            name: `workflows/bot-1/txt2img/editable.json`,
            type: 'txt2img',
            workflowString: '{"a":1}',
          },
        ],
        loadWorkflows: (): Promise<void> => Promise.resolve(undefined),
      },
    } as never;

    const dir = join(workspace, 'workflows', botId, 'txt2img');
    const created = await new ComfyUiCreateWorkflowTool(services).execute(
      { name: 'editable', featureType: 'txt2img' },
      makeContext()
    );
    expect(created.ok).toBe(true);
    expect(existsSync(join(dir, 'editable.json'))).toBe(true);

    const update = await new ComfyUiUpdateWorkflowTool(services).execute(
      { name: `workflows/bot-1/txt2img/editable.json`, content: '{"b":2}' },
      makeContext()
    );
    expect(update.ok).toBe(true);
    expect(readFileSync(join(dir, 'editable.json'), 'utf8')).toBe('{"b":2}');

    const remove = await new ComfyUiDeleteWorkflowTool(services).execute(
      { name: `workflows/bot-1/txt2img/editable.json` },
      makeContext()
    );
    expect(remove.ok).toBe(true);
    expect(existsSync(join(dir, 'editable.json'))).toBe(false);
  });

  it('rejects updating or deleting a startup workflow that the agent did not create', async () => {
    const botId = 'bot-1';
    const services = {
      ...createMockServiceContainer(),
      configurationService: {
        ...createMockServiceContainer().configurationService,
        botId,
      },
      workflowService: {
        workflows: [
          {
            name: `workflows/bot-1/txt2img/startup.json`,
            type: 'txt2img',
            workflowString: '{"a":1}',
          },
        ],
        loadWorkflows: (): Promise<void> => Promise.resolve(undefined),
      },
    } as never;

    const dir = join(workspace, 'workflows', botId, 'txt2img');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'startup.json'), '{"a":1}');

    const update = await new ComfyUiUpdateWorkflowTool(services).execute(
      { name: 'workflows/bot-1/txt2img/startup.json', content: '{"b":2}' },
      makeContext()
    );
    expect(update.ok).toBe(false);
    expect(update.content).toContain('existed before this Musebot run');
    expect(readFileSync(join(dir, 'startup.json'), 'utf8')).toBe('{"a":1}');

    const remove = await new ComfyUiDeleteWorkflowTool(services).execute(
      { name: 'workflows/bot-1/txt2img/startup.json' },
      makeContext()
    );
    expect(remove.ok).toBe(false);
    expect(remove.content).toContain('existed before this Musebot run');
    expect(existsSync(join(dir, 'startup.json'))).toBe(true);
  });

  it('resets the creation allowlist across a simulated restart and after deletion', async () => {
    const botId = 'bot-1';
    const makeServices = (): never =>
      ({
        ...createMockServiceContainer(),
        configurationService: {
          ...createMockServiceContainer().configurationService,
          botId,
        },
        workflowService: {
          loadWorkflows: (): Promise<void> => Promise.resolve(undefined),
        },
      }) as never;

    const firstRun = makeServices();
    const created = await new ComfyUiCreateWorkflowTool(firstRun).execute(
      { name: 'run-created', featureType: 'txt2img' },
      makeContext()
    );
    expect(created.ok).toBe(true);

    // Same run: update allowed.
    const sameRunUpdate = await new ComfyUiUpdateWorkflowTool(firstRun).execute(
      { name: 'txt2img/run-created.json', content: '{"v":2}' },
      makeContext()
    );
    expect(sameRunUpdate.ok).toBe(true);

    // Simulated restart: new WorkflowService instance treats the file as startup readonly.
    const restartedRun = makeServices();
    const restartUpdate = await new ComfyUiUpdateWorkflowTool(
      restartedRun
    ).execute(
      { name: 'txt2img/run-created.json', content: '{"v":3}' },
      makeContext()
    );
    expect(restartUpdate.ok).toBe(false);
    expect(restartUpdate.content).toContain('existed before this Musebot run');

    const restartDelete = await new ComfyUiDeleteWorkflowTool(
      restartedRun
    ).execute({ name: 'txt2img/run-created.json' }, makeContext());
    expect(restartDelete.ok).toBe(false);

    // Back in first run: delete allowed and clears the permit; an externally
    // recreated file at the same path is readonly again.
    const sameRunDelete = await new ComfyUiDeleteWorkflowTool(firstRun).execute(
      { name: 'txt2img/run-created.json' },
      makeContext()
    );
    expect(sameRunDelete.ok).toBe(true);

    const filePath = join(
      workspace,
      'workflows',
      botId,
      'txt2img',
      'run-created.json'
    );
    writeFileSync(filePath, '{"external":true}');
    const recreatedUpdate = await new ComfyUiUpdateWorkflowTool(
      firstRun
    ).execute(
      { name: 'txt2img/run-created.json', content: '{"v":4}' },
      makeContext()
    );
    expect(recreatedUpdate.ok).toBe(false);
    expect(recreatedUpdate.content).toContain(
      'existed before this Musebot run'
    );
  });

  it('locks a skill pack and then blocks its deletion', async () => {
    const botId = 'bot-1';
    const services = {
      ...createMockServiceContainer(),
      configurationService: {
        ...createMockServiceContainer().configurationService,
        botId,
      },
    } as never;

    const skillsRoot = resolveSkillsBasePath(botId);
    const packDir = join(skillsRoot, 'my-pack');
    mkdirSync(packDir, { recursive: true });
    writeFileSync(join(packDir, 'SKILL.md'), '---\nname: my-pack\n---\nbody');

    const lock = await new FileMarkReadonlyTool(services).execute(
      { path: 'skills/my-pack' },
      makeContext()
    );
    expect(lock.ok).toBe(true);
    expect(statSync(join(packDir, 'SKILL.md')).mode & 0o222).toBe(0);

    const remove = await new SkillDeleteTool(services).execute(
      { name: 'my-pack' },
      makeContext()
    );
    expect(remove.ok).toBe(false);
    expect(existsSync(join(packDir, 'SKILL.md'))).toBe(true);
    chmodSync(join(packDir, 'SKILL.md'), 0o666);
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
    expect(resolveContentType('application/octet-stream', 'clip.mp4')).toBe(
      'video/mp4'
    );
    expect(resolveContentType('', 'voice.wav')).toBe('audio/wav');
  });

  it('passes a real content type through untouched', (): void => {
    expect(resolveContentType('image/png', 'x.wav')).toBe('image/png');
    expect(resolveContentType('audio/ogg', 'clip.wav')).toBe('audio/ogg');
  });

  it('falls back to application/octet-stream for unmappable files', (): void => {
    expect(resolveContentType('application/octet-stream', 'mystery.bin')).toBe(
      'application/octet-stream'
    );
    expect(resolveContentType('', 'archive.bin')).toBe(
      'application/octet-stream'
    );
  });
});

describe('ComfyUiExecuteWorkflowTool', () => {
  type RenderTaskMock = {
    invokeOnSuccess: (collection: unknown) => void;
    invokeOnFailure: (error: Error) => void;
  };
  type RenderBehavior = (task: RenderTaskMock) => void;

  const fixtureCollection = (filename: string): unknown => ({
    outputs: [{ blob: new Blob(['rendered-bytes']), media: { filename } }],
  });

  function makeRenderServices(): {
    services: ReturnType<typeof createMockServiceContainer>;
    renderRequests: SerializableRenderRequest[];
    enqueued: RenderTaskMock[];
    script: (behaviors: RenderBehavior[]) => void;
  } {
    const services = createMockServiceContainer();
    const renderRequests: SerializableRenderRequest[] = [];
    const enqueued: RenderTaskMock[] = [];
    let behaviors: RenderBehavior[] = [];

    (services as unknown as Record<string, unknown>).taskQueue = {
      add: (task: RenderTaskMock): void => {
        enqueued.push(task);
        const behavior =
          behaviors.length > 1 ? behaviors.shift() : behaviors[0];
        if (behavior === undefined) {
          setImmediate((): void =>
            task.invokeOnSuccess(fixtureCollection('out.png'))
          );
          return;
        }
        setImmediate((): void => behavior(task));
      },
    };

    (services as unknown as Record<string, unknown>).workflowService = {
      workflows: [{ name: 'test-flow' }],
      getWorkflowDefaults: (): SerializableRenderRequest =>
        new SerializableRenderRequest(),
      renderWorkflow: (
        _workflow: unknown,
        request: SerializableRenderRequest
      ): string => {
        renderRequests.push(request);
        return 'render-prompt';
      },
    };

    return {
      services,
      renderRequests,
      enqueued,
      script: (list: RenderBehavior[]): void => {
        behaviors = list;
      },
    };
  }

  it('rejects missing or non-array renders with a parameter error', async (): Promise<void> => {
    const { services, renderRequests, enqueued } = makeRenderServices();
    const tool = new ComfyUiExecuteWorkflowTool(services as never);
    const context = makeContext(services);

    const missing = await tool.execute({}, context);
    expect(missing.ok).toBe(false);
    expect(missing.content).toBe(
      'Provide a renders array (1-10 parameter sets).'
    );

    const nonArray = await tool.execute({ renders: 'two' }, context);
    expect(nonArray.ok).toBe(false);
    expect(nonArray.content).toBe(
      'Provide a renders array (1-10 parameter sets).'
    );

    expect(enqueued).toHaveLength(0);
    expect(renderRequests).toHaveLength(0);
  });

  it('rejects an empty renders array with the parameter error', async (): Promise<void> => {
    const { services, enqueued } = makeRenderServices();
    const tool = new ComfyUiExecuteWorkflowTool(services as never);

    const result = await tool.execute({ renders: [] }, makeContext(services));
    expect(result.ok).toBe(false);
    expect(result.content).toBe(
      'Provide a renders array (1-10 parameter sets).'
    );
    expect(enqueued).toHaveLength(0);
  });

  it("rejects renders beyond Discord's attachment limit before enqueueing", async (): Promise<void> => {
    const { services, enqueued } = makeRenderServices();
    const tool = new ComfyUiExecuteWorkflowTool(services as never);

    const result = await tool.execute(
      {
        renders: [
          { workflow: 'test-flow' },
          { workflow: 'test-flow' },
          { workflow: 'test-flow' },
          { workflow: 'test-flow' },
          { workflow: 'test-flow' },
          { workflow: 'test-flow' },
          { workflow: 'test-flow' },
          { workflow: 'test-flow' },
          { workflow: 'test-flow' },
          { workflow: 'test-flow' },
          { workflow: 'test-flow' },
        ],
      },
      makeContext(services)
    );
    expect(result.ok).toBe(false);
    expect(result.content).toBe('At most 10 renders per call; received 11.');
    expect(enqueued).toHaveLength(0);
  });

  it('runs a single-element renders array like the previous flat call', async (): Promise<void> => {
    const { services } = makeRenderServices();
    const tool = new ComfyUiExecuteWorkflowTool(services as never);

    const result = await tool.execute(
      { renders: [{ workflow: 'test-flow' }] },
      makeContext(services)
    );
    expect(result.ok).toBe(true);
    expect(result.media).toHaveLength(1);
    expect(result.media?.[0]?.filename).toBe('out.png');
    expect(result.media?.[0]?.contentType).toBe('image/png');
    expect(result.content).toMatch(
      /^Render 1 \(\d+s\):\nmedia: test-flow-\d+-\d+-0 \(out\.png, /
    );
  });

  it('queues one render per entry and isolates their render requests', async (): Promise<void> => {
    const { services, renderRequests, enqueued } = makeRenderServices();
    const tool = new ComfyUiExecuteWorkflowTool(services as never);

    const result = await tool.execute(
      {
        renders: [
          { workflow: 'test-flow', prompt: 'first' },
          { workflow: 'test-flow', prompt: 'second' },
        ],
      },
      makeContext(services)
    );

    expect(result.ok).toBe(true);
    expect(enqueued).toHaveLength(2);
    expect(renderRequests).toHaveLength(2);
    expect(renderRequests[0]?.prompt).toBe('first');
    expect(renderRequests[1]?.prompt).toBe('second');
    expect(
      result.content.split('\n').filter((line) => line.startsWith('media: '))
    ).toHaveLength(2);
  });

  it('reports per-render failure lines and keeps the successful render', async (): Promise<void> => {
    const { services, script, renderRequests } = makeRenderServices();
    script([
      (task): void => task.invokeOnSuccess(fixtureCollection('one.png')),
      (task): void => task.invokeOnFailure(new Error('boom')),
    ]);
    const tool = new ComfyUiExecuteWorkflowTool(services as never);

    const result = await tool.execute(
      {
        renders: [{ workflow: 'test-flow' }, { workflow: 'test-flow' }],
      },
      makeContext(services)
    );

    expect(result.ok).toBe(true);
    expect(result.content).toContain('Render 2 failed: boom');
    expect(renderRequests).toHaveLength(2);
    expect(result.media).toHaveLength(1);
    expect(result.media?.[0]?.filename).toBe('one.png');
  });

  it('fails only when every render fails', async (): Promise<void> => {
    const { services, script } = makeRenderServices();
    script([
      (task): void => task.invokeOnFailure(new Error('first failure')),
      (task): void => task.invokeOnFailure(new Error('second failure')),
    ]);
    const tool = new ComfyUiExecuteWorkflowTool(services as never);

    const result = await tool.execute(
      {
        renders: [{ workflow: 'test-flow' }, { workflow: 'test-flow' }],
      },
      makeContext(services)
    );

    expect(result.ok).toBe(false);
    expect(result.content).toContain('Render 1 failed: first failure');
    expect(result.content).toContain('Render 2 failed: second failure');
    expect(result.media).toHaveLength(0);
  });

  it('fails an entry with a bad catalog name without touching the queue', async (): Promise<void> => {
    const { services, enqueued } = makeRenderServices();
    const tool = new ComfyUiExecuteWorkflowTool(services as never);

    const result = await tool.execute(
      { renders: [{ workflow: 'nope' }] },
      makeContext(services)
    );
    expect(result.ok).toBe(false);
    expect(result.content).toContain(
      "Render 1 failed: Workflow 'nope' was not found in the catalog."
    );
    expect(enqueued).toHaveLength(0);
  });

  it('propagates per-entry validation failures for bad media ids', async (): Promise<void> => {
    const { services, enqueued } = makeRenderServices();
    const tool = new ComfyUiExecuteWorkflowTool(services as never);

    const context = makeContext(services);
    context.mediaRegistry.set('m1', {
      id: 'm1',
      filename: 'in.png',
      contentType: 'image/png',
      bytes: Buffer.from('payload'),
      sourceTool: 'test',
      sourceDetail: {},
    });

    const result = await tool.execute(
      { renders: [{ workflow: 'test-flow', media_id: 'gone' }] },
      context
    );
    expect(result.ok).toBe(false);
    expect(result.content).toContain(
      "Render 1 failed: Media id 'gone' is not registered in this session."
    );
    expect(enqueued).toHaveLength(0);
  });

  it('binds media per entry into the render request', async (): Promise<void> => {
    const { services, renderRequests } = makeRenderServices();
    const tool = new ComfyUiExecuteWorkflowTool(services as never);

    const context = makeContext(services);
    context.mediaRegistry.set('m1', {
      id: 'm1',
      filename: 'in.png',
      contentType: 'image/png',
      bytes: Buffer.from('payload'),
      sourceTool: 'test',
      sourceDetail: {},
    });

    const result = await tool.execute(
      { renders: [{ workflow: 'test-flow', media_id: 'm1' }] },
      context
    );
    expect(result.ok).toBe(true);
    expect(renderRequests[0]?.image).toBe('cGF5bG9hZA==');
  });

  it('applies mutators per entry', async (): Promise<void> => {
    const { services, renderRequests } = makeRenderServices();
    const tool = new ComfyUiExecuteWorkflowTool(services as never);

    // The randomize mutator is spied to a deterministic stand-in so the
    // per-entry test can observe application without an LLM round trip.
    const randomSpy = jest
      .spyOn(RandomPromptMutator.prototype, 'mutate')
      .mockImplementation(
        (
          request: SerializableRenderRequest
        ): Promise<SerializableRenderRequest> => {
          return Promise.resolve({
            ...request,
            prompt: 'randomized!',
          } as unknown as SerializableRenderRequest);
        }
      );

    try {
      const result = await tool.execute(
        {
          renders: [
            { workflow: 'test-flow', randomize_prompt: true },
            { workflow: 'test-flow' },
          ],
        },
        makeContext(services)
      );

      expect(result.ok).toBe(true);
      // The fan-out runs entries concurrently, so capture order is not
      // positional; assert by content. Exactly one entry (the first, whose
      // toggle is set) has the mutator's prompt applied.
      expect(renderRequests).toHaveLength(2);
      expect(
        renderRequests.filter((request) => request.prompt === 'randomized!')
      ).toHaveLength(1);
    } finally {
      randomSpy.mockRestore();
    }
  });

  it('renders an adhoc graph entry per render', async (): Promise<void> => {
    const { services } = makeRenderServices();
    const tool = new ComfyUiExecuteWorkflowTool(services as never);

    const result = await tool.execute(
      {
        renders: [{ graph: '{"a":1}' }, { graph: 'not json' }],
      },
      makeContext(services)
    );

    expect(result.ok).toBe(true);
    expect(result.media?.[0]?.id.startsWith('agent/adhoc-graph-')).toBe(true);
    expect(result.content).toContain('Render 2 failed: Graph JSON is invalid:');
  });

  it('stamps the requester on execute_workflow media records', async (): Promise<void> => {
    const { services } = makeRenderServices();
    const tool = new ComfyUiExecuteWorkflowTool(services as never);
    const result = await tool.execute(
      { renders: [{ workflow: 'test-flow' }] },
      makeContext(services)
    );

    expect(result.media?.[0]?.requestedBy).toEqual({
      userId: 'user-1',
      username: 'tester',
    });
  });

  it('appends the delivery hint to a result carrying media ids', async (): Promise<void> => {
    const { services } = makeRenderServices();
    const tool = new ComfyUiExecuteWorkflowTool(services as never);
    const result = await tool.execute(
      { renders: [{ workflow: 'test-flow' }] },
      makeContext(services)
    );

    expect(
      result.content?.endsWith(
        "Rendered media is stored in this channel's media store: it reaches the user only when chat_reply includes its media id(s); it persists until media_release removes it."
      )
    ).toBe(true);
  });

  it('records submitted renders in the conversation job list', async (): Promise<void> => {
    const { services } = makeRenderServices();
    const tool = new ComfyUiExecuteWorkflowTool(services as never);
    const context = makeContext(services);

    const result = await tool.execute(
      { renders: [{ workflow: 'test-flow' }, { workflow: 'missing-flow' }] },
      context
    );

    expect(result.ok).toBe(true);
    expect(context.comfyUiJobs).toHaveLength(1);
    expect(context.comfyUiJobs[0]).toMatchObject({
      workflow: 'test-flow',
      status: 'completed',
    });
    expect(context.comfyUiJobs[0]?.mediaIds).toHaveLength(1);
    expect(context.comfyUiJobs[0]?.finishedAt).toBeDefined();
  });
});

describe('ComfyUiListJobsTool', () => {
  it('reports an empty job list and formats recorded jobs', async () => {
    const context = makeContext();
    const tool = new ComfyUiListJobsTool();

    expect((await tool.execute({}, context)).content).toBe(
      'No ComfyUI jobs have been submitted in this conversation.'
    );

    context.comfyUiJobs.push({
      id: 'job-1',
      workflow: 'test-flow',
      promptId: 'prompt-9',
      status: 'completed',
      mediaIds: ['m-1', 'm-2'],
      startedAt: '2026-12-19T00:00:00.000Z',
      finishedAt: '2026-12-19T00:00:10.000Z',
    });
    context.comfyUiJobs.push({
      id: 'job-2',
      workflow: 'other-flow',
      promptId: null,
      status: 'failed',
      mediaIds: [],
      startedAt: '2026-12-19T00:01:00.000Z',
      finishedAt: '2026-12-19T00:01:05.000Z',
      error: 'boom',
    });

    const result = await tool.execute({}, context);
    expect(result.ok).toBe(true);
    expect(result.content).toContain(
      '1. test-flow prompt_id=prompt-9 status=completed media=[m-1, m-2]'
    );
    expect(result.content).toContain(
      '2. other-flow prompt_id=unknown status=failed media=[] error=boom'
    );
  });
});

describe('ComfyUiFetchResultsTool', () => {
  it('stamps the requester on fetch_results media records and appends the hint', async (): Promise<void> => {
    const services = createMockServiceContainer();
    const context = makeContext(services);
    (services as unknown as Record<string, unknown>)['comfyUiClient'] = {
      host: new URL('http://comfy.test'),
    };

    const historyResponse = {
      ok: true,
      json: (): Promise<unknown> =>
        Promise.resolve({
          'prompt-1': {
            status: { status_str: 'success', completed: true },
            outputs: { 'node-1': { images: [{ filename: 'out.png' }] } },
          },
        }),
    };
    const viewResponse = {
      ok: true,
      arrayBuffer: (): Promise<ArrayBuffer> =>
        Promise.resolve(new ArrayBuffer(8)),
    };
    jest.spyOn(globalThis, 'fetch').mockImplementation(((
      input: unknown
    ): Promise<unknown> => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : '';
      return url.includes('/history')
        ? Promise.resolve(historyResponse)
        : Promise.resolve(viewResponse);
    }) as unknown as typeof fetch);

    const tool = new ComfyUiFetchResultsTool();
    const result = await tool.execute({ prompt_id: 'prompt-1' }, context);

    expect(result.ok).toBe(true);
    expect(context.mediaRegistry.get('prompt-1-0')?.requestedBy).toEqual({
      userId: 'user-1',
      username: 'tester',
    });
    expect(
      result.content?.endsWith(
        "Rendered media is stored in this channel's media store: it reaches the user only when chat_reply includes its media id(s); it persists until media_release removes it."
      )
    ).toBe(true);
  });
});

describe('ComfyUI large text results', () => {
  it('stores long workflow templates and returns an excerpt plus reference', async () => {
    const workflowString = JSON.stringify({ text: 'x'.repeat(40000) });
    const services = {
      ...createMockServiceContainer(),
      workflowService: {
        workflows: [
          { name: 'txt2img/long-flow', type: 'txt2img', workflowString },
        ],
      },
    };
    const context = makeContext(services);
    const result = await new ComfyUiReadWorkflowTool(services as never).execute(
      { name: 'txt2img/long-flow' },
      context
    );

    expect(result.ok).toBe(true);
    expect(result.content).toContain('reference: {{ mediaStore.');
    expect(result.content).toContain('filename: long-flow.json');
    expect(result.content).toContain('contentType: application/json');
    expect(result.content).toContain('full output was');
    expect(context.mediaRegistry.size).toBe(1);
    expect(result.media?.[0]?.bytes.toString('utf8')).toBe(workflowString);
  });

  it('stores long model listings and returns an excerpt plus reference', async () => {
    const services = createMockServiceContainer();
    (services as unknown as Record<string, unknown>)['comfyUiClient'] = {
      host: new URL('http://comfy.test'),
    };
    const context = makeContext(services);
    const models = Array.from(
      { length: 40 },
      (_, index) => `model-${index}-${'x'.repeat(1000)}`
    );
    const objectInfo = {
      CheckpointLoaderSimple: {
        input: { required: { ckpt_name: [models, {}] } },
      },
    };
    jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: (): Promise<unknown> => Promise.resolve(objectInfo),
    } as never);

    const result = await new ComfyUiListModelsTool().execute({}, context);
    expect(result.ok).toBe(true);
    expect(result.content).toContain('reference: {{ mediaStore.');
    expect(result.content).toContain('filename: comfyui-models.txt');
    expect(result.media?.[0]?.bytes.toString('utf8')).toContain(models[39]);
    jest.restoreAllMocks();
  });

  it('stores long single-node schemas and all-node name lists', async () => {
    const services = createMockServiceContainer();
    (services as unknown as Record<string, unknown>)['comfyUiClient'] = {
      host: new URL('http://comfy.test'),
    };
    const context = makeContext(services);
    jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: (): Promise<unknown> => Promise.resolve({ big: 'x'.repeat(40000) }),
    } as never);
    const single = await new ComfyUiListNodesTool().execute(
      { node_class: 'BigNode' },
      context
    );
    expect(single.ok).toBe(true);
    expect(single.content).toContain('reference: {{ mediaStore.');
    expect(single.content).toContain('filename: comfyui-node-BigNode.json');
    expect(single.media?.[0]?.bytes.toString('utf8')).toContain(
      'x'.repeat(40000)
    );

    const objectInfo: Record<string, unknown> = {};
    for (let index = 0; index < 4000; index++) {
      objectInfo[`NodeClass_${index}`] = {};
    }
    jest.restoreAllMocks();
    jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: (): Promise<unknown> => Promise.resolve(objectInfo),
    } as never);
    const names = await new ComfyUiListNodesTool().execute(
      {},
      makeContext(services)
    );
    expect(names.ok).toBe(true);
    expect(names.content).toContain('reference: {{ mediaStore.');
    expect(names.content).toContain('filename: comfyui-nodes.txt');
    expect(names.media?.[0]?.bytes.toString('utf8')).toContain(
      'NodeClass_3999'
    );
    jest.restoreAllMocks();
  });
});

// Minimal IToolContext: the readonly/file tools never touch Discord or ComfyUI.
// Callers that reach the task queue pass a services container; the default
// keeps the older describes' null-services contexts.
function makeContext(
  services: unknown = null
): import('./IAgentTool.js').IToolContext {
  return {
    services: services as never,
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
