# AGENTS.md — Musebot

## Project Overview

Musebot is a Discord bot that bridges multiple generative AI systems into
Discord. It connects to **any OpenAI-compatible LLM platform** (Ollama,
llama.cpp's `llama-server`, hosted APIs) for LLM chat and **ComfyUI** for media
generation (images, video, audio, music). The bot operates in one of three
modes configured via config: `chat` (LLM-powered conversation), `media`
(generative media via ComfyUI workflows), or `agent` (a tool-calling agent
loop with a curated surface — see `src/services/agent/` and
`docs/agent/01-agent-mode.md`).

- **Language:** TypeScript (ES2022, ESNext modules)
- **Runtime:** Node.js
- **Package Manager:** npm
- **Version:** 10.0.1

## Repository Structure

```text
src/                          # TypeScript source
  app.ts                      # Entry point — per-bot bootstrap (see Boot Sequence)
  polyfills.ts                # BigInt JSON serialization polyfill
  constants/                  # App-wide constants (Globals, FileConstants)
  enums/                      # Shared enums (BotMode, BotInteraction, HttpMethod, TaskQueueStrategy, ...)
  models/                     # Shared interfaces (IHttpExchange and attached-data variants)
  types/                      # Utility types (Dictionary)
  utilities/                  # Pure utility functions (string-utilities, random-utilities)
  test-utils/                 # Shared test helpers (mockBotServiceContainer)
  services/
    BotServiceContainer.ts    # Bot-scoped IoC container (composition root per bot)
    GlobalServiceContainer.ts # Global IoC container (global config, TaskQueue, parallelization)
    IBotServiceContainer.ts   # Interfaces for both containers (also IGlobalServiceContainer.ts)
    Logger.ts / ILogger.ts    # Timestamped prefix logger with debug/info/warn/error levels
    environment-settings/     # ConfigLoader (config.jsonc/config.json via JSON5), ConfigurationService,
                              #   IBotConfig, IGlobalConfiguration
    features/                 # FeatureService (feature probing), ContentTypeService;
                              #   enum/SupportedFeature
    help/                     # Help text generation (BaseHelpService, IHelpService)
    parallelization/          # ParallelStrategy / SerialStrategy; ITaskChannelPostProcessor
                              #   implementations (Llm, ComfyUi, GenerativeAi, NoOp); ResourceType
    tasks/                    # TaskQueue; models/BaseTask, TaskChannel; enums/TaskStatus
    clients/
      chat/                   # Client-level interfaces (IGenerativeChatClient, IReplyService,
                              #   ITypingService, input/output message filters, message extraction,
                              #   attachments)
        discord/              # Discord-specific: GenerativeChatClient, GenerativeMediaChatClient,
                              #   BaseDiscordClient; filters/; services/ (reply, typing, mention,
                              #   attachment services); components/ (action rows, button rows,
                              #   buttons); commands/ (slash command registrar, memory command);
                              #   llm/ (Discord LLM glue: message factories, LlmReplyService,
                              #   LlmStreamingReplyService); comfy-ui/ (ComfyUiReplyService)
        llm/                  # Discord LLM client layer: LlmClient, LlmHostFlavorRegistry,
                              #   constants/, enums/ (LlmHostFlavor, LlmModality, LlmRole),
                              #   lifecycle/, memory/, models/, services/, tasks/, help/
        media/                # ComfyUI client layer: comfy-ui/ (ComfyUiClient, extensions/,
                              #   models/ incl. music/, services/ incl. workflow-mutators/, tasks/),
                              #   help/ (MediaHelpService), stable-diffusion/ (legacy constants)
        internal/             # Internal-only tasks (ShowHelpTask)
workflows/                    # ComfyUI workflow JSON files (see Workflow Files)
docs/                         # End-user documentation — VuePress 2 (adr/, chat/, media/,
                              #   musebot/, superpowers/, user-guide/)
scripts/                      # Node scripts (generate-seo-images.mjs)
coverage/                     # Jest coverage reports
```

## Architecture & Key Patterns

### Boot Sequence (`src/app.ts`)

1. `ConfigLoader.load()` parses `config.jsonc` (or `config.json`) with JSON5.
2. For each `bots[]` entry: a `GlobalServiceContainer` is built from
   `config.global`, then a `BotServiceContainer` from `(globalServices, botConfig)`.
3. `featureService.loadFeatures()` probes hosts and workflows, then
   `generativeChatClient.login()` connects to Discord (the mode-appropriate
   client is selected in the `BotServiceContainer` constructor).
4. `SIGINT`/`SIGTERM`/`exit` handlers close the memory database.

Top-level awaits are not compatible with Parcel/Pkg — keep the promise-chain
style in `app.ts`.

### Dependency Injection

Two IoC containers split global vs. bot scope:

- **`GlobalServiceContainer`** (one per process): holds `IGlobalConfiguration`,
  the `TaskQueue`, and the `IParallelizationStrategy` chosen from
  `global.taskQueue.strategy`. It also selects the `ITaskChannelPostProcessor`
  for a task channel by `ResourceType` prefix (LLM, Media, GenerativeAI, NoOp).
- **`BotServiceContainer`** (one per bot): everything bot-scoped. It manages:

  - **Singletons:** `ConfigurationService`, `WorkflowService`,
    `WebContentService`, `FeatureService`, `TypingService`, `DiscordClient`,
    `GenerativeChatClient` (mode-specific), `HelpService` (mode-specific),
    plus lazily-created `LlmHostFlavorRegistry`, memory service, context
    services, and LLM chat message factory.
  - **Transients:** `ContentTypeService`, `DiscordReplyService`,
    `ComfyUiClient`, `LlmClient`, LLM reply services,
    `ActionRowBuilderFactory`.
  - **Factories:** `getLogger()`, task factories (`getMessageTask()`,
    `getInteractionTask()`, `getLlm*Task()`, ...), `getWorkflowMutator()`.

All services receive the container via constructor injection and access
dependencies through its interface.

### Feature Detection

`FeatureService.loadFeatures()` determines which `SupportedFeature` values are
available:

1. `WorkflowService.loadWorkflows()` reads the workflow catalog.
2. Each configured LLM host is probed by `LlmHostFlavorRegistry.probeHost()`.
3. `Txt2Txt` when LLM hosts + models are configured; then each model is probed
   for vision (`LlmClient.hasVisionCapability`) → `Vision`.
4. `LongTermMemory` when a chat-mode bot has hosts and an `embeddingModel`.
5. Any feature backed by a workflow type when ComfyUI hosts are configured
   and workflows of that type exist.

`SupportedFeature` values: `Txt2Txt`, `Txt2Img`, `Txt2Vid`, `Txt2Music`,
`Txt2Audio`, `Img2Img`, `ContextualImg2Img`, `Img2Vid`, `LongTermMemory`,
`Vision`. Guard features with `featureService.hasFeature(...)` before
creating tasks.

### LLM Host Lifecycle (Strategy Pattern)

At startup, `LlmHostFlavorRegistry` classifies each configured LLM host
(probing `/api/ps` → Ollama, `/models` → llama.cpp router, `/props` →
llama.cpp single-model, otherwise generic) and resolves whether it is local
(RFC 1918 / Tailscale CGNAT / link-local / IPv6 ULA, or explicit `isLocal`
config flag). Each transient `LlmClient` then selects an
`ILlmLifecycleStrategy` for its host:

- **Ollama** — unload via `/api/generate` with `keep_alive: 0`, verify via
  `/api/ps`; auto-detects vision (`/api/show` capabilities) and context
  window (`/api/show` `context_length`)
- **LlamaCppRouter** — unload via `POST /models/unload`, verify via
  `/models`; context window and vision from the `/models` catalog
  (`context_length`, `architecture.input_modalities`)
- **LlamaCppSingle** — no unload endpoint; waits for `is_sleeping` in
  `/props` (requires `--sleep-idle-seconds` server-side); no catalog probes —
  no context-window or vision detection
- **Null** — non-local and generic hosts: no lifecycle management; context
  window and vision from the `/models` catalog (`context_length`,
  `architecture.input_modalities`)

Context-window and vision values resolve with configuration winning over API
detection: a model declared in `llm.models` with modalities (or
`contextWindow` in config) never consults the host for that capability.

### Task System

Work is modeled as `BaseTask<T>` instances dispatched through a `TaskQueue`
per task channel (`TaskChannel`). The queue supports `Parallel` or `Serial`
strategies. Task channels are named by `ResourceType` prefix so the global
container can attach the right post-processor (LLM, ComfyUI, GenerativeAI,
NoOp). Tasks include LLM generate/message tasks (plus structured, embed, and
emoji-reaction variants) and ComfyUI media tasks (`ComfyUiMessageTask`,
`ComfyUiInteractionTask`, `ComfyUiImg2ImgInteractionTask`,
`ComfyUiAttachmentTask`, `ShowDescriptionTask`).

### Workflow Mutators

ComfyUI workflows are modified at runtime by `IWorkflowMutator`
implementations. The correct mutator is selected based on `BotInteraction` type
and workflow `SupportedFeature` type. Mutators include: `RetryMutator`,
`ExpandPromptMutator`, `RandomPromptMutator`, `GuidanceScaleMutator`,
`MessageToMediaMutator`, `MessageToMusicMutator`, `ContextualMediaMutator`,
`JsonMutator`. Exactly one mutator must match — ambiguous selection throws.

### Bot Modes

The `BotMode` enum (`src/enums/BotMode.ts`) determines mode at startup —
`Chat` and `Media`. (The bot's configured `bots[].mode` is surfaced by
`IConfigurationService.botFunction`, a legacy getter name retained in the
codebase.)

- **`Chat`** — `GenerativeChatClient` + `LlmClient` for LLM conversation with
  context management, streaming support, long-term memory, slash commands,
  and clear-context buttons (`BotInteraction.ClearContext*`).
- **`Media`** — `GenerativeMediaChatClient` + `ComfyUiClient` for media
  generation with interactive Discord buttons (retry, randomize, expand
  prompt, guidance scale, show source — see `BotInteraction`).

Each mode wires its own `IHelpService` subclass (`ChatHelpService` /
`MediaHelpService`) in the `BotServiceContainer` constructor.

## Build System

### Build Pipeline

1. **`npm run build`** — Compiles TypeScript to `build/tsc/` (`tsc -p tsconfig.build.json`)
2. **`npm run parcel`** — Bundles `build/tsc/src/app.js` into
   `build/parcel/musebot.cjs` via Parcel
3. **`npm run build:bin`** — Packages into standalone binaries via `@yao-pkg/pkg`
   (`node24-linux-x64`, `node24-win-x64` → `build/pkg/`)

`prestart`, `preparcel`, and `prebuild:bin` chain these steps automatically.

### Key Commands

| Command                | Description                                  |
| ---------------------- | -------------------------------------------- |
| `npm install`          | Install dependencies                         |
| `npm start`            | Build (parcel) and run                       |
| `npm run start:only`   | Run without rebuilding                       |
| `npm run build`        | TypeScript compilation only                  |
| `npm run watch`        | TypeScript watch mode                        |
| `npm run parcel`       | Build + bundle                               |
| `npm run build:bin`    | Build + bundle + package standalone binaries |
| `npm run docs:dev`     | VuePress dev server for the docs site        |
| `npm run docs:build`   | Build the end-user documentation site        |
| `npm run images:seo`   | Generate SEO images for the docs             |
| `npm run lint`         | Run ESLint                                   |
| `npm run lint:fix`     | Run ESLint with auto-fix                     |
| `npm run format`       | Format code and docs with Prettier           |
| `npm run format:check` | Check formatting with Prettier               |
| `npm test`             | Run Jest tests (`--silent`, with coverage)   |

See `docs/` (VuePress 2) for end-user documentation.

### Docker

- **`Dockerfile`** — Multi-stage: builds the pkg binary on Node 24
  (`npm ci && npm run build:bin`), copies it into `debian:stable` for
  production
- **`Dockerfile.dist`** — Simpler distribution image for pre-built binaries
- **`Dockerfile.docs`** — Documentation build image
- **`docker-compose.yml`** — Builds from source and mounts
  `./config.jsonc:/app/config.jsonc` and `./workflows:/app/workflows`

## Configuration

All configuration is via `config.jsonc` (or `config.json`), JSON5-parsed by
`ConfigLoader` at startup. Key settings:

| Property                                      | Purpose                                                                                                                                                                                                                         |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bots[].botId`                                | Unique bot instance identifier; also selects the per-bot workflow folder (`./workflows/<botId>`)                                                                                                                                |
| `bots[].mode`                                 | `"chat"` or `"media"` — determines bot mode                                                                                                                                                                                     |
| `bots[].nodeEnvironment`                      | `"development"` or `"production"`                                                                                                                                                                                               |
| `bots[].chatApis.discord.token`               | Discord bot token                                                                                                                                                                                                               |
| `bots[].chatApis.discord.channels`            | Array of allowed channel IDs                                                                                                                                                                                                    |
| `bots[].chatApis.discord.channelsDisallowed`  | Array of disallowed channel IDs                                                                                                                                                                                                 |
| `bots[].chatApis.discord.privateMessageUsers` | User IDs who may DM the bot                                                                                                                                                                                                     |
| `bots[].requiresMention`                      | Whether the bot requires an @mention to respond                                                                                                                                                                                 |
| `bots[].responseRate`                         | Response probability percentage                                                                                                                                                                                                 |
| `bots[].errorMessage`                         | Custom error reply text                                                                                                                                                                                                         |
| `bots[].llm.hosts`                            | Array of LLM host objects (`{ url, token?, isLocal? }`) — `url` must include the OpenAI base route (usually `/v1`)                                                                                                              |
| `bots[].llm.models`                           | Array of model names or `{ name, inputModalities?, outputModalities? }` objects (modalities: text/image/video/audio; default `text`)                                                                                            |
| `bots[].llm.systemPrompt`                     | System prompt (string or array of strings)                                                                                                                                                                                      |
| `bots[].llm.streamsResponse`                  | Whether the LLM streams responses                                                                                                                                                                                               |
| `bots[].llm.timeoutMinutes`                   | Max minutes to wait for a non-streamed LLM response (0 = wait indefinitely)                                                                                                                                                     |
| `bots[].llm.embeddingModel`                   | Embedding model name (enables long-term memory in chat mode)                                                                                                                                                                    |
| `bots[].llm.embeddingInputLimitChars`         | Embedding input chunk size in characters — oversized inputs are chunked and pooled, not truncated (default 2000 characters)                                                                                                     |
| `bots[].llm.reasoningViewLines`               | Visible reasoning view line cap during streaming (default 25 lines)                                                                                                                                                             |
| `bots[].agent.maxIterations`                  | Agent-loop iteration cap per conversational turn (default 8 iterations)                                                                                                                                                         |
| `bots[].agent.turnTimeoutSeconds`             | Per-LLM-POST timeout for an agent-loop turn in seconds (default 120 seconds; 0 disables)                                                                                                                                        |
| `bots[].agent.turnRetries`                    | Failed agent-loop LLM turn retries on timeout, 5xx, or 429 (default 2 retries; other 4xx never retried)                                                                                                                         |
| `bots[].agent.mediaStore.*`                   | Per-channel media store limits (`maxObjectMegabytes` default 24 MB, `maxChannelMegabytes` default 96 MB, `maxEntriesPerChannel` default 100 entries, `maxTotalMegabytes` default 384 MB, `idleTtlMinutes` default 1440 minutes) |
| `bots[].agent.scratchpad.*`                   | Per-channel scratchpad limits (`maxValueChars` default 4096 characters, `maxEntries` default 20 notes, `maxTotalChars` default 8192 characters)                                                                                 |
| `bots[].agent.jobs.maxHistoryPerChannel`      | Settled agent job history retained per channel (default 100 jobs)                                                                                                                                                               |
| `bots[].agent.jobEvents.maxDeliveryAttempts`  | Max event-turn delivery attempts before dead-lettering (default 3 attempts; 0 = unlimited)                                                                                                                                      |
| `bots[].agent.jobEvents.retryDelaySeconds`    | Delay between event-turn delivery retries (default 30 seconds)                                                                                                                                                                  |
| `bots[].agent.recentChannelMessages`          | Recent channel messages injected before each normal agent turn (default 10 messages; 0 disables)                                                                                                                                |
| `bots[].agent.maxContextChars`                | Serialized context character budget before deterministic compaction (default 80000 characters)                                                                                                                                  |
| `bots[].agent.destructiveToolRoleIds`         | Guild role IDs allowed to call destructive tools (default `[]` = unrestricted)                                                                                                                                                  |
| `bots[].agent.writeToolRoleIds`               | Guild role IDs allowed to call write tools (default `[]` = unrestricted)                                                                                                                                                        |
| `bots[].agent.excludedTools`                  | Tool names omitted from the agent registry (default `[]`)                                                                                                                                                                       |
| `bots[].llm.topK`                             | Number of similar memories retrieved per prompt (default 5 memories)                                                                                                                                                            |
| `bots[].llm.contextWindow`                    | Max context window in tokens (optional override; when unset, read from the host's catalog — Ollama `/api/show` or an OpenAI-compatible `/models` — falling back to 4096 tokens)                                                 |
| `bots[].llm.contextCompressionThreshold`      | Fraction of the context window that triggers compression (0-1)                                                                                                                                                                  |
| `bots[].comfyUi.hosts`                        | Array of ComfyUI API URLs                                                                                                                                                                                                       |
| `bots[].comfyUi.timeoutMinutes`               | Per-task ComfyUI timeout in minutes                                                                                                                                                                                             |
| `bots[].comfyUi.guidanceScaleInterval`        | Guidance scale adjustment step in CFG units                                                                                                                                                                                     |
| `bots[].multiModal.randomPrompts`             | Random prompts for the randomize button                                                                                                                                                                                         |
| `global.taskQueue.numAttempts`                | Max retry attempts for tasks                                                                                                                                                                                                    |
| `global.taskQueue.retryDelayMs`               | Delay between task retries in milliseconds                                                                                                                                                                                      |
| `global.taskQueue.strategy`                   | `"parallel"` or `"serial"`                                                                                                                                                                                                      |
| `global.taskQueue.forceSerialAcrossHosts`     | With `"serial"`, tasks normally serialize per host; this flag forces strict serialization across all hosts                                                                                                                      |

## Testing

- **Framework:** Jest 30 with `ts-jest` transformer
- **Test Files:** Co-located with source using `*.test.ts` pattern
- **Run:** `npm test`
- **Coverage:** Collected automatically (v8 provider) to `coverage/`

The root tsconfig uses `module: nodenext`, which sources rely on for
`package.json` import attributes (`import nodePackage from '...package.json'
with { type: 'json' }` in ConfigurationService, ChatHelpService,
MediaHelpService). ts-jest does not run with `isolatedModules: true` (a
tsconfig setting that must not be changed), so it emits TS151002 diagnostics
on every transform of those files; the warning is benign — the code compiles
and runs correctly — and is silenced per-diagnostic in `jest.config.ts`
(`ts-jest` transform option `diagnostics.ignoreCodes`) rather than in
tsconfig. `npm run build` (tsc) compiles the import attributes cleanly; full
bundled binaries (`npm run build:bin`) are verified against the attribute.

Tests are excluded from the TypeScript compilation via `tsconfig.build.json`
(`"exclude": ["**/*.test.ts"]`), which `npm run build` uses; the root
`tsconfig.json` still includes tests for editor and Jest tooling. Jest maps
`.js` import extensions back to TS sources via `moduleNameMapper`.

## Linting

- **ESLint 9** with flat config (`eslint.config.ts`)
- **Plugins:** `typescript-eslint` (`recommendedTypeChecked`),
  `eslint-plugin-simple-import-sort`
- **Key Rules:**
  - `@typescript-eslint/explicit-function-return-type: error`
  - `@typescript-eslint/no-floating-promises: error`
  - `@typescript-eslint/no-unused-vars: error` (`^_`-prefixed args ignored)
  - `simple-import-sort/imports: error`
  - `simple-import-sort/exports: error`
  - `@typescript-eslint/unbound-method` off in `*.test.ts`
- `scripts/` is ignored by ESLint.
- **Formatting:** Prettier (`prettier`, `eslint-config-prettier`) with
  `.prettierrc.json` and `.prettierignore`; run `npm run format` to format and
  `npm run format:check` to verify. CI runs ESLint and Prettier as separate
  `Lint` and `Format Check` jobs in the `Lint` stage.

## Coding Conventions

- TypeScript strict-ish: explicit return types required, no floating promises
- ES modules throughout (`"type": "module"` in package.json)
- Imports use `.js` extensions (TypeScript convention for ESM compatibility)
- Private class fields use `#` prefix (ES private fields)
- Interface-first design — most services have an `I*` interface counterpart
- Dependency injection via constructor with an `I*ServiceContainer` interface
- Enums for all string-based identifiers (bot modes, interactions,
  HTTP methods, LLM modalities, etc.)
- Sorted imports enforced by ESLint
- Formatting enforced by Prettier (`npm run format`)
- Logger instances are created via `services.getLogger('ClassName')`

## Workflow Files

ComfyUI workflow JSON files live under `workflows/`. `WorkflowService` reads
them from `./workflows/<botId>/<featureType>/` when `botId` is set (fallback
`./workflows/<featureType>/`), one subdirectory per feature type (`txt2img`,
`txt2vid`, `txt2music`, `txt2audio`, `img2img`, `img2vid`, `txt2txt`), with
example presets under `workflows/examples/`. The `workflows/` directory is
volume-mounted in Docker for runtime customization.
