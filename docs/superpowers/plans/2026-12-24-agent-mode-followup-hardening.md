# Agent mode follow-up hardening implementation plan

> Plan for `docs/superpowers/specs/2026-12-24-agent-mode-followup-hardening-design.md`.

**Goal:** Implement review items 1-5 for agent-mode reliability, safety, and
context efficiency.

**Architecture:** Shared guarded-fetch/network utilities, peek/ack job-event
delivery, generic deterministic compaction with token estimate, tiered
`write`/`destructive` role gating with per-task role caching, and scratchpad
hygiene nudges.

**Tech Stack:** TypeScript, Jest, discord.js.

**Spec:** `docs/superpowers/specs/2026-12-24-agent-mode-followup-hardening-design.md`

## Global Constraints

- Preserve existing Decisions 107-130 behavior and tests.
- No new dependencies; deterministic compaction makes no extra LLM call.
- Run affected Jest suites, ESLint, and `npm run build`.
- Do not commit unless asked.

## Review Focus

- Failed event turns must leave all events in the inbox.
- Every redirect hop is protocol-checked and private-address-checked.
- Compaction never removes system or latest four messages.
- Role cache is per task and cannot widen permissions across requests.
- Write tools are gated separately from destructive tools.

## Task 1: Job event acknowledgement

- [x] Add `ackJobEvents` to `AgentMediaStore`.
- [x] Peek in `AgentLoopTask` and ack only after successful completion/reply.
- [x] Add retention/ack tests.

## Task 2: Guarded redirect fetch

- [x] Extract network utilities and re-export from `crawl.ts`.
- [x] Use `guardedFetch` in `WebContentService` and `WebFetchTool` binary.
- [x] Add redirect-hop/private-address tests.

## Task 3: Generic compaction and token estimate

- [x] Extend `AgentContextCompaction` to all large non-system messages +
      per-envelope cap + `estimateContextTokens`.
- [x] Extend compaction tests.

## Task 4: Write role tier and role cache

- [x] Add `writeToolRoleIds` config/getter/validation/mocks.
- [x] Add `IAgentTool.write`, reclassify create/update tools.
- [x] Gate write tools separately; cache caller roles per task.
- [x] Add write-gate/cache tests.

## Task 5: Scratchpad hygiene, docs, verification

- [x] Append cleanup nudge to scratchpad write/list outputs and update tests.
- [x] Update config example, AGENTS.md, agent docs, main spec Decision 131.
- [x] Run full Jest, ESLint, and TypeScript build.
