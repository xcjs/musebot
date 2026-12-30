import { describe, expect, it, jest } from '@jest/globals';

import { LlmRole } from '../../clients/llm/enums/LlmRole.js';
import { LlmMessage } from '../../clients/llm/models/LlmMessage.js';
import { IConfigurationService } from '../../environment-settings/IConfigurationService.js';
import {
  buildAgentContextStatus,
  IAgentContextStatus,
  resolveAgentContextLimits,
} from '../AgentContextBudget.js';
import { ContextCompactTool, ContextStatusTool } from './ContextTools.js';
import { IToolContext } from './IAgentTool.js';

function makeStatus(): IAgentContextStatus {
  const config = {
    agentContextCharBudget: 1000,
    llmContextCompressionThreshold: 0.75,
  } as unknown as IConfigurationService;
  const limits = resolveAgentContextLimits(config, {
    tokens: 4096,
    source: 'config',
  });
  const messages: LlmMessage[] = [
    { role: LlmRole.System, content: 'system' },
    { role: LlmRole.User, content: 'hello' },
  ];
  return buildAgentContextStatus(messages, limits);
}

describe('ContextTools', () => {
  it('context_status reports estimated usage and configured limits', async (): Promise<void> => {
    const tool = new ContextStatusTool();
    const status = makeStatus();
    const context = {
      getContextStatus: () => status,
    } as unknown as IToolContext;

    const result = await tool.execute({}, context);

    expect(tool.name).toBe('context_status');
    expect(tool.parallelSafe).toBe(true);
    expect(result.ok).toBe(true);
    expect(result.content).toContain('Context status:');
    expect(result.content).toContain('estimated usage:');
    expect(result.content).toContain('configured char budget: 1000');
    expect(result.content).toContain('compaction threshold: 75%');
    expect(result.content).toContain('model context window: 4096 tokens');
    expect(result.content).toContain('threshold reached: no');
  });

  it('context_status fails cleanly without the loop hook', async (): Promise<void> => {
    const tool = new ContextStatusTool();
    const result = await tool.execute({}, {} as IToolContext);

    expect(result.ok).toBe(false);
    expect(result.content).toContain('unavailable');
  });

  it('context_compact runs the loop compaction hook and reports the result', async (): Promise<void> => {
    const tool = new ContextCompactTool();
    const status = makeStatus();
    const compactContext = jest.fn(() => ({
      messages: [],
      compactedCount: 2,
      savedChars: 500,
    }));
    const context = {
      compactContext,
      getContextStatus: () => status,
    } as unknown as IToolContext;

    const result = await tool.execute({}, context);

    expect(tool.name).toBe('context_compact');
    expect(compactContext).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(true);
    expect(result.content).toContain(
      'Compacted 2 earlier message(s), saving 500 chars.'
    );
    expect(result.content).toContain('Context status:');
  });

  it('context_compact reports when nothing was compactable and fails without the hook', async (): Promise<void> => {
    const tool = new ContextCompactTool();
    const result = await tool.execute({}, {
      compactContext: () => ({
        messages: [],
        compactedCount: 0,
        savedChars: 0,
      }),
    } as unknown as IToolContext);
    expect(result.ok).toBe(true);
    expect(result.content).toContain(
      'No earlier large messages or tool results could be compacted.'
    );

    const missing = await tool.execute({}, {} as IToolContext);
    expect(missing.ok).toBe(false);
    expect(missing.content).toContain('unavailable');
  });
});
