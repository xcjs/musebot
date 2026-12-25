# Agent Mode

Agent mode turns Musebot into a Discord-based agent harness: an LLM loop that
decides when to call tools, with a deliberately limited, closed tool registry.

Enable it per bot in `config.jsonc`:

```jsonc
"mode": "agent"
```

Agent-mode settings are grouped under `bots[].agent.*` (per bot, alongside
`bots[].llm` / `bots[].comfyUi`). The loop's iteration cap is configurable via
`bots[].agent.maxIterations` (maximum LLM turns per conversational turn;
default 8 iterations). Each LLM turn is bounded by
`bots[].agent.turnTimeoutSeconds` (default 120 seconds; 0 disables) and failed
turns retry `bots[].agent.turnRetries` times (default 2 retries) on timeout,
HTTP 5xx, or HTTP 429 with a short backoff —
other client errors (4xx) fail
the turn immediately. When the retry budget is exhausted (or a 4xx aborts the
turn), the loop notifies the agent internally with a `turn_error` envelope —
nothing is posted to the channel — and the next turn continues within the
iteration cap, so the agent can re-issue the call or answer around the
failure. This keeps a cold model window (llama.cpp
`--sleep-idle-seconds`, Ollama `keep_alive`) from hanging a queued task
indefinitely.

Additional per-bot hardening settings under `bots[].agent.*`:
`recentChannelMessages` (default 10; 0 disables) injects a bounded
`recent_channel` context envelope of recent messages before each normal turn;
`maxContextChars` (default 80000; roughly 4 characters per token) triggers
deterministic compaction of the oldest large non-system messages/envelopes
when the serialized context exceeds the budget; `destructiveToolRoleIds`
(default `[]` = unrestricted) restricts tools marked destructive to callers
holding one of those guild roles; `writeToolRoleIds` (default `[]` =
unrestricted) restricts create/update tools marked write; and `excludedTools`
(default `[]`) removes named tools from the registry. Scratchpad notes are
channel-scoped in-memory state shared across turns and async job follow-ups
(process lifetime; restart clears them) with cleanup nudges showing usage and
largest/oldest keys. Multiple near-simultaneous job settlements are coalesced
into one follow-up event turn per channel; drained job events are acknowledged
only after a turn completes, so failed turns leave them pending for retry.
Follow-up event turns include a `job_request` envelope with the original user
request. Side-effect-free read tools marked parallel-safe run concurrently when
called consecutively in one assistant turn, with results appended in original
order. Workflow listings include capability metadata (title/about, Handlebars
placeholders, and sidecar skill summary). `web_fetch` (text and binary)
validates every redirect hop through the shared SSRF guard. Agent tasks for the
same channel serialize through a per-channel lock, so shared media-store,
scratchpad, and workflow state cannot race. Failed job-event follow-up turns
retry with `bots[].agent.jobEvents.retryDelaySeconds` (default 30 seconds) and
are moved to a per-channel dead-letter queue for inspection after
`bots[].agent.jobEvents.maxDeliveryAttempts` attempts (default 3; 0 =
unlimited).

With `bots[].llm.streamsResponse` enabled, agent turns render live through the
same streaming path chat mode uses: the answer appends across tool iterations
into one self-editing reply (a fresh reply starts once Discord's message limit
is exceeded), and a `🛠️ Running <tool>…` status line appears while tools execute. A final
answer that already streamed is not reposted. If the stream fails before
anything is visible, the turn falls back to the non-streamed transport (with
its timeout/retry hardening); failures after content is on screen are
reported as errors rather than retried. Streaming changes only how text
arrives — renders are still queue-native task segments.

## What the agent can do

- **Chat** — reply in its configured channels (reaction/mention gated exactly
  like chat mode).
- **Read its channel** — search your own messages (`chat_channel_search`),
  fetch recent traffic (`chat_read_recent`, `chat_read_since`), read the message
  it was asked about (`chat_read_message` — sender info, attachment metadata,
  and the attachment contents held in memory), inspect channel/server
  metadata (`chat_read_channel`, `chat_read_server`), look up or search server
  members (`chat_lookup_user`), list server custom emojis for reactions
  (`chat_list_emojis`), and edit messages the bot itself sent
  (`chat_edit_message`).
