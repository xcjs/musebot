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
    /** Maximum number of agent-loop iterations per conversational turn (default 8). */
    agentMaxIterations?: number;
    /** Per-LLM-POST timeout for an agent-loop turn, in seconds (default 120; 0 disables). */
    agentTurnTimeoutSeconds?: number;
    /** Failed agent-loop LLM turn retries on timeout, 5xx, or 429 (default 2; other 4xx never retried). */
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
}