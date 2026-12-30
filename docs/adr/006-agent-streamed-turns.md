# ADR 006: agent streamed turns

## Status

Accepted

## Decision numbering note

This ADR documents Decision 83 of the agent-mode spec
(`docs/superpowers/specs/2026-11-18-agent-mode-design.md`). Its decision
numbers follow the pattern already established there and in
`docs/adr/005-agent-web-crawl.md`: the spec lists 1-66 then 78-80, and 81-82
were used after it (81 web-crawl primitives via ADR 005, 82 per-turn timeout

- retry, issue #49). 83 is the next free number and covers streamed agent
  turns (issue #51).

## Context

Agent turns POSTed non-streamed: the loop's `#sendTurn` built its own
`/chat/completions` body and waited for the complete response, so a long tool
loop — or a single slow turn behind a cold model — showed nothing in the
channel until the final answer (issue #51). Chat mode already streams through
`LlmClient.sendMessageAndGetStream` → `LlmStreamingReplyService`, with edit
pacing and a chat-transport render pipeline, so
most of the machinery existed; what was missing was the tool surface:

- The chat stream methods do not send `tools`, and `#streamChunks` parses
  only content/reasoning/usage deltas — not `tool_calls`.
- The loop replays tool traffic as in-band user-role JSON (Decision 22); a
  streamed turn must assemble partial `delta.tool_calls` fragments into the
  same dispatchable records the non-streamed mapping produces.
- The agent loop renders across MULTIPLE LLM iterations, while chat streaming
  renders one generation. Prior agent answer content must stay on
  screen (append-only) rather than being rewritten per iteration.
- Decision 82's per-turn timeout/retry hardening applies to streamed turns
  too — an attempt covers fetch + drain, and a retry that resends content the
  user already saw would be a visible regression (chat mode's per-generation
  `resetAccumulation` posture does not carry over blindly).

Constraints carried from the chat stream design stand: Discord edit pacing
(`DiscordConstants.MaxStreamingEditsPerSecond`) and `ContentMaxLength` message
splitting. The reasoning view stays chat-mode-only — agent turns render
display-only 🛠️ tool status lines instead (post-implementation review with the
partner: reasoning traces are not useful during tool calls).

## Decision

1. **Stream chunk model gains tool fragments** — `LlmStreamDelta` carries the
   OpenAI `tool_calls` delta array (`index`/`id`/`function.name`/
   `function.arguments`), and `src/services/clients/llm/models/LlmStreamToolCall.ts`
   defines the normalized fragment (`index`, optional `id`/`name`/
   `argumentsDelta`) yielded on `LlmStreamChunk.toolCalls`
   (`LlmClient.#streamChunks`; a tool-call-only delta yields instead of being
   skipped). `LlmHttpError` (`status`) standardizes non-2xx reporting in
   `#postJson`, `show`, `sendMessageAndGetStream`, and the new method.
2. **`LlmClient.streamChatTurn(messages, { tools, signal })`** — one streamed
   agent turn: the message list is complete (the loop shapes every entry,
   including tool replay), `tools` ride on the wire body with no native
   `tool_choice`, the signal bounds the attempt (Decision 82), and transport
   errors rethrow UNWRAPPED so the caller can classify them
   (`LlmHttpError.status`, `AbortError`) for its retry policy.
3. **Assembly moves behind the wire adapter** —
   `src/services/agent/wire/ToolWireAdapter.ts` exports
   `createStreamedToolCallAssembler()`: fragments fold by `index` across
   chunks (first-fragment-wins id/name — the OpenAI convention), arguments
   accrete across deltas, and `materialize()` returns `IToolCallRecord[]` in
   index order with the same `call_<i>` id fallback and malformed-argument
   collapse (`safeParseArguments`, now exported) the non-streamed mapping
   uses. `buildToolWireDefinitions` types as `ILlmToolDefinition[]` and
   `buildToolReplayMessages` as `LlmMessage[]`.
4. **The reasoning renderer is shared in chat mode** — the chat drain's private
   `#renderReasoningView` extracts to
   `src/services/clients/chat/discord/llm/ReasoningView.ts`
   (`renderReasoningView(reasoning, maxReasoningViewLines)`), still used by
   `LlmMessageTask`; the agent drain does not render reasoning (post-
   implementation review, see Context).
5. **`LlmStreamingReplyService.showStatus(message, view)`** — a display-only
   view substituted in place of the live tail message (last reply target);
   with no replies yet it replies with the view. Nothing accumulates and no
   output filters run — the next content flush rewrites the tail from the
   accumulated answer, so status lines self-heal.
6. **`AgentLoopTask` streams its turns** — with
   `configurationService.llmStreamsResponse` (and a per-task
   `#streamingAvailable` flag), `#sendTurn` routes to
   `#sendTurnStreamed`, which transports via `streamChatTurn` and drains with
   the chat loop's pacing/holds ported (nothing renders until content starts,
   `isOnlyWhitespace`/`endsWithWhitespace`/`hasOnly('*')` batch
   holds, done always flushes through `reply(batch, true)`). The
   accumulator is NEVER reset between iterations: the answer appends across
   the whole task, and the split filter continues into a fresh reply past
   Discord's message limit — chat-mode append behavior, exactly as the user
   requested ("one self-editing reply... create a new message once the
   maximum message length is exceeded").
7. **Tool status line (user choice)** — after a streamed tool-call turn, the
   loop shows `🛠️ *Running <tools>…*` (names deduplicated) via `showStatus`
   while the tools execute; the next iteration's stream rewrites the tail.
8. **Inline finals, transport-parity fallbacks** — a streamed final turn is
   delivered through the pipeline as it streamed and skips `#replyFinal`
   (`finalDeliveredInline`); non-streamed finals and the iteration-cap
   notice keep the Decision 67 chat transport. A stream failure with nothing
   rendered retries on the Decision 82 budget and then surfaces
   `AgentStreamSetupError`, which `#sendTurn` converts into a permanent
   fallback to the non-streamed POST path for the rest of the task (logged);
   a mid-stream failure after visible content is terminal.

## Consequences

- Agent channels show progress during long turns: tool status appears while
  renders run, and answers stream; multi-message
  append at the 2000-char limit is inherited from the split filter rather
  than newly implemented.
- `streamChatTurn` becomes the agent-loop's only `LlmClient` dependence for
  streamed turns; the non-streamed POST path (Decision 82) remains the
  fallback and stays byte-compatible with scripted host behavior.
- The chat and agent streaming paths share one display-only status sink
  (`showStatus`); reasoning views stay chat-mode-only.
- Tests cover fragment folding (index order, first-fragment-wins ids,
  malformed arguments), body shaping (tools present, `tool_choice` absent,
  stream options, signal pass-through), and the agent loop: append-only
  batches, tool-status views, mid-stream terminal failures, invisible
  retries, and the fallback.

## Caveats

- Erratum (2026-12-16): Decision 67's break markers (`<!-- musebot:turn-break -->`)
  were removed entirely. They were never enforceable on streamed finals (this
  caveat), leaked verbatim into streamed replies when the model proposed a
  break, and the `---` alternate stripped legitimate horizontal rules. The
  system prompt no longer invites break proposals and AgentReplyFormatting
  applies only its fence-aware hard-limit split.
- Invisible streamed failures retry regardless of error class (only the
  visibility matters); the non-streamed path keeps its explicit
  TurnHttpError/AbortError/LlmHttpError classification.
- Pacing still keys off `DiscordConstants.MaxStreamingEditsPerSecond` (=1);
  unpaced bursts flush together on the final done batch.

## References

- `docs/superpowers/specs/2026-11-18-agent-mode-design.md` — Decisions 22, 67,
  80, 82, 83.
- `docs/agent/01-agent-mode.md` — streaming behavior note.
- Client layer commit `fcdbb447` (models, `LlmClient.streamChatTurn`, typed
  errors, tests) and agent layer commit `da2c6db4` (assembler, renderer
  extraction, `showStatus`, `AgentLoopTask`, tests).
- Issue #51 (streaming parity), issue #48 (live re-test).
