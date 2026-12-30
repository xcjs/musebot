import { describe, expect, it } from '@jest/globals';

import { LlmRole } from '../clients/llm/enums/LlmRole.js';
import { LlmMessage } from '../clients/llm/models/LlmMessage.js';
import { IConfigurationService } from '../environment-settings/IConfigurationService.js';
import {
  buildAgentContextStatus,
  IAgentContextWindow,
  resolveAgentContextLimits,
} from './AgentContextBudget.js';

function createConfig(
  charBudget: number,
  threshold: number
): IConfigurationService {
  return {
    agentContextCharBudget: charBudget,
    llmContextCompressionThreshold: threshold,
  } as unknown as IConfigurationService;
}

describe('AgentContextBudget', () => {
  it('applies the compression threshold to the char budget and token window', (): void => {
    const limits = resolveAgentContextLimits(createConfig(80_000, 0.75), {
      tokens: 1024,
      source: 'config',
    });

    expect(limits.charBudget).toBe(80_000);
    expect(limits.compressionThreshold).toBe(0.75);
    expect(limits.charCompactionLimit).toBe(60_000);
    expect(limits.contextWindowTokens).toBe(1024);
    expect(limits.tokenCompactionLimit).toBe(768);
    expect(limits.compactionTargetChars).toBe(3072);
  });

  it('uses the char budget target when the token window is larger', (): void => {
    const limits = resolveAgentContextLimits(createConfig(80_000, 0.75), {
      tokens: 1_048_576,
      source: 'config',
    });

    expect(limits.charCompactionLimit).toBe(60_000);
    expect(limits.tokenCompactionLimit).toBe(786_432);
    expect(limits.compactionTargetChars).toBe(60_000);
  });

  it('reports usage and threshold status from the current messages', (): void => {
    const limits = resolveAgentContextLimits(createConfig(1000, 0.5), {
      tokens: null,
      source: 'unset',
    });
    const messages: LlmMessage[] = [
      { role: LlmRole.System, content: 'system' },
      { role: LlmRole.User, content: 'x'.repeat(600) },
    ];

    const status = buildAgentContextStatus(messages, limits);

    expect(status.estimatedChars).toBeGreaterThan(500);
    expect(status.estimatedTokens).toBe(Math.ceil(status.estimatedChars / 4));
    expect(status.messageCount).toBe(2);
    expect(status.charUsagePercent).toBeGreaterThan(50);
    expect(status.contextWindowUsagePercent).toBeNull();
    expect(status.thresholdReached).toBe(true);
  });

  it('does not require a host context window', (): void => {
    const window: IAgentContextWindow = { tokens: null, source: 'unset' };
    const limits = resolveAgentContextLimits(createConfig(1000, 0.75), window);
    const status = buildAgentContextStatus(
      [{ role: LlmRole.System, content: 'short' }],
      limits
    );

    expect(limits.tokenCompactionLimit).toBeNull();
    expect(limits.compactionTargetChars).toBe(750);
    expect(status.thresholdReached).toBe(false);
    expect(status.contextWindowUsagePercent).toBeNull();
  });
});
