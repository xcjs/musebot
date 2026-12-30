# Agent mode options — primary-source research (2026-11-17)

Research for Musebot's third bot mode (`agent`): a tool-calling LLM loop in Discord with
tools for web search, per-user history search, ComfyUI workflow discovery/execution, and
possibly custom workflow creation. Everything below was checked against primary sources
(official docs, source code, GitHub repos/READMEs, first-party API specs). Local recon of
the user's "Hermes" deployment is included with the caveat noted in §3.

Contents:

1. [ComfyUI MCP servers](#1-comfyui-mcp-servers)
2. [MCP client integration from Node/TS ESM](#2-mcp-client-integration-from-nodejs-typescript-esm)
3. [Local recon: Hermes](#3-local-recon-the-hermes-deployment)
4. [Tool calling on target LLM hosts (Ollama, Ollama Cloud, llama.cpp)](#4-openai-compatible-tool-calling-on-the-host-platforms)
5. [Alternatives to MCP: direct ComfyUI HTTP API](#5-alternatives-to-mcp-direct-comfyui-http-api-for-custom-workflows)
6. [Prior art / patterns worth borrowing](#6-prior-art--anti-goals-check)
7. [Options and recommendations](#7-options-and-recommendations)

---

## 1. ComfyUI MCP servers

Four credible candidates were verified (all repos fetched; metadata from the
[GitHub API](https://api.github.com/repos/artokun/comfyui-mcp) on 2026-11-17). The
headline answer: **running existing workflows is common; creating custom workflows is
real in exactly two of them** (artokun and shawnrushefsky), and both implement it as
plain code over ComfyUI's own HTTP API — no ComfyUI-side authoring endpoint exists.

### 1.1 [artokun/comfyui-mcp](https://github.com/artokun/comfyui-mcp) — the strongest candidate

- **Status:** 933 stars, pushed 2026-11-18 (very actively maintained), MIT, TypeScript.
  Published on npm as [`comfyui-mcp`](https://www.npmjs.com/package/comfyui-mcp); runs via `npx -y comfyui-mcp`.
- **Runtime:** Node.js 22.14+ (22.x) or 24+ — native SQLite (`node:sqlite`, Node-API 10); Node 23 unsupported
  ([README, Development prerequisites](https://github.com/artokun/comfyui-mcp#development)).
- **Transports:** stdio by default; **Streamable HTTP** via `--http` serving `/mcp` on port 9100
  (`--host`/`--port`, env `MCP_TRANSPORT=http`), and an authenticated remote mode with
  `--tunnel` (cloudflared + `Authorization: Bearer` / `X-API-Key` headers)
  ([README, Transports](https://github.com/artokun/comfyui-mcp#transports)).
- **Config:** auto-detects ComfyUI (ports 8188/8000, common install paths) or `COMFYUI_URL`;
  local/remote/cloud deployment modes; long env table in
  [README, Configuration](https://github.com/artokun/comfyui-mcp#configuration).
- **Tools (38):** full documented list at
  [README, MCP Tools](https://github.com/artokun/comfyui-mcp#mcp-tools). Highlights relevant to Musebot:
  - `create_workflow` — **workflow authoring is a real capability**: `create` from templates
    (`txt2img`, `img2img`, `upscale`, `inpaint`, `controlnet`, `ip_adapter`, `ace_step_15`, `stable_audio_3`),
    `modify` ops (`set_input`, `add_node`, `remove_node`, `connect`, `insert_between`),
    `validate` (dry-run: missing nodes/connections/output indices/model files), `node_info` (queries `/object_info`).
  - `save_workflow` (`save`/`lock`/`verify_lock`), `get_workflow` (list/get/analyze/query/strip/slice/from_image),
    `visualize_workflow` (Mermaid + a lossless graph "DSL" with `to_dsl`/`from_dsl`).
  - `enqueue_workflow` (submit API-format JSON, non-blocking `prompt_id`), `queue` (list/status/edit/cancel),
    `get_history` (diagnose failures with tracebacks), `generate_image` (high-level, auto-builds txt2img),
    model management (`list_local_models`, `download_model`), `clear_vram` (ComfyUI `/free`).
- **Hermes support:** ships a setup command that writes its MCP entry into a Hermes config —
  `npx -y comfyui-mcp setup hermes` → `~/.hermes/config.yaml` ([README, Other agents & local LLMs](https://github.com/artokun/comfyui-mcp#other-agents--local-llms-hermes-openclaw-copilot-cli-ollama)).
  Their explicit model requirement for driving it: **"Tool calling is a hard requirement"**.

### 1.2 [shawnrushefsky/comfyui-mcp](https://github.com/shawnrushefsky/comfyui-mcp)

- **Status:** 20 stars, pushed 2026-01-28, MIT, TypeScript. Docker image
  `ghcr.io/shawnrushefsky/comfyui-mcp` or build from source (Node 18+)
  ([README, Installation](https://github.com/shawnrushefsky/comfyui-mcp#installation)).
- **Transport:** stdio (Docker `-i` / child process). No HTTP transport documented.
- **Tools (70+ example workflows baked in):** full reference at
  [README, Tools Reference](https://github.com/shawnrushefsky/comfyui-mcp#tools-reference):
  - Templates: `search_templates` / `get_template` / `save_template` / `delete_template`,
    plus 70+ workflows scraped from the [official ComfyUI examples](https://comfyanonymous.github.io/ComfyUI_examples/)
    (`list_examples`, `get_example_workflow`), `recommend_workflow` (model→workflow/settings/prompting guidance),
    `extract_workflow` (from PNG metadata).
  - **Node-by-node composition (creation capability):** `build_node` (emits valid node JSON with defaults),
    `get_node_info`, `find_nodes_by_type` (by input/output type), `list_nodes`, `validate_workflow`,
    then `run_workflow` (async with task IDs, or `sync`).
  - Queue/task management (`get_task`, `get_task_result`, `cancel_task`, `interrupt`), agent `save_note`/`search_notes`
    memory tools, `get_user_preferences` (mined from output history), SVG/font tools for img2img bases.
- **Config:** `COMFYUI_URL` env or config file, auto-discovery
  ([README, Configuration](https://github.com/shawnrushefsky/comfyui-mcp#configuration)).

### 1.3 [joenorton/comfyui-mcp-server](https://github.com/joenorton/comfyui-mcp-server)

- **Status:** 412 stars, pushed 2026-02-17, Apache-2.0, Python.
- **Transport:** **Streamable HTTP** at `http://127.0.0.1:9000/mcp` (recently replaced an older
  WebSocket approach) — configured with `"type": "streamable-http"` in client `.mcp.json`
  ([README, Quick Start](https://github.com/joenorton/comfyui-mcp-server#quick-start-23-minutes)).
- **Tools:** `generate_image`, `generate_song`, `regenerate` (param overrides on a stored workflow),
  `view_image`, job tools (`get_job`, `get_queue_status`, `cancel_job`), asset tools
  (`list_assets`, `get_asset_metadata`), `list_models`, `get_defaults`/`set_defaults`,
  `list_workflows`/`run_workflow`, publish tools
  ([README, Available Tools](https://github.com/joenorton/comfyui-mcp-server#available-tools)).
- **Workflow model:** discovery, not creation — JSON files dropped in `workflows/` are
  auto-exposed as tools via `PARAM_*` placeholders in the graph
  ([README, Custom Workflows](https://github.com/joenorton/comfyui-mcp-server#custom-workflows)).

### 1.4 [yjktech/comfyui-mcp](https://github.com/yjktech/comfyui-mcp) / [IO-AtelierTech/comfyui-mcp](https://github.com/IO-AtelierTech/comfyui-mcp)

Identical READMEs (yjktech appears to be the same project under a new name). Python +
FastMCP, MIT, no visible language stats (low activity), pushed 2025-12-28, ≤14 stars.
Tools: `generate_image`, `run_workflow`, **`execute_workflow` (arbitrary workflow dict)**,
`submit_workflow` (async with `prompt_id`), `get_prompt_status`, node/model discovery, and
"Workflow management: create, modify, save, and validate workflows"
([READMEs](https://github.com/yjktech/comfyui-mcp)). Mentioned only for completeness.

### 1.5 Context: first-party and adjacent

- **llama-server itself is an MCP client** — llama.cpp added `--mcp-servers-config` /
  `--mcp-servers-json` (Cursor-compatible JSON, **stdio transport only**) in
  [PR #26062](https://github.com/ggml-org/llama.cpp/pull/26062), documented in the
  [llama-server README, MCP servers](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md).
  That means Musebot's llama.cpp hosts could in principle host ComfyUI tools themselves —
  but that bypasses Musebot's own task queue and would not attach outputs to Discord replies.
- **Comfy-Org ships its own agent tooling** for Comfy Cloud (hosted MCP public beta, in-app
  agent, and a not-yet-public "Comfy Local MCP"), per the artokun README's comparison
  ([artokun README, Scope](https://github.com/artokun/comfyui-mcp#scope-local-remote-or-comfy-cloud),
  referencing [docs.comfy.org/agent-tools](https://docs.comfy.org/agent-tools)). Not usable
  against a self-hosted ComfyUI today; treat as a signal of where the upstream is going.

**Capability matrix:**

| Server                                                          | Exec. workflows          | Template search                                            | Author/edit workflows                             | Transports                                     | Language / status                |
| --------------------------------------------------------------- | ------------------------ | ---------------------------------------------------------- | ------------------------------------------------- | ---------------------------------------------- | -------------------------------- |
| [artokun](https://github.com/artokun/comfyui-mcp)               | ✅ enqueue/queue/history | ✅ packs, registry, installed models                       | ✅ create/modify/validate/node_info/save          | stdio, Streamable HTTP (`--http`), tunnel+auth | TS, MIT, hot (2026-11)           |
| [shawnrushefsky](https://github.com/shawnrushefsky/comfyui-mcp) | ✅ task-based            | ✅ templates + 70 official examples + `recommend_workflow` | ✅ `build_node`-style composition + validation    | stdio only                                     | TS, MIT, quiet (2026-01)         |
| [joenorton](https://github.com/joenorton/comfyui-mcp-server)    | ✅ + job/assets          | ✅ auto-discovered files                                   | ❌ (author JSON files yourself, `PARAM_*` slots)  | Streamable HTTP                                | Py, Apache-2.0, active (2026-02) |
| [yjktech/IO-Atelier](https://github.com/yjktech/comfyui-mcp)    | ✅ incl. arbitrary dicts | minimal                                                    | "create, modify, save, validate" (template-based) | stdio (FastMCP)                                | Py, MIT, low activity            |

---

## 2. MCP client integration from Node.js/TypeScript ESM

- **Package:** [`@modelcontextprotocol/sdk`](https://www.npmjs.com/package/@modelcontextprotocol/sdk)
  — official TypeScript SDK by Anthropic, **license MIT**, `engines: node >=18`, ships dual
  ESM + CJS builds (`dist/esm`, `dist/cjs`), verified via the npm registry API on 2026-11-17:
  **latest = 1.32.2** (the only dist-tag), with a `zod` peer dependency (required) and
  `ajv`, `express`/`hono` (server-side) among dependencies
  ([registry entry](https://registry.npmjs.org/@modelcontextprotocol/sdk/latest)).
  ESM works fine for Musebot's strict `"type": "module"` setup (subpath imports like
  `@modelcontextprotocol/sdk/client/index.js`).
- **Client API surface (v1):** `Client` from `@modelcontextprotocol/sdk/client/index.js`,
  transports `StdioClientTransport` (`client/stdio.js`),
  `StreamableHTTPClientTransport` (`client/streamableHttp.js`),
  `SSEClientTransport` (`client/sse.js`, legacy/deprecated) —
  [v1 client docs](https://ts.sdk.modelcontextprotocol.io/client.html). Core verbs:
  `client.connect(transport)`, `client.listTools()`, `client.callTool({ name, arguments })`
  (result is `{ content, isError?, structuredContent? }`).
- **v2 line (monorepo `main`):** the
  [modelcontextprotocol/typescript-sdk](https://github.com/modelcontextprotocol/typescript-sdk)
  repo main branch is the v2 rewrite targeting the **2026-07-28 spec revision, which is
  stateless** (no `initialize` handshake / session id; "cross-call state is passed as an
  explicit handle in ordinary tool arguments"), with migration docs
  ([docs/migration/upgrade-to-v2.md](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/migration/upgrade-to-v2.md),
  [protocol-versions.md](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/protocol-versions.md)).
  Its client docs are under [docs/clients/](https://github.com/modelcontextprotocol/typescript-sdk/tree/main/docs/clients) —
  e.g. [calling.md](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/clients/calling.md)
  shows paginated `listTools()` aggregation, `callTool` with `isError`/`structuredContent`,
  progress callbacks, and `ping()`. npm still publishes the v1 line as `latest`, so **pin
  1.x for stability today** and note that v1 and v2 APIs differ.
- **Spec:** the MCP transports page defines two standard bindings — stdio and Streamable HTTP
  (each message = POST to a single MCP endpoint; replies as JSON or a request-scoped SSE
  stream) — plus custom transports; legacy HTTP+SSE is backward-compat only
  ([MCP spec, Transports, 2026-07-28 revision](https://modelcontextprotocol.io/specification/latest/basic/transports)).
- **What wiring a client to an already-running HTTP MCP server actually takes** (v1):

  ```ts
  import { Client } from '@modelcontextprotocol/sdk/client/index.js';
  import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

  const client = new Client(
    { name: 'musebot', version: '10.0.1' },
    { capabilities: {} }
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL('http://127.0.0.1:9100/mcp'))
  );
  const { tools } = await client.listTools();
  const result = await client.callTool({
    name: 'enqueue_workflow',
    arguments: { action: 'enqueue', workflow },
  });
  ```

  Auth to the server is plain HTTP headers (`Authorization: Bearer …` / `X-API-Key` for
  artokun; OAuth helpers exist in the SDK for the general case, see
  [v1 client docs, OAuth](https://ts.sdk.modelcontextprotocol.io/client.html)). The whole
  glue for one fixed server is ~a page of code; the SDK only earns its keep if Musebot wants
  stdio-spawned servers or OAuth too.

---

## 3. Local recon: the Hermes deployment

**What was found on disk:** the project lives at
`C:\Users\Zack\Projects\xcjs\xcjs-docker-hermes` (verified via directory listing). It is a
GitLab-deployment repo — file inventory: `.gitlab-ci.yml`, `docker-compose.yml`,
`Dockerfile`, `setup.sh`, `logo.png`, and a boilerplate GitLab README
(`C:\Users\Zack\Projects\xcjs\xcjs-docker-hermes\README.md`, lines 1–20, pointing at
`https://dev.xcjs.com/xcjs/xcjs-docker-hermes.git`). There is **no `~/.hermes` directory** on
this machine, and **direct reads of `docker-compose.yml`/`setup.sh` were declined** in this
session, so the _specific_ MCP server URL/command in that deployment could **not** be verified.
Anything below about how Hermes wires MCP is therefore from Hermes's own primary sources.

**What Hermes is:** [NousResearch/hermes-agent](https://github.com/nousresearch/hermes-agent)
(MIT, Python) — a CLI coding/agent harness with a "messaging gateway" that fronts the same
agent from Telegram, **Discord**, Slack, WhatsApp, Signal, Home Assistant
([README](https://github.com/nousresearch/hermes-agent); docs:
[messaging gateway](https://hermes-agent.nousresearch.com/docs/user-guide/messaging)). It is
an OpenAI-compatible client itself — Ollama's docs even have a first-party
[Integrations: Hermes Agent](https://docs.ollama.com/integrations/hermes.md) page, and its
FAQ describes driving local endpoints (Ollama, vLLM, llama.cpp server) via `provider: custom`
([FAQ](https://hermes-agent.nousresearch.com/docs/reference/faq)).

**How Hermes connects to MCP servers** (primary sources):

- Config is split `~/.hermes/config.yaml` (settings) + `~/.hermes/.env` (secrets)
  ([Configuration docs](https://hermes-agent.nousresearch.com/docs/user-guide/configuration)).
- MCP servers are declared under `mcp_servers:` in `config.yaml` (stdio style: `command`,
  `args`, `env`), per the
  [Quickstart MCP section](https://hermes-agent.nousresearch.com/docs/getting-started/quickstart)
  and the
  [FAQ (filesystem server example)](https://hermes-agent.nousresearch.com/docs/reference/faq):
  ```yaml
  # ~/.hermes/config.yaml
  mcp_servers:
    github:
      command: npx
      args: ['-y', '@modelcontextprotocol/server-github']
      env: { GITHUB_PERSONAL_ACCESS_TOKEN: 'ghp_xxx' }
  ```
- The ComfyUI tie-in: **artokun's comfyui-mcp explicitly ships Hermes setup** —
  `npx -y comfyui-mcp setup hermes` writes the server entry into `~/.hermes/config.yaml`
  ([artokun README, Other agents & local LLMs (Hermes, …)](https://github.com/artokun/comfyui-mcp#other-agents--local-llms-hermes-openclaw-copilot-cli-ollama)).
  So the documented, supported way a Hermes install invokes a "ComfyUI MCP server" is an
  artokun-style stdio server entry in `config.yaml`. Whether the `xcjs-docker-hermes`
  compose file actually mounts a `config.yaml` with such an entry, and which server
  (`comfyui-mcp`, `comfyui-mcp-server`, or a URL-based HTTP entry), remains **unverified** —
  reopen `docker-compose.yml`/`setup.sh` in a session where cross-repo reads are approved.
- A reusable Hermes guardrail for Musebot's agent mode: Hermes budget-caps MCP tool output
  and spills large results to disk (`mcp_result_size_chars: 50000`, `$HERMES_HOME/cache/spillover`,
  full result readable by `read_file`) —
  [cli-config.yaml.example](https://github.com/NousResearch/hermes-agent/blob/main/cli-config.yaml.example).

**Practical takeaway:** an existing, documented MCP setup pattern exists to copy
(`mcp_servers:` stdio entries; artokun has a one-command writer for it), but since Musebot
would speak to ComfyUI through its own `ComfyUiClient` anyway (§5), the main reusable asset
is the _configuration convention_ and the artokun server, not a client library from Hermes.

---

## 4. OpenAI-compatible tool calling on the host platforms

### 4.1 Ollama (local server)

- **Native `/api/chat` accepts `tools` since v0.3.0** (July 25, 2024). Release notes name the
  field and list the launch models — Llama 3.1, Mistral Large 2, Firefunction v2,
  llama3-groq-tool-use — i.e. **tool-trained models only**
  ([v0.3.0 release notes](https://github.com/ollama/ollama/releases/tag/v0.3.0)).
- **Streaming with tool calls since v0.8.0** (May 28, 2025):
  ["Ollama will now stream responses with tool calls"](https://github.com/ollama/ollama/releases/tag/v0.8.0),
  [blog](https://ollama.com/blog/streaming-tool). Current guidance: while streaming, accumulate
  every `thinking`/`content`/`tool_calls` chunk and return them together with tool results in
  the follow-up request ([Tool calling docs](https://docs.ollama.com/capabilities/tool-calling)).
- **Parallel + multi-turn agent loop** are documented first-party on the same page (single-shot,
  parallel, and a `while` agent-loop example with streaming)
  ([docs.ollama.com/capabilities/tool-calling](https://docs.ollama.com/capabilities/tool-calling)).
  No version floor is stated there; release-note mentions of parallel tool calling appear from
  v0.17.4/v0.20.6 (2026) ([releases index](https://github.com/ollama/ollama/releases)), so
  treat parallel support as a recent-server feature and don't rely on it for older deployments.
- **OpenAI-compat `/v1/chat/completions` supports `tools` but NOT `tool_choice`** — the
  compatibility matrix marks `tools` ✓ and `tool_choice` ✗
  ([OpenAI compatibility page](https://docs.ollama.com/api/openai-compatibility.md)). It also
  supports the Responses API `/v1/responses` with function tools (non-stateful, since v0.13.3).
  Note the _native_ `/api/chat` tool-call shape differs from OpenAI's (no `id`/`arguments`-as-string;
  Ollama returns `function.arguments` as an object) — Musebot's `LlmClient` speaks `/v1`, so the
  OpenAI shape applies.
- **Model requirement:** tool-calling works only with models trained for it (the launch list in
  the v0.3.0 notes; gemma3 famously lacks native tool calling per
  [artokun's local-LLM guide](https://github.com/artokun/comfyui-mcp), which also warns
  "format: json" can't be combined with tools — same failure mode documented to users in
  [ollama#11185](https://github.com/ollama/ollama/issues/11185)).

### 4.2 Ollama Cloud

- Cloud runs the **same API surface**: call `https://ollama.com/api` (native, `Authorization:
Bearer $OLLAMA_API_KEY`) or use OpenAI/Anthropic-compatible clients against it
  ([Creating an API key](https://docs.ollama.com/cloud/api.md),
  [Cloud docs](https://docs.ollama.com/cloud.md)). The OpenAI base URL for cloud is
  `https://ollama.com/v1` with `OLLAMA_API_KEY`
  ([OpenAI compatibility page, Direct cloud access](https://docs.ollama.com/api/openai-compatibility.md)).
- Cloud exclusions call out tools-adjacent limits explicitly: the cloud API "does not support
  stateful Responses, built-in web search through `/v1/responses`, or custom/freeform
  tool-call replay" — ordinary function tools on `/v1/chat/completions` (or `/api/chat`) are in
  ([same page](https://docs.ollama.com/api/openai-compatibility.md)). Cloud models don't
  support structured outputs ([Cloud docs](https://docs.ollama.com/cloud.md)) — relevant if the
  agent ever wants schema-constrained tool argument output.

### 4.3 llama.cpp `llama-server`

- **Tool calling is universal, not model-gated, by design**: `common/chat.h` added "OpenAI-style
  function calling … support for all models" with native handlers (Llama 3.1/3.2/3.3 incl. llama.cpp's
  builtin tool formats, Functionary, Hermes 2/3, Qwen 2.5 (Coder), Mistral Nemo, Firefunction v2,
  Command R7B, DeepSeek R1, GPT-OSS/Harmony) and a **"Generic" handler that converts OpenAI tools
  into a prompt dialect for any other template** ("Generic" appears in server logs; costs more
  tokens, less efficient) — [docs/function-calling.md](https://github.com/ggml-org/llama.cpp/blob/master/docs/function-calling.md).
- **Date/version:** the underlying PR
  [#9639 "Tool call support (generic + native for Llama, Functionary, Hermes, Mistral, Firefunction, DeepSeek) w/ lazy grammars"](https://github.com/ggml-org/llama.cpp/pull/9639)
  merged **2025-01-30** (verified via GitHub API). Today the server README lists
  "[Function calling] / tool use for ~any model" as a headline feature and `--jinja` is
  **default-enabled** ([llama-server README](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md));
  on older builds `--jinja` had to be passed explicitly (as the function-calling doc still shows).
- **Templates:** needs a tools-enabled Jinja template for native behavior; verify via
  `chat_template` / `chat_template_tool_use` in `GET /props`; `--chat-template` / `--chat-template-file`
  can override ([function-calling.md](https://github.com/ggml-org/llama.cpp/blob/master/docs/function-calling.md)).
- **Parallel tool calls are opt-in**: `"parallel_tool_calls": true` in the payload (disabled by
  default server-side) ([function-calling.md](https://github.com/ggml-org/llama.cpp/blob/master/docs/function-calling.md)).
- **Streaming:** the server streams tool-call deltas, but there is a live rough edge — two
  parallel streamed tool calls can currently reuse the same `delta.tool_calls[].id`
  ([issue #27966](https://github.com/ggml-org/llama.cpp/issues/27966)); assemble streamed calls
  by `index` and defensively assign your own ids.
- **OpenAI response shape** from llama-server matches the classic format:
  `finish_reason: "tool_calls"`, `message.tool_calls[{name, arguments(JSON string)}]`
  ([example output in function-calling.md](https://github.com/ggml-org/llama.cpp/blob/master/docs/function-calling.md)).

### 4.4 The reference shape (OpenAI API)

Primary source, fetched live:
[OpenAI API reference — Create chat completion](https://platform.openai.com/docs/api-reference/chat/create):

- Request: `tools: [{ type: "function", function: { name, description?, parameters (JSON Schema), strict? } }]`;
  optional `tool_choice` (`none` / `auto` / `required` / named function), `parallel_tool_calls` (default true).
- Response: `choices[].finish_reason === "tool_calls"` and
  `choices[].message.tool_calls: [{ id, type: "function", function: { name, arguments: <JSON string> } }]`.
- Follow-up: messages continue with `{ role: "tool", tool_call_id, content }`; the assistant message
  with `tool_calls` is replayed into history as-is. Streaming deltas carry
  `delta.tool_calls[{index, id?, function?{name?, arguments-partial}}]` to be assembled client-side.

---

## 5. Alternatives to MCP: direct ComfyUI HTTP API for custom workflows

Musebot's `ComfyUiClient` already POSTs workflow graphs — building a graph from scratch needs
exactly three things, all first-party:

1. **Node registry / schemas:** `GET /object_info` (all nodes) and `GET /object_info/{node_class}`
   return each node's inputs, defaults, and value options. Primary source:
   [ComfyUI `server.py`, lines 892–905](https://github.com/comfyanonymous/ComfyUI/blob/master/server.py).
   Both MCP servers above (artokun `create_workflow action:"node_info"`; shawnrushefsky
   `list_nodes`/`get_node_info`/`build_node`) are implemented as plain clients of this endpoint —
   proof that a schema-driven builder is a normal client-side program, no MCP required.
2. **Graph format:** API-format workflow JSON is `{ "<node_id>": { "class_type", "inputs", "_meta"? } }`,
   with node inputs wired as `["<node_id>", <output_slot>]` — the exact shape Musebot executes today;
   see the official [ComfyUI examples](https://comfyanonymous.github.io/ComfyUI_examples/) (each
   example ships its API-format JSON) and `class_type` handling in
   [`execution.py` validate_prompt (line 1176)](https://github.com/comfyanonymous/ComfyUI/blob/master/execution.py).
3. **Validation + execution:** `POST /prompt` takes `{ prompt, prompt_id? (UUID), extra_data, client_id, front, number }`,
   runs full server-side validation (`execution.validate_prompt`) and returns
   `{ prompt_id, number, node_errors }` with typed errors like `missing_node_type`
   ([`server.py` post_prompt, lines 1164–1247](https://github.com/comfyanonymous/ComfyUI/blob/master/server.py));
   `/queue`, `/history(/{prompt_id})`, `POST /interrupt`, `POST /free`, `/upload/image`, `/view`,
   `/ws` (WebSocket progress) round out execution — same file,
   [routes at lines 336, 536, 599, 774, 1137, 1156, 1248, 1262, 1294](https://github.com/comfyanonymous/ComfyUI/blob/master/server.py).
   Newer builds add a jobs API (`GET /api/jobs`, `POST /api/jobs/{job_id}/cancel`) — server.py, lines 913–1081.

**What "creating a workflow" actually means:** ComfyUI has no server-side authoring API — a
workflow _is_ the JSON graph. So a Musebot "create custom workflow" tool = templating/assembly
of that JSON + a validation pass. There is strong (and inspectable) prior art for the builder
logic without MCP: artokun's `workflow-composer.ts` templates + `modify` ops + validator, and
shawnrushefsky's `build_node`/`get_node_info`/`find_nodes_by_type`/`validate_workflow`
([tools referenced in §1](#1-comfyui-mcp-servers)). The natural Musebot fit is to persist created
graphs into the existing per-bot workflow catalog (`workflows/<botId>/<featureType>/`) that
`WorkflowService` already reads, and execute via `ComfyUiClient` — the existing task queue,
post-processors, and attachment flow all apply unchanged ([Agent Mode architecture](../agent/03-how-it-works.md)).

**MCP's marginal value here** is not execution (ComfyUiClient does that) but its _ecosystem
tools_: registry search, model download, failure diagnosis, template libraries. Those can be
borrowed as patterns (or run the artokun server in `--http` mode if the full toolset is wanted)
rather than embedded.

---

## 6. Prior art / anti-goals check

One documented harness is the closest match — deliberately kept light.

- **[NousResearch/hermes-agent](https://github.com/nousresearch/hermes-agent)** is a
  tool-calling agent harness that already runs behind Discord (among other messengers) and
  solves the exact per-user problems Musebot's agent mode will face. Worth borrowing, from
  its docs:
  - **Per-user authorization layers** for the gateway: `*_ALLOWED_USERS` allowlists, DM-pairing
    codes approved via CLI, fail-closed defaults, layered `_is_user_authorized()`
    ([Security](https://hermes-agent.nousresearch.com/docs/user-guide/security),
    [Messaging gateway](https://hermes-agent.nousresearch.com/docs/user-guide/messaging)).
  - **Session model per channel/DM** (each DM its own session; threads; mention gating;
    free-response channels) — maps neatly onto "a user may only query their own history":
    scope tool calls by the verified Discord user id, not model-declared identity
    ([Discord docs](https://hermes-agent.nousresearch.com/docs/user-guide/messaging/discord),
    [FAQ: multiple users](https://hermes-agent.nousresearch.com/docs/reference/faq)).
  - **Tool-result budgeting** (spill large MCP results to disk, keep summaries in context)
    ([cli-config.yaml.example](https://github.com/NousResearch/hermes-agent/blob/main/cli-config.yaml.example)).
    Hermes is also the plausible referent of the local deployment in §3.

Other Discord agent bots exist but are either older/completions-era or less documented; given
the anti-goal, no more depth taken here.

---

## 7. Options and recommendations

### (a) Workflow creation capability: MCP client vs. direct ComfyUI API

|                     | **Direct ComfyUI API (native agent tools)**                                               | **MCP client → ComfyUI MCP server**                                                                                                                                         |
| ------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Execution path      | Reuses `ComfyUiClient`, `TaskQueue`, `IWorkflowMutator`, attachment flow                  | Server executes via its own ComfyUI HTTP client; Musebot must still fetch/attach outputs, and duplicates host/timeout/queue config                                          |
| Creation capability | Build it: templating + `/object_info`-driven composition + `POST /prompt` validation (§5) | Buy it: artokun `create_workflow`/`save_workflow` (full create/modify/validate); shawnrushefsky `build_node` set. Both implement the same client-side pattern Musebot would |
| New runtime deps    | None (graph JSON + HTTP)                                                                  | `@modelcontextprotocol/sdk` (+`zod`); a second process to run (`npx comfyui-mcp`, stdio; or streamable-HTTP `--http` mode)                                                  |
| Discord fit         | Outputs attach to the reply through existing task channel machinery                       | Tool results come back as MCP content; wiring file bytes from MCP results into Discord attachments is bespoke                                                               |
| Blast radius        | New tools only                                                                            | Adds a moving target (artokun is fast-moving, Node 22.14+/24 requirement) between Musebot and ComfyUI                                                                       |

**Recommendation:** make the agent loop's ComfyUI tools **native** (direct HTTP via the
existing client stack) — execution, discovery (`/object_info`, model listing), and a
workflow-authoring tool persisted into `workflows/<botId>/<featureType>/`. Use the best MCP
server (artokun, [§1.1](#11-artokuncomfyui-mcp--the-strongest-candidate)) as a **reference
implementation for composer/validator/diagnostics logic**, not as a runtime dependency. If the
team still wants a ComfyUI MCP server in the loop (e.g., to leverage its model-download and
failure-diagnosis tools), run artokun in **Streamable HTTP mode** (`comfyui-mcp --http`) and
connect with the SDK client — that keeps it an addressable service rather than a child process.
"Creating custom ComfyUI workflows via MCP" is real but not MCP-exclusive: §5 shows the same
capability is one templating tool away on the API Musebot already uses.

### (b) MCP client library choice

- **`@modelcontextprotocol/sdk` v1 (pin 1.x; latest = 1.32.2)** — MIT, Node ≥18, dual
  ESM/CJS, `Client` + `StdioClientTransport`/`StreamableHTTPClientTransport` (SSE legacy
  deprecated), `listTools`/`callTool`
  ([npm](https://www.npmjs.com/package/@modelcontextprotocol/sdk),
  [v1 client docs](https://ts.sdk.modelcontextprotocol.io/client.html)). npm has no 2.x dist-tag;
  the monorepo `main` branch is the v2 rewrite for the **stateless 2026-07-28 spec** with a
  different surface ([migration docs](https://github.com/modelcontextprotocol/typescript-sdk/blob/main/docs/migration/upgrade-to-v2.md))
  — wait for it to be published as `latest` before considering v2.
- Budget one tool in the agent loop for it (`mcp_tool_call`-style) only if a server is
  adopted wholesale; otherwise fold the specific capabilities into native tools.
- Hermes context: Hermes spawns MCP servers via stdio config entries (§3), so a Musebot-side
  client should target **Streamable HTTP** for a shared server instance, or replicate the
  stdio spawn if parity with Hermes's setup is desired.

### (c) Version constraints for host tool calling

| Host             | Tools on OpenAI-compat route                                                                             | Since                                                                                                                                                                    | Caveats (primary sources)                                                                                                                                                                                                          |
| ---------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Ollama local** | `/v1/chat/completions` `tools` ✓, [`tool_choice` ✗](https://docs.ollama.com/api/openai-compatibility.md) | tools [v0.3.0](https://github.com/ollama/ollama/releases/tag/v0.3.0) (2024-07-25); streaming [v0.8.0](https://github.com/ollama/ollama/releases/tag/v0.8.0) (2025-05-28) | Tool-trained models only; no `tool_choice`/`n`/`logprobs`; streaming tool calls must be accumulated per [docs](https://docs.ollama.com/capabilities/tool-calling)                                                                  |
| **Ollama Cloud** | same `/v1` + native `/api` via [`https://ollama.com`](https://docs.ollama.com/cloud/api.md)              | —                                                                                                                                                                        | No stateful Responses, no `/v1/responses` built-in web search, no freeform tool-call replay; no structured outputs ([cloud docs](https://docs.ollama.com/cloud.md), [compat](https://docs.ollama.com/api/openai-compatibility.md)) |
| **llama.cpp**    | tools on `/v1/chat/completions`, universal incl. generic fallback                                        | [PR #9639](https://github.com/ggml-org/llama.cpp/pull/9639) merged 2025-01-30 (then `--jinja` required; now default-on)                                                  | Prefer tool-trained templates (check `/props`); `parallel_tool_calls` opt-in; streamed parallel calls can emit duplicate `tool_call.id` ([#27966](https://github.com/ggml-org/llama.cpp/issues/27966))                             |

**Practical floor for `LlmClient`:** any Ollama ≥ v0.3-era deployment already serves `tools`
on the route Musebot uses; real work is in the client — send `tools` (OpenAI `function` shape),
parse non-streaming `tool_calls`, assemble streaming `delta.tool_calls` by `index`, replay the
assistant message and append `{ role: "tool", tool_call_id, content }`, and gate agent mode on
models known to be tool-capable (per Ollama's model library tags / llama.cpp `/props`).

### (d) Sequencing sketch (no commitments)

1. `LlmClient`: `tools` + `tool_calls` (streaming + non-streaming) + tool-role messages.
2. Native agent tools first: web search, per-user history search (hard-scoped by verified
   Discord user id, borrowing Hermes's authorization-session mapping), workflow listing/use.
3. ComfyUI tools via `ComfyUiClient`: template listing → execution → (then) a
   create/modify/validate authoring tool modeled on artokun's `create_workflow` ops.
4. Evaluate an MCP client (artokun server, HTTP mode) only if a specific capability gap
   (model downloads, registry search, failure diagnosis) justifies the dependency.
