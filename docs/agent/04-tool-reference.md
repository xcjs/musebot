# Tool Reference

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