- **Web** — `web_fetch` (readable page text — or, with `binary: true`, download a
  non-HTML/non-JSON file into the session media registry and get back a media
  id; both modes take an optional `accept` HTTP header for content
  negotiation) and `web_search` across the bundled providers (the
  Wikipedia / Stack Exchange / Hacker News verticals; see
  `web_search_list_providers`). Pagination supported. Text outputs longer than
  30,000 characters (`web_fetch` text, `web_crawl`, `web_search`) are stored in
  full in the channel media store and returned as a leading excerpt plus a
  media id and `{{ mediaStore.<id>.text }}` reference.
- **Media registry** — a persistent in-memory per-channel media store shared
  across users in that bot+channel for the process lifetime (never written to
  disk; cleared on restart). Everything the agent holds — fetched attachments,
  web downloads, render outputs, imported text/binary objects — is stored as
  bytes with filename/content-type metadata under autoincrementing integer ids.
  `media_list` (ids, metadata, sizes, limits, cleanup candidates),
  `media_describe` (set a record's filename/description), `media_import` (store
  UTF-8 text or decoded base64/hex data), and `media_release` (drop records to
  free budget; pinned job inputs are refused) operate on it; add/read results
  include a cleanup nudge. Limits live under `bots[].agent.mediaStore.*`
  (`maxObjectMegabytes` in megabytes, default 24 MB; `maxChannelMegabytes`
  default 96 MB; `maxEntriesPerChannel` default 100 entries;
  `maxTotalMegabytes` default 384 MB; `idleTtlMinutes` default 1440 minutes).
  Registry media is what `chat_reply`
  attaches, `llm_analyze_media` inspects, and ComfyUI workflow bindings consume.
- **Media delivery** — rendered media reaches the user only through
  `chat_reply` with media ids. Media-producing tools hint at this in their
  results, and the agent is reminded once per turn about still-unsent media
  before it finishes. Replies respect Discord's 2000-character limit:
  longer text is auto-chunked into consecutive messages (code-block
  continuations rely on the reopened fence) and attachments ride the final
  chunk. Chunks are the reply text exactly as given; the reply result
  reports every message id, so chunking is detectable from the tool result.
  Markdown tables are rendered into aligned text blocks (with the same table
  filter streamed replies use) before chunking, since Discord cannot render
  raw markdown tables. `chat_edit_message` splits oversized edits the same
  way: the first part edits the message and the remaining parts are sent as
  new messages in the same channel, with the continuation ids in the result.
  Streamed reasoning views split across the reply chain when they are too
  long for one message, status views are clamped to one message, and stale
  reply-chain messages are deleted when the chain shrinks; the factory
  length-clamp log remains as a safety net.
- **Templating and JSON** — all tool string inputs pass through a single-pass
  Mustache-style template pass supporting `{{ mediaStore.<id> }}` /
  `{{ mediaStore.<id>.<accessor> }}` (`.text`, `.json`, `.base64`,
  `.base64url`, `.hex`, `.uint8array`, `.filename`, `.contentType`, `.size`) and
  `{{ scratchpad.<key> }}`; `\\{{` escapes a literal tag and tool-declared raw
  parameters skip the pass. `mustache_check` / `mustache_build` /
  `mustache_apply` validate, build contexts for, and render templates;
  `mustache_apply` stores its rendered output in the channel media store
  (optional `filename`, default `mustache-output.txt`) and returns the new
  media id plus a `{{ mediaStore.<id>.text }}` reference instead of the output
  text, keeping large renders out of context;
  `json_check` / `json_get` / `json_build` validate, extract from, and build
  lossless JSON (large integers preserved); `json_get` returns small values
  inline and stores values over 4,000 characters in the channel media store
  (`json-get.json`) with a reference; `json_build` always stores its compact
  JSON output (`json-build.json`, optional `filename`) and returns a reference;
  `encoding_json` encodes/decodes JSON string literals.
