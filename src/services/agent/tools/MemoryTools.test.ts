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

import { createMockLogger } from '../../../test-utils/mockBotServiceContainer.js';
import { MemoryService } from '../../clients/llm/memory/MemoryService.js';
import { LlmChatMessage } from '../../clients/llm/models/LlmChatMessage.js';
import { SupportedFeature } from '../../features/enum/SupportedFeature.js';
import { IBotServiceContainer } from '../../IBotServiceContainer.js';
import type { IToolContext } from './IAgentTool.js';
import {
  MemoryCreateTool as CreateTool,
  MemoryListTool,
  MemoryReadTool,
} from './MemoryTools.js';
import { MemorySearchTool } from './MemoryTools.js';

const EMBEDDING = [1, 0.2, 0.3, 0.4];
const USER_CONSENTED = 'user-consented';

function chatMessage(userId: string, text: string): LlmChatMessage {
  return {
    messageId: `dm-${userId}-${Math.random()}`,
    username: userId,
    displayName: userId,
    userId: userId,
    isBot: false,
    message: text,
    datetime: new Date().toISOString(),
    roles: [],
    channel: { id: 'channel-1', name: 'general', topic: null },
    thread: null,
    server: { id: null, name: null },
    mentions: { users: [], roles: [], everyone: false },
    attachments: [],
  } as LlmChatMessage;
}

describe('memory tools against the real MemoryService stack', () => {
  let workspace: string;
  let originalCwd: string;
  let services: IBotServiceContainer;
  let toolContext: IToolContext;
  let memoryService: MemoryService;

  beforeEach(async (): Promise<void> => {
    workspace = mkdtempSync(join(tmpdir(), 'musebot-memory-tools-test-'));
    originalCwd = process.cwd();
    process.chdir(workspace);

    const llmClient = {
      embed: jest.fn((): Promise<number[]> => Promise.resolve(EMBEDDING)),
      embedBatch: jest.fn((inputs: string[]): Promise<number[][]> =>
        Promise.resolve(inputs.map(() => EMBEDDING))
      ),
    };

    services = {
      configurationService: {
        llmEmbeddingModel: 'model',
        llmEmbeddingInputLimitChars: 2000,
        llmTopK: 5,
        botId: 'bot-1',
      },
      featureService: {
        hasFeature: (feature: SupportedFeature): boolean =>
          feature === SupportedFeature.LongTermMemory,
      },
      llmClient,
      getLogger: (): ReturnType<typeof createMockLogger> => createMockLogger(),
    } as unknown as IBotServiceContainer;

    memoryService = new MemoryService(services);
    await memoryService.setConsent(USER_CONSENTED);

    (
      services as unknown as { getMemoryService: () => MemoryService }
    ).getMemoryService = (): MemoryService => memoryService;

    toolContext = {
      services: services,
      channelId: 'channel-1',
      guildId: null,
      userId: USER_CONSENTED,
      username: 'tester',
      originMessageId: null,
      mediaRegistry: new Map(),
      scratchpad: new Map(),
      comfyUiJobs: [],
    };
  });

  afterEach(async (): Promise<void> => {
    // Windows cannot unlink a file that still has an open SQLite handle;
    // wait for the database to close before deleting the workspace.
    await memoryService.closeDatabase().catch((): void => {
      // Ignore shutdown failures in teardown.
    });
    process.chdir(originalCwd);
    rmSync(workspace, { recursive: true, force: true });
  });

  it('memory_search returns only the asker’s rows (author scoping)', async (): Promise<void> => {
    await memoryService.store(chatMessage(USER_CONSENTED, 'plays bass guitar'));
    await memoryService.store(
      chatMessage('user-other', 'secret of other user')
    );

    const result = await new MemorySearchTool(services).execute(
      { query: 'bass guitar' },
      toolContext
    );

    expect(result.ok).toBe(true);
    expect(result.content).toContain('bass guitar');
    expect(result.content).not.toContain('secret of other user');
  });

  it('memory_search refuses users without consent', async () => {
    const stranger = { ...toolContext, userId: 'user-stranger' };
    const result = await new MemorySearchTool(services).execute(
      { query: 'anything' },
      stranger
    );

    expect(result.ok).toBe(false);
    expect(result.content).toContain('consent');
  });

  it('memory_create stores an entry and memory_read fetches it by id', async () => {
    const created = await new CreateTool(services).execute(
      { text: 'reminder: renew license' },
      toolContext
    );

    expect(created.ok).toBe(true);
    const id = Number(/#(\d+)/.exec(created.content)?.[1]);
    expect(Number.isInteger(id)).toBe(true);

    const read = await new MemoryReadTool(services).execute(
      { ids: [id] },
      toolContext
    );
    expect(read.ok).toBe(true);
    expect(read.content).toContain('renew license');
  });

  it('memory_list returns recent entries for the asker, newest first', async () => {
    const tool = new MemoryListTool(services);
    expect((await tool.execute({}, toolContext)).content).toBe(
      'No memory entries stored yet.'
    );

    await new CreateTool(services).execute({ text: 'first note' }, toolContext);
    await new CreateTool(services).execute(
      { text: 'second note' },
      toolContext
    );

    const all = await tool.execute({}, toolContext);
    expect(all.ok).toBe(true);
    expect(all.content).toContain('first note');
    expect(all.content).toContain('second note');
    expect(all.content.indexOf('second note')).toBeLessThan(
      all.content.indexOf('first note')
    );

    const limited = await tool.execute({ limit: 1 }, toolContext);
    expect(limited.content).toContain('second note');
    expect(limited.content).not.toContain('first note');
  });

  it('memory_list refuses users without consent', async () => {
    const stranger = { ...toolContext, userId: 'user-stranger' };
    const result = await new MemoryListTool(services).execute({}, stranger);
    expect(result.ok).toBe(false);
    expect(result.content).toContain('consent');
  });
});
