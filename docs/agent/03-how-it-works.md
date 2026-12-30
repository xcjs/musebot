# How It Works

### Per-Response Threads

Each response runs in a new thread on the triggering message (`startThread`)
in guild channels. Answers and `chat_reply` post inside that thread; a turn
already in a thread reuses it.

State is split into three scopes:

- **Conversation** (keyed to the thread id, or the plain/DM channel id for
  inline turns): turn lock, job ownership and `taskqueue_list`, job-event
  inbox and dispatch, scratchpad, and delivery-reminder tracking. Turns in
  different threads run independently and do not consume each other's events
  or scratchpad notes.
- **Workspace** (keyed to the parent channel id): the shared media store, so
  threads and users in the same channel can see, remix, and reference each
  other's media by id.
- **Global/bot**: task queue and hosts, workflows, skills, long-term memory,
  and `chat_*` tools. Cross-thread context is accessed deliberately through
  `chat_*` tools (channel/thread ids) or the consent-gated `memory_*` tools,
  not by leaking another thread's live turn state.

Inside a thread the bot replies only when mentioned, addressed via its role, or
replying to one of its own messages. DMs and channels that cannot host threads
fall back to inline replies; a failed thread creation logs a warning and replies
inline. Event turns reuse the origin message's thread when one exists. Thread
creation requires `Create Public Threads`; posting in the thread requires
`Send Messages in Threads`.

### Workspace and Media Delivery

- The media store is per workspace (parent channel) and shared across users
  and threads: an in-memory store cleared on restart and never written to
  disk. Scratchpads are per conversation thread.
- Media objects (attachments, downloads, imports, render outputs) are stored as
  bytes under integer ids with filename and content-type metadata. Limits are in
  the [Media Store](./02-configuration.md#media-store) config table.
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
[Chaining Tools and Editing Web Images](./05-chaining-tools.md#chaining-tools-and-editing-web-images)
for the two template syntaxes.

### Async Jobs

`taskqueue_enqueue` returns a job id immediately. When the job settles, an event
posts to the originating conversation thread's agent inbox and triggers a
follow-up agent turn with a `job_request` envelope and the settled
`resultStoreIds`; results are parked in the workspace media store. Multiple
settlements in one thread coalesce into one event turn, and pending events
also drain into that thread's next normal turn. Drained events are
acknowledged only after the turn completes, so failed turns leave them
pending.

### Context Status and Compaction

The agent can inspect its live context with `context_status` (estimated
characters/tokens, message count, char budget, model context window, compaction
threshold, and whether the threshold is reached) and compact immediately with
`context_compact`. Before each LLM turn, if usage reaches the compaction
threshold (`llm.contextCompressionThreshold` of `maxContextChars` or of the
model context window, default 75%), older large tool results and messages are
compacted automatically; a `context_compaction_reminder` envelope tells the
model what happened and suggests checking status or compacting further.

### Skills and Workflows

Skill packs are Markdown instructions under
`workflows/<botId>/txt2txt/skills/`. The agent lists, reads, searches, creates,
updates, and deletes packs; readonly packs (`SKILL.md` with the filesystem
read-only attribute, set by `file_mark_readonly`) are rejected. No skill content
enters the prompt unless the agent reads it by tool (progressive disclosure).

When a user message suggests a lasting response preference or reusable
procedure, the loop adds one end-of-turn `skill_review_reminder` envelope before
the final answer (unless the agent already updated a skill or preference during
the turn). Per-user response preferences use the single `user-preferences`
skill store at `workflows/<botId>/txt2txt/skills/user-preferences/`. The store
and its `SKILL.md` are created automatically on the first preference update;
each active user's preferences are stored in `<userId>.md` inside that store.
`skill_user_preferences_read` and `skill_user_preferences_update` are scoped
to the active user only and never accept another user's id. The
`user-preferences` skill name is reserved: generic `skill_create`,
`skill_update`, and `skill_delete` reject it. Reusable procedures continue to
use general skill packs via `skill_create` / `skill_update`. Ordinary turns skip
the reminder to avoid an extra model round-trip.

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
