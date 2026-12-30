// The agent tool registry (Decision 9: closed, curated; Decision 55:
// capability-gated). Assembles every surface tool the agent mode exposes.

import { BotMode } from '../../enums/BotMode.js';
import { SupportedFeature } from '../features/enum/SupportedFeature.js';
import { IBotServiceContainer } from '../IBotServiceContainer.js';
import { withConfiguredToolLimits } from './AgentToolLimits.js';
import {
  ChatChannelSearchTool,
  ChatEditMessageTool,
  ChatListEmojisTool,
  ChatListThreadsTool,
  ChatLookupUserTool,
  ChatReactTool,
  ChatReadChannelTool,
  ChatReadMessageTool,
  ChatReadRecentTool,
  ChatReadServerTool,
  ChatReadSinceTool,
  ChatReplyTool,
} from './tools/ChatTools.js';
import {
  ComfyUiCreateWorkflowTool,
  ComfyUiDeleteWorkflowTool,
  ComfyUiEstimateTool,
  ComfyUiFetchResultsTool,
  ComfyUiListModelsTool,
  ComfyUiListNodesTool,
  ComfyUiListWorkflowsTool,
  ComfyUiQueueStatusTool,
  ComfyUiReadWorkflowTool,
  ComfyUiSearchWorkflowsTool,
  ComfyUiSystemStatsTool,
  ComfyUiUpdateWorkflowTool,
  ComfyUiValidateWorkflowTool,
  ComfyUiWorkflowMetadataTool,
  FileMarkReadonlyTool,
} from './tools/ComfyUiTools.js';
import { ContextCompactTool, ContextStatusTool } from './tools/ContextTools.js';
import {
  EncodingBase64Tool,
  EncodingHexTool,
  EncodingJsonTool,
  EncodingUrlTool,
} from './tools/EncodingTools.js';
import { IAgentTool } from './tools/IAgentTool.js';
import {
  JsonBuildTool,
  JsonCheckTool,
  JsonGetTool,
} from './tools/JsonTools.js';
import { LlmAnalyzeMediaTool, LlmListModelsTool } from './tools/LlmTools.js';
import {
  MathCalculateTool,
  MathRandomChoiceTool,
  MathRandomNumberTool,
  MathRollTool,
  MathShuffleTool,
} from './tools/MathTools.js';
import {
  MediaDescribeTool,
  MediaImportTool,
  MediaListTool,
  MediaReleaseTool,
} from './tools/MediaTools.js';
import {
  MemoryCreateTool,
  MemoryDeleteTool,
  MemoryListTool,
  MemoryReadTool,
  MemorySearchTool,
  MemoryUpdateTool,
} from './tools/MemoryTools.js';
import {
  MustacheApplyTool,
  MustacheBuildTool,
  MustacheCheckTool,
} from './tools/MustacheTools.js';
import {
  ScratchpadClearTool,
  ScratchpadReadTool,
  ScratchpadWriteTool,
} from './tools/ScratchpadTools.js';
import {
  SkillCreateTool,
  SkillDeleteTool,
  SkillListTool,
  SkillReadTool,
  SkillSearchTool,
  SkillUpdateTool,
} from './tools/SkillTools.js';
import {
  TaskQueueEnqueueTool,
  TaskQueueListTool,
  TaskQueueRemoveTool,
} from './tools/TaskQueueTools.js';
import { TimeNowTool } from './tools/TimeTools.js';
import {
  UserPreferencesReadTool,
  UserPreferencesUpdateTool,
} from './tools/UserPreferencesTools.js';
import { WebCrawlTool } from './tools/WebCrawlTool.js';
import { WebFetchTool } from './tools/WebFetchTool.js';
import {
  WebIndexAddTool,
  WebIndexListTool,
  WebIndexReadTool,
  WebIndexRemoveTool,
  WebIndexSearchTool,
} from './tools/WebIndexTools.js';
import {
  WebSearchListProvidersTool,
  WebSearchTool,
} from './tools/WebSearchTool.js';

export class AgentToolRegistry {
  readonly #services: IBotServiceContainer;

  constructor(services: IBotServiceContainer) {
    this.#services = services;
  }

