# Agent Mode — Design

Status: **DRAFT** — decisions recorded live during brainstorming (2026-11-17/18). Two
implementation approaches are pending the research pass in
`docs/research/2026-11-17-agent-mode-options.md` and will be filled in at the
Approaches section below. Nothing here is built until this document is approved.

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
- Reactive agent posture (proposal, confirm with partner): it acts only when a
  user engages it; no proactive/unprompted channel activity.

## Anti-goals

What would make this a failure even if it works:

- **Process execution** — the agent must never be able to spawn processes/shells.
- **Arbitrary file reads/writes** — no general filesystem access. The tool registry
  is closed and curated: every tool is a narrow, named capability. MCP-derived
  tools (if used) are filtered against the same rule rather than passthrough.

## Constraints

- Tool-calling must work through OpenAI-compatible hosts (Ollama local, Ollama
  Cloud, llama.cpp). Host/version support is being verified by research; agent
  mode may need to be feature-gated like other capabilities (`SupportedFeature`).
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
| 8 | Skill mechanics: markdown packs, progressive disclosure | Prior art: obra/superpowers convention (name/description always in context; body on demand). Storage layout proposal: per-bot directory analogous to `workflows/<botId>/` — builder to finalize. |
| 9 | Curated tool registry; no process calls; no arbitrary file R/W | "I just meant that I wanted limited tool calls - for example, no process calls, no arbitrary file reads/writes." |
| 10 | Tool chaining allowed to accomplish a goal | "It will be able to chain to accomplish a goal." Iteration cap = builder's design call. |

## Tool inventory

| Tool | Backing | Scoping / gate |
|------|---------|----------------|
| `web_search` | new (backend TBD) | always |
| `web_fetch` | `WebContentService` | always |
| `channel_history_search` | Discord message paging | author-scoped to asker |
| `memory_search` | existing memory DB | only when LTM feature enabled |
| `discover_workflows` / template usage | workflow catalog | always (media features as available) |
| `execute_workflow` | `ComfyUiClient` + `TaskQueue` | media features as available |
| `retry` / `randomize` / `expand_prompt` / `guidance_scale` | `IWorkflowMutator` set | target = prior generation in thread |
| `create_workflow` | mechanism TBD (research) | always |

Final names/shape are the builder's; the inventory expresses *capability*.

## Approaches

*(pending — research lands in `docs/research/2026-11-17-agent-mode-options.md`;
will compare: MCP client vs. direct ComfyUI API for workflow creation; MCP SDK
choice; host-side tool-calling constraints; web search backend.)*

## Open items

1. Workflow-creation mechanism: MCP client vs. direct ComfyUI HTTP API — research pending.
2. Web search backend: keyed API vs. no-key option.
3. Host tool-calling support matrix (Ollama/llama.cpp versions, streaming interplay) — research pending; feeds feature gating.
4. Memory search per-user scoping — memory schema may lack a user dimension (builder check).
5. Reactive-only posture (non-goals above) — confirm with partner.
6. Skill storage layout — proposed per-bot dir, builder to finalize.

## What's left to the builder

- System prompt shape for agent mode; how skills/mutations of tool sets surface in it.
- Tool-call ↔ `LlmClient` wire mapping (`tools` param, `tool_calls` handling, streaming).
- Interaction loop mechanics: iteration cap, error surface for failed tools, how
  media attachments flow through the reply service.
- Slash-command surface for the new mode (if any), help text (`AgentHelpService`).
- Config surface (`bots[].mode: "agent"`; any agent-specific settings).
- Tests (Jest, co-located) and docs site updates under `docs/`.
