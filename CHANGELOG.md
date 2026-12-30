# Changelog

All notable changes to Musebot are documented in this file.

## [11.1.0] — 2026-12-30

### Added

- **Persistent web index and non-HTML web extraction.** Added `web_index_add`, `web_index_read`, `web_index_list`, `web_index_search`, and `web_index_remove` tools backed by a bot-scoped SQLite index shared with long-term memory (`workflows/<botId>/txt2txt/memory.db`). `web_fetch`, `web_crawl`, `web_search`, chat link fetches, and explicit index adds populate it; JSON, XML/RSS/Atom feeds, and plain text are extracted alongside HTML; indexed page content reaches the model as fenced untrusted data rather than a system message.
- **Agent context visibility and threshold compaction.** Added `context_status` and `context_compact`; before each LLM turn the agent compacts older large tool results and messages when usage reaches `llm.contextCompressionThreshold` of `maxContextChars` or the model context window, injecting a `context_compaction_reminder` envelope.
- **Scoped user preference tools.** Added `skill_user_preferences_read` and `skill_user_preferences_update`, storing per-user preferences as `<userId>.md` in a single `user-preferences` skill store.
- **Workflow search tool.** Added `comfyui_search_workflows` to recursively full-text search workflow JSON paths and contents with matching excerpts.
- **Agent thinking indicator.** Streaming agent turns now show a `🧠 Thinking…` status line while waiting for model output, alongside the existing tool execution status.
- **End-of-turn review prompt.** Agent turns are nudged to review reusable skills and user preferences at the end of a turn.

### Changed

- **Agent conversations are scoped to threads.** Each thread now owns its turn lock, job-event inbox and dispatch, job ownership and `taskqueue_list` results, scratchpad, and delivery-reminder tracking, while threads in the same parent channel continue to share the media store for remixing across conversations. Job settlements are delivered to the requesting thread only.
- **Richer user lookup.** `chat_lookup_user` now returns avatar, display avatar, guild avatar, default avatar, banner, guild banner, display banner, and avatar decoration URLs for members and users, and member-search lines include avatar URLs.
- **Structured tool-call replay.** Assistant tool calls are replayed with their structured call ids, and tool parsing rejects malformed/non-object arguments with actionable errors while suggesting the closest tool name for unknown calls.
- **Formatting and CI.** Added Prettier (`npm run format`, `npm run format:check`), formatted the repository, and split the pipeline `Lint` stage into separate ESLint and Prettier checks.

### Fixed

- **Agent turn timeouts now stop typing and notify the user.** A timed-out agent turn clears the typing indicator and posts a timeout notice instead of leaving the indicator running.
- **Model unloading happens at queue transitions.** Serial agent jobs and media tasks now transition models when the queue changes rather than in `preProcess`, avoiding model thrashing and stale unloads between queued jobs.
- **Agent mode hides the chat action bar.** Agent-mode replies no longer render the chat-mode action buttons.
- **Web content is fenced as untrusted data.** Web search/fetch/crawl context is delivered in untrusted code blocks rather than raw messages.
- **Job events no longer leak across threads.** Settlement events are queued, dispatched, and acknowledged per originating conversation, so sibling threads do not consume each other's events or attach results to the wrong thread.

### Documentation

- **Agent Mode documentation split into focused pages.** The monolithic agent page was divided into overview, configuration, how-it-works, tool reference, and tool-chaining pages, with the tool reference maintained in alphabetical order.

## [11.0.5] — 2026-12-26

### Added

- **Thread-aware channel tools.** Added `chat_list_threads` and optional `channel_id` targeting to `chat_channel_search`, `chat_read_recent`, `chat_read_since`, `chat_read_message`, and `chat_read_channel`, including threads under configured parent channels.
- **Restart slash command.** Added `/restart` for server owners and administrators to restart Musebot. The bot replies before exiting so Docker Compose or a process manager can bring it back.

### Fixed

- **ComfyUI renders no longer get stuck after finishing.** Each ComfyUI client now uses a unique client ID, WebSocket listeners are attached before queueing with early-event buffering, socket close/error and execution errors reject promptly, and `/history` polling recovers missed completion events.

## [11.0.4] — 2026-12-25

### Fixed

- **User requests are prioritized over background memory fills.** Memory embedding tasks now run at background priority (`TaskPriority.Background`), and the task queue starts on a promise microtask so tasks added in the same tick are sorted by priority before any is marked busy — chat/agent turns now run ahead of queued memory-fill tasks.
- **Job-settled events are delivered to the thread the request was made in.** Job owners now record the requesting conversation's channel id (`originChannelId`), and settled-job events are dispatched into that channel (the originating thread) instead of failing to fetch the origin message from the parent channel and falling through to a later turn's new thread.
- **Encoding tools accept byte arrays as input.** `encoding_base64`, `encoding_hex`, `encoding_url`, and `encoding_json` now accept `text` as either UTF-8 text or a byte array such as `{{ mediaStore.<id>.uint8array }}`, so held media like images can be base64- or hex-encoded directly. With `store: true`, large binary encodings bypass the 30,000-character inline limit and are stored in the channel media store.

### Documentation

- **Agent Mode is now linked and advertised in the documentation.** Added an Agent navbar entry, a landing-page feature card and action link, introduction and configuration reference coverage (including a new Agent Mode Settings section), and links from the user guide pages.
- **Agent Mode documentation was restructured.** All headings are now in title case, configuration keys are documented in concise tables, and the capability prose was cut back to cross-cutting behavior so the alphabetical 69-tool reference table is the single source of truth for individual tools.

## [11.0.0] — 2026-12-25

### Breaking Changes

- **`bots[].llm.embeddingInputLimit` was renamed to `bots[].llm.embeddingInputLimitChars`.** The embedding chunk-size option (in characters; default 2000) now carries its unit in the key name. The old `embeddingInputLimit` key is no longer read.

### Added

