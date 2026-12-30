import type { IAgentContextStatus } from '../AgentContextBudget.js';
import {
  IAgentTool,
  IToolContext,
  IToolParameters,
  IToolResult,
} from './IAgentTool.js';

function formatPercent(value: number | null): string {
  return value === null ? 'n/a' : `${value.toFixed(2)}%`;
}

function contextWindowSourceLabel(
  source: IAgentContextStatus['contextWindowSource']
): string {
  switch (source) {
    case 'config':
      return 'configured';
    case 'host':
      return 'reported by host';
    default:
      return 'not configured';
  }
}

function formatContextStatus(status: IAgentContextStatus): string {
  const lines = [
    'Context status:',
    `- estimated usage: ${status.estimatedChars} chars (~${status.estimatedTokens} tokens) across ${status.messageCount} message(s)`,
    `- configured char budget: ${status.charBudget} chars (${formatPercent(status.charUsagePercent)} used)`,
    `- compaction threshold: ${(status.compressionThreshold * 100).toFixed(0)}% -> ${status.charCompactionLimit === null ? 'disabled' : `${status.charCompactionLimit} chars`}`,
    `- model context window: ${status.contextWindowTokens === null ? 'unknown' : `${status.contextWindowTokens} tokens (${contextWindowSourceLabel(status.contextWindowSource)})`}${status.contextWindowUsagePercent === null ? '' : `; ${formatPercent(status.contextWindowUsagePercent)} used`}`,
  ];
  if (status.tokenCompactionLimit !== null) {
    lines.push(
      `- token compaction limit: ${status.tokenCompactionLimit} tokens`
    );
  }
  lines.push(
    `- threshold reached: ${status.thresholdReached ? 'yes - compact now or expect automatic compaction before the next LLM turn' : 'no'}`
  );
  return lines.join('\n');
}

export class ContextStatusTool implements IAgentTool {
  readonly name = 'context_status';
  readonly parallelSafe = true;
  readonly description =
    'Estimate how full the current agent context is and report its configured limits: char budget, compaction threshold, and model context window.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false,
  };

  execute(
    _input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const status = context.getContextStatus?.();
    if (status === undefined) {
      return Promise.resolve({
        ok: false,
        content: 'Context status is unavailable in this execution context.',
      });
    }
    return Promise.resolve({
      ok: true,
      content: formatContextStatus(status),
    });
  }
}

export class ContextCompactTool implements IAgentTool {
  readonly name = 'context_compact';
  readonly description =
    'Immediately compact older large tool results and messages in the current agent context, replacing them with explicit compaction markers.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false,
  };

  execute(
    _input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const compact = context.compactContext;
    if (typeof compact !== 'function') {
      return Promise.resolve({
        ok: false,
        content: 'Context compaction is unavailable in this execution context.',
      });
    }
    const result = compact();
    const lines = [
      result.compactedCount > 0
        ? `Compacted ${result.compactedCount} earlier message(s), saving ${result.savedChars} chars.`
        : 'No earlier large messages or tool results could be compacted.',
    ];
    const status = context.getContextStatus?.();
    if (status !== undefined) {
      lines.push(formatContextStatus(status));
    }
    return Promise.resolve({ ok: true, content: lines.join('\n') });
  }
}
