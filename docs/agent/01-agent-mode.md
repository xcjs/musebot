# Agent Mode

Agent mode turns Musebot into a Discord-based agent harness: an LLM loop that
decides when to call tools, with a deliberately limited, closed tool registry.

Enable it per bot in `config.jsonc`:

```jsonc
"mode": "agent"
```

The loop's iteration cap is configurable via `bots[].llm.agentMaxIterations`
(maximum LLM turns per conversational turn; default 8). Each LLM turn is
bounded by `bots[].llm.agentTurnTimeoutSeconds` (default 120; 0 disables) and
failed turns retry `bots[].llm.agentTurnRetries` times (default 2) on timeout,
HTTP 5xx, or HTTP 429 with a short backoff — other client errors (4xx) fail
the turn immediately. This keeps a cold model window (llama.cpp
`--sleep-idle-seconds`, Ollama `keep_alive`) from hanging a queued task
indefinitely.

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
  `web_search_list_providers`). Pagination supported.
- **Media registry** — everything the agent holds in memory this session
  (fetched attachments, web downloads, render outputs, imported text/binary
  objects): `media_list` (ids, filenames, content types, sizes, descriptions,
  budget), `media_describe` (set a record's filename/description),
  `media_import` (store UTF-8 text or decoded base64/hex data as a new object
  under the same media caps), and `media_release` (drop records to free the
  registry budget). Registry media is what `chat_reply` attaches,
  `llm_analyze_media` inspects, and ComfyUI workflow bindings consume.
- **Media delivery** — rendered media reaches the user only through
  `chat_reply` with media ids. Media-producing tools hint at this in their
  results, and the agent is reminded once per turn about still-unsent media
  before it finishes; unsent media expires when the turn ends.
- **Memory** — when long-term memory is enabled and you opted in via `/memory`:
  `memory_search`, `memory_read`, `memory_list`, `memory_create`,
  `memory_update`, `memory_delete`. Everything is author-scoped; there is no
  agent-side consent toggle.
- **Skills** — markdown instruction packs under `workflows/<botId>/skills/`.
  The agent can list, read, search, create, update, and delete packs; bundled
  and locked packs are protected. No skill content enters the prompt unless
  the agent reads it by tool (progressive disclosure).
- **ComfyUI** — when hosts + workflows are configured: list/read/create/
  update/delete/validate workflows (readonly protects the bundled examples and
  anything the agent locked with `file_mark_readonly` — one-way, validation-
  gated), `comfyui_execute_workflow` (an array of per-render parameter sets —
  up to 10 renders per call (Discord's per-message attachment limit), one line
  of output per render — with optional
  variation toggles `randomize_prompt` / `expand_prompt` / `adjust_guidance`,
  seed/prompt overrides, and optional media binding via `media_id`),
  `comfyui_list_models` / `comfyui_list_nodes` / `comfyui_queue_status` /
  `comfyui_list_jobs` / `comfyui_fetch_results` / `comfyui_interrupt` /
  `comfyui_system_stats` / `comfyui_estimate`.
- **LLM** — `llm_list_models`, `llm_subagent` (one-shot completion, optional
  per-call model), `llm_analyze_media` (vision on fetched image attachments).
- **Math** — `math_random_number` draws a random number within bounds the
  model picks (an integer inclusive of both ends by default; fractional with
  `integer: false`); `math_calculate` safely evaluates arithmetic expressions
  (operators, parentheses, constants, and common functions); `math_random_choice`
  picks one or more unique items from a list; `math_shuffle` returns a shuffled
  copy; `math_roll` rolls dice notation such as `2d6+3` or `d20`.
- **Time** — `time_now` reports the current UTC timestamp, Unix epoch, and the
  local wall clock for an optional IANA timezone (default UTC).
- **Encoding** — zero-dependency text transforms, each with
  `mode: "encode" | "decode"`: `encoding_base64` (standard base64 or unpadded
  base64url with `url_safe: true`; decoding accepts both and ignores
  whitespace), `encoding_hex` (lowercase hex; decoding ignores whitespace and
  an optional `0x` prefix), and `encoding_url` (percent-encoding with
  `encodeURIComponent` semantics; `+` stays a literal plus). Decoding rejects
  malformed input and non-UTF-8 bytes. Encoded output is text; use
  `media_import` to store it as a registry media object.
- **Scratchpad** — ephemeral per-conversation notes (`scratchpad_write`,
  `scratchpad_read`, `scratchpad_clear`) the agent can use for plans and
  intermediate bookkeeping; notes are discarded when the task ends.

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
