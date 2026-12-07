// The agent conversation loop (Decisions 10, 21, 22, 54, 61, 80, 81, 82): a
// task-backed LLM turn with tool dispatch, per-turn timeout + retry, an
// iteration cap (bots[].llm.agentMaxIterations, default 8), chained fast
// tools, and a queue-native render segment.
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

import {
  Attachment,
  Message as DiscordMessage,
  MessageReaction
} from 'discord.js';

import { DiscordAttachmentService } from '../clients/chat/discord/services/DiscordAttachmentService.js';
import { IReplyService } from '../clients/chat/IReplyService.js';
import { LlmRole } from '../clients/llm/enums/LlmRole.js';
import { LlmBaseTask } from '../clients/llm/tasks/LlmBaseTask.js';
import { IBotServiceContainer } from '../IBotServiceContainer.js';
import { TaskStatus } from '../tasks/enums/TaskStatus.js';
import { breakIntoFinalReplies } from './AgentReplyFormatting.js';
import { AgentSystemPromptBuilder } from './AgentSystemPromptBuilder.js';
import { AgentToolRegistry } from './AgentToolRegistry.js';
import { IAgentTool, IMediaRecord, IToolContext, IToolResult } from './tools/IAgentTool.js';
import { buildToolReplayMessages,buildToolWireDefinitions } from './wire/ToolWireAdapter.js';

// Turn-POST retry classification: timeouts, host saturation (429), and host
// faults (5xx) are retryable; any other 4xx is a client error the same body
// will reproduce, so it fails the turn immediately.
const RETRYABLE_STATUS_MIN = 500;
const RATE_LIMIT_STATUS = 429;
const TURN_RETRY_BASE_DELAY_MS = 3000;

interface LlmTurnBody {
  model: string;
  messages: LlmMessageLike[];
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

    const context: LlmMessageLike[] = [
      { role: LlmRole.System, content: systemPrompt },
      { role: LlmRole.User, content: userMessageText }
    ];

    // Tool loop (Decision 10): chained calls within one conversational turn
    // are the loop's core; the iteration cap bounds each turn (builder call).
    const maxIterations = this.#services.configurationService.llmAgentMaxIterations;

    let iterations = 0;
    let finalText = '';

    while (iterations < maxIterations) {
      iterations++;

      const response = await this.#sendTurn(tools, context);

      if (response.toolCalls.length === 0) {
        finalText = response.content;
        break;
      }

      // The assistant tool-call turn re-enters the context, then each tool
      // result follows as structured user-role content (in-band replay).
      context.push({ role: LlmRole.Assistant, content: response.content || `(tool calls: ${response.toolCalls.map(c => c.name).join(', ')})` });
      context.push(...buildToolReplayMessages(response.toolCalls));

      for (const toolCall of response.toolCalls) {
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

    await this.#replyFinal(finalText);
  }

  // Sends one turn non-streamed (Ollama /v1 has no tool_choice; responses
  // carry native tool_calls). Routes through the LlmClient endpoint base and
  // applies the configured per-turn timeout + retry policy.
  async #sendTurn(tools: IAgentTool[], context: LlmMessageLike[]):
    Promise<{ content: string; toolCalls: Array<{ name: string; arguments: Record<string, unknown>; id: string }> }> {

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
  // agentTurnTimeoutSeconds via AbortController (Decision 82); timeout,
  // 5xx, and 429 attempts retry with a fixed base backoff, while other 4xx
  // client errors fail immediately.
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
    if (error instanceof TurnHttpError) {
      return error.status >= RETRYABLE_STATUS_MIN || error.status === RATE_LIMIT_STATUS;
    }

    return error instanceof Error && error.name === 'AbortError';
  }

  // The final answer goes out through the same chat-mode transport chat
  // replies use (issue #47): the model may propose turn boundaries with the
  // break markers; AgentReplyFormatting keeps transport authority — honors
  // proposals as chunking suggestions and enforces the fence-aware
  // hard-limit split at Discord's content limit as a fallback. Media held
  // in the registry rides along via chat_reply (already sent) — this route
  // is the fallback text surface, so it does not carry the registry media.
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

interface LlmMessageLike {
  role: string;
  content: string;
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function safeParseArguments(raw: string | undefined): Record<string, unknown> {
  if (typeof raw !== 'string' || raw.length === 0) {
    return {};
  }

  try {
    const parsed = JSON.parse(raw) as unknown;
    return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

// TaskStatus re-export guard: the loop marks itself Failed via the base
// contract; keep the import referenced.
void TaskStatus;
