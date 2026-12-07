# Agent Mode — Design

Status: **DRAFT** — brainstorming + builder check complete (2026-11-17/18). Build
approach decided (see Approaches); research findings recorded in
`docs/research/2026-11-17-agent-mode-options.md`; builder-check resolutions
recorded below. All partner questions are resolved (Decisions 13–22 among
them), including how agent work coexists with the task queue in serial mode
(Decision 21). The design is complete and awaits the partner's final
approval. Nothing here is built until this document is approved.

## Intent and the why

Musebot currently runs fixed pipelines: chat mode turns messages into LLM calls,
media mode turns interactions into ComfyUI workflows. Agent mode makes Musebot a
real Discord-based harness: an LLM loop that *decides* when to call tools, with
deliberately limited functionality. The user talks to it in a configured
channel; the agent
searches, recalls, generates, and iterates as it judges fit — no mode-switching,
no button menus.

## Goals

- A third bot mode, `agent`, alongside `chat` and `media` (`bots[].mode: "agent"`),
  selected in the `BotServiceContainer` constructor like the other modes, reusing
  the existing Discord plumbing (channels, mentions, response rate).
- A tool-calling LLM conversation loop in which the model, not the code, dispatches
  capabilities — directly ("expand that prompt") or indirectly ("make it punchier").
- The agent executes ComfyUI workflows and attaches the results to its replies.
- The full loop end to end (Decision 60): chat with users, retrieve necessary
  information (channel/server metadata, recent traffic), fetch information from
  the web, read attachments, generate media, attach the media to messages,
  handle "generate multiple images" requests, and take attached media/images as
  inputs to workflows.
- Skills: end-user-authored markdown instruction packs that give the agent domain
  expertise (e.g. best-practice ACE-Step workflow usage), discovered and read via
  tools only when relevant; bundled default packs are deferred (Decision 19)
  and will center on how to prompt specific models. The agent can also create, update, delete, and search packs through the
  tools (Decisions 38, 41) — bundled skills stay
  read-only.
- Tool chaining: the agent may issue several tool calls in one conversational turn
  to accomplish a goal (search template → read skill → execute → adjust).

## Non-goals

- No Discord buttons/components in agent mode — fully conversational surface.
  The media-mode interactive buttons (retry, randomize, expand prompt, guidance
  scale) are *reimplemented as variation toggles on the `comfyui_execute_workflow`
  tool* (Decision 23) over the existing `IWorkflowMutator` set, not carried over as UI.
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
- Context budget: no skill content — not even front matter — is proactively
  visible to the model; skills are listed, inspected, read, and modified via
  tools only when relevant (progressive disclosure; Decisions 37–41).

## Decisions (as decided, in conversation)

