import { BotMode } from '../../enums/BotMode.js';
import { TaskQueueStrategy } from '../../enums/TaskQueueStrategy.js';
import { ILlmHostConfig } from './ILlmHostConfig.js';
import { ILlmModelConfig } from './ILlmModelConfig.js';

export interface IBotConfig {
  botId: string;
  nodeEnvironment: string;
  mode: BotMode;

  requiresMention?: boolean;
  responseRate?: number;
  errorMessage?: string;

  chatApis: {
    discord: {
      token: string;
      channels: string[];
      privateMessageUsers: string[];
      channelsDisallowed?: string[];
    };
  };

  comfyUi: {
    hosts: string[];
    timeoutMinutes?: number;
    guidanceScaleInterval?: number;
  };

  llm: {
    hosts: ILlmHostConfig[];
    models: Array<string | ILlmModelConfig>;
    systemPrompt: string | string[];
    streamsResponse: boolean;
    timeoutMinutes?: number;
    embeddingModel?: string;
    embeddingInputLimit?: number;
    topK?: number;
    contextWindow?: number;
    contextCompressionThreshold?: number;
    /** Maximum number of reasoning lines shown in the streaming reasoning view (default 25). */
    reasoningViewLines?: number;
    /** @deprecated Use bots[].agent.maxIterations. Legacy agent-loop iteration cap (default 8). */
    agentMaxIterations?: number;
    /** @deprecated Use bots[].agent.turnTimeoutSeconds. Legacy per-turn LLM POST timeout (default 120; 0 disables). */
    agentTurnTimeoutSeconds?: number;
    /** @deprecated Use bots[].agent.turnRetries. Legacy failed agent-loop turn retries (default 2). */
    agentTurnRetries?: number;
  };

  multiModal?: {
    randomPrompts: string[];
  };

  taskQueue?: {
    numAttempts?: number;
    retryDelayMs?: number;
    strategy?: TaskQueueStrategy;
    forceSerialAcrossHosts?: boolean;
  };

  agent?: {
    /** Maximum number of agent-loop iterations per conversational turn (default 8). */
    maxIterations?: number;
    /** Per-LLM-POST timeout for an agent-loop turn, in seconds (default 120; 0 disables). */
    turnTimeoutSeconds?: number;
    /** Failed agent-loop LLM turn retries on timeout, 5xx, or 429 (default 2; other 4xx never retried). */
    turnRetries?: number;
    mediaStore?: {
      maxObjectBytes?: number;
      maxChannelBytes?: number;
      maxEntriesPerChannel?: number;
      maxTotalBytes?: number;
      idleTtlMinutes?: number;
    };
    scratchpad?: {
      maxValueChars?: number;
      maxEntries?: number;
      maxTotalChars?: number;
    };
    jobs?: {
      maxHistoryPerChannel?: number;
    };
    jobEvents?: {
      maxPending?: number;
    };
  };
}