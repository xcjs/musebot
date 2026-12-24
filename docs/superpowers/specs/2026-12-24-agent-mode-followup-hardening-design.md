# Agent mode follow-up hardening — design

Date: 2026-12-24
Branch: feature/agent-mode
Status: accepted for implementation

## Intent and why

A second design review of agent mode found five residual reliability and safety
gaps: drained job events could be lost on failed turns, `web_fetch` trusted
redirect hops after the initial SSRF check, compaction only handled
`tool_result` envelopes and counted characters rather than tokens, all
mutations shared one destructive role gate with repeated member fetches, and
the channel scratchpad had no cleanup guidance.

## Goals

1. **Acknowledged job events.** Event turns peek the channel job-event inbox
   and acknowledge consumed event ids only after the turn completes and replies;
   any failure leaves events pending for retry.
2. **Redirect-safe SSRF guard.** Shared `guardedFetch` validates every redirect
   hop (manual redirects, max 5, http(s) only, `isPrivateHost` per hop) and is
   used by `WebContentService` text fetch and `WebFetchTool` binary fetch.
   `isPrivateHost`/`isPrivateIpLiteral` move to a shared utility and are
   re-exported from `crawl.ts`.
3. **Generic deterministic compaction.** Compact oldest large non-system
   messages/envelopes (including `user_message`, `recent_channel`, `job_event`,
   assistant text, tool-call replay) with a per-envelope cap, preserving system
   and the latest four messages; expose a rough `estimateContextTokens` (~chars/4).
4. **Write permission tier + role cache.** Add `IAgentTool.write` and config
   `bots[].agent.writeToolRoleIds` (default `[]` = unrestricted) for
   create/update operations; keep `destructiveToolRoleIds` for deletes/releases/
   clears/edits/removals/locks. Cache guild-member roles once per task.
5. **Scratchpad hygiene.** Append a bounded cleanup nudge (usage vs limits and
   largest/oldest keys) to scratchpad write and list/read outputs.

## Non-goals

Full tokenizer-accurate accounting, DNS-pinning HTTP clients beyond revalidating
each redirect hop, and per-user quota/approval workflows remain future work.

## Files

- `src/utilities/network-utilities.ts`, `src/services/agent/tools/web-search/crawl.ts`
- `src/services/clients/llm/services/web/WebContentService.ts`
- `src/services/agent/tools/WebFetchTool.ts`
- `src/services/agent/AgentMediaStore.ts`, `AgentLoopTask.ts`
- `src/services/agent/AgentContextCompaction.ts`
- `src/services/agent/tools/{IAgentTool.ts,ScratchpadTools.ts,ComfyUiTools.ts,MemoryTools.ts,SkillTools.ts}`
- `src/services/environment-settings/{IBotConfig.ts,IConfigurationService.ts,ConfigurationService.ts}`
- docs/config/AGENTS/main spec Decision 131

## Testing (TDD)

Cover event peek/ack retention on failure, guarded redirect rejection and
per-hop validation, generic compaction + token estimate, write-tier role gate
and role cache, scratchpad cleanup nudge, config validation, then full Jest,
ESLint, and TypeScript build.
