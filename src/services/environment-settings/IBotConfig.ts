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
    /** Embedding input chunk size in characters (default 2000 characters). */
    embeddingInputLimitChars?: number;
    /** Number of similar memories retrieved per prompt (default 5 memories). */
    topK?: number;
    /** Maximum context window in tokens. */
    contextWindow?: number;
    /** Fraction of the context window that triggers compression. */
    contextCompressionThreshold?: number;
    /** Maximum number of reasoning lines shown in the streaming reasoning view (default 25 lines). */
    reasoningViewLines?: number;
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
      maxObjectMegabytes?: number;
      maxChannelMegabytes?: number;
      maxEntriesPerChannel?: number;
      maxTotalMegabytes?: number;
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
    /** Job-event delivery retry and dead-letter settings. */
    jobEvents?: {
      /** Maximum delivery attempts before an event is dead-lettered (default 3; 0 = unlimited). */
      maxDeliveryAttempts?: number;
      /** Delay between event-turn delivery retries in seconds (default 30 seconds). */
      retryDelaySeconds?: number;
    };
    /** Number of prior channel messages injected into each agent turn (default 10; 0 disables). */
    recentChannelMessages?: number;
    /** Serialized context character budget before deterministic compaction (default 80000 characters). */
    maxContextChars?: number;
    /** Guild role ids allowed to call destructive tools; empty means no role restriction. */
    destructiveToolRoleIds?: string[];
    /** Guild role ids allowed to call write tools; empty means no role restriction. */
    writeToolRoleIds?: string[];
    /** Tool names omitted from the agent tool registry. */
    excludedTools?: string[];
  };
}
