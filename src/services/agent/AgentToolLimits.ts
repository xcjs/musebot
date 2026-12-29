// Injects the bot's configured runtime limits into the LLM-visible tool
// descriptions and system prompt (Decision 133), so the model sees the actual
// scratchpad/media-store/job/permission budgets up front rather than only
// discovering them from validation errors or cleanup nudges.
import { IConfigurationService } from '../environment-settings/IConfigurationService.js';
import { IAgentTool } from './tools/IAgentTool.js';

const MEDIA_TOOLS = new Set([
  'media_list',
  'media_describe',
  'media_release',
  'media_import',
  'web_fetch',
  'chat_reply',
  'chat_read_message',
  'taskqueue_enqueue',
]);

const SCRATCHPAD_TOOLS = new Set([
  'scratchpad_write',
  'scratchpad_read',
  'scratchpad_clear',
]);

const JOB_TOOLS = new Set([
  'taskqueue_list',
  'taskqueue_remove',
  'taskqueue_enqueue',
]);

function megabytes(bytes: number): string {
  const value = bytes / (1024 * 1024);
  return Number.isInteger(value) ? `${value} MB` : `${value.toFixed(1)} MB`;
}

export function mediaStoreLimitsSummary(config: IConfigurationService): string {
  return (
    `max ${megabytes(config.agentMediaStoreMaxObjectBytes)} per object, ` +
    `${megabytes(config.agentMediaStoreMaxChannelBytes)} per channel, ` +
    `${config.agentMediaStoreMaxEntriesPerChannel} entries per channel, ` +
    `${megabytes(config.agentMediaStoreMaxTotalBytes)} total per bot, ` +
    `idle TTL ${config.agentMediaStoreIdleTtlMinutes} minutes`
  );
}

export function scratchpadLimitsSummary(config: IConfigurationService): string {
  return (
    `max ${config.agentScratchpadMaxValueChars} chars per note, ` +
    `${config.agentScratchpadMaxEntries} notes, ` +
    `${config.agentScratchpadMaxTotalChars} total chars`
  );
}

export function jobEventLimitsSummary(config: IConfigurationService): string {
  const attempts = config.agentJobEventMaxDeliveryAttempts;
  const attemptText =
    attempts === 0
      ? 'unlimited delivery attempts'
      : `${attempts} delivery attempt(s)`;
  return `${attemptText} with ${config.agentJobEventRetryDelaySeconds} seconds retry delay before dead-lettering`;
}

export function withConfiguredToolLimits(
  tool: IAgentTool,
  config: IConfigurationService
): IAgentTool {
  const suffixes: string[] = [];

  if (SCRATCHPAD_TOOLS.has(tool.name)) {
    suffixes.push(
      `Configured scratchpad limits: ${scratchpadLimitsSummary(config)}; notes are channel-scoped and persist until cleared or restart.`
    );
  }
  if (MEDIA_TOOLS.has(tool.name)) {
    suffixes.push(
      `Configured media store limits: ${mediaStoreLimitsSummary(config)}.`
    );
  }
  if (JOB_TOOLS.has(tool.name)) {
    suffixes.push(
      `Configured job history: ${config.agentJobMaxHistoryPerChannel} settled jobs per channel; job-event delivery: ${jobEventLimitsSummary(config)}.`
    );
  }

  const destructiveRoleIds = config.agentDestructiveToolRoleIds;
  if (tool.destructive === true && destructiveRoleIds.length > 0) {
    suffixes.push(
      `Role-gated: caller must hold one of the configured moderator role ids (${destructiveRoleIds.join(', ')}).`
    );
  }
  const writeRoleIds = config.agentWriteToolRoleIds;
  if (tool.write === true && writeRoleIds.length > 0) {
    suffixes.push(
      `Role-gated: caller must hold one of the configured writer role ids (${writeRoleIds.join(', ')}).`
    );
  }

  if (suffixes.length === 0) {
    return tool;
  }

  const description = `${tool.description}\n\n${suffixes.join(' ')}`;
  Object.defineProperty(tool, 'description', {
    value: description,
    writable: true,
    configurable: true,
    enumerable: true,
  });
  return tool;
}
