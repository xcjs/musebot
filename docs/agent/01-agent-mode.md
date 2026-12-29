# Agent Mode

Agent mode turns Musebot into a Discord-based agent harness: an LLM loop that
decides when to call tools from a deliberately limited, closed registry.

Enable it per bot in `config.jsonc`:

```jsonc
"mode": "agent"
```

## Configuration

Agent mode reuses chat-mode LLM settings (`llm.hosts`, `llm.models`,
`llm.systemPrompt`, embedding settings) and media-mode ComfyUI settings when
present. Long-term memory gates `memory_*`; skill tools are always available
(an empty tree is tolerated).

### Loop and Turn Limits

| Key | Default | Description |
| --- | --- | --- |
| `bots[].agent.maxIterations` | `8` | Maximum LLM iterations per conversational turn. |
| `bots[].agent.turnTimeoutSeconds` | `120` | Timeout per LLM request; `0` disables. |
| `bots[].agent.turnRetries` | `2` | Retries on timeout, HTTP 5xx, or HTTP 429 with backoff; other 4xx responses fail the turn immediately. |
| `bots[].llm.streamsResponse` | `false` | Render agent turns through the chat streaming path. |

When retries are exhausted (or a 4xx response aborts the turn), the loop
receives an internal `turn_error` envelope instead of posting to the channel.
The next iteration can retry or answer around the failure within the iteration
cap. This keeps a cold model window (Ollama `keep_alive`, llama.cpp
`--sleep-idle-seconds`) from hanging a queued task.

