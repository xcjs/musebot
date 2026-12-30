# Configuration

Agent mode reuses chat-mode LLM settings (`llm.hosts`, `llm.models`,
`llm.systemPrompt`, embedding settings) and media-mode ComfyUI settings when
present. Long-term memory gates `memory_*`; skill tools are always available
(an empty tree is tolerated).

### Loop and Turn Limits

| Key                               | Default | Description                                                                                            |
| --------------------------------- | ------- | ------------------------------------------------------------------------------------------------------ |
| `bots[].agent.maxIterations`      | `8`     | Maximum LLM iterations per conversational turn.                                                        |
| `bots[].agent.turnTimeoutSeconds` | `120`   | Timeout per LLM request; `0` disables.                                                                 |
| `bots[].agent.turnRetries`        | `2`     | Retries on timeout, HTTP 5xx, or HTTP 429 with backoff; other 4xx responses fail the turn immediately. |
| `bots[].llm.streamsResponse`      | `false` | Render agent turns through the chat streaming path.                                                    |

When retries are exhausted (or a 4xx response aborts the turn), the loop
receives an internal `turn_error` envelope instead of posting to the channel.
The next iteration can retry or answer around the failure within the iteration
cap. This keeps a cold model window (Ollama `keep_alive`, llama.cpp
`--sleep-idle-seconds`) from hanging a queued task.

With streaming enabled, tool iterations append into one self-editing reply (a
new reply starts after Discord's message limit), with a
`🧠 Thinking…` status line while each LLM turn is waiting for content and a
`🛠️ Running <tool>…` status line while tools execute. A final answer that
already streamed is not reposted. If the stream fails before anything is
visible, the turn falls back to non-streamed transport; failures after content
is visible are reported as errors. Renders remain queue-native task segments.

### Context and Access

| Key                                   | Default | Description                                                                                                                                                                                                                                          |
| ------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bots[].agent.recentChannelMessages`  | `10`    | Number of recent messages injected as a `recent_channel` envelope before each normal turn; `0` disables.                                                                                                                                             |
| `bots[].agent.maxContextChars`        | `80000` | Serialized-context budget (roughly 4 characters per token); forced compaction runs at `llm.contextCompressionThreshold` of this budget (or of the model context window when smaller), compacting the oldest large non-system messages and envelopes. |
| `bots[].agent.destructiveToolRoleIds` | `[]`    | Guild role IDs allowed to call destructive tools; empty means unrestricted.                                                                                                                                                                          |
| `bots[].agent.writeToolRoleIds`       | `[]`    | Guild role IDs allowed to call create/update (write) tools; empty means unrestricted.                                                                                                                                                                |
| `bots[].agent.excludedTools`          | `[]`    | Tool names removed from the registry.                                                                                                                                                                                                                |

### Media Store

| Key                                            | Default | Description                                      |
| ---------------------------------------------- | ------- | ------------------------------------------------ |
| `bots[].agent.mediaStore.maxObjectMegabytes`   | `24`    | Maximum size of one stored media object, in MB.  |
| `bots[].agent.mediaStore.maxChannelMegabytes`  | `96`    | Maximum stored media per channel, in MB.         |
| `bots[].agent.mediaStore.maxEntriesPerChannel` | `100`   | Maximum stored media objects per channel.        |
| `bots[].agent.mediaStore.maxTotalMegabytes`    | `384`   | Maximum stored media across all channels, in MB. |
| `bots[].agent.mediaStore.idleTtlMinutes`       | `1440`  | Idle expiry for stored media, in minutes.        |

### Scratchpad

| Key                                     | Default | Description                                            |
| --------------------------------------- | ------- | ------------------------------------------------------ |
| `bots[].agent.scratchpad.maxValueChars` | `4096`  | Maximum characters per note.                           |
| `bots[].agent.scratchpad.maxEntries`    | `20`    | Maximum notes per conversation thread.                 |
| `bots[].agent.scratchpad.maxTotalChars` | `8192`  | Maximum characters across all notes in a conversation. |

### Jobs and Job Events

| Key                                          | Default | Description                                                                                   |
| -------------------------------------------- | ------- | --------------------------------------------------------------------------------------------- |
| `bots[].agent.jobs.maxHistoryPerChannel`     | `100`   | Settled job history retained per conversation thread (legacy key name).                       |
| `bots[].agent.jobEvents.maxDeliveryAttempts` | `3`     | Delivery attempts before a failed follow-up event turn is dead-lettered; `0` means unlimited. |
| `bots[].agent.jobEvents.retryDelaySeconds`   | `30`    | Delay between failed follow-up event-turn retries.                                            |

### Runtime Behavior

- Multiple job settlements in one conversation thread coalesce into one
  follow-up event turn. Drained events are acknowledged only after the turn
  completes, so failed turns leave them pending.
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
- Agent tasks in the same conversation thread serialize through a per-thread
  lock, so event inbox, scratchpad, and conversation state cannot race.
  Threads in the same parent channel share the workspace media store but run
  their turns independently.
