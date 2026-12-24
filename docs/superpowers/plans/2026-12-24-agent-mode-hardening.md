# Agent mode hardening implementation plan

> Implementation plan for `docs/superpowers/specs/2026-12-24-agent-mode-hardening-design.md`.

**Goal:** Implement the 12-item reliability, safety, and efficiency hardening list for agent mode.

**Architecture:** Extend per-bot `bots[].agent.*` config, `AgentMediaStore` channel state, `AgentLoopTask` context/dispatch, `BotServiceContainer` settlement dispatch, and tool metadata.

**Tech Stack:** TypeScript, Jest, discord.js.

**Spec:** `docs/superpowers/specs/2026-12-24-agent-mode-hardening-design.md`

## Global Constraints

- Preserve existing uncommitted Decisions 128/129 work.
- No new external dependencies.
- Keep tests co-located; run targeted Jest, ESLint, and `npm run build`.
- Do not commit unless asked.

## Review Focus

- Permission gate cannot be bypassed by event turns or parallel calls.
- Compaction preserves system and latest turn context.
- Parallel batching only includes explicitly safe tools and preserves call order.
- Settlement coalescing does not drop events if dispatch fails.

## Task 1: Config surface

Files: `IBotConfig.ts`, `IConfigurationService.ts`, `ConfigurationService.ts`, `mockBotServiceContainer.ts`, config/tests/docs.

- [ ] Add agent config keys with getters and validation.
- [ ] Update mocks/tests/example config/AGENTS/docs.

## Task 2: Channel scratchpad + job events

Files: `AgentMediaStore.ts`, `AgentLoopTask.ts`, `BotServiceContainer.ts`.

- [ ] Store scratchpad map per channel in `AgentMediaStore`; use it in `AgentLoopTask`.
- [ ] Add `label`/`originMessageId` to job events; include original request envelope on event turns.
- [ ] Coalesce event-turn dispatch per channel.

## Task 3: Context + loop hardening

Files: `AgentContextCompaction.ts` (new), `AgentToolBatch.ts` (new), `AgentLoopTask.ts`, `AgentToolRegistry.ts`, `IAgentTool.ts`.

- [ ] Inject recent channel messages and compact context.
- [ ] Add `parallelSafe`/`destructive` metadata and batched execution.
- [ ] Cache wire definitions; apply `excludedTools`.
- [ ] Add debug observability logs.

## Task 4: Tool safety + discovery

Files: `WebFetchTool.ts`, `ChatTools.ts`, `ComfyUiTools.ts`, destructive tool classes.

- [ ] SSRF guard via `isPrivateHost` in `web_fetch` both modes.
- [ ] Add `allowedMentions: { parse: [] }` to chat send/edit paths.
- [ ] Mark destructive and parallel-safe tools.
- [ ] Enrich workflow listing with capability metadata.

## Task 5: Verification

- [ ] Add/update tests for each feature.
- [ ] Run affected Jest suites, ESLint, and `npm run build`.
- [ ] Update spec decisions/docs.