  // Builds the tool set for this bot: capability-gated by probed features
  // (Decision 55). Order is stable — the wire exposes it verbatim.
  buildTools(): IAgentTool[] {
    const tools: IAgentTool[] = [];
    const featureService = this.#services.featureService;
    const mode = this.#services.configurationService.botFunction;

    if (mode !== BotMode.Agent) {
      return tools;
    }

    // Always-available read surfaces (Decisions 55/62: no host probes).
    tools.push(new ChatChannelSearchTool());
    tools.push(new ChatReadRecentTool());
    tools.push(new ChatReadSinceTool());
    tools.push(new ChatReadMessageTool());
    tools.push(new ChatReadChannelTool());
    tools.push(new ChatReadServerTool());
    tools.push(new ChatListThreadsTool());
    tools.push(new ChatLookupUserTool());
    tools.push(new ChatListEmojisTool());
    tools.push(new ChatReactTool());
    tools.push(new ChatReplyTool());
    tools.push(new ChatEditMessageTool());

    tools.push(new ContextStatusTool());
    tools.push(new ContextCompactTool());

    tools.push(new WebSearchTool());
    tools.push(new WebSearchListProvidersTool(new WebSearchTool()));

    tools.push(new WebFetchTool(this.#services.webContentService));
    tools.push(new WebCrawlTool(this.#services.webContentService));
    tools.push(new WebIndexSearchTool());
    tools.push(new WebIndexReadTool());
    tools.push(new WebIndexListTool());
    tools.push(new WebIndexAddTool());
    tools.push(new WebIndexRemoveTool());
    tools.push(new MediaListTool());
    tools.push(new MediaDescribeTool());
    tools.push(new MediaReleaseTool());
    tools.push(new MediaImportTool());
    tools.push(new LlmListModelsTool(this.#services));

    // Explicit task queue control (Decisions 109, 112).
    tools.push(new TaskQueueListTool(this.#services));
    tools.push(new TaskQueueEnqueueTool(this.#services));
    tools.push(new TaskQueueRemoveTool(this.#services));

    // Math utilities (no service or host dependencies).
    tools.push(new MathRandomNumberTool());
    tools.push(new MathCalculateTool());
    tools.push(new MathRandomChoiceTool());
    tools.push(new MathShuffleTool());
    tools.push(new MathRollTool());

    // Time utilities (no service or host dependencies).
    tools.push(new TimeNowTool());

    // Encoding utilities (no service or host dependencies).
    tools.push(new EncodingBase64Tool());
    tools.push(new EncodingHexTool());
    tools.push(new EncodingUrlTool());
    tools.push(new EncodingJsonTool());

    // Mustache templating tools (shared with the Decision 108 input pass).
    tools.push(new MustacheCheckTool());
    tools.push(new MustacheBuildTool());
    tools.push(new MustacheApplyTool());

    // JSON utilities (lossless token-preserving parser/serializer).
    tools.push(new JsonCheckTool());
    tools.push(new JsonGetTool());
    tools.push(new JsonBuildTool());

    // Scratchpad notes (in-memory, scoped to the conversation thread).
    tools.push(new ScratchpadWriteTool());
    tools.push(new ScratchpadReadTool());
    tools.push(new ScratchpadClearTool());

    // Defensive: some host surfaces (tests) return null features — capability
    // gating is best-effort there (Decision 55: capability-shaped).
    if (
      featureService?.hasFeature(SupportedFeature.Vision) === true ||
      featureService?.hasFeature(SupportedFeature.AudioInput) === true ||
      featureService?.hasFeature(SupportedFeature.VideoInput) === true
    ) {
      tools.push(new LlmAnalyzeMediaTool(this.#services));
    }

    if (featureService?.hasFeature(SupportedFeature.LongTermMemory) === true) {
      tools.push(new MemorySearchTool(this.#services));
      tools.push(new MemoryReadTool(this.#services));
      tools.push(new MemoryListTool(this.#services));
      tools.push(new MemoryCreateTool(this.#services));
      tools.push(new MemoryUpdateTool(this.#services));
      tools.push(new MemoryDeleteTool(this.#services));
    }

    // Skill tools (markdown data; empty tree tolerated, Decision 19).
    tools.push(new SkillListTool(this.#services));
    tools.push(new SkillReadTool(this.#services));
    tools.push(new SkillSearchTool(this.#services));
    tools.push(new SkillCreateTool(this.#services));
    tools.push(new SkillUpdateTool(this.#services));
    tools.push(new SkillDeleteTool(this.#services));
    tools.push(new UserPreferencesReadTool(this.#services));
    tools.push(new UserPreferencesUpdateTool(this.#services));
    tools.push(new FileMarkReadonlyTool(this.#services));

    // ComfyUI gate (Decision 27): host required AND any media feature probed.
    const hasMediaFeature =
      featureService?.hasFeature(SupportedFeature.Txt2Img) === true ||
      featureService?.hasFeature(SupportedFeature.Img2Img) === true ||
      featureService?.hasFeature(SupportedFeature.Txt2Vid) === true ||
      featureService?.hasFeature(SupportedFeature.Txt2Music) === true ||
      featureService?.hasFeature(SupportedFeature.Img2Vid) === true ||
      featureService?.hasFeature(SupportedFeature.Txt2Audio) === true;

    if (
      this.#services.configurationService.comfyUiHosts.length > 0 &&
      hasMediaFeature
    ) {
      tools.push(new ComfyUiListWorkflowsTool(this.#services));
      tools.push(new ComfyUiReadWorkflowTool(this.#services));
      tools.push(new ComfyUiSearchWorkflowsTool(this.#services));
      tools.push(new ComfyUiWorkflowMetadataTool(this.#services));
      tools.push(new ComfyUiCreateWorkflowTool(this.#services));
      tools.push(new ComfyUiUpdateWorkflowTool(this.#services));
      tools.push(new ComfyUiDeleteWorkflowTool(this.#services));
      tools.push(new ComfyUiValidateWorkflowTool(this.#services));
      tools.push(new ComfyUiListModelsTool());
      tools.push(new ComfyUiListNodesTool());
      tools.push(new ComfyUiQueueStatusTool());
      tools.push(new ComfyUiFetchResultsTool());
      tools.push(new ComfyUiSystemStatsTool());
      tools.push(new ComfyUiEstimateTool());
    }

    const configurationService = this.#services.configurationService;
    const excluded = new Set(configurationService.agentExcludedTools);
    const includedTools =
      excluded.size > 0
        ? tools.filter((tool) => !excluded.has(tool.name))
        : tools;
    return includedTools.map((tool) =>
      withConfiguredToolLimits(tool, configurationService)
    );
  }
}
