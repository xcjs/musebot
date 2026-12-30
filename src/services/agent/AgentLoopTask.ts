// The agent conversation loop (Decisions 10, 21, 22, 54, 61, 80, 81, 82, 83): a
// task-backed LLM turn with tool dispatch, per-turn timeout + retry, an
// iteration cap (bots[].agent.maxIterations, default 8), chained fast
// tools, streamed turn rendering (Decision 83), and a queue-native render
// segment.
//
// One queued task = one LLM turn plus its fast tool executions. A render
// execution enqueues a real ComfyUI task (existing pipeline timeouts/retries)
// and the tool awaits it; queued work interleaves between segments. Tool
// results re-enter the context as user-role structured JSON (Decision 22):
// Ollama's /v1 surface has no native tool replay, so the wire adapter shapes
// tool traffic into messages the model can read (function-calling via native
// `tools` + `tool_calls` in responses; replay formatted in-band).
//
// Transport hardening (Decision 82): each LLM POST is bounded by
// bots[].agent.turnTimeoutSeconds (AbortController) and failed turns retry
// on timeout / 5xx / 429 with a small backoff (bots[].agent.turnRetries,
// default 2); other 4xx client errors are terminal — retrying cannot fix them.
//
// Streaming (Decision 83): with bots[].llm.streamsResponse, turns transport
// through LlmClient.streamChatTurn and render live through the same
// streaming pipeline chat mode uses — the answer appends across iterations
// into one self-editing reply (a fresh reply message starts once Discord's
// message limit is exceeded), tool status lines render display-only in
// place (reasoning views stay chat-mode-only), and a final answer already
// streamed is not re-posted. A stream request that fails before anything
// stream request that fails before anything rendered falls back to the
// non-streamed transport for the rest of the task; failures after content
// became visible are terminal.

import {
  Attachment,
  BaseMessageOptions,
  Message as DiscordMessage,
  MessageReaction,
} from 'discord.js';

import {
  endsWithWhitespace,
  hasOnly,
  isOnlyWhitespace,
} from '../../utilities/string-utilities.js';
import { DiscordConstants } from '../clients/chat/discord/enums/DiscordConstants.js';
import { IReplyTarget } from '../clients/chat/discord/llm/DiscordChatMessageFactory.js';
import { DiscordAttachmentService } from '../clients/chat/discord/services/DiscordAttachmentService.js';
import { IReplyService } from '../clients/chat/IReplyService.js';
import { LlmRole } from '../clients/llm/enums/LlmRole.js';
import { LlmHttpError } from '../clients/llm/models/LlmHttpError.js';
import { LlmMessage } from '../clients/llm/models/LlmMessage.js';
import { LlmBaseTask } from '../clients/llm/tasks/LlmBaseTask.js';
import { IBotServiceContainer } from '../IBotServiceContainer.js';
import { TaskStatus } from '../tasks/enums/TaskStatus.js';
import {
  buildAgentContextStatus,
  IAgentContextStatus,
  IAgentContextWindow,
  resolveAgentContextLimits,
} from './AgentContextBudget.js';
import {
  compactLoopContext,
  IContextCompactionResult,
} from './AgentContextCompaction.js';
import { breakIntoFinalReplies } from './AgentReplyFormatting.js';
import { AgentSystemPromptBuilder } from './AgentSystemPromptBuilder.js';
import { partitionToolBatches } from './AgentToolBatch.js';
import { AgentToolRegistry } from './AgentToolRegistry.js';
import {
  createReservedLookup,
  resolveTemplateArguments,
} from './templating/TemplateEngine.js';
import {
  collectMediaStoreReferences,
  IAgentJobRecord,
  IAgentTool,
  IMediaRecord,
  IToolContext,
  IToolResult,
} from './tools/IAgentTool.js';
import {
  buildToolWireDefinitions,
  createStreamedToolCallAssembler,
  IToolCallRecord,
  parseToolArguments,
  toLlmToolCalls,
} from './wire/ToolWireAdapter.js';

// Turn-POST retry classification: timeouts, host saturation (429), and host
// faults (5xx) are retryable; any other 4xx is a client error the same body
// will reproduce, so it fails the turn immediately.
const RETRYABLE_STATUS_MIN = 500;
const RATE_LIMIT_STATUS = 429;
const TURN_RETRY_BASE_DELAY_MS = 3000;
const TIMEOUT_CANCEL_REPLY =
  '⚠️ This request took too long and was cancelled. Please try again.';
const THINKING_STATUS_VIEW = '🧠 *Thinking…*';
const SKILL_REVIEW_REMINDER_INSTRUCTION =
  "Before sending the final answer, review whether this turn revealed a reusable skill or a lasting user response preference (tone, format, length, form of address, recurring behavior). For a lasting preference, use skill_user_preferences_read and skill_user_preferences_update to save it to the active user's <userId>.md file in the single user-preferences skill store (created automatically if missing). For reusable procedures, use skill_list/skill_search to check existing skills and skill_create/skill_update to save or refine one. If nothing durable came up or the preference/skill was already updated, answer the user normally. Never save secrets, credentials, or transient details.";