- **Memory** — when long-term memory is enabled and you opted in via `/memory`:
  `memory_search`, `memory_read`, `memory_list`, `memory_create`,
  `memory_update`, `memory_delete`. Everything is author-scoped; there is no
  agent-side consent toggle. Note text passes through the templating pass, so
  notes containing literal `{{` braces need the escapes (per-tag `\{{` or
  `parse_references: false` on the call — see Templating below).
- **Skills** — markdown instruction packs under `workflows/<botId>/txt2txt/skills/`.
  The agent can list, read, search, create, update, and delete packs; packs
  locked read-only (filesystem read-only attribute on `SKILL.md`, set by
  `file_mark_readonly`) are rejected. No skill content enters the prompt unless
  the agent reads it by tool (progressive disclosure).

  **Media bots vs agentic bots** — the two modes consume prompting guides
  differently. A media-mode txt2music bot reads the sidecar `<workflow>.md`
  prompt guide sitting beside the workflow JSON (`WorkflowService` loads it as
  the workflow's `skillString`, and `MessageToMusicMutator` appends it to the
  song-prompt metadata request) — no skill tools involved. An agentic bot never
  receives sidecar content: `comfyui_list_workflows` only shows a one-line
  `skill:` summary derived from that sidecar, and the agent must open the skill
  pack under `workflows/<botId>/txt2txt/skills/<pack>/SKILL.md` with
  `skill_list` / `skill_search` / `skill_read`. Workflows that need a prompting
  guide name the skill pack in their `$musebotDefaults.metadata.description`
  (e.g. "Prompting guide: read the skill pack ... with skill_read (name: ...)").
  The bundled examples mirror this layout under
  `workflows/examples/composer/txt2txt/skills/`, and the test copies carry the
  same pointers.

  **Per-response threads (agent mode only)** — each agent-mode response runs in
  its own thread started on the triggering user message (`startThread`) in
  guild channels. Every reply surface posts inside that thread: the streamed
  final answer, the non-streamed final answer, and `chat_reply`. A turn that
  already happens inside a thread reuses that thread. Workspace state — media
  store, scratchpad, and job inbox — stays keyed by the parent channel id, so
  the thread shares the channel's workspace. Inside a thread the bot answers
  only when mentioned (or via its role) or when replying to one of its own
  messages. DMs and channels that cannot host threads fall back to inline
  replies; if thread creation fails, the turn logs a warning and replies
  inline. Event turns reuse the origin message's thread when one exists. Thread creation needs the guild
  `Create Public Threads` permission and posting in the thread needs
  `Send Messages in Threads`.
- **ComfyUI** — when hosts + workflows are configured: list/read/create/
  update/delete/validate workflows. Workflows that exist at startup and bundled
  examples are readonly; the agent can only update or delete workflows it
  created with `comfyui_create_workflow` during the active run (that creation
  permit is in-memory and resets on restart or deletion). Readonly protection
  also covers anything the agent locked with `file_mark_readonly` — one-way,
  validation-gated. Workflows may carry a `$musebotDefaults.metadata` guidance
  object (`description` as an array of guidance/notes lines, bestFor, tags,
  min/max cfgScale/steps/width/height/duration/bpm, acceptable samplerSettings
  permutations, `modelReleaseDate` as an ISO-8601 base-model-family date such
  as `2024-10-22`, and `sourceUrl` for the primary online source). Metadata is
  for agent planning only and is never substituted into Handlebars template
  variables; `minNum`/`maxNum` are intentionally omitted because attachment
  count is controlled by Discord. Validation checks metadata ranges, the
  release date format, and the source URL. `comfyui_list_workflows` and
  `comfyui_read_workflow` expose metadata, `comfyui_workflow_metadata` returns a
  workflow's guidance block, new scaffolds include a metadata template, and
  `comfyui_validate_workflow` reports `Metadata: ...` problems. Workflow
  selection honors metadata scope constraints: for example, the FLUX.1
  upscale/refine workflow is marked explicit-request only, and ordinary
  high-resolution text-to-image requests use a standard text-to-image workflow
  at a resolution within its metadata bounds instead of an upscale/refine
  workflow.
  `comfyui_list_models` / `comfyui_list_nodes` / `comfyui_queue_status` /
  `comfyui_fetch_results` / `comfyui_system_stats` / `comfyui_estimate`.
  Large workflow templates and model/node listings (over 30,000 characters) are
  stored in full in the channel media store and returned as an excerpt plus a
  media id and reference.
  Renders are submitted explicitly through `taskqueue_enqueue` (catalog
  workflow or graph JSON, optional prompt/seed/size/steps/cfgScale overrides,
  variation toggles, and `media_id` binding), returning a job id immediately;
  results park into the media store when the job settles.
