# Agent Mode — Design

Status: **DRAFT** — brainstorming complete (2026-11-17/18). Build approach decided
(see Approaches); research findings recorded in
`docs/research/2026-11-17-agent-mode-options.md`. A builder-check pass is the
next step, then partner approval. Nothing here is built until this document is approved.

## Intent and the why

Musebot currently runs fixed pipelines: chat mode turns messages into LLM calls,
media mode turns interactions into ComfyUI workflows. Agent mode makes Musebot a
real Discord-based harness: an LLM loop that *decides* when to call tools, with
deliberately limited functionality. The user speaks in one thread; the agent
searches, recalls, generates, and iterates as it judges fit — no mode-switching,
no button menus.

## Goals

- A third bot mode, `agent`, alongside `chat` and `media` (`bots[].mode: "agent"`),
  selected in the `BotServiceContainer` constructor like the other modes, reusing
  the existing Discord plumbing (channels, mentions, response rate).
- A tool-calling LLM conversation loop in which the model, not the code, dispatches
  capabilities — directly ("expand that prompt") or indirectly ("make it punchier").
- The agent executes ComfyUI workflows and attaches the results to its replies.
- Skills: curated markdown instruction packs that give the agent domain expertise
  on demand (e.g. best-practice ACE-Step workflow usage).
- Tool chaining: the agent may issue several tool calls in one conversational turn
  to accomplish a goal (search template → read skill → execute → adjust).

## Non-goals

- No Discord buttons/components in agent mode — fully conversational surface.
  The media-mode interactive buttons (retry, randomize, expand prompt, guidance
  scale) are *reimplemented as tools* over the existing `IWorkflowMutator` set,
  not carried over as UI.
- No general-purpose compute surface (see Anti-goals).
- Reactive agent posture (confirmed with partner): it acts only when a user
  engages it; no proactive/unprompted channel activity.

## Anti-goals

What would make this a failure even if it works:

- **Process execution** — the agent must never be able to spawn processes/shells.
- **Arbitrary file reads/writes** — no general filesystem access. The tool registry
  is closed and curated: every tool is a narrow, named capability. MCP-derived
  tools (if used) are filtered against the same rule rather than passthrough.

## Constraints

- Tool-calling must work through OpenAI-compatible hosts (Ollama local, Ollama
  Cloud, llama.cpp). Documented floors: Ollama `tools` since 0.3.0, streamed
  tool calls since 0.8.0 (Cloud mirrors this at `https://ollama.com/v1`);
  llama.cpp universal tool calling since PR #9639 (2025-01-30), `--jinja`
  default-on. Ollama `/v1` has no `tool_choice`, so the system prompt drives
  dispatch. Feature-gated like other capabilities (`SupportedFeature`).
- Skills are markdown *data*, loaded into context — never an executable surface.
- Conversation-history privacy: a user can only search *their own* messages and
  interactions with the agent (author-scoped).
- Context budget: skill name/description is always visible to the model; skill
  bodies load only when relevant (progressive disclosure).

## Decisions (as decided, in conversation)

| # | Decision | Rationale |
|---|----------|-----------|
| 1 | Third `BotMode` value `agent` | Config-selectable like chat/media; same DI wiring touchpoint. |
| 2 | Fully conversational; tools replace buttons | User's "exposed to the agent as tools that the user can directly or indirectly invoke conversationally." Mutator machinery is reused; the button UI is not. |
| 3 | Workflow execution is a tool; output attaches to the reply | "The agent executes ComfyUI workflows and attaches the output to its response." Shares `ComfyUiClient`, workflow catalog (`workflows/<botId>/<featureType>/`), `TaskQueue` timeouts/retries. |
| 4 | Media post-processing actions as tools | Retry/randomize/expand/guidance become parameterized tool calls over `RetryMutator`, `RandomPromptMutator`, `ExpandPromptMutator`, `GuidanceScaleMutator`. The thread resolves which generation "that one" refers to. |
| 5 | Web search **and** web fetch as separate tools | Fetch already exists (`WebContentService` fetch + extraction) and only needs exposing; search is new capability needing a backend choice (open item). |
| 6 | Channel-history search: Discord's store, always available | Zero new storage; scoping via author ID filter; visibility inherits Discord's model. |
| 7 | Memory search: enabled iff long-term memory is enabled | Mirrors existing `SupportedFeature.LongTermMemory` gating (`embeddingModel` configured); searches the existing memory database. |
| 8 | Skill mechanics: markdown packs, progressive disclosure | Prior art: obra/superpowers convention (name/description always in context; body on demand). Storage: `workflows/<botId>/skills/` (Decision 14). |
| 9 | Curated tool registry; no process calls; no arbitrary file R/W | "I just meant that I wanted limited tool calls - for example, no process calls, no arbitrary file reads/writes." |
| 10 | Tool chaining allowed to accomplish a goal | "It will be able to chain to accomplish a goal." Iteration cap = builder's design call. |
| 11 | Native direct-API tools; no MCP runtime dependency | "Let's just expose API client calls as tool calls - no need to utilize MCP specifically." Research found creation is plain code against ComfyUI's HTTP API; MCP adds no capability Musebot can't own directly, and native tools keep the curated registry closed by construction. artokun/comfyui-mcp cited as prior art, not a dependency. |
| 12 | ComfyUI API surface limited to five verbs | "I do want to only expose a limited set. Enough to query models, nodes, refresh model listings, submit workflows, and retrieve results." Every ComfyUI-facing tool maps onto exactly that endpoint surface and nothing more. |
| 13 | Reactive-only posture | Partner confirmed: the agent acts only when a user engages it; no proactive/unprompted activity (matches existing chat/media plumbing). |
| 14 | Skills live under `workflows/<botId>/skills/` | Partner answered the storage question with: "workflows/botId/skills" — skills ride the per-bot workflow tree (and its Docker volume mount) rather than a separate top-level directory. When `botId` is unset, fall back to `workflows/skills/`, mirroring the workflow fallback convention (builder call). |
| 15 | Web search deferred; web fetch ships | Partner: "Let's skip web search for now. Web fetch is still in." `web_fetch` stays on `WebContentService` (always-available); `web_search` is cut from the v1 inventory. Tavily (keyless default, keyed optional) is the pre-researched backend choice when search is revisited. |