With streaming enabled, tool iterations append into one self-editing reply (a
new reply starts after Discord's message limit), with a
`🛠️ Running <tool>…` status line while tools execute. A final answer that
already streamed is not reposted. If the stream fails before anything is
visible, the turn falls back to non-streamed transport; failures after content
is visible are reported as errors. Renders remain queue-native task segments.

### Context and Access

| Key | Default | Description |
| --- | --- | --- |
| `bots[].agent.recentChannelMessages` | `10` | Number of recent messages injected as a `recent_channel` envelope before each normal turn; `0` disables. |
| `bots[].agent.maxContextChars` | `80000` | Serialized-context budget (roughly 4 characters per token); oldest large non-system messages and envelopes are compacted when exceeded. |
| `bots[].agent.destructiveToolRoleIds` | `[]` | Guild role IDs allowed to call destructive tools; empty means unrestricted. |
| `bots[].agent.writeToolRoleIds` | `[]` | Guild role IDs allowed to call create/update (write) tools; empty means unrestricted. |
| `bots[].agent.excludedTools` | `[]` | Tool names removed from the registry. |

### Media Store

| Key | Default | Description |
| --- | --- | --- |
| `bots[].agent.mediaStore.maxObjectMegabytes` | `24` | Maximum size of one stored media object, in MB. |
| `bots[].agent.mediaStore.maxChannelMegabytes` | `96` | Maximum stored media per channel, in MB. |
| `bots[].agent.mediaStore.maxEntriesPerChannel` | `100` | Maximum stored media objects per channel. |
| `bots[].agent.mediaStore.maxTotalMegabytes` | `384` | Maximum stored media across all channels, in MB. |
| `bots[].agent.mediaStore.idleTtlMinutes` | `1440` | Idle expiry for stored media, in minutes. |

### Scratchpad

| Key | Default | Description |
| --- | --- | --- |
| `bots[].agent.scratchpad.maxValueChars` | `4096` | Maximum characters per note. |
| `bots[].agent.scratchpad.maxEntries` | `20` | Maximum notes per channel. |
| `bots[].agent.scratchpad.maxTotalChars` | `8192` | Maximum characters across all notes in a channel. |

### Jobs and Job Events

| Key | Default | Description |
| --- | --- | --- |
| `bots[].agent.jobs.maxHistoryPerChannel` | `100` | Settled job history retained per channel. |
| `bots[].agent.jobEvents.maxDeliveryAttempts` | `3` | Delivery attempts before a failed follow-up event turn is dead-lettered; `0` means unlimited. |
| `bots[].agent.jobEvents.retryDelaySeconds` | `30` | Delay between failed follow-up event-turn retries. |

### Runtime Behavior

- Multiple job settlements in one channel coalesce into one follow-up event
  turn. Drained events are acknowledged only after the turn completes, so
  failed turns leave them pending.
- Follow-up event turns include a `job_request` envelope with the original user
  request.
- Side-effect-free read tools marked parallel-safe run concurrently when called
  consecutively in one assistant turn; results append in original order.
- Tool results carry the originating call id, unknown tool names suggest the
  closest registered tool, and malformed or non-object tool arguments return an
  error result instead of dispatching the tool with empty arguments.
- Workflow listings include capability metadata: title/about, Handlebars
  placeholders, and sidecar skill summary.
- `web_fetch` validates every redirect hop through the shared SSRF guard.
- `web_fetch`, `web_crawl`, `web_search`, chat link fetches, and explicit
  `web_index_add` calls populate a bot-scoped persistent SQLite web index
  stored in the same database file as long-term memory (`workflows/<botId>/txt2txt/memory.db`);
  indexed page text is returned to the model as untrusted data (never as a
  system message).
- Agent tasks for the same channel serialize through a per-channel lock, so
  media-store, scratchpad, and workflow state cannot race.

## How It Works

### Per-Response Threads

Each response runs in a new thread on the triggering message (`startThread`)
in guild channels. Answers and `chat_reply` post inside that thread; a turn
already in a thread reuses it. Workspace state (media store, scratchpad, job
inbox) stays keyed to the parent channel, so the thread shares the channel's
workspace.

Inside a thread the bot replies only when mentioned, addressed via its role, or
replying to one of its own messages. DMs and channels that cannot host threads
fall back to inline replies; a failed thread creation logs a warning and replies
inline. Event turns reuse the origin message's thread when one exists. Thread
creation requires `Create Public Threads`; posting in the thread requires
`Send Messages in Threads`.

### Workspace and Media Delivery

- Workspace state is per channel and shared across users: an in-memory media
  store and scratchpad, cleared on restart and never written to disk.
- Media objects (attachments, downloads, imports, render outputs) are stored as
  bytes under integer ids with filename and content-type metadata. Limits are in
  the [Media Store](#media-store) config table.
- Media reaches users only through `chat_reply` `media_ids`; the agent is
  reminded once per turn about unsent media. Replies and edits over Discord's
  2,000-character limit are auto-chunked (code fences reopened; attachments ride
  the final chunk).
- Tools that produce more than 30,000 characters park the text in the media
  store and return an excerpt plus media id and
  `{{ mediaStore.<id>.text }}` reference.
- Job inputs stay pinned until settlement; `media_release` refuses to release
  them.

### Templating

Tool string inputs pass through one single-pass Mustache-style substitution
before execution:

- `{{ mediaStore.<id>.<accessor> }}` — `.text`, `.json`, `.base64`,
  `.base64url`, `.hex`, `.uint8array`, `.filename`, `.contentType`, `.size`
- `{{ scratchpad.<key> }}`
- `\{{` escapes a literal tag; `"parse_references": false` disables the pass
  for one call.

Tool-declared raw parameters (workflow JSON, templates, graphs, raw JSON,
`encoding_json.text`, and similar) skip the pass. See
[Chaining Tools and Editing Web Images](#chaining-tools-and-editing-web-images)
for the two template syntaxes.

### Async Jobs

`taskqueue_enqueue` returns a job id immediately. When the job settles, an event
posts to the channel's agent inbox and triggers a follow-up agent turn with a
`job_request` envelope and the settled `resultStoreIds`; results are parked in
the media store. Multiple settlements in one channel coalesce into one event
turn, and pending events also drain into the next normal turn. Drained events
are acknowledged only after the turn completes, so failed turns leave them
pending.

### Skills and Workflows

Skill packs are Markdown instructions under
`workflows/<botId>/txt2txt/skills/`. The agent lists, reads, searches, creates,
updates, and deletes packs; readonly packs (`SKILL.md` with the filesystem
read-only attribute, set by `file_mark_readonly`) are rejected. No skill content
enters the prompt unless the agent reads it by tool (progressive disclosure).

Workflows present at startup and bundled examples are readonly; the agent can
update or delete only workflows it created during the active run (the permit
is in-memory and resets on restart or deletion). `file_mark_readonly` locks
agent-authored files readonly one way; workflows need at least one successful
run first.

### Media Bots vs. Agentic Bots

Media-mode bots load a workflow's sidecar `<workflow>.md` prompt guide
automatically. Agentic bots never receive sidecar content:
`comfyui_list_workflows` shows only a one-line `skill:` summary, and the agent
reads packs under `workflows/<botId>/txt2txt/skills/<pack>/SKILL.md` with
`skill_list`, `skill_search`, and `skill_read`. Workflows that need guidance
name the skill pack in `$musebotDefaults.metadata.description`.

## Tool Reference

Every tool the agent can call, in alphabetical order. Capability-gated tools
appear only when their backing feature is available; any tool can be hidden by
name with `bots[].agent.excludedTools`.

| Tool | Description |
| --- | --- |
| `chat_channel_search` | Search a channel or thread's history for the bot's own messages by keyword; optional `channel_id` selects another configured channel or thread. |
| `chat_edit_message` | Edit the text of a message the bot sent in this channel. |
| `chat_list_emojis` | List the server's custom emojis (name, id, animated flag, mention syntax) for use with `chat_react`. |
| `chat_list_threads` | List threads under a configured channel (active plus archived public/private); optional `channel_id`, `include_archived` defaults to true. |
| `chat_lookup_user` | Look up a Discord user or server member by id, or search members by query. |
| `chat_react` | Add an emoji reaction to a message already surfaced in this conversation. |
| `chat_read_channel` | Read channel or thread metadata: name, type, topic, parent, position, slowmode. |
| `chat_read_message` | Read a message: sender/member info, attachment metadata, and attachment contents held in memory; optional `channel_id` reads from another configured channel or thread; defaults to the message being replied to. |
| `chat_read_recent` | Fetch a channel or thread's most recent messages from all participants; optional `channel_id`. |
| `chat_read_server` | Read server metadata: name, id, description, member count, roles, channel tree. |
| `chat_read_since` | Fetch messages newer than a relative duration (for example 5 minutes, 1 hour, 1 day); optional `channel_id`. |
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
| `comfyui_search_workflows` | Recursively full-text search workflow JSON paths and contents (including nested subdirectories) with matching-line excerpts; requires ComfyUI. |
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
| `web_crawl` | Crawl a site's seed page and same-host linked pages breadth-first (about 5 pages per call), honoring robots.txt. HTML pages contribute links; JSON, XML/feeds, and plain-text seeds/pages are extracted as readable text. |
| `web_fetch` | Fetch a URL as readable text (HTML, JSON, XML/RSS/Atom feeds, or plain text), or with `binary: true` download a file into the media store and return its id; readable pages are indexed. |
| `web_index_add` | Fetch a public URL (HTML, JSON, XML/feeds, or plain text) and add/update it in the bot's persistent web index (write tool). |
| `web_index_list` | List indexed pages and hosts with timestamps, source, and size. |
| `web_index_read` | Read a stored page by id or URL without re-fetching it. |
| `web_index_remove` | Remove indexed pages by id, URL, or host (destructive tool). |
| `web_index_search` | Search previously indexed pages by keywords, optionally filtered to a host. |
| `web_search` | Search the web across configured/bundled providers with pagination; results are annotated with their source provider and indexed. |
| `web_search_list_providers` | List the available `web_search` providers and their availability. |

## Chaining Tools and Editing Web Images

Tools are meant to be chained across loop iterations. Results carry the ids and
metadata the next step needs: `web_fetch`, `media_import`, and
`chat_read_message` return media store ids; workflow tools return catalog names
or validation errors; `taskqueue_enqueue` returns a job id whose settlement
event later carries `resultStoreIds`.

The two template syntaxes are deliberately separate:

- **Mustache-style store references** — `{{ mediaStore.<id>.<accessor> }}` and
  `{{ scratchpad.<key> }}` resolve once before ordinary tool calls run (use
  `\{{` to pass a literal tag). Tool parameters that must hold templates
  verbatim skip the automatic pass: `media_import.data`,
  `comfyui_update_workflow.content`, `comfyui_validate_workflow.graph`,
  `taskqueue_enqueue.graph` / `taskqueue_enqueue.workflow`, `mustache_*`
  template and context inputs, raw JSON parameters on `json_*`, and
  `encoding_json.text`. A per-call escape, `"parse_references": false`, skips
  the pass entirely: arguments are used verbatim and no unknown-reference
  errors fire (the engine strips the flag before the tool sees it). Use it when
  text must keep literal `{{ ... }}` braces.
- **ComfyUI Handlebars placeholders** — `{{{ prompt }}}`, `{{{ image }}}`,
  `{{{ seed }}}`, `{{{ width }}}`, `{{{ height }}}`, `{{{ steps }}}`,
  `{{{ cfgScale }}}`, and so on are filled during workflow rendering, not by
  the agent loop. Keep them verbatim in workflow JSON. When an adhoc graph is
  stored via `media_import` and submitted through `taskqueue_enqueue`, store
  references such as `{{ mediaStore.<id>.base64 }}` resolve at enqueue time
  while unknown Handlebars placeholders are preserved for render time.

Workflow names share one contract: exact names printed by
`comfyui_list_workflows` are canonical for `comfyui_read_workflow`,
`comfyui_validate_workflow`, `comfyui_update_workflow`,
`comfyui_delete_workflow`, and `taskqueue_enqueue workflow`. A feature-relative
form (`txt2img/scene.json`, with or without extension) or a unique bare file
name also resolves; colliding bare names are reported as ambiguous with the
candidates. `comfyui_create_workflow` takes only a plain file name (no
directories, no extension) plus `featureType` and rejects path-like names.
Create, update, and delete reload the catalog, so a created scaffold resolves
by its own name immediately. `comfyui_validate_workflow` flags dangling nodes
on every call, so orphaned wiring like an unused ReferenceLatent surfaces
before a render silently drops that conditioning.

### Typical Web-Image Edit Chain

1. `web_fetch` the image with `binary: true` (or find an existing id with
   `media_list`). Keep the returned integer media id.
2. Find a compatible img2img or Kontext workflow with `comfyui_list_workflows`
   and inspect it with `comfyui_read_workflow`. To author one instead, use
   `comfyui_create_workflow` → `comfyui_update_workflow` (preserve
   `{{{ prompt }}}` and a `{{{ image }}}` input such as `ETN_LoadImageBase64`) →
   `comfyui_validate_workflow`.
3. Submit the render with `taskqueue_enqueue`:
   `{ kind: "comfyui_render", workflow: "<catalog name>", prompt: "...", media_id: "<image id>" }`.
   The image is bound as the render's base64 image input (pinned in the store
   until the job settles). For an adhoc graph, store it via `media_import`
   (`encoding: "text"`, preserving Handlebars placeholders) and pass
   `graph: "{{ mediaStore.<graphId>.text }}"`, or pass the graph JSON directly.
4. The call returns a job id immediately. When the job settles, a follow-up
   agent turn receives a `job_event` with `status`, `resultStoreIds`, and any
   `error`; `taskqueue_list` shows the same record while waiting.
5. Inspect the parked result with `media_list` or `llm_analyze_media`, then
   deliver it with `chat_reply` `media_ids` (or resubmit for another
   refinement pass).

## Hard Limits

- No process execution.
- No arbitrary filesystem reads or writes — tools are tree-scoped.
- Renders attach to replies; media bytes are held in memory, never written to
  disk.
- The agent is reactive: it acts only when engaged.

## Requirements

- A tool-capable model is required (Ollama ≥ 0.8.0, llama.cpp ≥ 2025-01-30 with
  `--jinja` default-on, or any OpenAI-compatible host that returns
  `tool_calls`).