- **Task queue** — `taskqueue_list` (queue channels and jobs scoped to this
  bot/channel), `taskqueue_enqueue` (`comfyui_render` or `llm_subagent`;
  queued workflows/graphs may reference stored media via deferred templating),
  and `taskqueue_remove` (cancel owned queued/running jobs or delete settled
  history). Running ComfyUI cancellations interrupt the owned render. Job
  settlement posts a completion event to the channel's agent inbox, which
  triggers a follow-up agent turn (and pending events drain into the next
  normal turn), so the agent can attach the parked results.
- **LLM** — `llm_list_models`, queued LLM subagent jobs via
  `taskqueue_enqueue` (one-shot completion, optional per-call model; result
  text parked in the media store), `llm_analyze_media` (vision on fetched image
  attachments).
- **Math** — `math_random_number` draws a random number within bounds the
  model picks (an integer inclusive of both ends by default; fractional with
  `integer: false`); `math_calculate` safely evaluates arithmetic expressions
  (operators, parentheses, constants, and common functions); `math_random_choice`
  picks one or more unique items from a list; `math_shuffle` returns a shuffled
  copy; `math_roll` rolls dice notation such as `2d6+3` or `d20`.
- **Time** — `time_now` reports the current UTC timestamp, Unix epoch, and the
  local wall clock for an optional IANA timezone (default UTC).
- **Encoding** — zero-dependency transforms, each with
  `mode: "encode" | "decode"`: `encoding_base64` (standard base64 or unpadded
  base64url with `url_safe: true`; decoding accepts both and ignores
  whitespace), `encoding_hex` (lowercase hex; decoding ignores whitespace and
  an optional `0x` prefix), `encoding_url` (percent-encoding with
  `encodeURIComponent` semantics; `+` stays a literal plus), and `encoding_json`
  (JSON string literal escape/unescape). `text` accepts UTF-8 text or a byte
  array (`Uint8Array` or integer array `0-255`) such as a
  `{{ mediaStore.<id>.uint8array }}` reference; `encoding_base64` and
  `encoding_hex` encode raw bytes directly (so images can be base64- or
  hex-encoded), while `encoding_url` and `encoding_json` require valid UTF-8
  bytes. Decoding rejects malformed input and non-UTF-8 bytes. Output is
  returned inline by default (max 30,000 characters); pass `store: true`
  (with an optional `filename`, max 200 characters) to store the result in the
  channel media store — including larger binary-input encodings beyond the
  inline limit — and get back a media id and `{{ mediaStore.<id>.text }}`
  reference instead.
- **Scratchpad** — channel-scoped in-memory notes (`scratchpad_write`,
  `scratchpad_read`, `scratchpad_clear`) the agent can use for plans and
  intermediate bookkeeping; notes persist across turns and async job follow-ups
  for the process lifetime (restart clears them) and include cleanup nudges.
  Limits live under `bots[].agent.scratchpad.*` (`maxValueChars` default 4096
  characters, `maxEntries` default 20 notes, `maxTotalChars` default 8192
  characters).

## Tool reference

Every tool the agent can call, in alphabetical order. Capability-gated tools
appear only when their backing feature is available (noted in the description);
any tool can be hidden by name with `bots[].agent.excludedTools`.