- **Agent mode (`bots[].mode: "agent"`).** Musebot can run as a tool-calling agent over any OpenAI-compatible LLM host. The loop streams turns through the shared Discord reply pipeline, enforces per-turn timeouts and retries (`bots[].agent.turnTimeoutSeconds`, `bots[].agent.turnRetries`), caps iterations (`bots[].agent.maxIterations`), compacts long context deterministically (`bots[].agent.maxContextChars`), injects recent channel messages (`bots[].agent.recentChannelMessages`), serializes turns per channel, and delivers settled background-job events as follow-up turns with dead-lettering (`bots[].agent.jobEvents.maxDeliveryAttempts`, `bots[].agent.jobEvents.retryDelaySeconds`). Failed LLM turns are reported back to the agent internally with a `turn_error` envelope so the loop can recover within the iteration cap instead of dropping the task silently.
- **Agent tool catalogue.** Chat tools (read, search, reply, edit, react, lookup — replies longer than Discord's 2000-character limit are split into consecutive messages and report every message id, attachments ride the final chunk, markdown tables are rendered into aligned text blocks before chunking, and oversized edits change the target message with the first part and send the remainder as new messages), consent-gated long-term memory tools, a channel-scoped scratchpad, a per-channel media store (`media_list`, `media_read`, `media_import`, `media_release`) that also holds oversized tool outputs, Mustache template tools, encoding and JSON tools, math and time helpers, ComfyUI workflow and render tools (the catalog names printed by `comfyui_list_workflows` resolve across the workflow tools with feature-relative and unique bare aliases tolerated, ambiguous matches list their candidate names, `comfyui_create_workflow` rejects path-like names and reloads the catalog, and `comfyui_validate_workflow` reports dangling non-output nodes and unknown catalog names), explicit task queue tools (`taskqueue_list`, `taskqueue_enqueue`, `taskqueue_remove`), skill pack tools, web fetch, crawl, and search with SSRF-guarded fetching and binary downloads, `llm_analyze_media` for audio, video, and image understanding, `llm_subagent`, and `file_mark_readonly` (locks a workflow JSON or skill pack read-only through the filesystem read-only attribute, `fs.chmod 0o444`, rather than `.readonly` marker files).
- **Per-response threads (agent mode).** Each agent-mode response runs in its own thread started on the triggering user message in guild channels. Streamed final answers, non-streamed final answers, and `chat_reply` all post inside the thread; workspace state stays keyed by the parent channel; follow-up turns in a thread reuse it; and threads are answered only when the bot is mentioned or replied to. DMs and channels that cannot host threads fall back to inline replies. Typing indicators also work inside threads, and unsupported channel types no longer loop the "Cannot stop a typing indicator while the task queue is active." warning.
- **Skill packs under `workflows/<botId>/txt2txt/skills/`.** Agent skill tools list, search, read, create, update, and delete markdown skill packs from the instance skills tree (fallback `workflows/txt2txt/skills/`). Skill packs are locked read-only through the filesystem read-only attribute on `SKILL.md` (set by `file_mark_readonly`). Music workflows name their skill pack in `$musebotDefaults.metadata.description`, and the bundled examples mirror the layout under `workflows/examples/composer/txt2txt/skills/`.
- **Workflow guidance metadata.** Workflow JSON files may carry a `$musebotDefaults.metadata` block (`description` string array, `bestFor`, `tags`, min/max ranges for cfg scale, steps, size, duration, and bpm, `samplerSettings`, `modelReleaseDate`, `sourceUrl`). `comfyui_list_workflows`, `comfyui_read_workflow`, `comfyui_workflow_metadata`, `comfyui_create_workflow`, and `comfyui_validate_workflow` expose and validate it. The bundled example workflows were refreshed with metadata, new music and video workflows, and an explicit-request-only FLUX.1 upscale/refine workflow.
- **Per-call Mustache escape (`parse_references`).** Every templated tool accepts a reserved `parse_references` boolean: setting it to `false` passes all arguments verbatim (no template expansion, and no unknown-reference errors from prose that contains braces), and the engine strips the flag before the tool runs. The existing per-tag backslash-double-brace escape and tool-level raw parameters remain.
- **New agent configuration.** `bots[].agent.*` now covers `maxIterations`, `turnTimeoutSeconds`, `turnRetries`, `recentChannelMessages`, `maxContextChars`, `destructiveToolRoleIds`, `writeToolRoleIds`, `excludedTools`, `mediaStore` limits (`maxObjectMegabytes`, `maxChannelMegabytes`, `maxEntriesPerChannel`, `maxTotalMegabytes`, `idleTtlMinutes`), `scratchpad` limits, `jobs.maxHistoryPerChannel`, and `jobEvents` retry settings.

### Fixed

- **Streamed reply views no longer hit the silent length clamp.** Oversized reasoning views split across the reply chain, status views are bounded to one message, and stale reply-chain messages are deleted when the chain shrinks; the factory clamp remains only as a safety net.

### Changed

- **Thread permissions documented.** `docs/musebot/01-discord.md` now lists `Create Public Threads` in the Bot Permissions checklist and explains that it and `Send Messages in Threads` are used by agent-mode per-response threads.
- **Bundled workflow example updates.** The Goliath preset's Ideogram text-to-image workflow was renamed `ideogram-4.6.json` (dropping the `1440p` suffix) with matching wording cleanup in its metadata description and latent node title.
- **Media vs agentic skill documentation.** `docs/agent/01-agent-mode.md` now contrasts how media-mode txt2music bots read sidecar `.md` prompt guides next to workflow files and how agentic bots read skill packs from the `txt2txt/skills` tree.

## [10.2.2] — 2026-12-06

### Fixed

- **Replies and JSON prompts no longer load attached image data into txt2 renders or embed it in the Prompt.dat state attachment.** When a reply carried its own image attachment — or a JSON prompt message included one — the message task fell through to a random txt2 workflow, which silently ignored the image, while the base64 payload was saved unconditionally into the render request, serialized into Prompt.dat, and copied through every subsequent button interaction — randomize, retry, expand prompt, guidance scale — into each new result's state file. Reply messages now route their own attachments the same way as direct image messages: contextual img2img when prompt text and the ContextualImg2Img feature allow, otherwise the image action rows. The render loop records image data only for contextual img2img interactions, and the interaction task clears any stale image from saved state before rendering any txt2 workflow, so previously polluted Prompt.dat files heal on their next use.
- **Reply interactions can no longer resolve to txt2music workflows.** The txt2 workflow picker previously drew from every txt2 feature except txt2txt for both plain messages and replies, but the music mutator is paired only with the plain message interaction, so a reply that resolved to a music workflow had no configured mutator and the interaction failed. Replies now pick from txt2audio, txt2img, and txt2vid, leaving music generation to plain (non-reply) messages.

## [10.2.1] — 2026-12-05

### Fixed

- **Media help documents video generation controls.** The media help article skipped its video section, so instances with txt2vid workflows generated video without any button-bar documentation: clicking Help never listed the retry, guidance scale, source, expand prompt, and randomize controls that video results present. The Video Generation section now appears directly after Image Generation and reuses the same action rows the runtime attaches to video results.

## [10.2.0] — 2026-12-02

### Added

- **Workflow skill files.** A workflow can carry an optional Markdown skill file next to its JSON (`<workflow-name>.md` alongside `<workflow-name>.json` under the `workflows/` tree); `WorkflowService` loads it as the workflow's `skillString`, and `MessageToMusicMutator` appends its guidance to song-prompt instructions. The per-model prompt guidance formerly embedded in the code was removed in favor of these files, unreadable skill files produce a warning instead of failing the workflow load, and the bundled music workflows (ACE-Step, MiniMax Music 3, YuE2) now ship skill files. `TimeSignature` values in song prompts are validated to the documented `4`, `3`, and `6`. Documented in the media docs.
- **Refreshed bundled workflow catalog.** New txt2music workflows for YuE2, YuE2 remastered, MiniMax Music 3, MiniMax Music 3 remastered, ACE-Step 1.5 SFT XL, and ACE-Step 1.5 SFT XL remastered (renamed from `ace-step-1.5-xl`); a new MiniMax H3 txt2vid workflow; txt2music duration bounds raised to 150–390 seconds; two-space JSON formatting normalized across the catalog; and refreshed bundled image workflow examples (wallpaperer, tallpaperer, Flux, DreamShaper, Pixel, and the shared img2img set).

### Fixed

- **Serial mode frees ComfyUI memory before child LLM tasks.** Child LLM tasks spawned by media tasks (e.g. expand-prompt jobs) skipped `comfyUiClient.free()` because their busy companion media channel was actually their own parent media task awaiting the child's result rather than rendering, so the previous render's models stayed resident in VRAM across every sequential LLM call. Child tasks now always free ComfyUI before calling the LLM — safe in serial mode, where no render can be in flight while a child LLM task runs.

## [10.1.4] — 2026-11-28

### Fixed

- **Queued tasks only defer model frees when they target the same resource.** The drain-time companion check treated every queued task on a channel family as blocking, regardless of which resource it would use — so on a shared-host setup, where both LLM and ComfyUI tasks share the same `GenerativeAI` channel names, a queued render kept the LLM model parked in VRAM for the entire render. Companion checks now look at each queued task's resource type and only defer a free when the queued task actually targets that resource (or has no recorded resource type, which is treated conservatively); `TaskQueue.hasChannelTaskMatching()` exposes the type-aware check.
- **No reply can exceed Discord's 2000-character message limit, so a long streamed response can no longer abort its task with `50035`.** Reply sends and edits now clamp their content to `DiscordConstants.ContentMaxLength` as a final guard in `DiscordChatMessageFactory`, logging the actual length and the beginning of the oversized content so the offending source can be traced. Previously, a single oversized message burned every retry of the task and ended in a visible error reply.
- **A retried streaming reply now replaces its earlier partial output instead of appending to it.** Task retries never ran the task's post-processing, so the streaming reply service kept its accumulated answer across attempts and the second attempt concatenated its fresh answer onto the first one while re-rendering reasoning into the same messages. Attempt starts now reset the accumulated content while keeping the existing reply messages as edit targets.
- **Reopened code blocks can no longer overflow the message limit or stall the trimmer.** The closing-fence path budgeted only the fence itself for appends that may also include a newline separator, so chunks of 1997–2000 characters ending inside a code block became exactly 2001 characters and Discord rejected them with `50035`; the close now budgets the separator and trims when the budget is already full. A split landing mid-line can also make a reopened fence's 'language tag' longer than the whole message budget; the trimmer treats a non-positive content budget as 'empty' instead of splitting forever, and the filter falls back to a bare ` ``` ` fence when the prefix would consume the entire limit.

## [10.1.2] — 2026-11-27

### Fixed

- **Task queues no longer free model memory while companion channels still hold queued tasks.** A task channel's post-processor freed its clients as soon as the channel's own queue emptied. On the streaming image-attachment flow the parent LLM channel drained right after the final streamed edit, while the child image-prompt generation task had just been queued on the child channel — the drain could unload the LLM model the child was about to run on. Channel post-processors now defer freeing until every companion channel (both parent and child channel variants) is empty, retrying naturally on subsequent queue passes.
- **A deleted reply message no longer sends the bot into an endless retry loop.** If the Discord reply message is deleted while a response is being written or streamed (any mid-stream edit, the final edit, or the attachment edit), Discord's `10008 Unknown Message` API error failed the task, which was then retried from scratch — regenerating the response, posting it into a conversation it no longer belongs to, and leaving the partially-edited message behind. All reply send/edit sites now translate that error into a `TerminalTaskError` that the task queue honors by marking the task dead immediately: no retries, no error reply, streaming state cleared as usual.
- **Context entries record their association metadata in the intended order.** The non-streaming reply path passed its `fromLlmMessage` arguments shifted, so the assistant's context entry recorded the user's message id as the associated user, the author id as the server, and the guild id as the associated message; the streaming path recorded the guild id as the associated message. Both call sites now pass the association arguments `(associated user, server, channel, associated message)` in the order the interface intends, matching how the emoji-reaction task does it, and `fromChatMessage` sets the association fields explicitly to null instead of omitting them behind a type cast.

## [10.1.1] — 2026-11-21

### Fixed

- **Serial mode no longer stalls or kills LLM responses from task-level cross-frees.** With the channel post-processor now hostname-scoped (10.1.0), task-level preProcess hooks were the remaining serial-mode interrupt: a queued render began with `llmClient.waitForModelUnload()`, which on Ollama and llama.cpp-router hosts unloads the model first (killing any in-flight streaming response) before polling for the unload, and on llama.cpp single hosts polls `/props` for `is_sleeping` in a `while(true)` loop that never yields while a response keeps streaming; conversely, every LLM task called `comfyUiClient.free()` before starting, clearing the ComfyUI pending queue even while another render was queued (incident 2026-11-21: image renders interrupted again). Media tasks now check the companion `GenerativeAI` channel through the new `TaskQueue.isChannelActive()` and simply wait for the LLM channel to drain instead of demanding an unload, and LLM tasks skip the ComfyUI `free()` while a render is in progress; `forceSerialAcrossHosts` channels and idle companion channels behave exactly as before.

## [10.1.0] — 2026-11-19

### Added

- New `llm.timeoutMinutes` config (default `0` — wait indefinitely) capping how long Musebot waits for a non-streamed LLM response. The cap applies per request to the OpenAI-compatible client and the Ollama lifecycle probes and is resolved per bot at startup. Defaults keep the wait-for-the-response behavior; set a positive value (e.g. `10`) to bound runaway generations host-side. Previously the cap was hard-coded to "no timeout"; before that undici's ~300 s default applied, which aborted long reasoning-model generations (see Fixed below). Documented in `docs/musebot/02-configuration.md` and `docs/chat/01-llm.md`.
- **Streaming reasoning view.** Streaming models that emit reasoning now show a "🤔 _Thinking…_" view while the model works: a fenced Markdown code block locked at a fixed height that holds the most recent reasoning as it streams — content grows downward into the box, then scrolls from the tail once reasoning exceeds the view — and is fully replaced by the answer once content starts flowing.
- New `llm.reasoningViewLines` config (default `25`) controlling how many lines of reasoning stay visible in the streaming "Thinking…" view; set `0` to disable the reasoning display entirely (no edits are spent on it). Documented in `docs/musebot/02-configuration.md`.
- LLM API error messages now include the provider's response body, so rejections (unknown model, bad auth, quota) show what the host actually returned.

### Fixed

- **LLM client now waits for non-streamed responses however long they take.** undici's default ~300 s headers/body timeouts abort non-streamed chat completions mid-generation (llama.cpp sends no response headers until the entire completion finishes), which turned any long reasoning-model generation into a wasted request plus an endless TaskQueue retry loop (incident 2026-11-19: 14 aborted attempts in ~75 minutes, each burning ~5 minutes of GPU time). The LLM client now issues requests through a dedicated undici Agent with `headersTimeout: 0, bodyTimeout: 0` — timeouts disabled for LLM calls only, no global dispatcher changes.
- **Streaming no longer crashes the bot when a host closes the connection mid-stream.** An upstream undici parser bug (nodejs/undici#5360, unpatched in 7.x and in Node 24's bundled undici) killed the process with an uncaught `AssertionError: assert(!this.paused)` whenever a streamed response's consumer stalled — for example on Discord's edit pacing — and the host then closed the socket. Musebot now bundles undici ^8.13.1 (where the assert was removed upstream), and streaming requests are issued through that same undici instance's `fetch`/`Agent` pair.
- **Discord file uploads no longer crash with "body must be a FormData created by this undici package instance".** Discord's REST library carries its own older undici copy, which rejected multipart bodies created by a newer undici when both copies load together (as in bundled builds). Musebot now installs its own undici `FormData` as the global at startup so uploaded multipart bodies are branded for the undici that sends them.
- **Long answers containing fenced code blocks no longer fail to edit ("Must be 2000 or fewer in length").** When a code block straddled a message-split boundary, reopening the fence on the continuation chunk pushed the edit past Discord's 2000-character limit; reopened fences are now length-guarded and trimmed to fit.
- Streaming answers now pace message edits to Discord's 5-edits-per-5-seconds limit, batching streamed chunks so fast-token models no longer trip Discord's rate limiting.
- **Serial mode no longer lets a ComfyUI render unload the LLM while a response streams.** In serial mode, LLM and ComfyUI tasks share merged `GenerativeAI_<hostname>` channels but run in parallel across different hosts, and when a media channel drained, `GenerativeAiChannelPostProcessor` freed both configured clients, including the LLM: on Ollama, `free()` unloads the model, which kills in-flight streaming responses (incident 2026-11-21: a ComfyUI image render unloaded Qwen mid-reasoning and failed the concurrent stream). The post-processor is now scoped to the drained channel's hostname and only frees the client hosted there; hostname-less channels (`forceSerialAcrossHosts`) still free both.

## [10.0.1] — 2026-10-20

### Fixed

- LLM requests now contain at most one `system` message, and it is always the first message: any additional context stored with the system role (such as context-window summaries) is merged into the leading system prompt. Some OpenAI-compatible providers reject or mishandle multiple system messages.

## [10.0.0] — 2026-10-08

### Breaking Changes

- **LLM configuration renamed from `ollama` to `llm`.** The top-level `ollama` config key on each bot has been replaced by `llm`, and its `hosts` are now objects (`{ "url": ..., "token"?, "isLocal"? }`) instead of plain URL strings — each host may carry its own API token for authenticated providers. See the [Migration Guide](docs/musebot/04-migration-v10.md) for step-by-step instructions.

### Added

- Support for **any OpenAI-compatible LLM provider** — Ollama, llama.cpp's `llama-server`, and hosted APIs — with per-host bearer tokens; chat and embedding requests now go through the standard OpenAI-compatible protocol (`/v1/chat/completions`, `/v1/embeddings`)
- New `llm.visionModels` config for declaring vision-capable models on non-Ollama hosts (Ollama hosts auto-detect vision from `/api/show` capabilities)
- Per-host lifecycle strategies auto-detected at startup by probing each host's flavor: **Ollama** (unload via `/api/generate` with `keep_alive: 0`, verified via `/api/ps`), **llama.cpp router** (unload via `POST /models/unload`, verified via `/models`), **llama.cpp single** (watches for `is_sleeping` in `/props`, requiring `--sleep-idle-seconds` server-side), and **none** for non-local generic hosts
- Model modality declarations: new `LlmModality` enum (text, image, video, audio) and optional per-model `inputModalities`/`outputModalities` arrays in `llm.models` entries (case-insensitive values, default `text`)
- Context window and vision auto-detection from OpenAI-compatible hosts: Musebot reads the model's `context_length` and `architecture.input_modalities` from the host's `/models` catalog (Ollama hosts continue using `/api/show`). A model with modalities declared in `llm.models` — or a manually configured `llm.contextWindow` — skips detection entirely

### Changed

- **Breaking:** removed the `llm.visionModels` setting. Vision capability is declared per model in `llm.models` entries whose `inputModalities` include `image`, or auto-detected from the host (Ollama `/api/show` capabilities; the `/models` catalog elsewhere); a startup warning fires when the removed key is still configured
- LLM host URLs now include the OpenAI-compatible base route (usually `/v1`) themselves; Musebot no longer injects it. The client appends only `/chat/completions` and `/embeddings` to the URL exactly as configured. Sample: `{ "url": "http://localhost:11434/v1" }`. Root URL hosts still work but warn at startup
- Long-term memory embedding inputs are no longer truncated: oversized inputs are split into chunks of a configurable size (`llm.embeddingInputLimit`, default 2000 characters), each chunk is embedded, and the chunk vectors are pooled (averaged) into the stored embedding of the conversation row

### Removed

- The `ollama` npm dependency — the bot talks to OpenAI-compatible hosts directly and no longer bundles the Ollama client SDK

### Fixed

- llama.cpp router hosts now detect model load state from OpenAI-style
  `/models` responses (`{ "data": [{ "id", "status" }] }`) in addition to the
  native `{ "models": [{ "model", "status" }] }` shape, so lifecycle unload
  verification works against OpenAI-compatible routers.

## [9.6.0] — 2026-08-28

### Fixed

- Long-term memory (LTM) backfill pagination no longer rescans the same window repeatedly (O(n²)): each page now advances by the page's oldest message instead of its newest, so a 250-message backfill issues ~3 fetches instead of ~15,000
- LTM catch-up no longer silently skips messages when more than one page is pending — it now walks backward from the newest message until it reaches the last stored memory, processing every message in between
- LTM retrieval quality on servers other than the newest: sqlite-vec's KNN limit was applied before server/model filters, letting other servers' memories consume the top-K slots; retrieval now over-fetches and re-ranks against the requesting server's rows
- `/memory forget` no longer fails for users with large histories (over SQLite's 32,766 bound-variable limit); vector deletion uses a subselect instead of a per-row parameter list
- `/memory remember` now acknowledges immediately ("I'll remember you.") and backfills in the background instead of blocking the slash-command interaction past its 15-minute token expiry
- Passive memory storage now honors channel gating: DMs, disallowed channels, and (when configured) channels outside the allow-list are no longer stored
- Multi-statement memory writes (store, re-embed, forget) are now transactional — a failed vector insert no longer leaves an orphaned row that permanently blocks re-storing that message
- Embedding model switches now migrate memories from _any_ previous model, not just the legacy empty-model marker; rows embedded under an older model no longer silently vanish from retrieval
- Memories are embedded from the full serialized conversation message (speaker, channel, timestamps, attachments, and more) instead of only the raw message text; existing databases are automatically re-embedded in batches on startup, and legacy insertion-time `createdAt` values are repaired from the message's actual timestamp
- Per-user message dedupe: the same Discord message can now be stored once per user during backfill (bot replies previously collided on a global unique index and were attributed to whichever user's backfill ran first)

### Added

- `OllamaClient.embedBatch` for batched embedding requests, used by the startup re-embed migration (batches of 32)
- Memory database schema revision handling: new `embeddingSource` column, per-user dedupe index migration, and paged re-embed of legacy rows — all automatic on first memory use
- Memory database is now closed cleanly on process shutdown (SIGINT/SIGTERM/exit)
- Shared Discord backfill utilities (`backfillUtilities.ts`) extracted from the memory command handler; dead null check removed from `hasMessage`

## [9.5.3] — 2026-08-28

### Added

- `logo.svg` rewritten by hand as vector primitives (circles, arcs, capsules, and gradients) replacing the 432 KB / 443-path VTracer auto-trace of `logo.jpg`; the file is now 15 KB, editable, and resolution-independent
- `scripts/generate-seo-images.mjs` generates every raster asset from `logo.svg` as the single source of truth — `logo.png` (1024×1024) and `docs/.vuepress/public/images/og-card.png` (1200×630 link-share card with the mark, wordmark, and tagline)
- `images:seo` npm script for regenerating those assets
- Open Graph and Twitter card metadata in `docs/.vuepress/config.ts` so shared links to the documentation site render a preview card

### Changed

- Docs and README now use `musebot.svg` instead of `musebot.jpg` for the site logo, hero image, and introduction header
- `musebot.ico` and the docs `favicon.ico` regenerated from the new mark (256/48/32/24/16 frames, alpha preserved), cropped to the logo's ink box so it fills the icon frame instead of sitting inside the SVG's transparent margin, with a light sharpening pass on the sub-48 frames to keep the eyes defined
- Release pipeline bundles `musebot.svg` alongside `musebot.png` in the Linux and Windows distributables instead of `musebot.jpg`
- Discord release announcement attaches `logo.png` instead of `logo.jpg` (Discord will not render an SVG embed attachment)
- `eslint.config.ts` ignores `scripts/`, matching the existing treatment of `.gitlab-ci/` — both hold standalone Node scripts outside the TypeScript project

### Removed

- `logo.jpg`, `logo.afdesign`, and `logo.afphoto` — the raster original and its Affinity sources are superseded by `logo.svg`
- `docs/images/musebot.jpg` and `docs/.vuepress/public/images/musebot.jpg`

## [9.5.2] — 2026-08-25

### Fixed

- Context compression no longer calls Ollama's `/api/tokenize` endpoint, which does not exist in any released Ollama version (only in unmerged PR #16820) — every `compressIfNeeded` call was 404'ing, making context compression dead code in production. Token counts are now estimated from a chars-per-token ratio calibrated against `prompt_eval_count` returned on each `ChatResponse`, threaded through `OllamaMessageTask` into `compressIfNeeded`. This also removes the `ollamaHosts[0]` bypass — no more raw `fetch` outside `OllamaClient`

## [9.5.1] — 2026-08-25

### Fixed

- Context compression now runs **before** the context is read for each Ollama request (`OllamaMessageTask.process`), closing a gap where a response completing just under the 75% threshold left the next request vulnerable to mid-generation context overflow — when prompt + generated tokens exceeded `num_ctx`, Ollama's context-shift checkpoint paused the HTTP stream indefinitely with no error or timeout, silently freezing the bot while the server kept inferencing
- Added unit tests for `OllamaMessageTask` asserting pre-request compression ordering (non-stream and stream paths)

## [9.5.0] — 2026-08-25

### Added

- Automatic context compression for chat-mode bots: when the token count of a channel's conversation exceeds a configurable threshold of the model's context window, Musebot summarizes the conversation into a compact replacement message via the same LLM, preserving the system prompt and channel topic
- Chunked map-reduce summarization: when the conversation to compress exceeds the context window, it is split into window-sized chunks, each summarized individually, then combined into a final summary; if the combined summaries still exceed the window, the oldest chunk summaries are dropped to fit
- `ollamaContextWindow` and `ollamaContextCompressionThreshold` optional config settings under `ollama` in `config.jsonc` — when `contextWindow` is unset, Musebot queries Ollama's `/api/show` for the model's `context_length`, falling back to 4096 if that fails
- `ContextCompressionService` lazy singleton with tokenization via Ollama's `/api/tokenize` endpoint (direct fetch), per-channel compression granularity, and best-effort error handling that never breaks chat
- `isSummary` field on `ContextMessage` to mark generated summary messages; `fromSummary` factory method on `IContextMessageFactory`
- `getConversationMessages` and `replaceChannelContext` methods on `IContextService` / `ContextService` for compression-aware context management
- `model` getter on `OllamaClient` exposing the selected model name
- Unit tests for `ContextCompressionService` (10 tests) and `ContextService` (12 tests covering channel isolation, DM context retrieval, summary handling, and replacement)
- Configuration tests for `ollamaContextWindow` (default null, configured value) and `ollamaContextCompressionThreshold` (default 0.75, configured value)
- Context Compression documentation in `docs/chat/01-ollama.md`

### Changed

- `ContextService.getContextByChannelId` now allows `isPrivate` messages when their `channelId` matches the requested channel, enabling DM conversation history to be retrieved within its own channel while maintaining isolation from other channels and the system-prompt path
- `config.example.jsonc` rewritten with consistent 2-space indentation

### Fixed

- Private (DM) messages were excluded entirely from `getContextByChannelId` by the `!isPrivate` filter, causing DM history to never be retrieved — each DM message was a fresh conversation with no history
- `OllamaGenerateTask` and `OllamaGenerateStructuredTask` log messages now interpolate the prompt into the message string instead of passing it as a separate logger argument, so multi-line prompts appear fully on the prefixed log line

## [9.4.0] — 2026-07-26

### Added

- Two-stage LLM-driven song prompt generation for `MessageToMusicMutator`: the prompt type (lyrical vs. instrumental) is determined first and fed into the metadata generation step, ensuring lyrics are produced when the song is lyrical
- ACE Step v1.5 prompt guide distilled into the `SongPromptTypeRequestType` and `SongPromptMetadataRequestType` structured request schemas — tag dimensions (genre, emotion, instruments, timbre, vocal characteristics, production style, era), bracket-only section labels, performance/vocal/energy tags, BPM/key/time-signature guidance
- `.editorconfig` enforcing UTF-8, LF line endings, 2-space indentation, trailing newline, and trimmed whitespace across the codebase
- `.gitattributes` normalizing line endings to LF on commit
- `Manage Messages` permission and `applications.commands` slash-command scope documented in `docs/musebot/01-discord.md`
- Unit tests for `MessageToMusicMutator` (32 tests), `JsonMutator` (17 tests), `ComfyUiMessageTask` (18 tests), and `ComfyUiInteractionTask` (12 tests)

### Changed

- Repository files converted from CRLF to LF line endings and 4-space to 2-space indentation (TS/JS/JSON/JSONC); Markdown files converted to LF only, preserving trailing whitespace
- `MessageToMusicMutator` only invokes the LLM for song prompt type when the user prompt lacks tags or lyrics
- `SongPromptType` enum and structured request schemas strengthened to default to lyrical output unless an instrumental is explicitly requested

### Fixed

- `IWorkflowMutator.mutate()` return type widened to `Promise<SerializableRenderRequest | null>` and `JsonMutator.mutate()` return type annotation updated to match, resolving a type error where `JsonMutator` returns `null` on JSON parse failure
- `ComfyUiMessageTask` null-check ordering: `mutate()` result is now checked for `null` before dereferencing `renderRequest.workflow`, preventing a crash when `JsonMutator` rejects invalid JSON
- `ComfyUiInteractionTask` missing null check: added `if (renderRequest === null) continue;` before dereferencing the mutator result, preventing a crash on null mutation results

## [9.3.0] — 2026-06-30

### Added

- Optional long-term memory (LTM) for chat-mode bots via SQLite + sqlite-vec vector embeddings — memories are stored as `LlmChatMessage` objects with embeddings from a configurable `ollama.embeddingModel`, retrieved as the top-K most similar server-scoped memories and injected as system messages before each response
- Opt-in per-user consent for LTM with `/memory remember` (opts in and backfills message history from all accessible text channels across all servers) and `/memory forget` (permanently deletes all stored memories globally) slash commands, gated on `LongTermMemory` feature detection
- Passive listening stores messages from opted-in users across all channels (even where the bot does not respond), with bot responses attributed to the triggering user for consent and deletion
- Backfill resume, startup catch-up, and message deduplication — interrupted backfills resume on restart, missed messages are caught up by timestamp, and a unique `discordMessageId` index prevents duplicate storage
- Embedding model tracked per memory with automatic re-embedding on model change to prevent cross-model vector space mismatch
- Embedding calls routed through the task queue via `OllamaEmbedTask` to avoid VRAM contention with Ollama LLM tasks on the same host
- Vision capability auto-detected from configured models; image attachments passed to vision-capable models during chat, and image interpretations stored in long-term memory
- Web link content extraction — URLs in messages are fetched via Readability and injected as context before replying; extracted text stored as `web` attachments in LTM
- Long-term memory section in the in-bot chat help article, describing LTM and the `/memory` slash commands
- Long-Term Memory documentation page (`docs/chat/02-long-term-memory.md`) wired into the VuePress sidebar
- ADR 004: Long-Term Memory via Vector Embeddings
- GitHub repo link, vision, and web link features highlighted in README; model examples updated to `gemma4:12b`

### Changed

- LLM context now sends structured `LlmChatMessage` JSON (username, display name, user ID, bot flag, message, datetime, roles, channel/thread/server info, mentions) instead of a plain `displayName: message` string; `ContextMessage.timestamp` uses the Discord message `createdAt` rather than processing time
- `guidanceScaleInterval` moved from top-level `IBotConfig` to `comfyUi.guidanceScaleInterval` (optional, defaults to `0.5`)
- `WebContentService` replaced jsdom with linkedom for pkg binary compatibility, removing 45 transitive packages
- `IChatMessageFilter` split into `IOutputChatMessageFilter` and new `IInputChatMessageFilter` for pre-LLM prompt augmentation

### Fixed

- sqlite-vec extension loading in pkg binary — the `vec0` native library is extracted to a temp file and loaded with an explicit `sqlite3_vec_init` entry point since SQLite's `loadExtension` cannot read from pkg's virtual snapshot filesystem
- Per-process singleton temp path for the sqlite-vec extension to avoid multi-instance collisions
- sqlite-vec KNN query: removed `LIMIT` clause conflicting with the `k=?` constraint; relational `rowid` captured before `vec` insert to avoid `last_insert_rowid` returning the `vec0` table's rowid
- Memory database path scoped per bot instance (`workflows/{botId}/txt2txt/memory.db`)
- Vision interpretation skipped for already-stored messages to prevent backfill stalls
- pkg snapshot missing `drizzle-orm` submodules; `allowScripts` added for native addon packages

## [9.2.1] — 2026-06-27

### Added

- Configurable ComfyUI render timeout (`comfyUi.timeoutMinutes`) aborts and interrupts the workflow when a render exceeds the time limit (default 30 minutes)

## [9.2.0] — 2026-06-27

### Added

- Message filter pipeline for chat processing (`IChatMessageFilter`) with streaming-aware filters that skip processing until the final chunk
- `DiscordCodeBlockSplitFilter` closes and re-opens code fences split across multiple Discord messages
- `DiscordMessageSplitFilter` splits content at Discord's 2000-char limit, preserving attachments on the last message
- `DiscordCodeBlockExtractFilter` extracts code blocks into file attachments with LLM-generated filenames
- `DiscordAttachmentFilter` caps attachments at Discord's 10-file limit
- `DiscordMarkdownTableFilter` wraps markdown tables in preformatted text blocks with word-wrapped, consistent-width columns

### Changed

- `ShowSource` button render request length gate removed now that prompts are stored in a sidecar `.dat` file
- `OllamaMessageTask` inline image-prompt generation extracted into a dependent child `OllamaGenerateTask` with `onSuccess`/`onFailure` callbacks
- Full message context passed to code block filename generation prompt
- `Prompt.dat` state file attachment skipped in chat mode
- `ComfyUiAttachmentTask` preserves existing attachments on edit and skips when at the attachment limit

### Fixed

- `splitText` infinite loop on newline at buffer start; code fence constant made private
- Duplicate `ComfyUiAttachmentTask` execution caused by concurrent `TaskQueue.#processQueue()` calls picking up the same `Idle` task — tasks are now marked `Busy` before `preProcess()`, closing the race window

## [9.1.0] — 2026-06-25

### Added

- Child tasks now support an `onFailure` callback so parent tasks can react to child task failures, replacing the dead `isChild` parameter on `IGlobalServiceContainer.getTaskChannelPostProcessor`
- `CHILD_TASK_CHANNEL_SUFFIX` constant extracted for child task channel naming
- `ShowSource` (`{ }`) button now appears on audio (txt2music/txt2audio) action rows, not just image/video
- JSDoc on `trimTrailingJsonContent`

### Changed

- VRAM reclamation now polls Ollama model unload status (using `taskRetryDelayMilliseconds`) instead of gating on a `minVramFreeRatio` ratio, removing the abort iteration limit
- VRAM config consolidated to a single `minVramFreeRatio` key (removed from docs, example config, and mock container after the polling approach replaced it)
- Structured JSON parsing prefers `response.response` over `response.thinking`, then restores original reasoning-content preference as a fallback
- State file attachment renamed from `SerializableRenderRequest.json` to `Prompt.dat` — the `.dat` extension hides Discord's built-in code-block preview while keeping the content as parseable JSON
- `SerializableRenderRequest` is now stored in a dedicated JSON attachment on media responses
- `ShowSource` button only renders when the JSON render request fits within a single Discord message (2000 chars)
- `ActionRowBuilderFactory` simplified to use nullish coalescing (`??=`) and `Array.includes`

### Fixed

- Structured LLM responses now have trailing non-JSON content trimmed, and raw control characters in JSON string values are escaped before parsing
- `TaskChannel` sort moved to a separate statement, removing the `@typescript-eslint/unbound-method` eslint-disable directive
- Stale eslint-disable directives removed from workflow mutators
- VRAM reclamation hardened to prevent ACE-Step hang in serial mode
- Successful VRAM reclamation now logged in Ollama and ComfyUI `free()`

## [9.0.12] — 2026-06-19

### Changed

- Media channel thread title simplified from "Musebot {version} Release" to "Musebot {version}".

## [9.0.11] — 2026-06-19

### Changed

- Release CI job no longer attaches zip archives to the Discord media channel post (they exceeded webhook upload limits). The post now includes only the changelog embed and `logo.jpg`. Release archives can be attached manually as a comment. Removed the `zip` dependency and `before_script` install step.

## [9.0.10] — 2026-06-19

### Fixed

- Changelog extraction now uses line-by-line parsing instead of a single multiline regex, resolving an issue where the changelog entry could not be found for the current release version in CI.

## [9.0.9] — 2026-06-19

### Fixed

- Release CI job now sets `thread_name` when posting to the Discord media channel (required for forum channels).

## [9.0.8] — 2026-06-19

### Fixed

- Release CI job now reads `logo.jpg` from the project root for the Discord media channel embed image, instead of looking for it inside the extracted artifact directory.

## [9.0.6] — 2026-06-19

### Changed

- Release CI job now creates zip archives matching GitLab artifact path layout (`build/dist/linux/...`, `build/dist/windows/...`) using `zip`, replacing the GitLab API download approach.

## [9.0.5] — 2026-06-19

### Changed

- Release CI job now downloads GitLab artifact zips directly via the API instead of re-zipping extracted directories. Removes the `zip` dependency and `before_script` install step.

## [9.0.4] — 2026-06-19

### Fixed

- Release CI job now installs `zip` via `before_script` — the `node:24` Docker image does not include `zip` by default, causing the release script to fail when creating archives

## [9.0.3] — 2026-06-19

### Added

- GitLab CI release pipeline — tagging a release now automatically publishes to a Discord media channel (with Windows and Linux release archives, `logo.jpg` preview, and changelog embed) and a Discord release news channel (with a "Musebot {version} Released!" embed). Requires `DISCORD_MEDIA_WEBHOOK` and `DISCORD_NEWS_WEBHOOK` CI/CD variables.
- `CHANGELOG.md` is now included in both Windows and Linux release archives.

## [9.0.2] — 2026-06-17

### Added

- `getMediaAttachments` method to `IAttachmentService`, `IReplyService`, `DiscordAttachmentService`, and `DiscordReplyService` — returns attachments matching image, audio, and video content types (`jpeg`, `jpg`, `png`, `webp`, `mp3`, `mp4`)

### Fixed

- "Show Source" (`{ }`) button no longer loops indefinitely with a typing indicator when used on a video response. `ShowDescriptionTask` now retrieves all media attachments instead of image-only attachments, so video responses (`video/mp4`) are included and their JSON render request is extracted and sent successfully

## [9.0.1] — 2025-06-13

### Changed

- Marked `readonly` on private members in `ChatHelpService` that are only assigned in the constructor
- Removed unnecessary `as` typecasts in `mockBotServiceContainer` (`IGlobalConfiguration`, `IConfigurationService`, `IParallelizationStrategy`)
- Removed `isChild` parameter from `IGlobalServiceContainer.getTaskChannelPostProcessor` — it was declared in the interface but never passed or used by any caller
- `BotServiceContainer.getTaskChannelPostProcessor` now accepts `isChild` per the `IBotServiceContainer` interface signature (currently unused, marked with eslint-disable)
- Consolidated `comfyUiOllamaPrompts` config property into `multiModal.randomPrompts` — the old top-level `comfyUiOllamaPrompts` key on `IBotConfig` has been removed in favor of `multiModal.randomPrompts`
- Consolidated `discord` config property into `chatApis.discord` — the old top-level `discord` key on `IBotConfig` has been removed; `channelsDisallowed` is now under `chatApis.discord`; `chatApis` is now required (non-optional)

### Removed

- Duplicated `getWorkflowMutator` method from `GlobalServiceContainer` and `IGlobalServiceContainer` — the canonical implementation lives on `BotServiceContainer` / `IBotServiceContainer`
- Unused imports from `GlobalServiceContainer` (`BotInteraction`, `getRandomArrayEntry`, all workflow mutator imports, `IWorkflow`, `IWorkflowMutator`)

### Fixed

- Invalid docs link in `README.md` (`docs/Musebot.md` → `docs/introduction.md`)

## [9.0.0] — 2025-06-12

### Breaking Changes

- **Configuration format changed from `.env` to `config.jsonc`.** Environment variable support (`.env` / `dotenv`) has been removed entirely. All configuration is now done via `config.jsonc` (or `config.json`), which supports JSON with comments. See the [Migration Guide](docs/musebot/03-migration-from-env-to-jsonc.md) for details.
- **Multi-bot support.** The configuration now supports an array of bot instances, each with its own Discord token, channels, Ollama hosts, ComfyUI hosts, and system prompt. A single Musebot process can run multiple bots simultaneously.
- **License changed to AGPL-3.0.** The proprietary XCJS license has been replaced with the GNU Affero General Public License v3.0.

### Added

- `config.jsonc` / `config.json` based configuration system with `ConfigurationService` and `ConfigLoader`
- `IBotConfig`, `IGlobalConfiguration`, and `IConfigurationService` interfaces
- Multi-bot support via `BotServiceContainer` — each bot gets its own service container with isolated configuration
- `config.example.jsonc` with full schema documentation and comments
- ADR documents: [001-multi-instance-support](docs/adr/001-multi-instance-support.md), [002-config-format-compatibility](docs/adr/002-config-format-compatibility.md), [003-drop-env-support](docs/adr/003-drop-env-support.md)
- `FeatureService` unit tests
- `ConfigurationService` unit tests (401 lines)
- `mockBotServiceContainer` test utility
- System prompt now accepts either a `string` or `string[]` (multi-line arrays)
- `botId` included in logger output for multi-bot identification
- JSON config settings logged to console on startup
- `CHANGELOG.md`

### Changed

- **Configuration system overhauled:** `IEnvironmentSettings` / `EnvironmentSettings` replaced by `IConfigurationService` / `ConfigurationService`
- `ServiceContainer` renamed to `BotServiceContainer` (per-bot); new `GlobalServiceContainer` manages cross-bot concerns
- `WorkflowService` and task factories refactored to use `BotServiceContainer`
- `docker-compose.yml` now mounts `config.jsonc` instead of `.env`
- `.gitlab-ci.yml` simplified workflow copy to `cp -rf workflows/examples build/pkg/workflows` instead of per-file copies
- `.gitlab-ci.yml` now copies `config.example.jsonc` and `LICENSE` (instead of `config.jsonc` and `LICENSE.md`)
- Workflows directory reorganized: `workflows/production/` renamed to `workflows/examples/`
- Archived workflow files removed from `workflows/examples/`
- Root `README.md` rewritten with comprehensive documentation
- Documentation updated throughout to reference `config.jsonc` instead of `.env`
- ADR 002 status changed to "Superseded by ADR 003"
- ADR 003 status changed to "Accepted"

### Removed

- `.env.example` file
- `.env` / `dotenv` support (`EnvironmentSettings`, `EnvironmentKey`, related tests)
- `BotFunction` enum (replaced by `BotMode`)
- `mockServiceContainer` test utility (replaced by `mockBotServiceContainer`)
- Continue Dev configuration files (`.continue/`)
- Archived workflow files from `workflows/examples/`
- Deprecated video workflows
- `LICENSE.md` (proprietary XCJS license)

### Fixed

- JSON5/JSONC import corrected
- Type issues resolved across service layer
- Button labels restored
- Documentation syntax corrections
- ESLint and code quality issues resolved
- `WorkflowNotFoundError` when clicking Randomize (or other interaction buttons) on a result whose `SerializableRenderRequest.workflow` was `undefined`. The fallback path in `ComfyUiInteractionTask` now sets `workflow` on the new render request, and mutators (`RandomPromptMutator`, `ExpandPromptMutator`, `GuidanceScaleMutator`) now explicitly set `mutatedRequest.workflow` to guard against stale or missing values