const PREFERENCE_OR_SKILL_CUE_PATTERN =
  /\b(?:skill|skills|prefer(?:ence|s)?|from now on|going forward|remember (?:that|to|this)|always (?:answer|reply|respond|use|be)|never (?:answer|reply|respond|use|be)|don'?t (?:do|use|call|address|reply|respond)|do not (?:do|use|call|address|reply|respond)|call me|address me as|my (?:name is|style|format|tone|preferences?)|respond (?:in|with|as)|reply (?:in|with|as)|reusable|repeatable|procedure|workflow template|every time|whenever|when i ask|save (?:this|that) as)\b/i;
const SKILL_MUTATION_TOOL_NAMES = new Set([
  'skill_create',
  'skill_update',
  'skill_delete',
  'skill_user_preferences_update',
]);

// Discord thread names are capped at 100 characters. The thread is anchored on
// the triggering message and named from its text; an empty message falls back
// to a generic name.
const THREAD_NAME_MAX_LENGTH = 100;
const DEFAULT_THREAD_NAME = 'Agent reply';

// Structural view of a Discord thread: replies are sent into the thread via
// send(), and the thread id becomes the conversation channel for tool calls.
interface IAgentThreadChannel {
  id: string;
  send(payload: BaseMessageOptions): Promise<DiscordMessage>;
}

interface LlmTurnBody {
  model: string;
  messages: LlmMessage[];
  tools: ReturnType<typeof buildToolWireDefinitions>;
}

interface TurnResponseMessage {
  content?: string;
  tool_calls?: Array<{
    id?: string;
    function?: { name?: string; arguments?: string };
  }>;
}

interface TurnResponse {
  choices?: Array<{ message?: TurnResponseMessage }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

export class AgentLoopTask extends LlmBaseTask<void> {
  readonly #services: IBotServiceContainer;
  readonly #message: DiscordMessage;
  readonly #replyService: IReplyService<
    DiscordMessage,
    MessageReaction,
    Attachment,
    DiscordMessage
  >;
  readonly #attachmentService: DiscordAttachmentService;
  readonly #mediaStoreHandle: ReturnType<
    IBotServiceContainer['agentMediaStore']['getChannelHandle']
  >;
  readonly #mediaRegistry: Map<string, IMediaRecord>;
  #scratchpad: Map<string, string>;
  readonly #comfyUiJobs: IAgentJobRecord[] = [];
  readonly #eventTurn: boolean;
  readonly #onEventDeliveryFailed?: (eventIds: string[]) => void;
  readonly #eventThreadId: string | null;
  readonly #eventConversationId: string | null;
  readonly #eventIds: Set<string> | null;
  readonly #onEventTurnComplete?: () => void;
  #pendingEventIds: string[] = [];
  #callerRolesPromise: Promise<Set<string>> | null = null;
  // Workspace channel id: the shared media store follows the PARENT channel
  // when the turn runs inside a thread, so threads and users in that channel
  // can remix each other's media.
  readonly #workspaceChannelId: string;
  // Conversation id: the reply thread id (or plain/DM channel id for inline
  // turns). Job-event inbox, scratchpad, and the turn lock are keyed by it.
  #conversationId: string;
  #threadChannel: IAgentThreadChannel | null = null;
  #replyTarget: IReplyTarget;

  // Streaming availability for this task session (Decision 83): a stream
  // request that fails before anything rendered flips this off, and the
  // task keeps using the non-streamed turn transport afterward.
  #streamingAvailable = true;

  constructor(
    services: IBotServiceContainer,
    message: DiscordMessage,
    options?: {
      eventTurn?: boolean;
      onEventDeliveryFailed?: (eventIds: string[]) => void;
      onEventTurnComplete?: () => void;
      eventThreadId?: string | null;
      eventConversationId?: string | null;
      eventIds?: string[];
    }
  ) {
    super(services);
    this.logger = services.getLogger('AgentLoopTask');
    this.#services = services;
    this.#message = message;
    this.#eventTurn = options?.eventTurn === true;
    this.#onEventDeliveryFailed = options?.onEventDeliveryFailed;
    this.#onEventTurnComplete = options?.onEventTurnComplete;
    this.#eventThreadId = options?.eventThreadId ?? null;
    this.#eventConversationId = options?.eventConversationId ?? null;
    this.#eventIds =
      options?.eventIds === undefined ? null : new Set(options.eventIds);
    this.#replyService = services.getReplyService();
    this.#attachmentService = new DiscordAttachmentService();
    this.#workspaceChannelId = this.#resolveWorkspaceChannelId(message);
    this.#mediaStoreHandle = services.agentMediaStore.getChannelHandle(
      this.#workspaceChannelId
    );
    this.#mediaRegistry = this.#mediaStoreHandle.map;
    this.#conversationId =
      this.#eventConversationId ?? this.#eventThreadId ?? message.channelId;
    this.#scratchpad = services.agentMediaStore.getConversationScratchpad(
      this.#conversationId
    );
    this.#replyTarget = message;
  }

  #resolveWorkspaceChannelId(message: DiscordMessage): string {
    const channel = message.channel as unknown as {
      isThread?: () => boolean;
      parentId?: string | null;
    };
    if (
      typeof channel.isThread === 'function' &&
      channel.isThread() &&
      typeof channel.parentId === 'string'
    ) {
      return channel.parentId;
    }
    return message.channelId;
  }

  // Per-response threads (Decision 136): in agent mode a guild turn gets its
  // own public thread anchored on the triggering user message, and every reply
  // surface (streamed answer, tool status, final answer) posts there. A turn
  // already inside a thread reuses it; event turns reuse the origin message's
  // thread when one exists rather than starting a second thread on the same
  // message; DMs and non-threadable channels reply inline. Thread creation
  // failure (missing permissions, etc.) logs and falls back to inline replies.
  async #acquireThread(): Promise<void> {
    const channel = this.#message.channel as unknown as {
      id?: string;
      isThread?: () => boolean;
      isTextBased?: () => boolean;
      isDMBased?: () => boolean;
      send?: (payload: BaseMessageOptions) => Promise<DiscordMessage>;
    };

    if (
      typeof channel.isThread === 'function' &&
      channel.isThread() === true &&
      typeof channel.id === 'string' &&
      typeof channel.send === 'function'
    ) {
      const thread = channel as {
        id: string;
        send: (payload: BaseMessageOptions) => Promise<DiscordMessage>;
      };
      this.#setThreadTarget(thread);
      return;
    }

    const origin = this.#message as unknown as {
      startThread?: (options: { name: string }) => Promise<{
        id: string;
        send: (payload: BaseMessageOptions) => Promise<DiscordMessage>;
      }>;
      hasThread?: boolean;
      thread?: {
        id: string;
        send: (payload: BaseMessageOptions) => Promise<DiscordMessage>;
      } | null;
    };

    if (this.#eventTurn) {
      if (this.#eventThreadId !== null) {
        try {
          const threadChannel =
            await this.#services.discordClient.channels.fetch(
              this.#eventThreadId
            );
          const candidate = threadChannel as unknown as {
            id?: string;
            isThread?: () => boolean;
            send?: (payload: BaseMessageOptions) => Promise<DiscordMessage>;
          } | null;
          if (
            candidate !== null &&
            typeof candidate.id === 'string' &&
            typeof candidate.isThread === 'function' &&
            candidate.isThread() === true &&
            typeof candidate.send === 'function'
          ) {
            this.#setThreadTarget({
              id: candidate.id,
              send: (payload) => candidate.send(payload),
            });
            return;
          }
        } catch (error) {
          this.logger.warn(
            `Could not fetch the job's reply thread ${this.#eventThreadId}; falling back: ${(error as Error).message}`
          );
        }
      }
      if (
        origin.hasThread === true &&
        origin.thread !== null &&
        origin.thread !== undefined
      ) {
        this.#setThreadTarget(origin.thread);
      }
      return;
    }

    if (this.#message.guildId === null) {
      return;
    }
    if (typeof channel.isTextBased === 'function' && !channel.isTextBased()) {
      return;
    }
    if (typeof channel.isDMBased === 'function' && channel.isDMBased()) {
      return;
    }
    if (typeof origin.startThread !== 'function') {
      return;
    }

    try {
      const thread = await origin.startThread({
        name: this.#deriveThreadName(),
      });
      this.#setThreadTarget(thread);
    } catch (error) {
      this.logger.warn(
        `Could not start a reply thread; replying inline instead: ${(error as Error).message}`
      );
    }
  }

  #setThreadTarget(thread: IAgentThreadChannel): void {
    const send = (payload: BaseMessageOptions): Promise<DiscordMessage> =>
      thread.send(payload);
    this.#threadChannel = { id: thread.id, send };
    this.#replyTarget = { id: thread.id, reply: send };
  }

  #deriveThreadName(): string {
    const text = this.#replyService
      .getMessageWithoutBotMentions(this.#message)
      .replace(/\s+/g, ' ')
      .trim();
    return text.length > 0
      ? text.slice(0, THREAD_NAME_MAX_LENGTH)
      : DEFAULT_THREAD_NAME;
  }

  override async process(): Promise<void> {
    try {
      if (!this.#eventTurn) {
        await this.#acquireThread();
        this.#conversationId =
          this.#threadChannel?.id ?? this.#message.channelId;
        this.#scratchpad =
          this.#services.agentMediaStore.getConversationScratchpad(
            this.#conversationId
          );
      }
      await this.#services.agentMediaStore.runExclusive(
        this.#conversationId,
        async () => {
          try {
            await this.#processLocked();
          } catch (error) {
            if (this.#pendingEventIds.length > 0) {
              this.#onEventDeliveryFailed?.(this.#pendingEventIds);
            }
            throw error;
          }
        }
      );
    } finally {
      if (this.#eventTurn) {
        this.#onEventTurnComplete?.();
      }
    }
  }

  async #processLocked(): Promise<void> {
    await super.process();

    const allPendingEvents = this.#services.agentMediaStore.peekJobEvents(
      this.#conversationId
    );
    const pendingEvents =
      this.#eventIds === null
        ? allPendingEvents
        : allPendingEvents.filter(
            (event) => this.#eventIds?.has(event.id) === true
          );
    if (this.#eventTurn && pendingEvents.length === 0) {
      return;
    }
    this.#pendingEventIds = pendingEvents.map((event) => event.id);
    if (this.#eventTurn) {
      await this.#acquireThread();
    }

    const registry = new AgentToolRegistry(this.#services);
    const tools = registry.buildTools();
    const wireTools = buildToolWireDefinitions(tools);

    const contextWindow = await this.#resolveContextWindow();
    const contextLimits = resolveAgentContextLimits(
      this.#services.configurationService,
      contextWindow
    );
    const context: LlmMessage[] = [];
    const getContextStatus = (): IAgentContextStatus =>
      buildAgentContextStatus(context, contextLimits);
    const compactContext = (): IContextCompactionResult => {
      const targetChars = contextLimits.compactionTargetChars;
      if (targetChars === null) {
        return {
          messages: context.slice(),
          compactedCount: 0,
          savedChars: 0,
        };
      }
      const compaction = compactLoopContext(context, targetChars);
      if (compaction.compactedCount > 0) {
        context.splice(0, context.length, ...compaction.messages);
      }
      return compaction;
    };

    const toolContext: IToolContext = {
      services: this.#services,
      channelId: this.#threadChannel?.id ?? this.#message.channelId,
      workspaceChannelId: this.#workspaceChannelId,
      guildId: this.#message.guildId,
      userId: this.#message.author.id,
      username: this.#message.author.username,
      originMessageId: this.#message.id,
      originChannelId: this.#message.channelId,
      mediaRegistry: this.#mediaRegistry,
      mediaStore: this.#mediaStoreHandle,
      scratchpad: this.#scratchpad,
      comfyUiJobs: this.#comfyUiJobs,
      getContextStatus,
      compactContext,
    };

    const templateLookup = createReservedLookup(
      this.#mediaStoreHandle,
      this.#scratchpad,
      { errorOnMissing: true }
    );

    const systemPrompt = AgentSystemPromptBuilder.build(this.#services, tools);
    const userText = this.#replyService.getMessageWithoutBotMentions(
      this.#message
    );
    const userMessageText = JSON.stringify({
      type: 'user_message',
      from: this.#message.author.username,
      userId: this.#message.author.id,
      text: userText,
    });

    context.push({ role: LlmRole.System, content: systemPrompt });
    if (!this.#eventTurn) {
      const recentMessages = await this.#fetchRecentChannelMessages();
      if (recentMessages.length > 0) {
        context.push({
          role: LlmRole.User,
          content: JSON.stringify({
            type: 'recent_channel',
            messages: recentMessages,
          }),
        });
      }
    }
    if (this.#eventTurn && userText.trim().length > 0) {
      context.push({
        role: LlmRole.User,
        content: JSON.stringify({
          type: 'job_request',
          from: this.#message.author.username,
          userId: this.#message.author.id,
          text: userText,
        }),
      });
    }
    for (const event of pendingEvents) {
      context.push({
        role: LlmRole.User,
        content: JSON.stringify({ type: 'job_event', ...event }),
      });
    }
    if (pendingEvents.length > 0) {
      context.push({
        role: LlmRole.User,
        content: JSON.stringify({
          type: 'job_event_note',
          instruction:
            'A background job settled and its event is above. Use {{ mediaStore.<id>.* }} templates or media_release as needed; deliver results with chat_reply if appropriate, or reply with your final answer to finish.',
        }),
      });
    }
    if (!this.#eventTurn) {
      context.push({ role: LlmRole.User, content: userMessageText });
    }

    // Tool loop (Decision 10): chained calls within one conversational turn
    // are the loop's core; the iteration cap bounds each turn (builder call).
    const maxIterations =
      this.#services.configurationService.llmAgentMaxIterations;

    let iterations = 0;
    let finalText = '';
    // The agent gets exactly one media-delivery nudge per turn (builder
    // call): a premature final when media is still held resumes the loop
    // once, then a repeated final ends the turn with the media dropped.
    let reminderFired = false;
    // One end-of-turn skill review nudge per turn, only when the user's text
    // suggests a lasting preference or reusable procedure; ordinary turns
    // never pay an extra model round-trip.
    let skillReviewReminderFired = false;
    let skillMutatedThisTurn = false;
    const skillReviewCue = PREFERENCE_OR_SKILL_CUE_PATTERN.test(userText);
    let contextCompactionReminded = false;
    // A streamed final turn was already rendered through the streaming
    // pipeline while it streamed; it must not be re-posted (Decision 83).
    let finalDeliveredInline = false;

    while (iterations < maxIterations) {
      iterations++;

      const streamingActive =
        this.#services.configurationService.llmStreamsResponse &&
        this.#streamingAvailable;

      if (iterations > 1 && streamingActive) {
        this.llmStreamingReplyService.beginTurn();
      }

      const contextStatus = getContextStatus();
      if (contextStatus.thresholdReached) {
        const compaction = compactContext();
        if (compaction.compactedCount > 0) {
          this.logger.debug(
            `Compacted ${compaction.compactedCount} message(s), saving ${compaction.savedChars} chars at context threshold.`
          );
        }
        if (!contextCompactionReminded) {
          context.push({
            role: LlmRole.User,
            content: JSON.stringify({
              type: 'context_compaction_reminder',
              thresholdReached: true,
              estimatedCharsBefore: contextStatus.estimatedChars,
              estimatedTokensBefore: contextStatus.estimatedTokens,
              charBudget: contextStatus.charBudget,
              charCompactionLimit: contextStatus.charCompactionLimit,
              tokenCompactionLimit: contextStatus.tokenCompactionLimit,
              contextWindowTokens: contextStatus.contextWindowTokens,
              compactionThreshold: contextStatus.compressionThreshold,
              autoCompactedCount: compaction.compactedCount,
              autoSavedChars: compaction.savedChars,
              instruction:
                'Context usage reached the compaction threshold. Older large tool results and messages were compacted automatically; call context_status to inspect current usage and context_compact to compact further if needed. Keep subsequent tool outputs concise and avoid re-fetching large data.',
            }),
          });
          contextCompactionReminded = true;
          this.logger.info(
            `Context threshold reached (${contextStatus.estimatedChars}/${contextStatus.charBudget} chars); injected compaction reminder.`
          );
        }
      } else if (contextCompactionReminded) {
        contextCompactionReminded = false;
      }

      if (streamingActive) {
        await this.#showThinkingStatus();
      }

      let turn: {
        content: string;
        toolCalls: IToolCallRecord[];
        deliveredInline: boolean;
      };
      try {
        turn = await this.#sendTurn(wireTools, context);
      } catch (error) {
        if (this.#isTurnTimeoutError(error)) {
          this.logger.warn(
            'Agent turn timed out after retries; cancelling the request and notifying the user.'
          );
          await this.#clearTransientStatus();
          this.#services.typingService?.stopTyping?.(this.#message);
          finalText = TIMEOUT_CANCEL_REPLY;
          finalDeliveredInline = false;
          break;
        }
        // A turn failure leaves the taskFailed path only for unrecoverable
        // conditions; the LLM host errors retried by #sendTurn are surfaced
        // to the model instead of the channel (Decision 121): the failed
        // turn consumed its iteration, the loop continues within the cap.
        const detail =
          error instanceof Error && error.message.length > 0
            ? error.message
            : '[unknown turn failure]';
        this.logger.warn(`Agent turn failed: ${detail}`);
        context.push({
          role: LlmRole.User,
          content: JSON.stringify({
            type: 'turn_error',
            ok: false,
            error: detail.length > 400 ? `${detail.slice(0, 400)}…` : detail,
            note: 'Your previous turn failed before it completed. Nothing was posted to the channel. Continue: re-issue the next tool call or produce your final answer.',
          }),
        });
        continue;
      }

      if (turn.toolCalls.length === 0) {
        const undeliveredRecords = Array.from(
          this.#mediaRegistry.values()
        ).filter(
          (record) =>
            record.delivered !== true &&
            record.conversationId === this.#conversationId
        );

        if (
          !reminderFired &&
          undeliveredRecords.length > 0 &&
          iterations < maxIterations
        ) {
          context.push({
            role: LlmRole.Assistant,
            content: turn.content || '(final answer withheld)',
          });
          context.push({
            role: LlmRole.User,
            content: JSON.stringify({
              type: 'delivery_reminder',
              undelivered: undeliveredRecords.map((record) => ({
                id: record.id,
                requestedBy: record.requestedBy ?? null,
              })),
              instruction:
                'These media records are still in the channel media store but were never sent: call chat_reply with their media_ids to deliver them now (optionally with text), or reply with your final answer again to finish without sending - they remain in the media store until media_release removes them.',
            }),
          });
          reminderFired = true;
          continue;
        }

        if (
          !skillReviewReminderFired &&
          skillReviewCue &&
          !skillMutatedThisTurn &&
          iterations < maxIterations
        ) {
          context.push({
            role: LlmRole.Assistant,
            content: turn.content || '(final answer withheld)',
          });
          context.push({
            role: LlmRole.User,
            content: JSON.stringify({
              type: 'skill_review_reminder',
              userId: this.#message.author.id,
              instruction: SKILL_REVIEW_REMINDER_INSTRUCTION,
            }),
          });
          skillReviewReminderFired = true;
          continue;
        }

        finalText = turn.content;
        finalDeliveredInline = turn.deliveredInline;
        break;
      }

      // While streaming the tool-call turn's text is already visible through
      // the pipeline; show which tools are running while they execute. The
      // next turn's answer will rewrite the live tail in place.
      if (turn.deliveredInline) {
        await this.#showToolStatus(turn.toolCalls);
      }

      // The assistant tool-call turn re-enters the context with its structured
      // tool calls, then each result follows as a tool-role message.
      context.push({
        role: LlmRole.Assistant,
        content: turn.content,
        toolCalls: toLlmToolCalls(turn.toolCalls),
      });

      if (
        turn.toolCalls.some((call) => SKILL_MUTATION_TOOL_NAMES.has(call.name))
      ) {
        skillMutatedThisTurn = true;
      }

      const entries = turn.toolCalls.map((toolCall) => ({
        toolCall,
        tool: tools.find((candidate) => candidate.name === toolCall.name),
      }));
      const batches = partitionToolBatches(
        entries,
        (entry) => entry.tool?.parallelSafe === true
      );
      for (const batch of batches) {
        const results = await Promise.all(
          batch.map((entry) =>
            this.#dispatchToolCall(
              entry.toolCall,
              entry.tool,
              tools,
              toolContext,
              templateLookup
            )
          )
        );
        for (let index = 0; index < batch.length; index++) {
          const entry = batch[index];
          const result = results[index];
          if (entry === undefined || result === undefined) {
            continue;
          }
          context.push({
            role: LlmRole.Tool,
            toolCallId: entry.toolCall.id,
            content: JSON.stringify({
              tool: entry.toolCall.name,
              ok: result.ok,
              result: result.content,
            }),
          });
          void result.media;
        }
      }
      this.logger.debug(
        `Completed iteration ${iterations} with ${turn.toolCalls.length} tool call(s) in ${batches.length} batch(es).`
      );
    }

    if (iterations >= maxIterations && finalText.length === 0) {
      finalText =
        '(Iteration cap reached before a final answer was produced — re-ask to continue.)';
    }

    // Streamed finals went out through the pipeline as they streamed
    // (append-only across iterations; a fresh reply starts past Discord's
    // message limit). Non-streamed finals — and the iteration-cap notice —
    // still post through the chat transport (issue #47).
    let finalReplyDelivered = true;
    if (finalDeliveredInline && finalText.trim().length === 0) {
      await this.#clearTransientStatus();
      finalDeliveredInline = false;
    }
    if (!finalDeliveredInline) {
      await this.#clearTransientStatus();
      finalReplyDelivered = await this.#replyFinal(finalText);
    }

    // Acknowledge only the events this turn actually consumed. If the turn
    // throws or fails to reply, the events remain in the channel inbox for the
    // next turn/retry (Decision 131).
    if (finalReplyDelivered) {
      this.#services.agentMediaStore.ackJobEvents(
        this.#conversationId,
        pendingEvents.map((event) => event.id)
      );
    } else if (pendingEvents.length > 0) {
      this.#onEventDeliveryFailed?.(pendingEvents.map((event) => event.id));
    }
  }

  async #resolveContextWindow(): Promise<IAgentContextWindow> {
    const configured = this.#services.configurationService.llmContextWindow;
    if (configured !== null && configured > 0) {
      return { tokens: configured, source: 'config' };
    }
    const llmClient = this.#services.llmClient as
      { getContextWindow?: () => Promise<number | null> } | undefined;
    if (typeof llmClient?.getContextWindow === 'function') {
      try {
        const reported = await llmClient.getContextWindow();
        if (reported !== null && reported > 0) {
          return { tokens: reported, source: 'host' };
        }
      } catch (error) {
        this.logger.warn(
          'Failed to query the LLM host for its context window:',
          error
        );
      }
    }
    return { tokens: null, source: 'unset' };
  }

  async #fetchRecentChannelMessages(): Promise<
    Array<{
      author: string;
      userId: string;
      timestamp: string | null;
      text: string;
    }>
  > {
    const count =
      this.#services.configurationService.agentRecentChannelMessages;
    if (count <= 0) {
      return [];
    }

    try {
      const channel = this.#message.channel as unknown as {
        messages?: {
          fetch(options?: {
            limit?: number;
          }): Promise<{ values(): IterableIterator<DiscordMessage> }>;
        };
      };
      if (typeof channel.messages?.fetch !== 'function') {
        return [];
      }
      const fetched = await channel.messages.fetch({ limit: count + 1 });
      const recent = Array.from(fetched.values())
        .filter((message) => message.id !== this.#message.id)
        .sort(
          (left, right) =>
            (left.createdTimestamp ?? 0) - (right.createdTimestamp ?? 0)
        )
        .slice(-count)
        .map((message) => {
          const text = this.#replyService
            .getMessageWithoutBotMentions(message)
            .replace(/\s+/g, ' ')
            .trim();
          return {
            author: message.author.username,
            userId: message.author.id,
            timestamp:
              typeof message.createdTimestamp === 'number'
                ? new Date(message.createdTimestamp).toISOString()
                : null,
            text: text.length > 500 ? `${text.slice(0, 500)}…` : text,
          };
        });
      return recent;
    } catch {
      return [];
    }
  }

  async #dispatchToolCall(
    toolCall: IToolCallRecord,
    tool: IAgentTool | undefined,
    availableTools: readonly IAgentTool[],
    toolContext: IToolContext,
    templateLookup: ReturnType<typeof createReservedLookup>
  ): Promise<IToolResult> {
    const startedAt = Date.now();
    if (tool === undefined) {
      const suggestion = suggestToolName(toolCall.name, availableTools);
      return {
        ok: false,
        content:
          suggestion === undefined
            ? `Unknown tool '${toolCall.name}'.`
            : `Unknown tool '${toolCall.name}'. Did you mean '${suggestion}'?`,
      };
    }

    if (toolCall.argumentError !== undefined) {
      const failure: IToolResult = {
        ok: false,
        content: `Invalid arguments for tool '${toolCall.name}': ${toolCall.argumentError}`,
      };
      this.logger.debug(
        `Tool '${toolCall.name}' rejected malformed arguments in ${Date.now() - startedAt}ms.`
      );
      return failure;
    }

    const permissionError = await this.#toolPermissionError(tool);
    if (permissionError !== null) {
      return { ok: false, content: permissionError };
    }

    let result: IToolResult;
    const resolvedArgs = resolveTemplateArguments(
      toolCall.arguments,
      templateLookup,
      tool.rawParameters ?? []
    );
    if ('error' in resolvedArgs) {
      result = { ok: false, content: resolvedArgs.error };
    } else {
      const referencedMediaIds =
        toolCall.arguments['parse_references'] === false
          ? []
          : collectMediaStoreReferences(toolCall.arguments);
      const callContext =
        referencedMediaIds.length > 0
          ? { ...toolContext, referencedMediaIds }
          : toolContext;
      try {
        result = await tool.execute(resolvedArgs.value, callContext);
      } catch (error) {
        result = {
          ok: false,
          content: `Tool '${toolCall.name}' threw: ${(error as Error).message}`,
        };
      }
    }

    this.logger.debug(
      `Tool '${toolCall.name}' ${result.ok ? 'succeeded' : 'failed'} in ${Date.now() - startedAt}ms.`
    );
    return result;
  }

  async #toolPermissionError(tool: IAgentTool): Promise<string | null> {
    if (tool.destructive === true) {
      const destructiveError = await this.#roleGateError(
        tool.name,
        this.#services.configurationService.agentDestructiveToolRoleIds,
        'moderator'
      );
      if (destructiveError !== null) {
        return destructiveError;
      }
    }
    if (tool.write === true) {
      return await this.#roleGateError(
        tool.name,
        this.#services.configurationService.agentWriteToolRoleIds,
        'writer'
      );
    }
    return null;
  }

  async #roleGateError(
    toolName: string,
    roleIds: readonly string[],
    roleLabel: string
  ): Promise<string | null> {
    if (roleIds.length === 0) {
      return null;
    }

    if (this.#message.guildId === null) {
      return `Tool '${toolName}' requires one of the configured ${roleLabel} roles and cannot be used outside a server.`;
    }

    try {
      const callerRoles = await this.#getCallerRoles();
      if (roleIds.some((roleId) => callerRoles.has(roleId))) {
        return null;
      }
      return `Tool '${toolName}' requires one of the configured ${roleLabel} roles.`;
    } catch {
      return `Could not verify your server roles for tool '${toolName}'.`;
    }
  }

  #getCallerRoles(): Promise<Set<string>> {
    if (this.#callerRolesPromise === null) {
      const guildId = this.#message.guildId;
      this.#callerRolesPromise = (async (): Promise<Set<string>> => {
        if (guildId === null) {
          return new Set<string>();
        }
        const guild = (await this.#services.discordClient.guilds.fetch(
          guildId
        )) as unknown as {
          members: {
            fetch(
              id: string
            ): Promise<{ roles: { cache: { keys(): Iterable<string> } } }>;
          };
        };
        const member = await guild.members.fetch(this.#message.author.id);
        return new Set(Array.from(member.roles.cache.keys()));
      })().catch((error: unknown) => {
        // Do not cache a rejected role lookup for the rest of the turn: a
        // later tool gate should be able to re-attempt the fetch.
        this.#callerRolesPromise = null;
        throw error;
      });
    }
    return this.#callerRolesPromise;
  }

  // Sends one turn through the LlmClient surface. Streaming (Decision 83,
  // bots[].llm.streamsResponse) renders the turn live through the streaming
  // pipeline — append-only across iterations; a stream request that fails
  // with nothing visible falls back to the non-streamed POST transport for
  // the rest of this task, while a failure after content became visible is
  // terminal. Both paths return the turn's assistant text and its assembled
  // tool calls; deliveredInline marks content that was already rendered to
  // Discord via the pipeline.
  async #sendTurn(
    wireTools: ReturnType<typeof buildToolWireDefinitions>,
    context: LlmMessage[]
  ): Promise<{
    content: string;
    toolCalls: IToolCallRecord[];
    deliveredInline: boolean;
  }> {
    if (
      this.#services.configurationService.llmStreamsResponse &&
      this.#streamingAvailable
    ) {
      try {
        const streamed = await this.#sendTurnStreamed(wireTools, context);
        return {
          content: streamed.content,
          toolCalls: streamed.toolCalls,
          deliveredInline: true,
        };
      } catch (error) {
        if (!(error instanceof AgentStreamSetupError)) {
          throw error;
        }

        this.logger.warn(
          'The streamed agent turn failed before it became visible; falling back to the non-streamed turn transport for this task:',
          error
        );
        await this.#clearTransientStatus();
        this.#streamingAvailable = false;
      }
    }

    const nonStreamed = await this.#sendTurnNonStreamed(wireTools, context);
    return {
      content: nonStreamed.content,
      toolCalls: nonStreamed.toolCalls,
      deliveredInline: false,
    };
  }

  // One streamed agent turn (Decision 83): transports via
  // LlmClient.streamChatTurn (tools on the body, no tool_choice) and renders
  // the turn live through the rendering loop ported from chat-mode streaming
  // (LlmMessageTask): edit pacing against DiscordConstants, whitespace/
  // asterisk batch holds, and a final flush with done. Answer content
  // appends into
  // the streaming pipeline's accumulator across the whole task — the loop
  // never resets accumulation, so earlier iterations stay on screen and the
  // split filter continues into a fresh reply at Discord's message limit.
  // Streamed tool_call fragments fold by index (Decision 83 assembler).
  //
  // Decision 82 parity: each attempt is bounded by bots[].agent.turnTimeoutSeconds
  // (AbortController across fetch + drain) and invisible failures retry on
  // the same bound/backoff as non-streamed turns; once content is visible a
  // failure is terminal — a retry would resend text already on screen. When
  // the retry budget exhausts with nothing rendered, the setup failure is
  // surfaced (AgentStreamSetupError) for the caller's non-streamed fallback.
  async #sendTurnStreamed(
    wireTools: ReturnType<typeof buildToolWireDefinitions>,
    context: LlmMessage[]
  ): Promise<{ content: string; toolCalls: IToolCallRecord[] }> {
    const timeoutSeconds =
      this.#services.configurationService.llmAgentTurnTimeoutSeconds;
    const maxRetries = this.#services.configurationService.llmAgentTurnRetries;
    const timeoutMs = timeoutSeconds > 0 ? timeoutSeconds * 1000 : 0;

    for (let attempt = 0; ; attempt++) {
      // A retried attempt re-renders from zero: fresh tool-call assembly
      // and batches — and nothing rendered yet (see visible).
      const assembler = createStreamedToolCallAssembler();
      const controller = new AbortController();
      let didTimeout = false;
      const abortTimer =
        timeoutMs > 0
          ? setTimeout(() => {
              didTimeout = true;
              controller.abort();
            }, timeoutMs)
          : null;

      let averageResponseInMs = 0;
      let endTime = performance.now();
      const minimumEditIntervalMs =
        1000 / DiscordConstants.MaxStreamingEditsPerSecond;

      let fullResponse = '';
      let responseBatch = '';
      let contentStarted = false;
      let visible = false;

      try {
        const exchange = await this.llmClient.streamChatTurn(context, {
          tools: wireTools,
          signal: controller.signal,
        });

        if (exchange === null) {
          throw new Error(
            'The LLM host returned an empty streamed agent turn.'
          );
        }

        for await (const response of exchange.exchange.response) {
          const startTime = performance.now();

          if (
            response.toolCalls !== undefined &&
            response.toolCalls.length > 0
          ) {
            assembler.accept(response.toolCalls);
          }

          if (response.content.trim().length > 0) {
            contentStarted = true;
          }

          fullResponse += response.content;
          responseBatch += response.content;

          if (!response.done) {
            // Ensure we're not sending edits faster than Discord's
            // message-edit rate limit can process them. Token chunks can
            // arrive far faster than Discord will accept edits, so edit
            // pacing must be decoupled from the token arrival rate.
            if (
              startTime - endTime < minimumEditIntervalMs ||
              startTime - endTime < averageResponseInMs
            ) {
              continue;
            }

            if (!contentStarted) {
              // Nothing renders until answer content starts (tool status
              // lines are display-only and short-lived across turns).
              continue;
            }

            // Discord automatically trims message edits that are only whitespace.
            if (isOnlyWhitespace(responseBatch)) {
              continue;
            }

            // If the message is appended with whitespace the end, Discord
            // will trim it, leading to an accumulation of formatting issues.
            if (endsWithWhitespace(responseBatch)) {
              continue;
            }

            // Messages that only contain a double asterisk are, under
            // certain conditions, converted to a newline. This attempts to
            // prevent that by delaying the batch until additional
            // characters are included.
            if (hasOnly(responseBatch, '*')) {
              continue;
            }
          }

          if (response.done && !contentStarted) {
            // The stream ended before any answer text: nothing has been
            // rendered, so there is nothing to flush here.
            continue;
          }

          await this.llmStreamingReplyService.reply(
            this.#replyTarget,
            responseBatch,
            response.done
          );
          visible = true;
          responseBatch = '';

          endTime = performance.now();
          averageResponseInMs = (averageResponseInMs + endTime - startTime) / 2;
          this.logger.debug(
            `The average streaming response time is ${averageResponseInMs}ms.`
          );
        }

        return { content: fullResponse, toolCalls: assembler.materialize() };
      } catch (error) {
        const caught: unknown = error;
        const failure: unknown = didTimeout
          ? new TurnTimeoutError(timeoutSeconds, { cause: caught })
          : caught;

        // A failure after content became visible is terminal: retrying
        // would resend text that is already on screen.
        if (visible) {
          throw failure;
        }

        // Nothing rendered yet: an invisible failure follows the same retry
        // classification as the non-streamed transport (timeout / 429 / 5xx
        // retryable; other 4xx terminal) within the turn retry budget.
        if (attempt < maxRetries && this.#isRetryableTurnError(failure)) {
          this.logger.warn(
            `Agent streamed LLM turn failed (attempt ${attempt + 1}, retrying):`,
            failure
          );
          await delay(TURN_RETRY_BASE_DELAY_MS);
          continue;
        }

        if (failure instanceof TurnTimeoutError) {
          throw failure;
        }

        throw new AgentStreamSetupError(
          'The streamed agent turn failed before anything was rendered.',
          { cause: failure }
        );
      } finally {
        if (abortTimer !== null) {
          clearTimeout(abortTimer);
        }
      }
    }
  }

  // Non-streamed turn (Decision 82 baseline): POSTs through the LlmClient
  // endpoint base and token and applies the configured per-turn timeout +
  // retry policy.
  async #sendTurnNonStreamed(
    wireTools: ReturnType<typeof buildToolWireDefinitions>,
    context: LlmMessage[]
  ): Promise<{ content: string; toolCalls: IToolCallRecord[] }> {
    const body: LlmTurnBody = {
      model: this.llmClient.model,
      messages: context,
      tools: wireTools,
    };

    const reply = await this.#postTurn(
      body as unknown as Record<string, unknown>
    );

    const message = reply.choices?.[0]?.message;
    const content = message?.content ?? '';
    const rawCalls = message?.tool_calls ?? [];

    const toolCalls = rawCalls
      .map((call, index) => {
        const parsed = parseToolArguments(call.function?.arguments);
        return {
          name: call.function?.name ?? '',
          arguments: parsed.value,
          id: call.id ?? `call_${index}`,
          ...(parsed.error !== null ? { argumentError: parsed.error } : {}),
        };
      })
      .filter((call) => call.name.length > 0);

    return { content, toolCalls };
  }

  async #postTurn(body: Record<string, unknown>): Promise<TurnResponse> {
    return (await this.#postViaClient(body)) as TurnResponse;
  }

  // Posts through the LlmClient surface: the selected host URL and its
  // configured token, sent with the shared Bearer convention (the client
  // keeps its JSON plumbing private, so the loop builds its own fetch —
  // kept in one place for the tools baseline). Each attempt is bounded by
  // bots[].agent.turnTimeoutSeconds via AbortController (Decision 82); retryable
  // failures repeat with a fixed base backoff, and other 4xx client errors
  // fail immediately.
  async #postViaClient(body: Record<string, unknown>): Promise<unknown> {
    const timeoutSeconds =
      this.#services.configurationService.llmAgentTurnTimeoutSeconds;
    const maxRetries = this.#services.configurationService.llmAgentTurnRetries;
    const timeoutMs = timeoutSeconds > 0 ? timeoutSeconds * 1000 : 0;

    for (let attempt = 0; ; attempt++) {
      try {
        return await this.#postOnce(body, timeoutMs, timeoutSeconds);
      } catch (error) {
        const retryable = this.#isRetryableTurnError(error);

        if (!retryable || attempt >= maxRetries) {
          throw error;
        }

        this.logger.warn(
          `Agent LLM turn failed (attempt ${attempt + 1}, retrying):`,
          error
        );

        await delay(TURN_RETRY_BASE_DELAY_MS);
      }
    }
  }

  async #postOnce(
    body: Record<string, unknown>,
    timeoutMs: number,
    timeoutSeconds: number
  ): Promise<unknown> {
    const host = this.llmClient.host;
    const base = host.href.endsWith('/') ? host.href.slice(0, -1) : host.href;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    const token = this.llmClient.hostToken;
    if (token !== null) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    // Bounded per attempt: the controller times the whole POST out so a
    // cold model window (llama.cpp --sleep-idle-seconds, Ollama keep_alive)
    // cannot hang a queued task indefinitely.
    const controller = new AbortController();
    let didTimeout = false;
    const abortTimer =
      timeoutMs > 0
        ? setTimeout(() => {
            didTimeout = true;
            controller.abort();
          }, timeoutMs)
        : null;

    try {
      const response = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!response.ok) {
        const text = await response.text().catch(() => '<unreadable>');
        throw new TurnHttpError(
          response.status,
          `LLM host returned ${response.status}: ${text.slice(0, 300)}`
        );
      }

      return await response.json();
    } catch (error) {
      if (didTimeout) {
        throw new TurnTimeoutError(timeoutSeconds, { cause: error });
      }
      throw error;
    } finally {
      if (abortTimer !== null) {
        clearTimeout(abortTimer);
      }
    }
  }

  #isTurnTimeoutError(error: unknown): boolean {
    let current: unknown = error;
    for (
      let depth = 0;
      depth < 4 && current !== null && typeof current === 'object';
      depth++
    ) {
      if (current instanceof TurnTimeoutError) {
        return true;
      }
      const candidate = current as {
        name?: unknown;
        code?: unknown;
        cause?: unknown;
      };
      if (
        candidate.name === 'AbortError' ||
        candidate.name === 'TimeoutError' ||
        candidate.code === 'ABORT_ERR' ||
        candidate.code === 'ERR_ABORTED'
      ) {
        return true;
      }
      current = candidate.cause;
    }
    return false;
  }

  #isRetryableTurnError(error: unknown): boolean {
    if (error instanceof TurnTimeoutError) {
      return true;
    }
    if (error instanceof TurnHttpError || error instanceof LlmHttpError) {
      return (
        error.status >= RETRYABLE_STATUS_MIN ||
        error.status === RATE_LIMIT_STATUS
      );
    }

    // fetch abort errors can be DOMException instances rather than Error
    // subclasses depending on the runtime, so inspect the shape.
    if (typeof error === 'object' && error !== null) {
      const candidate = error as { name?: unknown; code?: unknown };
      return candidate.name === 'AbortError' || candidate.code === 'ABORT_ERR';
    }
    return false;
  }

  // Display-only LLM status shown in the same tail slot as tool status while
  // a streamed turn is waiting for the first answer content or tool calls.
  async #showThinkingStatus(): Promise<void> {
    await this.llmStreamingReplyService.showStatus(
      this.#replyTarget,
      THINKING_STATUS_VIEW
    );
  }

  // Remove a transient Thinking/Running status if the task will not render
  // streamed content into that tail slot (fallback, timeout, iteration cap).
  // If earlier answer content is present it is restored into the tail.
  async #clearTransientStatus(): Promise<void> {
    const streamingService = this.llmStreamingReplyService as {
      clearStatus?: (target: unknown) => Promise<void>;
    } | null;
    if (typeof streamingService?.clearStatus === 'function') {
      await streamingService.clearStatus(this.#replyTarget);
    }
  }

  // Display-only tool status (Decision 83): while tool calls execute, the
  // live tail line shows which tools are running. Names are deduplicated —
  // chained calls render one line. The next turn's streamed rendering
  // rewrites the tail in place.
  async #showToolStatus(toolCalls: IToolCallRecord[]): Promise<void> {
    const names = [...new Set(toolCalls.map((call) => call.name))];

    await this.llmStreamingReplyService.showStatus(
      this.#replyTarget,
      `🛠️ *Running ${names.join(', ')}…*`
    );
  }

  // The final answer goes out through the same chat-mode transport chat
  // replies use (issue #47): the model may propose turn boundaries with the
  // break markers; AgentReplyFormatting keeps transport authority — honors
  // proposals as chunking suggestions and enforces the fence-aware
  // hard-limit split at Discord's content limit as a fallback. Media held
  // in the registry rides along via chat_reply (already sent) — this route
  // is the fallback text surface, so it does not carry the registry media.
  // A streamed final answer bypasses this route entirely (it rendered
  // through the streaming pipeline).
  async #replyFinal(text: string): Promise<boolean> {
    if (text.trim().length === 0) {
      return true;
    }

    // Final text goes out through Discord as a normal chat exchange; media
    // attachments are the model's explicit chat_reply responsibility.
    try {
      const replies = await breakIntoFinalReplies(text);

      for (const reply of replies) {
        if (this.#threadChannel !== null) {
          await this.#threadChannel.send({ content: reply });
        } else {
          await this.#replyService.reply(
            this.#message,
            { content: reply },
            false
          );
        }
      }
      return true;
    } catch (error) {
      this.logger.error('Failed to deliver the agent final reply:', error);
      return false;
    }
  }
}