## Tool inventory

| Tool | Backing | Scoping / gate |
|------|---------|----------------|
| `web_fetch` | `WebContentService` | always |
| `channel_history_search` | Discord message paging | author-scoped to asker |
| `memory_search` | existing memory DB | only when LTM feature enabled |
| `discover_workflows` / template usage | workflow catalog | always (media features as available) |
| `execute_workflow` | `ComfyUiClient` + `TaskQueue` | media features as available |
| `retry` / `randomize` / `expand_prompt` / `guidance_scale` | `IWorkflowMutator` set | target = prior generation in thread |
| `create_workflow` | direct ComfyUI HTTP API (`/object_info` schemas → graph JSON → `/prompt`) | always |

Final names/shape are the builder's; the inventory expresses *capability*. The
ComfyUI-facing subset is fixed by the partner (Decision 12): query models, query
nodes, refresh model listings, submit workflows, retrieve results — the tools
above map onto exactly that surface.

## Approaches

Three ways of building the ComfyUI tool surface were weighed against the
research (`docs/research/2026-11-17-agent-mode-options.md`):

- **A — Native direct-API tools (chosen).** Every ComfyUI capability is Musebot
  code: catalog discovery, execution via `ComfyUiClient`/`TaskQueue`, creation
  composed from `/object_info` node schemas and submitted via `POST /prompt`,
  with authored graphs persisted into `workflows/<botId>/<featureType>/`.
  artokun/comfyui-mcp and similar are reference reading, not dependencies.
  The curated tool registry is closed *by construction* — no filtering layer,
  no runtime dependencies, no version churn. Cost: authoring quality is
  Musebot's to build and maintain.
- **B — MCP client layer (rejected).** Embed `@modelcontextprotocol/sdk` and
  delegate discovery/creation to an upstream ComfyUI MCP server (strongest
  candidate artokun, 933★ MIT, 38 tools). Gains maintained tooling and
  hermes-agent ecosystem parity (`npx comfyui-mcp setup hermes`); costs a
  runtime dependency and version churn, and enforcement of the no-process /
  no-filesystem rule becomes a runtime *filter* on a dynamic tool list.
  stdio transport would additionally require Musebot to spawn a process.
- **C — Hybrid, MCP optional (rejected).** MCP for discovery when a server is
  configured, direct API for execution/creation. Most code paths to build and
  test; weakest fit for a deliberately limited v1.

Either way `LlmClient` gains the tools baseline: send `tools`, assemble streamed
`tool_calls` deltas (Ollama ≥0.8, llama.cpp), and replay tool-role turns.

## Open items

1. ~~Workflow-creation mechanism~~ — resolved: native direct ComfyUI HTTP API (Approaches).
2. ~~Web search backend~~ — resolved by partner: deferred for now (Decision 15);
   web fetch ships on `WebContentService`. Tavily is the recommended backend
   when search is revisited.
3. ~~Host tool-calling support matrix~~ — resolved by research; floors recorded
   in Constraints; feeds `SupportedFeature` gating at runtime.
4. Memory search per-user scoping — memory schema may lack a user dimension (builder check).
5. ~~Reactive-only posture (non-goals above)~~ — confirmed by partner: reactive only (Decision 13).
6. ~~Skill storage layout~~ — resolved by partner: `workflows/<botId>/skills/` (Decision 14).

## What's left to the builder

- System prompt shape for agent mode; how skills/mutations of tool sets surface in it.
- Tool-call ↔ `LlmClient` wire mapping (`tools` param, `tool_calls` handling, streaming).
- Interaction loop mechanics: iteration cap, error surface for failed tools, how
  media attachments flow through the reply service.
- Slash-command surface for the new mode (if any), help text (`AgentHelpService`).
- Config surface (`bots[].mode: "agent"`; any agent-specific settings).
- Tests (Jest, co-located) and docs site updates under `docs/`.