| Tool | Description |
| --- | --- |
| `chat_channel_search` | Search this channel's history for the bot's own messages by keyword. |
| `chat_edit_message` | Edit the text of a message the bot sent in this channel. |
| `chat_list_emojis` | List the server's custom emojis (name, id, animated flag, mention syntax) for use with `chat_react`. |
| `chat_lookup_user` | Look up a Discord user or server member by id, or search members by query. |
| `chat_react` | Add an emoji reaction to a message already surfaced in this conversation. |
| `chat_read_channel` | Read channel metadata: name, type, topic, parent, position, slowmode. |
| `chat_read_message` | Read a message: sender/member info, attachment metadata, and attachment contents held in memory; defaults to the message being replied to. |
| `chat_read_recent` | Fetch the channel's most recent messages from all participants. |
| `chat_read_server` | Read server metadata: name, id, description, member count, roles, channel tree. |
| `chat_read_since` | Fetch messages newer than a relative duration (for example 5 minutes, 1 hour, 1 day). |
| `chat_reply` | Send a reply in this conversation and return the message id; optional `media_ids` attach stored media. |
| `comfyui_create_workflow` | Create a new catalog workflow template under a feature type; requires ComfyUI. |
| `comfyui_delete_workflow` | Delete a workflow created this run; requires ComfyUI. |
| `comfyui_estimate` | Heuristic render duration estimate from recent measured runs and queue depth; requires ComfyUI. |
| `comfyui_fetch_results` | Fetch a completed job's output media by prompt id into memory; requires ComfyUI. |
| `comfyui_list_models` | List model files on the ComfyUI host (checkpoints, LoRAs, VAEs); requires ComfyUI. |
| `comfyui_list_nodes` | Query ComfyUI node schemas: one node class in full, or all classes when omitted; requires ComfyUI. |
| `comfyui_list_workflows` | List saved catalog workflows and bundled examples with metadata and sidecar skill summaries; requires ComfyUI. |
| `comfyui_queue_status` | Show running and pending ComfyUI jobs (prompt ids and queued timestamps); requires ComfyUI. |
| `comfyui_read_workflow` | Read a catalog workflow's JSON template by name; requires ComfyUI. |
| `comfyui_system_stats` | Report ComfyUI host context: GPU/VRAM, queue depth, version; requires ComfyUI. |
| `comfyui_update_workflow` | Overwrite a catalog workflow's JSON template; requires ComfyUI. |
| `comfyui_validate_workflow` | Validate a workflow's syntax and node links, with optional deep checks against the host; requires ComfyUI. |
| `comfyui_workflow_metadata` | Read a workflow's `$musebotDefaults.metadata` guidance block; requires ComfyUI. |
| `encoding_base64` | Encode text or raw bytes (e.g. a media store `uint8array`) to base64, or decode it back to UTF-8 text; optional `url_safe` and `store`. |
| `encoding_hex` | Encode text or raw bytes (e.g. a media store `uint8array`) to lowercase hex, or decode it back to UTF-8 text; optional `store`. |
| `encoding_json` | Encode plain text or UTF-8 bytes as a JSON string literal, or decode it back; optional `store`. |
| `encoding_url` | Percent-encode or decode UTF-8 text or bytes with `encodeURIComponent` semantics; optional `store`. |
| `file_mark_readonly` | One-way lock on an agent-authored workflow or skill file; workflows need at least one successful run first. |
| `json_build` | Build or merge compact JSON object text and store it in the media store, returning a media id. |
| `json_check` | Validate a JSON string, reporting root type, summary, and positioned syntax errors. |
| `json_get` | Read a value from JSON text by dot/index path, preserving numeric lexemes; large results go to the media store. |
| `llm_analyze_media` | Analyze held images, audio, or video in one multimodal request; requires a vision, audio, or video input feature. |
| `llm_list_models` | List models available on the configured LLM hosts. |
| `math_calculate` | Safely evaluate arithmetic expressions (operators, parentheses, constants, common functions). |
| `math_random_choice` | Pick one or more unique random items from a list. |
| `math_random_number` | Draw a random number within bounds (integer inclusive by default, fractional with `integer: false`). |
| `math_roll` | Roll dice notation such as `2d6+3` or `d20` (up to 100 dice, 1-1000 sides). |
| `math_shuffle` | Return a randomly shuffled copy of a list. |
| `media_describe` | Set a held media record's filename and/or description. |
| `media_import` | Store conversation text, base64, or hex data in the channel media store as a new media object. |
| `media_list` | List media held in memory for this session: ids, filenames, content types, sizes, descriptions. |
| `media_release` | Release held media from memory by id list or `all` to free registry budget. |
| `memory_create` | Store a new entry in the asker's memory space; requires long-term memory enabled. |
| `memory_delete` | Remove one of the asker's own memory entries; requires long-term memory enabled. |
| `memory_list` | List the asker's memory entries, most recent first (no query); requires long-term memory enabled. |
| `memory_read` | Fetch stored memory entries by id, author-scoped; requires long-term memory enabled. |
| `memory_search` | Search the asker's long-term memories by similarity, ranked; requires long-term memory enabled and the asker's consent. |
| `memory_update` | Edit the text of one of the asker's own memory entries; requires long-term memory enabled. |
| `mustache_apply` | Render a Mustache template against a context and store the output in the media store as UTF-8 text. |
| `mustache_build` | Build and validate a Mustache context object from key/value entries and/or a base object, returning compact JSON. |
| `mustache_check` | Validate a Mustache template and report variable paths and syntax errors without rendering. |
| `scratchpad_clear` | Clear one channel scratchpad note by key, or the entire scratchpad. |
| `scratchpad_read` | Read a scratchpad note by key or list all notes when key is omitted. |
| `scratchpad_write` | Write or replace an in-memory channel scratchpad note (persists across turns until restart). |
| `skill_create` | Create a new skill pack (name plus markdown body) under the skills tree. |
| `skill_delete` | Delete a skill pack directory; readonly, bundled, and locked packs are rejected. |
| `skill_list` | List skill packs with front matter (name, description, metadata). |
| `skill_read` | Read a skill pack's full markdown body. |
| `skill_search` | Search skill pack names, front matter, and bodies for a text match, returning matching packs and excerpts. |
| `skill_update` | Edit an existing skill pack in place; readonly packs are rejected. |
| `taskqueue_enqueue` | Enqueue an async ComfyUI render or LLM subagent job and return a job id immediately. |
| `taskqueue_list` | List queued, running, and settled agent jobs for this channel with status, attempts, and errors. |
| `taskqueue_remove` | Remove an owned job or cancel it if queued/running; running jobs get cooperative cancellation. |
| `time_now` | Report the current UTC timestamp, Unix epoch, and local wall clock for an optional IANA timezone. |
| `web_crawl` | Crawl a site's seed page and same-host linked pages breadth-first (about 5 pages per call), honoring robots.txt. |
| `web_fetch` | Fetch a page as readable text, or with `binary: true` download a file into the media store and return its id. |
| `web_search` | Search the web across configured/bundled providers with pagination; results are annotated with their source provider. |
| `web_search_list_providers` | List the available `web_search` providers and their availability. |

