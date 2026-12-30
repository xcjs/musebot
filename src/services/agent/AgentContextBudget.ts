import { LlmMessage } from '../clients/llm/models/LlmMessage.js';
import { IConfigurationService } from '../environment-settings/IConfigurationService.js';
import {
  estimateContextChars,
  estimateContextTokens,
} from './AgentContextCompaction.js';

export type AgentContextWindowSource = 'config' | 'host' | 'unset';

export interface IAgentContextWindow {
  tokens: number | null;
  source: AgentContextWindowSource;
}

export interface IAgentContextLimits {
  charBudget: number;
  compressionThreshold: number;
  charCompactionLimit: number | null;
  contextWindowTokens: number | null;
  contextWindowSource: AgentContextWindowSource;
  tokenCompactionLimit: number | null;
  compactionTargetChars: number | null;
}

export interface IAgentContextStatus extends IAgentContextLimits {
  estimatedChars: number;
  estimatedTokens: number;
  messageCount: number;
  charUsagePercent: number | null;
  contextWindowUsagePercent: number | null;
  thresholdReached: boolean;
}

// Derives the agent's soft compaction threshold from the deterministic char
// budget and, when known, the model's token context window. Chat mode uses
// contextWindow * contextCompressionThreshold; agent mode applies the same
// configured fraction to both its char budget and token window.
export function resolveAgentContextLimits(
  configuration: Pick<
    IConfigurationService,
    | 'agentContextCharBudget'
    | 'llmContextCompressionThreshold'
    | 'llmContextWindow'
  >,
  contextWindow: IAgentContextWindow
): IAgentContextLimits {
  const charBudget = configuration.agentContextCharBudget;
  const threshold = configuration.llmContextCompressionThreshold;
  const charCompactionLimit =
    charBudget > 0 ? Math.max(1, Math.floor(charBudget * threshold)) : null;
  const contextWindowTokens =
    contextWindow.tokens !== null && contextWindow.tokens > 0
      ? contextWindow.tokens
      : null;
  const tokenCompactionLimit =
    contextWindowTokens !== null
      ? Math.max(1, Math.floor(contextWindowTokens * threshold))
      : null;
  const tokenLimitChars =
    tokenCompactionLimit !== null ? tokenCompactionLimit * 4 : null;

  const targets = [charCompactionLimit, tokenLimitChars].filter(
    (value): value is number => value !== null && value > 0
  );
  const compactionTargetChars =
    targets.length > 0 ? Math.min(...targets) : null;

  return {
    charBudget,
    compressionThreshold: threshold,
    charCompactionLimit,
    contextWindowTokens,
    contextWindowSource:
      contextWindowTokens === null ? 'unset' : contextWindow.source,
    tokenCompactionLimit,
    compactionTargetChars,
  };
}

export function buildAgentContextStatus(
  messages: readonly LlmMessage[],
  limits: IAgentContextLimits
): IAgentContextStatus {
  const estimatedChars = estimateContextChars(messages);
  const estimatedTokens = estimateContextTokens(messages);
  const charUsagePercent =
    limits.charBudget > 0 ? (estimatedChars / limits.charBudget) * 100 : null;
  const contextWindowUsagePercent =
    limits.contextWindowTokens !== null
      ? (estimatedTokens / limits.contextWindowTokens) * 100
      : null;
  const thresholdReached =
    (limits.charCompactionLimit !== null &&
      estimatedChars > limits.charCompactionLimit) ||
    (limits.tokenCompactionLimit !== null &&
      estimatedTokens > limits.tokenCompactionLimit);

  return {
    ...limits,
    estimatedChars,
    estimatedTokens,
    messageCount: messages.length,
    charUsagePercent,
    contextWindowUsagePercent,
    thresholdReached,
  };
}