// Streamed turn setup failure (Decision 83): the stream request itself
// failed (non-2xx, dead connection, empty body) after the retry budget with
// nothing rendered to Discord, so the caller may fall back to the
// non-streamed transport. Mid-stream failures are not this — they rethrow
// the original error (content may already be on screen).
class AgentStreamSetupError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'AgentStreamSetupError';
  }
}

// Per-attempt timeout: distinct from generic network aborts so the loop can
// cancel the turn and notify the user instead of retrying within the loop.
class TurnTimeoutError extends Error {
  constructor(timeoutSeconds: number, options?: { cause?: unknown }) {
    super(
      `The LLM request timed out after ${timeoutSeconds} seconds.`,
      options
    );
    this.name = 'TurnTimeoutError';
  }
}

// A non-2xx host response: carries the status so the retry policy can
// classify it without re-parsing the message text.
class TurnHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'TurnHttpError';
    this.status = status;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Picks the closest registered tool name for an unknown call so the model can
// recover from a typo without spending another full turn discovering the name.
function suggestToolName(
  requested: string,
  tools: readonly IAgentTool[]
): string | undefined {
  const normalized = requested.trim().toLowerCase();
  let best: { name: string; distance: number } | undefined;
  for (const tool of tools) {
    const distance = levenshteinDistance(normalized, tool.name.toLowerCase());
    if (best === undefined || distance < best.distance) {
      best = { name: tool.name, distance };
    }
  }
  if (best === undefined) {
    return undefined;
  }
  const threshold = Math.max(
    2,
    Math.floor(Math.max(requested.length, best.name.length) / 3)
  );
  return best.distance <= threshold ? best.name : undefined;
}

function levenshteinDistance(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  if (left.length === 0) {
    return right.length;
  }
  if (right.length === 0) {
    return left.length;
  }
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let leftIndex = 1; leftIndex <= left.length; leftIndex++) {
    const current = [leftIndex];
    for (let rightIndex = 1; rightIndex <= right.length; rightIndex++) {
      const substitutionCost =
        left[leftIndex - 1] === right[rightIndex - 1] ? 0 : 1;
      current[rightIndex] = Math.min(
        (current[rightIndex - 1] ?? 0) + 1,
        (previous[rightIndex] ?? 0) + 1,
        (previous[rightIndex - 1] ?? 0) + substitutionCost
      );
    }
    previous = current;
  }
  return previous[right.length] ?? 0;
}

// TaskStatus re-export guard: the loop marks itself Failed via the base
// contract; keep the import referenced.
void TaskStatus;
