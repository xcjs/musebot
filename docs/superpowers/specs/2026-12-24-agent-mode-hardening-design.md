# Agent mode reliability, safety, and efficiency hardening — design

Date: 2026-12-24
Branch: feature/agent-mode
Status: accepted for implementation

## Intent and why

Agent mode works end to end, but operational use exposed gaps in follow-up
context, safety boundaries, and loop efficiency. This design records the
brainstormed hardening list and implements the first pass in one cohesive
change.

## Goals

1. **Follow-up job turns keep their origin.** Settlement events carry the job
   label and origin message metadata; event turns include the original user
   request alongside the `job_event`.
2. **Scratchpad survives async follow-ups.** Scratchpad notes are channel-scoped
   in-memory state (like the media store), so an event turn started from a
   settled job still sees notes written by the originating turn. They remain
   process-lifetime and disappear on restart.
3. **Recent channel context.** Each normal agent turn injects a bounded
   `recent_channel` envelope containing recent messages before the current one,
   fetched from Discord when available; failures are ignored.
4. **Deterministic context compaction.** Before each LLM turn, if the serialized
   context exceeds `bots[].agent.maxContextChars`, the oldest `tool_result`
   envelopes are compacted to short summaries (preserving system and recent
   turns) until the context fits.
5. **Coalesced settlement turns.** Multiple near-simultaneous job settlements
   in one channel schedule a single event-turn `AgentLoopTask` (short debounce)
   which drains all pending events at once.
6. **SSRF guard on web fetch.** `web_fetch` applies the same private-address
   host guard as `web_crawl` to both text and binary modes.
7. **No accidental mentions.** `chat_reply` and `chat_edit_message` pass
   `allowedMentions: { parse: [] }` on every send/edit/continuation.
8. **Role-gated destructive tools.** Tools declare `destructive: true`; when
   `bots[].agent.destructiveToolRoleIds` is non-empty, the caller must hold one
   of those guild roles or the call is rejected model-facing. Empty list keeps
   current behavior (no role restriction).
9. **Workflow capability discovery.** `comfyui_list_workflows` appends each
   workflow's Handlebars placeholders and a short capability summary from
   `$musebotDefaults`/the sidecar skill to the catalog listing.
10. **Parallel-safe read batches.** Tools declare `parallelSafe: true` when they
    are side-effect-free reads; consecutive parallel-safe calls in one assistant
    turn execute concurrently via `Promise.all`, preserving result order.
11. **Schema overhead control.** Wire tool definitions are built once per task,
    and `bots[].agent.excludedTools` removes named tools from the registry.
12. **Observability and scenarios.** The loop logs debug traces for iterations,
    tool results/durations, compaction, and event turns; scenario-style tests
    cover compaction, parallel dispatch, event follow-ups, and context retention.

## Non-goals / deferred

- Per-user quotas, Discord-side approval buttons/controls, result caching by
  content hash, requester-only media visibility (conflicts with Decisions
  107/112 channel-shared media), and proactive scheduling/reminders. These are
  recorded here as future work rather than implemented now.
- Full LLM-based summarization: compaction is deterministic and lossless only
  in the sense that it preserves the latest turns; compacted tool results are
  replaced with explicit truncation markers.

## Approaches considered

- **Compaction:** LLM summarization vs deterministic prune. Chosen: deterministic
  prune of oldest tool results, bounded by a configurable char budget, because
  it is predictable, testable, and adds no extra model call.
- **Permission gating:** approval workflow vs role gate. Chosen: role gate for
  the first pass; it uses existing guild membership data and is configurable
  per bot.
- **Parallel execution:** parallelize all tool calls vs parallel-safe batches.
  Chosen: only tools explicitly marked read-only/parallel-safe are batched;
  mutating tools remain sequential at batch boundaries.
- **Schema narrowing:** per-message tool selection via an extra LLM call vs
  per-bot exclusion + per-task wire caching. Chosen: exclusion list and caching.

## Design

### Config additions (`bots[].agent.*`)

- `recentChannelMessages` (default 10): number of prior channel messages injected
  into context; 0 disables.
- `maxContextChars` (default 80000): serialized context char budget before
  deterministic compaction.
- `destructiveToolRoleIds` (default `[]`): guild role ids allowed to call
  `destructive` tools; empty means unrestricted.
- `excludedTools` (default `[]`): tool names omitted from the registry.

All integer fields validate as non-negative integers; string-array fields
validate as arrays of strings.

### Loop

`AgentLoopTask` resolves the channel scratchpad from `AgentMediaStore`, adds
recent channel messages and original-request envelopes, compacts context before
each turn, caches wire definitions, gates destructive calls, and executes
consecutive parallel-safe calls with `Promise.all`.

### Settlement

`BotServiceContainer` includes `job.label` and origin metadata in the event,
coalesces dispatches per channel with a short debounce, and `AgentMediaStore`
keeps the channel scratchpad alongside media/events.

## Files

- `src/services/environment-settings/{IBotConfig.ts,IConfigurationService.ts,ConfigurationService.ts}` + mocks/tests/config docs
- `src/services/agent/{AgentMediaStore.ts,AgentLoopTask.ts,AgentToolRegistry.ts,AgentContextCompaction.ts,AgentToolBatch.ts}`
- `src/services/agent/tools/{IAgentTool.ts,WebFetchTool.ts,ChatTools.ts,ComfyUiTools.ts,ScratchpadTools.ts,SkillTools.ts,MemoryTools.ts,MediaTools.ts,TaskQueueTools.ts}`
- `src/services/BotServiceContainer.ts`
- `docs/agent/01-agent-mode.md`, `config.example.jsonc`, `AGENTS.md`, main spec Decisions 130+.

## Testing (TDD)

- Config validation/precedence and mock updates.
- `AgentMediaStore` channel scratchpad persistence.
- Compaction unit tests (under/over budget, preserves recent/system, compaction marker).
- Parallel batch dispatch test (concurrent execution + ordered results).
- WebFetch private-host rejection (text + binary).
- ChatTools allowedMentions assertions.
- Destructive role gate test.
- Workflow capability listing test.
- Event turn original request/label + coalescing test where practical.
- Full Jest, ESLint, and TypeScript build.

## Left to the builder

Exact error wording, helper module names, and whether debounce uses a timer or
microtask may be adjusted while keeping the contracts above.