## Chaining tools and editing web images

Tools are meant to be chained across loop iterations. Results carry the ids and
metadata the next step needs: `web_fetch` / `media_import` / `chat_read_message`
return media store ids, workflow tools return exact catalog names or
validation errors, and `taskqueue_enqueue` returns a job id whose settlement
event later carries `resultStoreIds`.

The two template syntaxes are deliberately separate:

- **Mustache-style store references** — `{{ mediaStore.<id>.<accessor> }}` and
  `{{ scratchpad.<key> }}` — are resolved once before ordinary tool calls run
  (use `\{{` to pass a literal tag). Tool parameters that must hold templates
  verbatim — `media_import.data`, `comfyui_update_workflow.content`,
  `comfyui_validate_workflow.graph`, `taskqueue_enqueue.graph` /
  `taskqueue_enqueue.workflow`, `mustache_*` template/context inputs, raw JSON
  parameters on `json_*`, and `encoding_json.text` — skip that automatic pass.

  Every tool also exposes a per-call escape: set `"parse_references": false`
  in the call's arguments to skip the automatic pass entirely — arguments are
  used verbatim and no unknown-reference errors fire. The engine strips the
  flag itself, so tools never see it. Use it when text must keep literal
  `{{ ... }}` braces (the `\{{` per-tag escape still works when only a stray
  tag needs literalizing).
