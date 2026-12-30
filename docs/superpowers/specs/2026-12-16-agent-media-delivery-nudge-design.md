# Agent media delivery coaching (Reminder-based) — design

Date: 2026-12-16
Branch: feature/agent-mode
Status: approved (partner approved this design for the reminder-based
approach B with nullable delivered/requestedBy tracking; feedback round
incorporated before approval)

## Intent and why

Agents using Musebot render media through `comfyui_execute_workflow` but
frequently post their final text reply without ever calling `chat_reply`,
so the render dies in the per-turn media registry and the user never sees
it. The partner clarified the failure mode: the bot does reply - just
without the attached media. Chosen approach: coach the model (approach B)
rather than have the bot guarantee delivery. Model discretion is kept; the
honest contract is that a stubbornly forgetful model can still leave media
undelivered.

## Goals

- The model gets a clear, in-band signal that rendered media is
  undelivered, with the exact media ids, before its turn closes.
- Delivery tracking is real state, not prose: a `chat_reply` that
  successfully sent attachments marks those media records delivered.
- Provenance: each media record tracks which user requested it, so the
  reminder (and any later consumer) can name the requester instead of
  guessing from channel context.

## Non-goals / anti-goals

- NO auto-attach fallback: if the model still ends the turn without
  delivering, media is not shipped (that would be the rejected approach C).
- NO persistence changes: the registry stays per-turn, in-memory.
- NO new tools beyond none: `discard_media` is explicitly not added; the
  reminder message explicitly allows finishing without sending.

## Approaches considered

- A - bot-owned auto-delivery: attach undelivered registry media to the
  final reply deterministically. Guarantees delivery, removes model
  discretion; rejected by partner ("Let's try B first.").
- B - coach (CHOSEN): registration hint + one pre-final reminder.
- C - hybrid coach with auto-attach last resort: rejected - costs an extra
  round-trip when the model forgets and re-introduces the guarantee.

## Design

1. **Delivered tracking.** `IMediaRecord` (IAgentTool.ts) gains a nullable
   `delivered: boolean | null` - null when delivery does not apply (or has
   not been attempted); `ChatReplyTool.execute` marks every record it
   successfully attached as `delivered: true` (records in
   `context.mediaRegistry` are shared references, so the loop sees the
   mutation); a failed send leaves the record null.
   1a. **Requester provenance.** `IMediaRecord` also gains a nullable
   `requestedBy: { userId: string; username: string } | null` - null when
   no requester identity applies. Media
   registration goes through `tryRegisterMedia` (IAgentTool.ts); it
   gains the requesting user as a parameter and every registration site
   (`comfyui_execute_workflow` including per-render fan-out,
   `comfyui_fetch_results`, held `chat_read_message` attachments,
   `llm_analyze_media` outputs) passes its tool context's user through.
2. **Registration hint.** Tools that register media into the registry
   (`comfyui_execute_workflow` including per-render fan-out, and
   `comfyui_fetch_results`) append one line to their tool result: media ids
   are held in memory and are only sent to the user when a `chat_reply`
   includes them; they expire at turn end.
3. **Pre-final reminder (once).** In `AgentLoopTask.process()` at the
   final-turn detection point (`turn.toolCalls.length === 0`), if any
   registry record for this turn has `delivered !== true`, inject ONE
   structured user-role reminder (same in-band JSON envelope style as the
   user message) listing the undelivered ids with their requesting users
   and instructing: call `chat_reply` with the ids you want the user to
   receive, or reply again to finish without sending. The loop then
   continues (one extra LLM round); the reminder fires at most once per
   turn. If the next turn is again a final without delivery, the turn ends
   normally and media is dropped.
4. **System prompt sharpening.** The reply-style line in
   `AgentSystemPromptBuilder` states plainly that media only reaches the
   user through `chat_reply`, and renders expire at turn end.

Behavioral notes:

- Non-streamed turns: the model's premature final text exists only as
  assistant context; `#replyFinal` never posts it (the loop continues past
  the break).
- Streamed turns: a premature final was already rendered inline
  (append-only), so it stays visible, followed by the reminder replay and
  the model's next turn.
- Reminder turns count against `llmAgentMaxIterations` like any other
  round.

## Files

- `src/services/agent/tools/IAgentTool.ts` - `IMediaRecord.delivered` +
  `requestedBy` (both nullable); `tryRegisterMedia` gains the
  requesting-user parameter.
- `src/services/agent/tools/ChatTools.ts` - mark delivered on successful
  `chat_reply` (+ header comment for media tools unchanged); pass the
  requester when holding `chat_read_message` attachments.
- `src/services/agent/tools/ComfyUiTools.ts` - result-hint lines where
  media is registered; thread the requester through every registration
  site (`comfyui_execute_workflow` incl. per-render fan-out,
  `comfyui_fetch_results`).
- `src/services/agent/tools/LlmTools.ts` - thread the requester through
  `llm_analyze_media` output registration.
- `src/services/agent/AgentLoopTask.ts` - one-shot pre-final reminder.
- `src/services/agent/AgentSystemPromptBuilder.ts` - reply-style line.

## Testing (TDD)

- `comfyui_execute_workflow` (and fetch-results) result text carries the
  delivery-hint line when media ids are registered.
- `chat_reply` success sets `delivered` true on every attached record;
  failure leaves it null.
- Registration sites stamp `requestedBy` from the tool context user
  (execute_workflow, fetch_results, chat_read_message holds,
  llm_analyze_media); records without a requester keep it null.
- AgentLoopTask: registry media + immediate final → exactly one reminder
  replayed into context, then the turn closes; the reminder text names
  each undelivered id WITH its requester; a second
  no-delivery final gets no second reminder; all media delivered via
  `chat_reply` before final → no reminder at all.
- Full gates: `npx jest src/services/agent --silent`, `npm run build`,
  `npm run lint`.

## Left to the builder

- Exact reminder-envelope JSON keys and wording (house style: type, from,
  userId, text style envelopes are already established).
- Exact hint wording in tool results.
- Whether the reminder message is machine-parsed or prose (prose, per
  envelope precedent).
