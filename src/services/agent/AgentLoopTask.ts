// The agent conversation loop (Decisions 10, 21, 22, 54, 61, 80, 81, 82, 83): a
// task-backed LLM turn with tool dispatch, per-turn timeout + retry, an
// iteration cap (bots[].llm.agentMaxIterations, default 8), chained fast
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
// bots[].llm.agentTurnTimeoutSeconds (AbortController) and failed turns retry
// on timeout / 5xx / 429 with a small backoff (bots[].llm.agentTurnRetries,
// default 2); other 4xx client errors are terminal — retrying cannot fix them.
//
// Streaming (Decision 83): with bots[].llm.streamsResponse, turns transport
// through LlmClient.streamChatTurn and render live through the same
// streaming pipeline chat mode uses — the answer appends across iterations
// into one self-editing reply (a fresh reply message starts once Discord's
// message limit is exceeded), reasoning views and tool status lines are
// display-only, and a final answer already streamed is not re-posted. A
// stream request that fails before anything rendered falls back to the
// non-streamed transport for the rest of the task; failures after content
// became visible are terminal.

import {
  Attachment,
  Message as DiscordMessage,
  MessageReaction
} from 'discord.js';

import { endsWithWhitespace, hasOnly, isOnlyWhitespace } from '../../utilities/string-utilities.js';
import { DiscordConstants } from '../clients/chat/discord/enums/DiscordConstants.js';
import { renderReasoningView } from '../clients/chat/discord/llm/ReasoningView.js';
import { DiscordAttachmentService } from '../clients/chat/discord/services/DiscordAttachmentService.js';
import { IReplyService } from '../clients/chat/IReplyService.js';
import { LlmRole } from '../clients/llm/enums/LlmRole.js';
import { LlmHttpError } from '../clients/llm/models/LlmHttpError.js';
import { LlmMessage } from '../clients/llm/models/LlmMessage.js';
import { LlmBaseTask } from '../clients/llm/tasks/LlmBaseTask.js';
import { IBotServiceContainer } from '../IBotServiceContainer.js';
import { TaskStatus } from '../tasks/enums/TaskStatus.js';
import { breakIntoFinalReplies } from './AgentReplyFormatting.js';
import { AgentSystemPromptBuilder } from './AgentSystemPromptBuilder.js';
import { AgentToolRegistry } from './AgentToolRegistry.js';
import { IAgentTool, IMediaRecord, IToolContext, IToolResult } from './tools/IAgentTool.js';
import { buildToolReplayMessages, buildToolWireDefinitions, createStreamedToolCallAssembler, IToolCallRecord, safeParseArguments } from './wire/ToolWireAdapter.js';

// Turn-POST retry classification: timeouts, host saturation (429), and host
// faults (5xx) are retryable; any other 4xx is a client error the same body
// will reproduce, so it fails the turn immediately.
const RETRYABLE_STATUS_MIN = 500;
const RATE_LIMIT_STATUS = 429;
const TURN_RETRY_BASE_DELAY_MS = 3000;

interface LlmTurnBody {
  model: string;
  messages: LlmMessage[];
  tools: ReturnType<typeof buildToolWireDefinitions>;
}

interface TurnResponseMessage {
  content?: string;
  tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
}

interface TurnResponse {
  choices?: Array<{ message?: TurnResponseMessage }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

export class AgentLoopTask extends LlmBaseTask<void> {
  readonly #services: IBotServiceContainer;
  readonly #message: DiscordMessage;
  readonly #replyService: IReplyService<DiscordMessage, MessageReaction, Attachment, DiscordMessage>;
  readonly #attachmentService: DiscordAttachmentService;
  readonly #mediaRegistry: Map<string, IMediaRecord> = new Map();

  // Streaming availability for this task session (Decision 83): a stream
  // request that fails before anything rendered flips this off, and the
  // task keeps using the non-streamed turn transport afterward.
  #streamingAvailable = true;