| # | Decision | Rationale |
|---|----------|-----------|
| 1 | Third `BotMode` value `agent` | Config-selectable like chat/media; same DI wiring touchpoint. |
| 2 | Fully conversational; tools replace buttons | User's "exposed to the agent as tools that the user can directly or indirectly invoke conversationally." Mutator machinery is reused; the button UI is not. |
| 3 | Workflow execution is a tool; output attaches to the reply | "The agent executes ComfyUI workflows and attaches the output to its response." Shares `ComfyUiClient`, workflow catalog (`workflows/<botId>/<featureType>/`), `TaskQueue` timeouts/retries. |
| 4 | Media post-processing actions as tools | Retry/randomize/expand/guidance become parameterized tool calls over `RetryMutator`, `RandomPromptMutator`, `ExpandPromptMutator`, `GuidanceScaleMutator`. The thread resolves which generation "that one" refers to. Amended by Decision 23 — they are toggles on `comfyui_execute_workflow` rather than standalone tools. |
| 5 | Web search **and** web fetch as separate tools | Fetch already exists (`WebContentService` fetch + extraction) and only needs exposing; search is new capability needing a backend choice (open item). |
| 6 | Channel-history search: Discord's store, always available | Zero new storage; scoping via author ID filter; visibility inherits Discord's model. |
| 7 | Memory search: enabled iff long-term memory is enabled | Mirrors existing `SupportedFeature.LongTermMemory` gating (`embeddingModel` configured); searches the existing memory database. |
| 8 | Skill mechanics: markdown packs, progressive disclosure | Prior art: obra/superpowers convention (on-demand loading; the tool-only access surface is Decision 18). Storage: `workflows/<botId>/skills/` (Decision 14). |
| 9 | Curated tool registry; no process calls; no arbitrary file R/W | "I just meant that I wanted limited tool calls - for example, no process calls, no arbitrary file reads/writes." |
| 10 | Tool chaining allowed to accomplish a goal | "It will be able to chain to accomplish a goal." Iteration cap = builder's design call. |
| 11 | Native direct-API tools; no MCP runtime dependency | "Let's just expose API client calls as tool calls - no need to utilize MCP specifically." Research found creation is plain code against ComfyUI's HTTP API; MCP adds no capability Musebot can't own directly, and native tools keep the curated registry closed by construction. artokun/comfyui-mcp cited as prior art, not a dependency. |
| 12 | ComfyUI API surface limited to five verbs | "I do want to only expose a limited set. Enough to query models, nodes, refresh model listings, submit workflows, and retrieve results." Every ComfyUI-facing tool maps onto exactly that endpoint surface and nothing more. |
| 13 | Reactive-only posture | Partner confirmed: the agent acts only when a user engages it; no proactive/unprompted activity (matches existing chat/media plumbing). |
| 14 | Skills live under `workflows/<botId>/skills/` | Partner answered the storage question with: "workflows/botId/skills" — skills ride the per-bot workflow tree (and its Docker volume mount) rather than a separate top-level directory. When `botId` is unset, fall back to `workflows/skills/`, mirroring the workflow fallback convention (builder call). Amended during implementation — an interim build co-indexed both trees; clarified that exactly one root applies: the instance tree `workflows/<botId>/skills/`, with the botId-less `workflows/skills/` root only when `botId` is unset (never co-indexed). |
| 15 | Web search deferred; web fetch ships | Partner: "Let's skip web search for now. Web fetch is still in." `web_fetch` stays on `WebContentService` (always-available); `web_search` is cut from the tool inventory. Tavily (keyless default, keyed optional) is the pre-researched backend choice when search is revisited. Amended by Decision 62 — the deferral is lifted: `web_search` ships over a common provider interface (Tavily first, per the pre-research here), joined by `web_search_list_providers`. |
| 16 | `comfyui_create_workflow` ships — submission only, no persistence | Partner: "I don't want the workflows saved - just for Musebot to be able to submit custom ones." The agent composes custom graphs in memory from `/object_info` schemas and submits them via `/prompt`; nothing is written to the workflow catalog, and `WorkflowService` remains read-only. Amended by Decision 42 — workflow CRUD persists to the catalog; `comfyui_create_workflow` scaffolds a Musebot workflow template instead of composing an ephemeral in-memory graph. |
| 17 | Agent conversations live in the bot's configured channels | Partner answered the venue question with: "channels." No literal Discord-thread lifecycle or routing; conversations ride the same channel surface as chat mode (`discordChannels`/`channelsDisallowed`), and the channel-keyed `ContextService` scoping stands. |
| 18 | Skill packs are end-user-authored; bundled default set; tool-only access | Partner: "End users will [author them], but I do want to bundle a default set. You'll be helping me create those eventually. Skills should only be loaded and needed, and the agent should be able to list them, list their front matter, and read the entire skill as tool calls." No skill content is injected into prompts proactively; the agent lists skills, reads front matter, and reads full bodies via tools. Default packs are co-created with the agent post-release; end users author their own under `workflows/<botId>/skills/` (Decision 14). Amended by Decision 37 — those tools are named `skill_list`/`skill_read`. Amended by Decision 38 — skill create/delete join the surface, with readonly (bundled) skills protected from deletion. |
| 19 | Bundled default packs deferred; future packs center on per-model prompting | Partner: "Defaults to be determined later, but they'll be centered around how to prompt specific models." The loader ships empty-tolerant; no pack list is committed for the release, and defaults are co-created with the agent after it ships. |
| 20 | User docs ship alongside the release | Partner: "user docs are released alongside the app" — a `docs/agent/` page ships with the feature, mirroring `docs/chat/` and `docs/media/`. |
| 21 | Queue-native segments: the agent loop interleaves with the task queue | Partner raised how agent work coexists with the queue, "especially in serial mode", and chose the segment design: "I agree with option 1 making the most sense." One queued task = one LLM turn plus its fast tool executions; a ComfyUI render ends the turn by enqueuing a *real* ComfyUI task (existing pipeline; retries, timeouts, and the LLM-unload wait stay intact), and its completion enqueues the next turn-task — other tasks interleave between segments instead of waiting out an entire conversation. Chained tools touching no long-running external system (skill reads, history/memory search, host metadata queries) execute within the same turn-task; the iteration cap bounds each one (builder call). Amended by Decision 23 — variation mutators are off the tool list; they attach to the enqueued render task instead. |
| 22 | Tools validate their inputs where possible | Partner: "Tools should also validate when they can. For example, I don't think we can schema validate ComfyUI workflows, but we can validate the JSON syntax." Cheap syntactic checks happen at each tool boundary (e.g. JSON-parse composed workflow graphs before submission, argument sanity such as URL scheme or paging limits); deep schema validation stays with ComfyUI's `/prompt` server-side `node_errors`, whose results surface to the agent as observable output it can react to and correct. |
| 23 | Media variation actions are toggles on `comfyui_execute_workflow`, not standalone tools | Partner: "I think we should wrap retry/randomize/expand_prompt/guidance_scale as things the model can choose to toggle in execute_workflow." Random prompt, prompt expansion, guidance scale, and seed control become optional parameters of the single submission tool; the existing `IWorkflowMutator` set applies them to the enqueued render, and retry is subsumed by re-issuing the same call. |
| 24 | `llm_subagent`: one-shot LLM completion as a tool | Partner: "We'll probably want subagent capability - the ability to call the LLM API with a prompt and retrieve the result," with the tool prefixed per Decision 26 ("subagent - prefix with llm_"). An `llm_subagent` tool sends a prompt through the existing queued one-shot generate task (`getLlmGenerateTask` — the ExpandPromptMutator child-task pattern) and returns the content to the turn. The subagent receives no tools — single level of delegation, no nested agent loops. Optional dedicated model via config (config wins; falls back to the turn's model). Amended by Decision 45 — the requesting agent may pass an explicit model per call; precedence becomes the call parameter, then the optional config model, then the turn's model. |
| 25 | Host listings: models (split per API kind) and nodes (ComfyUI) as tools | Partner: "We should probably add model listing (to ComfyUI/LLM API) and for ComfyUI, node listing," followed by: "list models should be split between comfyui_list_models and llm_list_models." `comfyui_list_models` exposes ComfyUI model-file enums from `/object_info`; `llm_list_models` exposes the LLM host catalogs (already probed via the host-flavor registry — Ollama `/api/tags`, OpenAI-compatible `/models`) — what hosts hold, not the configured `llm.models` pool. `comfyui_list_nodes` exposes ComfyUI node schemas (`GET /object_info`, `GET /object_info/{node_class}`) — the prerequisite data for `comfyui_create_workflow` composition. An optional refresh toggle on `comfyui_list_models` preserves the partner's "refresh model listings" verb. |
| 26 | Domain prefixes: `comfyui_` (ComfyUI), `chat_` (Discord surface), `llm_` (LLM API), `musebot_` (internal services) | Partner: "Things that are comfyui specific should be prefixed as such," then, for the history tool: "channel_history_search - prefix with chat_", and for the memory tool: "memory_search should be musebot_memory_search". The ComfyUI-facing inventory becomes `comfyui_discover_workflows`, `comfyui_execute_workflow`, `comfyui_create_workflow` (alongside `comfyui_list_models` and `comfyui_list_nodes`), the Discord message-history tool becomes `chat_channel_history_search`, and the bot-internal memory tool becomes `musebot_memory_search`; `web_fetch` and `list_skills`/`read_skill` stay unprefixed, and the LLM-API tools `llm_list_models` and `llm_subagent` carry the `llm_` prefix. Amended by Decision 37 — the skill tools are renamed `skill_list`/`skill_read`, joining the prefixed scheme; `web_fetch` remains unprefixed. Amended by Decision 39 — the memory tool is renamed `memory_search`, dropping the bot-internal `musebot_` prefix. Amended by Decision 47 — `comfyui_discover_workflows` is removed; `comfyui_list_workflows` (Decision 46) is the listing tool. Amended by Decision 58 — the history tool is renamed `chat_channel_search`; capability unchanged. |
| 27 | `comfyui_` tools gate on proper ComfyUI configuration | Partner: "comfyui_ tool calls will only be available if ComfyUI is properly configured." Every `comfyui_`-prefixed tool requires configured ComfyUI hosts, feature-probed like media mode (`FeatureService`); when unconfigured the tools are simply absent from the advertised tool set rather than erroring stubs. |
| 28 | Message sender/attachment details as a tool | Partner: "given a message, the bot should be able to fetch sender and attachment information, as well as the attachments themselves. (chat_ prefix)". A `chat_fetch_message` tool resolves a referenced message (reply target, quote, or message ID from `chat_channel_history_search` results) and returns sender/member info, attachment metadata, and the attachment bytes fetched from Discord's CDN to memory — never written to disk (Anti-goals). Channel visibility is inherited from Discord — the asker can already see the referenced message; downloads are size-capped (builder call). Amended by Decision 49 — the tool is renamed `chat_read_message`; capability unchanged. |
| 29 | Fetched media feeds vision analysis and ComfyUI via base64 | Partner: "I want the bot to be able to fetch attachments, use vision on images, video, or audio, and pass media to ComfyUI (there's a base64 node as well)." Fetched attachments feed two surfaces: (1) a vision tool — a multimodal one-shot generate like `llm_subagent` but carrying the media payload, extending the image-only `Vision` probe to whatever input modalities the model declares (config wins; video/audio hosts permitting); (2) a media binding on `comfyui_execute_workflow` — a fetched attachment is base64-inlined into a base64-load node input at submission time, so user-provided media runs through catalog templates and custom graphs with no persistence. Size caps and modality gates are builder calls. |
| 30 | Workflow validation as a tool (dry-run) | Partner: "Is there a comfyui_validate_workflow/validate_json tool we could have?" — answered in favor of the single-tool shape: "Add the one, then." `comfyui_validate_workflow` validates graph JSON held in context or a catalog template name: cheap syntax parse plus, with the `deep` toggle, a structural dry-run against `/object_info` (node classes exist, required inputs present, enum/model-file validity, connection type compatibility, output-index bounds). Runtime reality stays with `/prompt` `node_errors` as the final gate (Decision 22). Extends the Decision 12 surface past the five verbs by partner consent. |
| 33 | Queue status as a tool | Partner: "Job status would be awesome to have." A `comfyui_queue_status` tool exposes the state of submitted render work — in-flight and pending jobs — completing the "retrieve results" verb (Decision 12) for work still executing; finished renders still auto-attach to the reply (Decision 3). Backed by the same ComfyUI HTTP surface the client already drives (`queuePrompt` → `prompt_id`, history polling); exact shape is a builder call. Amended by Decision 54 — a completed agent-submitted job notifies the agent with the finished media, the original message, and all original data. |
| 34 | Emoji reactions as a tool | Partner adopted the proposed name: "chat_react - yes." A `chat_react` tool adds an emoji reaction to a referenced message — the chat-mode `LlmEmojiReactionTask` precedent carried into agent mode. Scoped to messages the conversation already surfaced (builder call on reactable bounds); reactive posture unchanged (Decision 13). |
| 35 | Web-URL binary attachments deferred | Partner: "Let's not do binary attachments yet." Media reaches the agent only via Discord — fetched through `chat_fetch_message`; `web_fetch` stays page-text only (HTML-only per the builder check), and `chat_attach_media` (Decision 31) attaches media the agent already holds. Web-URL binaries are future work — no inventory change. Amended by Decision 48 — the attach tool is now `chat_reply`, with attachments as an optional parameter. Amended by Decision 78 — the deferral is lifted: `web_fetch` gains an optional binary mode (non-HTML/non-JSON downloads into the session media registry, media-id descriptor back to the model, never the raw bytes), and the registry is no longer insert-only (Decision 78's media tools). |
| 36 | Memory surface unchanged — no agent write/delete tools | Partner floated memory write/delete tools: "For memory, I'm thinking llm_memory_remember and llm_memory_forget." — then walked it back in the next breath: "Actually - for memory, let's leave the opt-in and opt-out slash commands." — and confirmed on the follow-up question that this drops remember/forget too. No agent-side memory writes or deletes; `musebot_memory_search` remains the only memory surface, consented via the user-side `/memory` flow (Decision 32). Amended by Decision 39 — the search tool is named `memory_search`. Amended by Decision 40 — memory read/write tools (`memory_create`, `memory_read`, `memory_update`, `memory_delete`) join the surface after all, author-scoped and consent-gated. |
| 31 | Attaching media to responses as a tool | Partner: "We should have a chat tool to attach media to responses." A `chat_attach_media` tool lets the agent attach explicit media to its reply — e.g. re-sharing a fetched attachment from `chat_fetch_message` — on top of the automatic attachment of render output (Decision 3). Media is held in memory and flows through the reply service like render output; bound by Discord's attachment size/count limits (builder call); never written to disk (Anti-goals). Amended by Decision 48 — the tool is replaced by `chat_reply`, a reply tool whose attachment parameter is optional. |
| 32 | Memory consent stays with the user-side slash commands | Partner initially leaned toward an agent-facing toggle: "We should add a grant consent/revoke consent tool. True - I'm planning on not having buttons in agent mode." — then reversed course: "Actually - for memory, let's leave the opt-in and opt-out slash commands." There is no agent-executable consent tool; the `/memory` opt-in/opt-out flow remains the consent path (slash registration is mode-agnostic per the builder check, so it stays available in agent mode), and `musebot_memory_search` remains gated on the asker's consent. |
| 37 | Skill tools renamed: `skill_list` / `skill_read` | Partner: "Rename the skill tools as skill_list and skill_read." `list_skills` becomes `skill_list` (front-matter listing) and `read_skill` becomes `skill_read` (full body) — noun-verb, joining the domain-prefix scheme (Decision 26), which had left them unprefixed. Names only; capability unchanged. |
| 38 | `skill_create` and `skill_delete` join the skill surface; readonly skills are protected | Partner: "Oh, and skill_create and skill_delete, but the skill_delete function shouldn't allow readonly skills to be deleted." `skill_create` writes a new skill pack (SKILL.md name + markdown body) under the skills tree (Decision 14: `workflows/<botId>/skills/`, fallback `workflows/skills/`) — a narrow, skills-dir-scoped capability consistent with the closed-registry rule, not arbitrary filesystem access (Decision 9 / Anti-goals), on the same user-authorable Docker-mounted tree. `skill_delete` removes a pack from the same tree but rejects readonly skills — the bundled default set at minimum; the per-skill read-only marker mechanism is a builder call. Skills remain markdown data (never executable); the agent creates and deletes via tools only. Amended by Decision 41 — `skill_update` and `skill_search` join the surface; `skill_update` joins `skill_delete` in rejecting readonly skills. |
| 39 | Memory tool renamed `memory_search` | Partner: "Rename musebot_memory_search to memory_search." The memory tool drops the bot-internal `musebot_` prefix (Decision 26); the memory surface follows the same noun-verb pattern as the other domain surfaces. Capability unchanged — the same user-scoped vector query over the memory DB (Builder check). |
| 40 | Memory write/read tools: `memory_create`, `memory_read`, `memory_update`, `memory_delete` | Partner: "add memory_create, memory_delete, memory_update, and memory_read." The memory surface expands past search, reversing Decision 36's read-only posture: `memory_create` stores a new entry in the asker's memory space, `memory_read` fetches stored entries by ID (search covers similarity retrieval), `memory_update` edits an entry's text, and `memory_delete` removes it. Everything stays author-scoped — the agent touches only the asker's own memories — and consent gating is unchanged (Decision 32; no agent-executable consent tool). The standalone entry store's exact backing is a builder call alongside the existing `LlmChatMessageRecord` schema. |
| 41 | `skill_update` and `skill_search` complete the skill surface | Partner: "We should also have skill_update. And skill_search." `skill_update` edits an existing pack (markdown body and/or front matter) in place under the skills tree, and joins `skill_delete` in rejecting readonly (bundled) skills; `skill_search` returns text matches across skill names, front matter, and bodies — the retrieval complement to `skill_list`/`skill_read`. Skills remain markdown data; writes stay skills-tree-scoped (Decisions 9, 38). |
| 42 | Workflow CRUD persists to the catalog; create scaffolds a Musebot workflow template | Partner: "Creating a workflow should create a Musebot workflow template - we should have CRUD operations for workflows that persist to the filesystem." Reverses Decision 16's submission-only posture: `comfyui_create_workflow` scaffolds a Musebot workflow template — the catalog's standard shape, persisted to the user-authorable, Docker-mounted `workflows/` tree (`workflows/<botId>/<featureType>/`, fallback `workflows/<featureType>/`) — a skeleton the agent then completes via updates and validation; exact template contents a builder call. The CRUD set completes: `comfyui_read_workflow` (fetch a catalog workflow), `comfyui_update_workflow` (edit it), and `comfyui_delete_workflow` (remove it), alongside `comfyui_discover_workflows` (list) and `comfyui_validate_workflow` (validate). Writes stay workflows-tree-scoped — the same narrow carve-out Decision 38 made for skills. Amended by Decision 47 — `comfyui_discover_workflows` is removed; `comfyui_list_workflows` (Decision 46) is the listing tool. |
| 43 | Readonly workflows are protected from deletion | Partner: "Workflows that are readonly should also be prevented from being deleted." Mirrors the skills guard (Decision 38): readonly workflows — the bundled `workflows/examples` presets at minimum, plus anything the agent locks (Decision 44); the per-workflow read-only marker stays a builder call for mechanics — are rejected by `comfyui_delete_workflow`. |
| 44 | The agent can lock its own files readonly — one-way, validation-gated | Partner: "we should also have the ability for Musebot to mark workflows and other files it creates as readonly - but it wouldn't be allowed to undo it once it does. For files that can be validated in some way, they should be required to pass validation before being able to be made readonly. (A workflow becoming readonly will have to successfully run first.)" `file_mark_readonly` promotes an agent-authored filesystem artifact — catalog workflows, skill packs (memory stays database rows) — to readonly with no undo path. Where validation exists it is required first: a workflow must run successfully via `comfyui_execute_workflow` before it can be locked; skills, having no validator, need no gate. Locked files join the Decision 38/43 guard — no update, no delete. Provenance (the file is the agent's own) and run evidence are builder calls; the per-file marker mechanics remain one too. |
| 45 | `llm_subagent` can select the model per call | Partner: "llm_subagent can select the model, right?" Confirmed, extending Decision 24's config-pinned model: the agent's subagent call carries an optional model parameter, validated against the configured LLM hosts' catalogs (the `llm_list_models` surface; exact validation a builder call). Precedence for the subagent's model: the explicit call parameter, then the optional config model, then the turn's model. |
| 46 | `comfyui_list_workflows` lists local and preset workflows | Partner: "We should have comfyui_list_workflows that will list local saved and preset workflows." A read-only listing over the workflows surface: locally saved catalog workflows (the user-authorable `workflows/` tree, Decision 42) plus the bundled `workflows/examples` presets. Joins the discover/list layer of the ComfyUI surface; exact index backing a builder call. |
| 47 | `comfyui_discover_workflows` removed from the surface | Partner: "Remove discover workflows." Listing is now `comfyui_list_workflows`'s role (Decision 46) — locally saved catalog workflows plus the bundled presets — making discover's workflow-catalog listing redundant. |
| 48 | `chat_attach_media` replaced by `chat_reply` with optional attachments | Partner: "Oh, we should replace chat_attach_media with chat_reply and attachments should be an optional parameter." The attach tool (Decision 31) becomes `chat_reply` — the agent sends the turn's reply through the tool, with attachments an optional parameter carrying media bytes it already holds (e.g. fetched from `chat_fetch_message`) instead of a dedicated attach-only tool. Media stays held in memory, flows through the reply service on the same path as render output (Decision 3, whose automatic attachment is unchanged), and stays bound by Discord's attachment size/count limits; never written to disk (Anti-goals). Amended by Decision 49 — the example attachment source is now named `chat_read_message`. |
| 49 | `chat_fetch_message` renamed `chat_read_message` | Partner: "Let's transform chat_fetch_message to chat_read_message." The message-read tool joins the read-side naming of `skill_read` (Decision 37), `memory_read` (Decision 40), and `comfyui_read_workflow` (Decision 42); capability is unchanged — sender/member info, attachment metadata, and attachment bytes held in memory (Decision 28). |
| 50 | `comfyui_fetch_results` retrieves completed job outputs | Partner: "Let's create all three of your comfyui proposals from the table," adopting the assistant's three ComfyUI gap-filling proposals. `comfyui_fetch_results` retrieves a completed job's outputs by `prompt_id` — the same `/history` surface the media client already polls (Decision 33) — returning attachment metadata plus output bytes held in memory, never written to disk (Anti-goals). Complements `comfyui_queue_status`, which covers in-flight and pending work only: without it, a finished render reaches the agent once through the auto-attached reply (Decision 3) and then lives on transient Discord CDN URLs. Retrieved bytes feed `llm_analyze_media` (Decision 29) and the media binding on `comfyui_execute_workflow` — e.g. chaining a prior render into img2img/img2vid. Amended by Decision 54 — a finished agent-submitted job also reaches the agent automatically, as a completion notification carrying the media plus the original message/data. |
| 51 | `comfyui_interrupt` cancels the executing job | Partner (same instruction as Decision 50). Fills the control gap left by `comfyui_queue_status`'s monitor-only surface (Decision 33): the agent can watch a runaway render but not stop it. `comfyui_interrupt` (`POST /interrupt`) cancels the currently executing job, scoped to jobs the agent itself submitted — provenance follows the Decision 44 pattern (a builder call); the shared queue is untouched. |
| 52 | `comfyui_system_stats` exposes host context | Partner (same instruction as Decision 50). A read-only pre-submission signal — GPU, VRAM, queue depth, ComfyUI version via `GET /system_stats` — so the agent can right-size a workflow (model choice, resolution, batch) before discovering capacity through failed runs. |
| 53 | `comfyui_estimate` predicts a job's duration | Partner: "What about a comfyui_estimate to estimate how long a task will take?" A pre-submission estimate for a catalog workflow (or an in-context graph): recent measured durations — submitted-to-completed timings of the agent's own jobs, averaged per workflow with a global fallback (Decision 50's history backing) — plus queue-position arithmetic over Decision 52's queue/depth signals. The output is an explicit heuristic range, not a guarantee; ComfyUI exposes no ETA field, so duration bookkeeping and the averaging window are builder calls alongside the Decision 50-51 provenance/run-evidence work. Completes the plan → estimate → execute (`comfyui_execute_workflow`) → monitor/interrupt arc. |
| 54 | The agent is notified when its render completes | Partner: "When an agent renders media, it can send a reply or call other tools while waiting, but when a job completes, the agent should be notified with the completed media and the original message, and all original data." Rendering is asynchronous to the agent's turn — it may reply (`chat_reply`, Decision 48) or call other tools while the job executes. On completion the agent receives a notification turn carrying the completed media, the original message, and all original data — the context the agent had at submission — so it can deliver or act on the result in that turn. Media still travels in memory, never to disk (Anti-goals); notification construction and routing are builder calls (provenance per Decisions 50-51). Amended by Decision 61 — completion notifications may coalesce multiple outstanding completions into a single turn, so the agent can attach several media to one reply. |
| 55 | The tool surface gates by capability, not per-tool config | Partner: "Capability-shaped." — answering whether the tool list is config-shaped or purely capability-shaped. Gating comes only from feature/host availability as probed at startup (hosts configured, workflows present, LTM enabled, tool-capable models): a bot with no ComfyUI hosts has no `comfyui_` tools and LTM presence gates the `memory_` tools, but there is no per-tool or per-bot allowlist for disabling individual tools within an available capability. Amended by Decision 57 — `chat_*` tool support also depends on what the configured chat service supports (Discord's paging and history surface here). |
| 56 | Damage vectors assessed and accepted | Partner: "I don't have a lot of concern with those vectors." — reviewing the assistant's damage assessment of the 34-tool surface: self-persisted prompt injection via agent-authored skill packs (untrusted-content discipline floated, not adopted), edits/deletes of human-authored unlocked workflows in the volume-mounted tree (an agent-edits-only-what-it-authored scoping was floated, not adopted), resource exhaustion without quotas, host code reachable through ComfyUI workflow graphs with custom nodes, in-channel re-attachment of fetched media, and asker-scoped memory manipulation. The existing guard set (Decisions 9, 32, 38, 43, 44, 48) stands as the posture; no additional mitigations are adopted. |
| 57 | Recent channel message fetch: `chat_read_recent` and `chat_read_since` | Partner: "I think we should add a chat tool for fetching recent channel messages. If possible. Or a couple - one can accept back number of message, and a nother can accept a time range (last 5 minutes, hour, 1 day, etc.)" and "Support chat_* tool calls will depend on what the configured chat service supports." Feasibility confirmed: both flavors ride the same Discord message-paging surface `chat_channel_history_search` already uses. `chat_read_recent` fetches the channel's last *N* messages via the fetch limit; `chat_read_since` resolves a relative duration (last 5 minutes, hour, 1 day, etc.) to a timestamp-derived snowflake — Discord snowflakes embed their creation time — and pages messages newer than that boundary. Unlike the author-scoped history search, these return the channel's recent traffic from all participants. Tool availability follows the configured chat service — Discord here (amending Decision 55's capability list) — and both are gated to the bot's configured channels, with fetch caps a builder call. Amended by Decision 58 — the history tool referenced here is renamed `chat_channel_search`. |
| 58 | History search tool renamed `chat_channel_search` | Partner: "Can we rename chat_channel_history_search to chat_channel_search?" The author-scoped channel-history search tool is renamed `chat_channel_search` — capability unchanged; the Decision 57 siblings and inventory rows adopt the new name, and mentions inside earlier decision rows are kept as written. |
| 59 | Server/channel/topic info read tools | Partner: "Oh, can we also include chat_* tools for getting server/channel/topic information?" Two read-only metadata tools join the read family: `chat_read_channel` (a referenced channel's metadata — name, type, topic, parent, position, slowmode — defaulting to the current channel) and `chat_read_server` (the hosting server's metadata — name, ID, description, member count, roles, and the channel tree the agent can act in). Topic is a channel attribute, so it folds into `chat_read_channel` rather than a third tool. Both are read-only metadata over the same discord.js client surface; availability follows the configured chat service (amending Decision 55's capability list), channel info is read within the bot's configured channels, and server info is read from servers hosting the bot's configured channels. |
| 60 | The agent-mode capability loop, end to end | Partner: "Ideally, I want this bot in agent mode to be able to chat with users, retrieve necessary information, fetch information from the web, read attachments, generate media, attach the media to messages, and be able to respond to requests to "generate multiple images", etc. And to take attached media/images and use them for inputs to workflows." Recorded as the loop the whole surface exists to serve — every element maps onto already-decided tools, so this is a coverage check, not a new tool request: converse via `chat_reply` (Decision 48, one or more attachments bounded by Discord's size/count limits); retrieve necessary information via `chat_channel_search` (Decision 28), `chat_read_recent`/`chat_read_since` (Decision 57), and `chat_read_channel`/`chat_read_server` (Decision 59); fetch the web via `web_fetch` (Decision 26); read attachment bytes via `chat_fetch_message` (Decision 49); generate media via `comfyui_execute_workflow` (Decision 25) with the Decision 54 completion notification; attach media to messages through `chat_reply`'s optional attachments (Decision 48); respond to "generate multiple images" by issuing repeated `comfyui_execute_workflow` calls in the interaction loop, each completed job arriving via its notification turn; and feed attached media into workflows through the `comfyui_execute_workflow` media binding (a fetched attachment base64-inlined into a base64-load node input — one attachment per load node; multiple simultaneous bindings follow the workflow's own load nodes), chaining prior render outputs via `comfyui_fetch_results` (Decision 50). Amended by Decision 61 — the "generate multiple images" mapping resolves to a single aggregated reply, not one reply per job. |

| 61 | Multiple completed renders aggregate into a single reply | Partner: "Ideally, it would mean attach 4 images to a single reply." For "generate multiple images" requests (Decision 60), the agent's answer is one `chat_reply` carrying every completed job's media (Decision 48's attachments, bound by Discord's size/count limits), not one reply per job. Completion mechanics must therefore be able to coalesce outstanding completions before the notification turn is handed to the agent — the turn carries each completed job's media plus the original message/data (Decision 54) — so the aggregated reply does not depend on the model re-attaching bytes from earlier turns. Whether the coalescer waits for all outstanding jobs, opens a window after the first completion, or allows an explicit partial flush (a stalled job is cancellable via `comfyui_interrupt`, Decision 51) and how long it waits are builder calls, as in Decision 54. |

| 62 | `web_search` ships over a provider-common interface, with a provider list tool | Partner: "Let's add a web_search tool. It should leave room for multiple providers across a common interface, and agents should be able to query one, several, or multiple of the available providers." then "Which means there should be a web_search_list_providers." The Decision 15 deferral is lifted: `web_search` joins the surface (unprefixed, like `web_fetch`), backed by a common web-search provider interface with room for multiple implementations — Tavily is the first provider per Decision 15's pre-research (keyless default, keyed optional). The interface shape, the provider configuration home, and any additional providers are builder calls. The call may name one provider, several (a subset), or omit the selector entirely — none fans the query out across every available provider, with each result annotated by its source provider; merge and ordering policy is a builder call. Results are a ranked list of title, URL, and snippet; the agent then chains `web_fetch` to read the pages it cares about, keeping context payloads small and the untrusted-content posture as assessed (Decision 56). `web_search_list_providers` lists the available providers (names and availability state, no secrets) so the agent can pick its targets — the same read-only metadata pattern as `llm_list_models` and `comfyui_list_models`. Both tools are gated `always` (Decision 55): the keyless Tavily default needs no probe. Amended by Decision 63 — the out-of-the-box provider set is Tavily, Marginalia, and DuckDuckGo; SearXNG is rejected. Amended by Decision 64 — the provider interface carries pagination support. |

| 63 | `web_search` out-of-the-box providers: Tavily, Marginalia, DuckDuckGo; SearXNG rejected | Partner: "No SearXNG support." then "Let's also add DuckDuckGo, but just have the implementation return a single result of the enture HTML page of results." The provider set behind the Decision 62 interface is fixed for the bundled build: **Tavily** (keyless first, keyed optional) and **Marginalia** (keyless — a shared public key for heavily rate-limited access, free non-commercial key by email; independent non-commercial index strong on niche, long-tail, and old-web content) return parsed, ranked results, while **DuckDuckGo** joins with a deliberately simpler adapter — no results parsing at all: its implementation returns a *single* result carrying the provider's entire HTML results page (the no-JS `html.duckduckgo.com` endpoint), a conscious deviation from the ranked title/URL/snippet shape, whose content the agent reads directly. The provider survey had flagged DuckDuckGo's keyless path (community-scraped HTML, ToS-gray) as not recommended; this decision consciously adopts it with the no-parsing simplification. **SearXNG is explicitly rejected** — the earlier SearXNG-adapter recommendation does not ship. Availability under Decision 62: all three bundled providers report `always` via `web_search_list_providers` (no host probes needed); additional keyed providers (Brave, Exa, …) remain configurable additions, not bundled. Amended by Decision 65 — Firecrawl, FreeSerp, and the qualifying keyless verticals (Wikipedia, Stack Exchange, Hacker News) join the bundled provider set. Amended again by Decision 66 — Tavily and Marginalia are removed. Amended post-implementation (streaming follow-up) — `web_search` annotations carry each snippet in full: the earlier 300-character per-snippet trim truncated DuckDuckGo's single raw-HTTP-body result to the `<head>` region (the agent never saw result markup), so the trim was removed and the tool result's global 30000-character cap is the only size guard. |

| 64 | `web_search` pagination in the provider interface | Partner: "We should also add support for pagination of results in the web search interface." Pagination joins the Decision 62 provider-common interface: each `web_search` call carries pagination state — page number or opaque next-page cursor, per provider — so the agent can step past the first page of results instead of re-querying with narrow terms. Parsed providers (Tavily, Marginalia per Decision 63) return the requested page of ranked title/URL/snippet results; the DuckDuckGo adapter's single-HTML-result shape (Decision 63) paginates by re-fetching the provider's results page for the requested page (its no-JS endpoint exposes next-page navigation), still returning the whole page as one result. The exact pagination vocabulary (cursor vs. page number, page size caps) is a builder call, as with the rest of the interface. |

| 65 | Provider set expanded: Firecrawl, FreeSerp, and keyless verticals | Partner: "Firecrawl, FreeSerp, Wikipedia, other verticals that meet the criteria." Three more providers join the bundled set of Decision 63: **Firecrawl** (keyless, no signup, per-IP daily cap; ranked title/URL/snippet results with pagination — the second full parsed general-web provider, backing Tavily up when its per-IP cap is exhausted); **FreeSerp** (keyless, own index — the survey's watchlist flag about the young single-vendor service is consciously adopted, as DuckDuckGo's ToS-gray flag was); and the **keyless verticals that meet the criteria** — official, keyless APIs with structured results mappable to the ranked shape: **Wikipedia** (named), plus **Stack Exchange** and **Hacker News** (Algolia) from the survey's qualifying set — topic-scoped providers whose results carry their scope annotation, selectable by name in the provider selector. All added providers report `always` via `web_search_list_providers` (no host probes); keyed configurable additions (Brave, Exa, …) remain non-bundled. Amended by Decision 66 — Firecrawl and FreeSerp are removed (the endpoints died). |
| 66 | Bundled `web_search` providers pruned to the keyless and alive | Partner: "Oof - anything dead or that requires auth has to go." Live-environment testing found the keyless landscape collapsed since the survey: api.tavily.com now 401s keyless requests (key-gated), api.firecrawl.dev/v1/search 400s without a key, the Marginalia public API is retired (404), and freeserp.com redirects to a 404. The four dead or key-gated adapters are deleted rather than carried as dormant code, leaving the bundled set as the keyless providers verified alive — DuckDuckGo, Wikipedia (now sending the descriptive User-Agent Wikimedia's policy requires), Stack Exchange, and Hacker News. `ISearchProvider.availability` keeps `missing-key` in its vocabulary for future keyed configurable additions; key wiring stays unbuilt until needed (the non-bundled policy is unchanged). |
| 78 | Binary web fetch + agent media-registry tools | Partner: "Let's add the ability to fetch binary attachments and be able to attach them to Discord messages." then "If not, we probably need a whole media_* set of tools. Media should also be able to have a file name and description attached to it." The Decision 35 deferral is lifted: `web_fetch` grows an optional `binary: true` mode that GETs the URL directly (30s timeout), refuses HTML/JSON responses (a web page — or an SPA catch-all — is text-mode content, not an attachable file), enforces the per-file cap (Decision 28's 24 MB) plus a shared 96 MB per-session total (`tryRegisterMedia`), and inserts an `IMediaRecord` under a generated media id with the response's content type, a filename derived from the URL path, and a seeded description carrying the source URL. Media records gain an optional `description`; every ingestion site seeds one (ChatTools, ComfyUiTools render/fetch paths). The registry is no longer insert-only: `media_list` lists every held record (id, filename, content type, size, source, description, combined budget), `media_describe` sets a record's filename and/or description, and `media_release` drops records by comma-separated ids or `all` to free budget. All three tools are gated `always`; held bytes stay session-scoped in the agent loop's registry and release when the run ends (Decision 48 consumption unchanged: bytes reach Discord only through `chat_reply` attachments, the LLM only via `llm_analyze_media` base64, workflows only via media bindings). Amended by Decision 79 — both modes also carry an optional agent-supplied `accept` HTTP header. |

| 79 | Agent-settable Accept header on `web_fetch` | Partner: "Can you make it so the agent can set the accepts headers?" Both `web_fetch` modes take an optional `accept` parameter holding an HTTP `Accept` header value, letting the agent drive content negotiation (e.g. `image/png`, `application/pdf`, `application/rdf+xml`). The value is validated before use — printable single-line text only (any control character, including CR/LF, is rejected to rule out header injection) and capped at 256 characters. Binary mode sends it verbatim on the direct fetch and omits the header entirely when the model supplies none (the server picks its default representation). Text mode overrides `WebContentService`'s hardcoded HTML-negotiation `Accept` through a new optional `WebContentFetchOptions`, whose default keeps the prior header verbatim; the extraction contract is unchanged (text mode still requires and extracts HTML). The `User-Agent` remains code-owned in every path. |

| 80 | Agent-loop iteration cap configurable | Partner: "Max iterations should be configurable, and I want to set it to 300." The loop's hardcoded `MAX_ITERATIONS = 8` becomes configuration: `bots[].llm.agentMaxIterations` (default 8), surfaced as `ConfigurationService.llmAgentMaxIterations` and read by `AgentLoopTask.process()` each run. The cap bounds LLM turns per conversational turn (Decision 10), not tool executions; hitting it emits the cap notice as before. |

| 67 | Agent final replies route through the chat-mode Discord transport (issue #47) | The loop's final answer passes through the same chat-mode output filters/splitter machinery (`DiscordMessageSplitFilter`, `DiscordCodeBlockSplitFilter` — the `LlmReplyService` surface) instead of a single raw `reply()`. A new `AgentReplyFormatting.breakIntoFinalReplies()` holds transport authority: the model MAY propose turn boundaries inline with a `<!-- musebot:turn-break -->` marker (documented in the system prompt; a lone `---` line is accepted as an alternate), but a proposal is only a suggestion — oversized or fence-unbalanced chunks are re-cut by the same filters, and the fence-aware hard-limit split at Discord's 2000-char limit is always enforced as the fallback for replies without proposals. Table and code formatting match the chat-mode path exactly because it IS the chat-mode path. Builder note: the number 67 was originally reserved by a web-crawl sketch; 81 is used for that decision instead (see `docs/adr/005-agent-web-crawl.md`). |

| 82 | Per-turn timeout + retry for agent-loop LLM POSTs (issue #49) | The undici ~300s default headers timeout hangs a queued agent task indefinitely during cold-model windows (llama.cpp `--sleep-idle-seconds 300`, Ollama `keep_alive`). Each turn POST is bounded by an `AbortController` at `bots[].llm.agentTurnTimeoutSeconds` (default 120; 0 disables) and failed turns retry `bots[].llm.agentTurnRetries` times (default 2) with a 3s backoff, retried only on timeout (`AbortError`), HTTP 5xx, or HTTP 429; other 4xx client errors are terminal, since the same body reproduces them. Config reads fresh per run via `ConfigurationService.llmAgentTurnTimeoutSeconds`/`llmAgentTurnRetries`, like the iteration cap (Decision 80). Decision number 82 follows the web-crawl primitives' 81 (the next free after this spec's 80). |

| 83 | Streamed agent turns (issue #51) | Agent turns previously POSTed non-streamed, so a long tool loop showed nothing until the final answer. With `bots[].llm.streamsResponse`, turns transport via a new `LlmClient.streamChatTurn()` (tools ride on the body; no native `tool_choice` per Decision 22's wire constraint) and render live through the same streaming pipeline chat mode uses (`LlmStreamingReplyService` + chat message factory): the answer is append-only across iterations into one self-editing reply, `DiscordMessageSplitFilter` continues into a fresh reply once the running message exceeds Discord's 2000-char limit mid-stream (chat-mode behavior), a final answer that already streamed is not re-posted (`finalDeliveredInline` skips `#replyFinal`, so break markers go unenforced on streamed finals — the cap notice and non-streamed finals keep the #47 transport), tool status lines (`🛠️ Running <tools>…`) are display-only `LlmStreamingReplyService.showStatus()` views substituted in place of the live tail (reasoning views stay chat-mode-only — post-implementation review); the next content flush rewrites the tail from the accumulated answer. Streamed `tool_calls` fragments (OpenAI `delta.tool_calls` convention) fold by index in `ToolWireAdapter.createStreamedToolCallAssembler` (first-fragment-wins ids/names, arguments accreted across deltas, `call_<index>` id fallback, non-streamed mapping shares the same `safeParseArguments`). Decision-82 parity: each attempt is bounded by `agentTurnTimeoutSeconds` (AbortController across fetch + drain) and invisible failures retry on the same budget; a failure after content became visible is terminal — retrying would resend text already on screen. When the retry budget exhausts with nothing rendered, `AgentStreamSetupError` surfaces and the task falls back to the non-streamed POST transport (Decision 82 hardening) for the rest of the session. Pacing, the whitespace/asterisk batch holds, and the always-flush done batch are ported unchanged from `LlmMessageTask`'s drain loop (agent turns hold pre-content: nothing renders until answer text starts)., reusing `DiscordConstants.MaxStreamingEditsPerSecond`. Decision number 83 follows 82. |

## Tool inventory

| Tool | Backing | Scoping / gate |
|------|---------|----------------|
| `web_fetch` (readable page text; optional `binary: true` downloads non-HTML/non-JSON files into the session media registry, returning a media id; optional `accept` HTTP header on both modes for content negotiation) | `WebContentService` for text; direct fetch for binary | always |
| `web_search` (web search via the configured providers; paginated) | common web-search provider interface (Decisions 62-65); bundled providers DuckDuckGo (returns its HTML results page as a single unparsed result) and keyless structured verticals (Wikipedia, Stack Exchange, Hacker News) (Decisions 63, 65, 66); pagination state carried per call (Decision 64); provider configuration home a builder call | always |
| `web_search_list_providers` (list available search providers) | the configured provider set behind the same interface (Decision 62); names and availability state, no secrets | always |
| `media_list` / `media_describe` / `media_release` | in-memory session media registry (Decision 48 held files; Decisions 78 budget guard and metadata) | always |
| `chat_channel_search` | Discord message paging | author-scoped to asker |
| `chat_read_recent` (the channel's last N messages) | Discord message paging (same surface as `chat_channel_search`); count via the fetch limit | bot's configured channels; fetch caps a builder call |
| `chat_read_since` (messages newer than a relative duration — last 5 minutes, hour, 1 day, etc.) | Discord message paging; the time boundary resolves to a timestamp-derived snowflake (Discord snowflakes embed their creation time) driving the `after` cursor | bot's configured channels; fetch caps a builder call |
| `chat_read_message` (sender + attachment info, attachment contents) | discord.js message fetch + attachment URL download (bytes held in memory, never written to disk) | bot's configured channels; downloads size-capped |
| `chat_read_channel` (a channel's metadata — name, type, topic, parent, position, slowmode) | discord.js channel fetch (defaults to the current channel; references by ID) | bot's configured channels; read-only |
| `chat_read_server` (a server's metadata) | discord.js guild fetch (name, ID, description, member count, roles, channel tree) | servers hosting the bot's configured channels; read-only |
| `chat_react` (emoji reaction on a referenced message) | existing `LlmEmojiReactionTask` (chat-mode precedent) | bot's configured channels; reactable-message bounds are a builder call |
| `chat_reply` (send the turn's reply; attachments optional) | reply service; optional media attachments carried in the call (files held in memory, like render output, Decision 48) | bot's configured channels; Discord attachment size/count limits |
| `memory_search` (ranked similarity) | existing memory DB; user-scoped vector query (Builder check) | LTM feature enabled; asker's consent |
| `memory_read` (fetch stored entries by ID) | memory DB / entry store alongside it (exact backing a builder call) | LTM feature enabled; asker's consent; author-scoped |
| `memory_create` (store a new entry in the asker's memory space) | memory DB write, author-scoped (Decision 40) | LTM feature enabled; asker's consent |
| `memory_update` (edit an entry's text) | memory DB write, own entries only (Decision 40) | LTM feature enabled; asker's consent |
| `memory_delete` (remove an entry) | memory DB write, own entries only (Decision 40) | LTM feature enabled; asker's consent |
| `skill_list` / front matter | SKILL.md front matter under `workflows/<botId>/skills/` (fallback `workflows/skills/`) | always |
| `skill_read` | full SKILL.md body | always |
| `skill_create` (write a new skill — SKILL.md name + markdown body) | skills-tree write under `workflows/<botId>/skills/` (fallback `workflows/skills/`); narrow, skills-dir-scoped, on the user-authorable Docker-mounted tree (Decisions 14, 38) | always (loader is empty-tolerant, Decision 19) |
| `skill_delete` (remove a skill pack) | deletes the pack from the same skills tree; readonly skills — the bundled default set at minimum, per-skill read-only marker a builder call — are rejected (Decision 38) | always; per-skill read-only guard |
| `skill_update` (edit a pack's body and/or front matter) | skills-tree write under `workflows/<botId>/skills/` (fallback `workflows/skills/`); readonly skills rejected like `skill_delete` (Decision 41) | always; per-skill read-only guard |
| `skill_search` (text matches across skill names, front matter, and bodies) | local search over the skills tree (exact shape a builder call) | always |
| `comfyui_list_workflows` (list locally saved workflows + bundled presets) | read-only workflow catalog read over the user-authorable `workflows/` tree plus `workflows/examples` (Decision 46) | ComfyUI configured |
| `comfyui_estimate` (estimated duration for a workflow) | heuristic: per-workflow averages of recent agent-submitted run durations plus queue-position arithmetic (Decisions 51-53); bookkeeping a builder call | ComfyUI configured; returns an explicit estimate range, not a guarantee |
| `comfyui_execute_workflow` (optional variation toggles — random prompt, prompt expansion, guidance scale, seed; optional media binding — a fetched attachment base64-inlined into a base64-load node input) | `ComfyUiClient` + `TaskQueue`; toggles apply `IWorkflowMutator` set to the enqueued render | ComfyUI configured; media features as available |
| `comfyui_create_workflow` (scaffold a Musebot workflow template) | workflow catalog write to the user-authorable, Docker-mounted `workflows/` tree (`workflows/<botId>/<featureType>/`, fallback `workflows/<featureType>/`); exact template contents a builder call (Decision 42) | ComfyUI configured |
| `comfyui_read_workflow` (fetch a catalog workflow's JSON) | workflow catalog read (Decision 42) | ComfyUI configured |
| `comfyui_update_workflow` (edit a catalog workflow) | workflow catalog write, workflows-tree-scoped (Decision 42) | ComfyUI configured; readonly guard (Decisions 43-44) |
| `comfyui_delete_workflow` (remove a catalog workflow) | deletes from the workflow catalog; readonly workflows — the bundled `workflows/examples` presets at minimum, per-workflow marker a builder call — are rejected (Decisions 43-44) | ComfyUI configured; per-workflow read-only guard |
| `comfyui_validate_workflow` (deep toggle: syntax-only vs structural dry-run) | local JSON parse; `/object_info`-driven structural checks (node classes, required inputs, enum/model-file validity, connection types, output indices) | ComfyUI configured |
| `comfyui_list_models` | ComfyUI model-file enums (`/object_info`) | ComfyUI configured |
| `llm_list_models` | LLM host catalogs (Ollama `/api/tags`, OpenAI-compatible `/models`) | always |
| `comfyui_list_nodes` | ComfyUI `GET /object_info` / `GET /object_info/{node_class}` node schemas | ComfyUI configured (data source for workflow authoring and the validate dry-run) |
| `file_mark_readonly` (one-way readonly lock on agent-authored files) | sets an immutable read-only marker on files the agent created — catalog workflows (require a successful run first) and skill packs; no undo; locked files join the Decision 38/43 guard (Decision 44) | always; lock provenance and run evidence a builder call |
| `comfyui_queue_status` (in-flight and pending render jobs) | ComfyUI HTTP API queue/history endpoints (same surface the client's `queuePrompt`/history polling drives) | ComfyUI configured |
| `comfyui_fetch_results` (completed job outputs by `prompt_id`) | ComfyUI HTTP API history endpoint (Decision 33's backing); output bytes held in memory, never written to disk (Decision 50) | ComfyUI configured |
| `comfyui_interrupt` (cancel the currently executing job) | `POST /interrupt` on the executing host (Decision 51) | ComfyUI configured; restricted to agent-submitted jobs |
| `comfyui_system_stats` (GPU, VRAM, queue depth, version) | ComfyUI `GET /system_stats` (Decision 52) | ComfyUI configured |
| `llm_subagent` | queued one-shot LLM generate task (`getLlmGenerateTask` + `TaskQueue`); no tools granted to the subagent; optional per-call model selection (Decision 45) | always |
| `llm_analyze_media` (vision on fetched image/video/audio attachments) | multimodal one-shot generate (`getLlmGenerateTask` + `TaskQueue`, media payload in request) | model declares the input modality (config wins) |

Final names/shape are the builder's; the inventory expresses *capability*. The
ComfyUI-facing subset is fixed by the partner (Decision 12): query models, query
nodes, refresh model listings, submit workflows, retrieve results — the tools
above map onto exactly that surface. Variation controls (Decision 23) surface
as `comfyui_execute_workflow` parameters rather than separate tools, and the listing
tools (Decision 25) carry the query-models, query-nodes, and
refresh-model-listings verbs explicitly, and `comfyui_queue_status` (Decision 33)
completes retrieve-results for in-flight jobs. Extended by Decisions 50-53:
`comfyui_fetch_results` completes retrieve-results for finished jobs as well,
`comfyui_interrupt` and `comfyui_system_stats` add job control and host
context beyond the fixed subset, and `comfyui_estimate` adds pre-submission
duration estimation (partner-adopted).

## Approaches

Three ways of building the ComfyUI tool surface were weighed against the
research (`docs/research/2026-11-17-agent-mode-options.md`):

- **A — Native direct-API tools (chosen).** Every ComfyUI capability is Musebot
  code: catalog discovery, execution via `ComfyUiClient`/`TaskQueue`, creation
  composed in memory from `/object_info` node schemas and submitted via
  `POST /prompt` — custom graphs are never persisted into `workflows/`
  (Decision 16).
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
  test; weakest fit for a deliberately limited first release.

Either way `LlmClient` gains the tools baseline: send `tools`, assemble streamed
`tool_calls` deltas (Ollama ≥0.8, llama.cpp), and replay tool-role turns.

## Builder check (2026-11-18)

A fresh builder review read this spec against the source. Resolutions recorded:

**Answered by the repo** (no partner input needed):

- Memory user-scoping: the schema already has it — `LlmChatMessageRecord.userId`
  (NOT NULL, indexed) with per-user consent (`UserConsent`), in the per-bot
  database `workflows/<botId>/txt2txt/memory.db`. `memory_search` scoping is
  feasible; it needs a new user-scoped vector query using the existing
  over-fetch/re-rank pattern. (Open item 4 resolved.)
- `web_fetch` verified: `WebContentService.fetchContent`/`fetchAll` (Readability,
  15s timeout), already used passively by `LlmMessageTask`. Caveat: HTML-only —
  it fetches pages, not binaries or PDFs.
- The tools baseline is a wire-layer extension, not a flag: `LlmRole` has no
  `tool` role, `ILlmRequest` takes no `tools`, `LlmStreamDelta` carries no
  `tool_calls`, and `LlmClient.#streamChunks` reads only `delta.content`.
- Mode touchpoints verified as described: `BotMode` lacks `agent`; the container
  selects client/help by mode in its constructor and again in the task
  factories; mention gating, typing, slash registration, and backfill resume
  are mode-agnostic in `BaseDiscordClient`.
- Workflow authoring has no precedent: `WorkflowService` has zero write/persist
  surface — creation is genuinely all-new code. With Decision 16 (no
  persistence) it stays that way: composition + submission only. Amended by
  Decision 42 — persistence arrived: `comfyui_create_workflow` scaffolds
  templates and the CRUD tools persist to the user-authorable tree.

**Builder's calls** (settled here so the partner can veto):

- LTM gate widened: `FeatureService` currently gates `LongTermMemory` on chat
  mode only; widen to include `BotMode.Agent`, reuse the `/memory` consent flow
  (mode-independent), and gate `memory_search` on the asker's consent (all `memory_` tools, Decision 40).
- Tool-capable model selection: extend `ILlmModelConfig` with a tool-capability
  declaration (mirrors the `inputModalities` config-wins pattern) probed via
  Ollama `/api/show` capabilities; agent features enable only when the model
  pool restricts to tool-capable entries. Hosts without tool calling are
  feature-gated out (research floors in Constraints).
- Mutator adapter (amended by Decision 23): mutators no longer run from direct
  tool calls — `comfyui_execute_workflow` attaches the selected variation mutators to
  the enqueued render task, which runs them like media-mode button tasks do.
  Toggles compose (e.g. random prompt then expansion), so the media-mode
  "exactly one mutator must match" selection does not apply: the agent task
  applies the selected mutators in a fixed order. `IWorkflowMutator.mutate(...)`
  still demands a `ButtonInteraction` but only reads the user display; loosen
  the interface or pass a minimal `{ userDisplay }` context from the agent task
  that enqueued the render.
- "That one" resolution (amended by Decision 23): variation toggles always
  operate on the graph the current call submits — repeating a variation means
  re-issuing the prior `comfyui_execute_workflow` arguments from the agent's own
  tool-call history, with no channel-wide prior-render targeting machinery.
  If a later release needs to re-render a generation the user points at
  retroactively, the hidden `state.json` attachment
  (`DiscordConstants.StateFileName`) remains the grounding hook.
- Serial-mode VRAM choreography: **superseded by Decision 21** — render
  segments are enqueued as ordinary ComfyUI tasks and never awaited from
  inside a queued agent turn, so no child task can deadlock behind a busy
  agent; the existing `ComfyUiBaseTask.preProcess` LLM-unload wait applies
  unchanged to each render segment, and local setups pay the model-reload
  cost per render exactly as chat/media interleaving does today.
- Context scoping: reuse channel-keyed `ContextService` and compression
  unchanged; author-scoping is a property of the search tools only.
- History breadth: search only channels the bot operates in
  (`discordChannels`/`channelsDisallowed` gating), author-filtered, paged.
- Generated media in context: attach files to the reply; the LLM context
  receives metadata (workflow, prompt, seed, sizes), not re-uploaded bytes.

**Partner questions:** reactive posture, web search/backend,
comfyui_create_workflow scope,
scope, conversation venue, and skill content ownership were all answered in
conversation (Decisions 13, 15, 16, 17, 18).

## Open items

1. ~~Workflow-creation mechanism~~ — resolved: native direct ComfyUI HTTP API (Approaches).
   Persistence posture resolved further by Decision 42 (template scaffold + CRUD).
2. ~~Web search backend~~ — resolved by partner: deferred for now (Decision 15);
   web fetch ships on `WebContentService`. Tavily is the recommended backend
   when search is revisited. Superseded by Decisions 62–66: `web_search` ships
   over the common provider interface with the keyless-and-alive bundled set
   (Decision 66).
3. ~~Host tool-calling support matrix~~ — resolved by research; floors recorded
   in Constraints; feeds `SupportedFeature` gating at runtime.
4. ~~Memory search per-user scoping~~ — resolved by builder check: schema has
   `LlmChatMessageRecord.userId` + consent; needs a user-scoped vector query
   (Builder check).
5. ~~Reactive-only posture (non-goals above)~~ — confirmed by partner: reactive only (Decision 13).
6. ~~Skill storage layout~~ — resolved by partner: `workflows/<botId>/skills/` (Decision 14).

## What's left to the builder

- System prompt shape for agent mode; how skills/mutations of tool sets surface in it.
- Tool-call ↔ `LlmClient` wire mapping (`tools` param, `tool_calls` handling, streaming).
- Interaction loop mechanics: the segment state machine (turn task → render
  segment → next turn task, with completion→re-enqueue triggers), the
  per-turn-task iteration cap, error surface for failed tools (Decision 22:
  cheap syntactic validation at every tool boundary, with deeper schema errors
  coming back from ComfyUI `/prompt` `node_errors`), how media
  attachments flow through the reply service.
- Surface additions (Decisions 42-54): workflow template scaffolding contents
  (42), per-workflow and per-skill read-only markers (43, 38),
  `file_mark_readonly` lock provenance and run evidence (44),
  `memory_create`/`memory_update`/`memory_delete` entry-store backing (40),
  `llm_subagent` per-call model validation (45), `comfyui_estimate` duration
  bookkeeping and averaging window (53), and the Decision 54 completion
  notification — a new agent turn carrying the finished media, the original
  message, and all original data, routed when a render segment completes.
- Slash-command surface for the new mode (if any), help text (`AgentHelpService`).
- Config surface (`bots[].mode: "agent"`; any agent-specific settings).
- Tests (Jest, co-located) and docs site updates under `docs/`.