- **ComfyUI Handlebars placeholders** — `{{{ prompt }}}`, `{{{ image }}}`,
  `{{{ seed }}}`, `{{{ width }}}`, `{{{ height }}}`, `{{{ steps }}}`,
  `{{{ cfgScale }}}`, etc. — are filled by ComfyUI workflow rendering, not by
  the agent loop. Keep them verbatim in workflow JSON. When an adhoc graph is
  stored via `media_import` and submitted through `taskqueue_enqueue`, store
  references such as `{{ mediaStore.<id>.base64 }}` resolve at enqueue time
  while unknown Handlebars placeholders are preserved for render time.

Workflow names share one contract: the exact names `comfyui_list_workflows`
prints are the canonical identifiers for `comfyui_read_workflow`,
`comfyui_validate_workflow`, `comfyui_update_workflow`,
`comfyui_delete_workflow`, and `taskqueue_enqueue workflow`. A feature-relative
form (`txt2img/scene.json`, with or without the extension) or a unique bare
file name also resolves; colliding bare names are reported as ambiguous with
the candidates. `comfyui_create_workflow` instead takes only a plain file name
(no directories, no extension) plus a `featureType`, and rejects path-like
names with an error instead of silently sanitizing them into junk filenames.
Create, update, and delete all reload the catalog, so a created scaffold
resolves by its own name immediately; a name that resolves to nothing
validates with a not-found error rather than a missing-argument error.
`comfyui_validate_workflow` also flags dangling nodes — entries whose output
is consumed by no other node and that are not save/preview output classes —
on every call, so orphaned wiring like an unused ReferenceLatent surfaces
before a render silently drops that conditioning.

A typical web-image edit chain:

1. `web_fetch` the image with `binary: true` (or locate an existing id with
   `media_list`). Keep the returned integer media id.
2. Find a compatible img2img/Kontext workflow with `comfyui_list_workflows` and
   inspect it with `comfyui_read_workflow`. To author one instead:
   `comfyui_create_workflow` → `comfyui_update_workflow` (supply the graph JSON,
   preserving `{{{ prompt }}}` and a `{{{ image }}}` input such as
   `ETN_LoadImageBase64`) → `comfyui_validate_workflow`.
3. Submit the render with `taskqueue_enqueue`:
   `{ kind: "comfyui_render", workflow: "<catalog name>", prompt: "...", media_id: "<image id>" }`.
   The image is bound as the render's base64 image input (pinned in the store
   until the job settles). For an adhoc graph, store it via `media_import`
   (`encoding: "text"`, preserving Handlebars placeholders) and pass
   `graph: "{{ mediaStore.<graphId>.text }}"`, or pass the graph JSON directly.
4. The call returns a job id immediately. When the job settles, a follow-up
   agent turn receives a `job_event` with `status`, `resultStoreIds`, and any
   `error`; `taskqueue_list` shows the same record while waiting.
5. Inspect the parked result with `media_list` / `llm_analyze_media` and deliver
   it with `chat_reply` `media_ids` (or re-submit for another refinement pass).

## Hard limits

- No process execution.
- No arbitrary filesystem reads/writes — tools are tree-scoped.
- Renders attach to replies; media bytes are held in memory, never written
  to disk.
- The agent is reactive: it acts only when engaged.

## Requirements

- A tool-capable model is required (Ollama ≥ 0.8.0, llama.cpp ≥ 2025-01-30
  with `--jinja` default-on, or any OpenAI-compatible host that returns
  `tool_calls`).

## Configuration

Agent mode reuses the chat-mode LLM configuration (`llm.hosts`, `llm.models`,
`llm.systemPrompt`, embedding settings) and the media-mode ComfyUI
configuration when present. Long-term memory gates `memory_*` and skill tools
are always available (empty tree tolerated).