  constructor(services: IBotServiceContainer, message: DiscordMessage) {
    super(services);
    this.logger = services.getLogger('AgentLoopTask');
    this.#services = services;
    this.#message = message;
    this.#replyService = services.getReplyService();
    this.#attachmentService = new DiscordAttachmentService();
  }

  override async process(): Promise<void> {
    await super.process();

    const registry = new AgentToolRegistry(this.#services);
    const tools = registry.buildTools();

    const toolContext: IToolContext = {
      services: this.#services,
      channelId: this.#message.channelId,
      guildId: this.#message.guildId,
      userId: this.#message.author.id,
      username: this.#message.author.username,
      originMessageId: this.#message.id,
      mediaRegistry: this.#mediaRegistry
    };

    const systemPrompt = AgentSystemPromptBuilder.build(this.#services, tools);
    const userText = this.#replyService.getMessageWithoutBotMentions(this.#message);
    const userMessageText = JSON.stringify({
      type: 'user_message',
      from: this.#message.author.username,
      userId: this.#message.author.id,
      text: userText
    });

    const context: LlmMessage[] = [
      { role: LlmRole.System, content: systemPrompt },
      { role: LlmRole.User, content: userMessageText }
    ];

    // Tool loop (Decision 10): chained calls within one conversational turn
    // are the loop's core; the iteration cap bounds each turn (builder call).
    const maxIterations = this.#services.configurationService.llmAgentMaxIterations;

    let iterations = 0;
    let finalText = '';
    // A streamed final turn was already rendered through the streaming
    // pipeline while it streamed; it must not be re-posted (Decision 83).
    let finalDeliveredInline = false;

    while (iterations < maxIterations) {
      iterations++;

      const turn = await this.#sendTurn(tools, context);

      if (turn.toolCalls.length === 0) {
        finalText = turn.content;
        finalDeliveredInline = turn.deliveredInline;
        break;
      }

      // While streaming the tool-call turn's text is already visible through
      // the pipeline; show which tools are running while they execute. The
      // next turn's reasonings/answer will rewrite the live tail in place.
      if (turn.deliveredInline) {
        await this.#showToolStatus(turn.toolCalls);
      }

      // The assistant tool-call turn re-enters the context, then each tool
      // result follows as structured user-role content (in-band replay).
      context.push({ role: LlmRole.Assistant, content: turn.content || `(tool calls: ${turn.toolCalls.map(call => call.name).join(', ')})` });
      context.push(...buildToolReplayMessages(turn.toolCalls));

      for (const toolCall of turn.toolCalls) {
        const tool = tools.find(candidate => candidate.name === toolCall.name);

        let result: IToolResult;
        if (tool === undefined) {
          result = { ok: false, content: `Unknown tool '${toolCall.name}'.` };
        } else {
          try {
            result = await tool.execute(toolCall.arguments, toolContext);
          } catch (error) {
            result = { ok: false, content: `Tool '${toolCall.name}' threw: ${(error as Error).message}` };
          }
        }

        context.push({
          role: LlmRole.User,
          content: JSON.stringify({
            type: 'tool_result',
            tool: toolCall.name,
            ok: result.ok,
            result: result.content
          })
        });

        void result.media;
      }
    }

    if (iterations >= maxIterations && finalText.length === 0) {
      finalText = '(Iteration cap reached before a final answer was produced — re-ask to continue.)';
    }

    // Streamed finals went out through the pipeline as they streamed
    // (append-only across iterations; a fresh reply starts past Discord's
    // message limit). Non-streamed finals — and the iteration-cap notice —
    // still post through the chat transport (issue #47).
    if (!finalDeliveredInline) {
      await this.#replyFinal(finalText);
    }
  }

  // Sends one turn through the LlmClient surface. Streaming (Decision 83,
  // bots[].llm.streamsResponse) renders the turn live through the streaming
  // pipeline — append-only across iterations; a stream request that fails
  // with nothing visible falls back to the non-streamed POST transport for
  // the rest of this task, while a failure after content became visible is
  // terminal. Both paths return the turn's assistant text and its assembled
  // tool calls; deliveredInline marks content that was already rendered to
  // Discord via the pipeline.
  async #sendTurn(tools: IAgentTool[], context: LlmMessage[]):
    Promise<{ content: string; toolCalls: IToolCallRecord[]; deliveredInline: boolean }> {

    if (this.#services.configurationService.llmStreamsResponse && this.#streamingAvailable) {
      try {
        const streamed = await this.#sendTurnStreamed(tools, context);
        return { content: streamed.content, toolCalls: streamed.toolCalls, deliveredInline: true };
      } catch (error) {
        if (!(error instanceof AgentStreamSetupError)) {
          throw error;
        }

        this.logger.warn('The streamed agent turn failed before it became visible; falling back to the non-streamed turn transport for this task:', error);
        this.#streamingAvailable = false;
      }
    }

    const nonStreamed = await this.#sendTurnNonStreamed(tools, context);
    return { content: nonStreamed.content, toolCalls: nonStreamed.toolCalls, deliveredInline: false };
  }

  // One streamed agent turn (Decision 83): transports via
  // LlmClient.streamChatTurn (tools on the body, no tool_choice) and renders
  // the turn live through the rendering loop ported from chat-mode streaming
  // (LlmMessageTask): edit pacing against DiscordConstants, a sliding
  // reasoning view while nothing else has rendered, whitespace/asterisk
  // batch holds, and a final flush with done. Answer content appends into
  // the streaming pipeline's accumulator across the whole task — the loop
  // never resets accumulation, so earlier iterations stay on screen and the
  // split filter continues into a fresh reply at Discord's message limit.
  // Streamed tool_call fragments fold by index (Decision 83 assembler).
  //
  // Decision 82 parity: each attempt is bounded by agentTurnTimeoutSeconds
  // (AbortController across fetch + drain) and invisible failures retry on
  // the same bound/backoff as non-streamed turns; once content is visible a
  // failure is terminal — a retry would resend text already on screen. When
  // the retry budget exhausts with nothing rendered, the setup failure is
  // surfaced (AgentStreamSetupError) for the caller's non-streamed fallback.
  async #sendTurnStreamed(tools: IAgentTool[], context: LlmMessage[]):
    Promise<{ content: string; toolCalls: IToolCallRecord[] }> {

    const timeoutSeconds = this.#services.configurationService.llmAgentTurnTimeoutSeconds;
    const maxRetries = this.#services.configurationService.llmAgentTurnRetries;
    const timeoutMs = timeoutSeconds > 0 ? timeoutSeconds * 1000 : 0;
    const wireTools = buildToolWireDefinitions(tools);

    for (let attempt = 0; ; attempt++) {
      // A retried attempt re-renders from zero: fresh tool-call assembly,
      // reasoning, and batches — and nothing rendered yet (see visible).
      const assembler = createStreamedToolCallAssembler();
      const controller = new AbortController();
      const abortTimer = timeoutMs > 0
        ? setTimeout(() => controller.abort(), timeoutMs)
        : null;

      let averageResponseInMs = 0;
      let endTime = performance.now();
      const minimumEditIntervalMs = 1000 / DiscordConstants.MaxStreamingEditsPerSecond;

      let fullResponse = '';
      let responseBatch = '';
      let reasoning = '';
      let lastReasoningView: string | null = null;
      let contentStarted = false;
      let visible = false;

      try {
        const exchange = await this.llmClient.streamChatTurn(context, {
          tools: wireTools,
          signal: controller.signal
        });

        if (exchange === null) {
          throw new Error('The LLM host returned an empty streamed agent turn.');
        }

        for await (const response of exchange.exchange.response) {
          const startTime = performance.now();

          if (response.toolCalls !== undefined && response.toolCalls.length > 0) {
            assembler.accept(response.toolCalls);
          }

          // Reasoning deltas stop contributing to the view once the answer
          // has started; an earlier iteration's answer is already streaming.
          if (response.reasoning !== undefined && response.reasoning.length > 0 && !contentStarted) {
            reasoning += response.reasoning;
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
            if (startTime - endTime < minimumEditIntervalMs
              || startTime - endTime < averageResponseInMs
            ) {
              continue;
            }

            if (!contentStarted) {
              // Reasoning phase: no answer text yet, so the live tail shows
              // the recent reasoning as a sliding view (display-only; the
              // answer rewrites it in place once content starts). A
              // non-positive line cap disables the reasoning view outright.
              if (reasoning.length === 0
                || this.configurationService.llmReasoningViewLines <= 0
              ) {
                continue;
              }

              const view = renderReasoningView(reasoning, this.configurationService.llmReasoningViewLines);

              if (view === lastReasoningView) {
                continue;
              }

              lastReasoningView = view;
              await this.llmStreamingReplyService.showStatus(this.#message, view);
              visible = true;

              endTime = performance.now();
              averageResponseInMs = (averageResponseInMs + endTime - startTime) / 2;
              this.logger.debug(`The average streaming response time is ${averageResponseInMs}ms.`);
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
            // The stream ended during the reasoning phase: finalize the
            // reasoning view — there is no answer text to send.
            if (reasoning.length > 0 && this.configurationService.llmReasoningViewLines > 0) {
              const finalView = renderReasoningView(reasoning, this.configurationService.llmReasoningViewLines);

              if (finalView !== lastReasoningView) {
                lastReasoningView = finalView;
                await this.llmStreamingReplyService.showStatus(this.#message, finalView);
                visible = true;
              }
            }
          } else {
            // A delta that carried reasoning alongside the first answer
            // content may hold reasoning the view never showed; surface it
            // right before the answer edit lands and replaces it.
            if (response.done && contentStarted && reasoning.length > 0
              && this.configurationService.llmReasoningViewLines > 0
              && lastReasoningView === null
            ) {
              const finalView = renderReasoningView(reasoning, this.configurationService.llmReasoningViewLines);
              lastReasoningView = finalView;
              await this.llmStreamingReplyService.showStatus(this.#message, finalView);
              visible = true;
            }

            await this.llmStreamingReplyService.reply(this.#message, responseBatch, response.done);
            visible = true;
            responseBatch = '';
          }

          endTime = performance.now();
          averageResponseInMs = (averageResponseInMs + endTime - startTime) / 2;
          this.logger.debug(`The average streaming response time is ${averageResponseInMs}ms.`);
        }

        return { content: fullResponse, toolCalls: assembler.materialize() };
      } catch (error) {
        // A failure after content became visible is terminal: retrying
        // would resend text that is already on screen.
        if (visible) {
          throw error;
        }

        // Nothing rendered yet: an invisible failure is cheap to retry,
        // whatever threw, within the turn retry budget (Decision 82).
        if (attempt < maxRetries) {
          this.logger.warn(`Agent streamed LLM turn failed (attempt ${attempt + 1}, retrying):`, error);
          await delay(TURN_RETRY_BASE_DELAY_MS);
          continue;
        }

        throw new AgentStreamSetupError('The streamed agent turn failed before anything was rendered.', { cause: error });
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
  async #sendTurnNonStreamed(tools: IAgentTool[], context: LlmMessage[]):
    Promise<{ content: string; toolCalls: IToolCallRecord[] }> {

    const body: LlmTurnBody = {
      model: this.llmClient.model,
      messages: context,
      tools: buildToolWireDefinitions(tools)
    };

    const reply = await this.#postTurn(body as unknown as Record<string, unknown>);

    const message = reply.choices?.[0]?.message;
    const content = message?.content ?? '';
    const rawCalls = message?.tool_calls ?? [];

    const toolCalls = rawCalls
      .map((call, index) => ({
        name: call.function?.name ?? '',
        arguments: safeParseArguments(call.function?.arguments),
        id: call.id ?? `call_${index}`
      }))
      .filter(call => call.name.length > 0);

    return { content, toolCalls };
  }

  async #postTurn(body: Record<string, unknown>): Promise<TurnResponse> {
    return await this.#postViaClient(body) as TurnResponse;
  }

  // Posts through the LlmClient surface: the selected host URL and its
  // configured token, sent with the shared Bearer convention (the client
  // keeps its JSON plumbing private, so the loop builds its own fetch —
  // kept in one place for the tools baseline). Each attempt is bounded by
  // agentTurnTimeoutSeconds via AbortController (Decision 82); retryable
  // failures repeat with a fixed base backoff, and other 4xx client errors
  // fail immediately.
  async #postViaClient(body: Record<string, unknown>): Promise<unknown> {
    const timeoutSeconds = this.#services.configurationService.llmAgentTurnTimeoutSeconds;
    const maxRetries = this.#services.configurationService.llmAgentTurnRetries;
    const timeoutMs = timeoutSeconds > 0 ? timeoutSeconds * 1000 : 0;

    for (let attempt = 0; ; attempt++) {
      try {
        return await this.#postOnce(body, timeoutMs);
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

  async #postOnce(body: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    const host = this.llmClient.host;
    const base = host.href.endsWith('/') ? host.href.slice(0, -1) : host.href;

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = this.llmClient.hostToken;
    if (token !== null) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    // Bounded per attempt: the controller times the whole POST out so a
    // cold model window (llama.cpp --sleep-idle-seconds, Ollama keep_alive)
    // cannot hang a queued task indefinitely.
    const controller = new AbortController();
    const abortTimer = timeoutMs > 0
      ? setTimeout(() => controller.abort(), timeoutMs)
      : null;

    try {
      const response = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal
      });

      if (!response.ok) {
        const text = await response.text().catch(() => '<unreadable>');
        throw new TurnHttpError(response.status, `LLM host returned ${response.status}: ${text.slice(0, 300)}`);
      }

      return await response.json();
    } finally {
      if (abortTimer !== null) {
        clearTimeout(abortTimer);
      }
    }
  }

  #isRetryableTurnError(error: unknown): boolean {
    if (error instanceof TurnHttpError || error instanceof LlmHttpError) {
      return error.status >= RETRYABLE_STATUS_MIN || error.status === RATE_LIMIT_STATUS;
    }

    return error instanceof Error && error.name === 'AbortError';
  }

  // Display-only tool status (Decision 83): while tool calls execute, the
  // live tail line shows which tools are running. Names are deduplicated —
  // chained calls render one line. The next turn's streamed rendering
  // rewrites the tail in place.
  async #showToolStatus(toolCalls: IToolCallRecord[]): Promise<void> {
    const names = [...new Set(toolCalls.map(call => call.name))];

    await this.llmStreamingReplyService.showStatus(this.#message,
      `🛠️ *Running ${names.join(', ')}…*`);
  }

  // The final answer goes out through the same chat-mode transport chat
  // replies use (issue #47): the model may propose turn boundaries with the
  // break markers; AgentReplyFormatting keeps transport authority — honors
  // proposals as chunking suggestions and enforces the fence-aware
  // hard-limit split at Discord's content limit as a fallback. Media held
  // in the registry rides along via chat_reply (already sent) — this route
  // is the fallback text surface, so it does not carry the registry media.
  // A streamed final answer bypasses this route entirely (it rendered
  // through the streaming pipeline), so break markers are only enforced on
  // the non-streamed path.
  async #replyFinal(text: string): Promise<void> {
    if (text.trim().length === 0) {
      return;
    }

    // Final text goes out through Discord as a normal chat exchange; media
    // attachments are the model's explicit chat_reply responsibility.
    try {
      const replies = await breakIntoFinalReplies(text);

      for (const reply of replies) {
        await this.#replyService.reply(this.#message, { content: reply }, false);
      }
    } catch (error) {
      this.logger.error('Failed to deliver the agent final reply:', error);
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
  return new Promise(resolve => setTimeout(resolve, ms));
}

// TaskStatus re-export guard: the loop marks itself Failed via the base
// contract; keep the import referenced.
void TaskStatus;
