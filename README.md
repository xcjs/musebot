# Musebot

![Musebot Logo](docs/images/musebot.svg)

Musebot is a self-hosted Discord bot that bridges generative AI systems into
Discord. It connects to **any OpenAI-compatible LLM platform** (Ollama,
llama.cpp, hosted APIs) for LLM-powered conversation and **ComfyUI/SwarmUI**
for media generation (images, video, audio, music) — all running on your own
hardware, no external APIs required.

## Features

- **Chat Mode** — Context-aware LLM conversations via any OpenAI-compatible
  provider, with streaming support, multi-model selection, and custom system
  prompts
- **Long-Term Memory** — Optional vector-based memory that stores past
  conversations and retrieves relevant context to augment the LLM's prompt
  (requires an embedding model)
- **Vision** — Automatically detected when a vision-capable model (e.g.
  `gemma4:12b`, `llava`) is configured; image attachments are passed to the LLM
  and interpreted for long-term memory storage
- **Web Link Reading** — URLs in messages are fetched and their content is
  extracted and used as context for the LLM's response, then stored in
  long-term memory
- **Media Mode** — Generate images, video, audio, and music from text or image
  prompts via ComfyUI/SwarmUI workflows
- **Multi-Instance** — Run multiple bot instances (chat, media, or both) from a
  single configuration file
- **Interactive Controls** — Discord buttons for retry, randomize, expand
  prompt, and guidance scale adjustments on generated media
- **Extensible Workflows** — Customize and swap ComfyUI workflow JSON files at
  runtime without code changes
- **Task Queue** — Configurable serial or parallel execution with automatic
  retries and load balancing across multiple hosts

## Prerequisites

- **Node.js** 24+ (for development) or a pre-built binary (for production)
- **For Chat Mode:** an [OpenAI-compatible](docs/chat/01-llm.md) LLM server
  (e.g., [Ollama](https://ollama.com/)) with at least one model downloaded
  (e.g., `ollama pull gemma4:12b`)
- **For Media Mode:** [ComfyUI](https://github.com/comfyanonymous/ComfyUI) or
  [SwarmUI](https://github.com/mcmonkeyprojects/SwarmUI) with a ComfyUI
  backend

## Quick Start

### Download & Install

1. Download the
   [latest Musebot release](https://discord.com/channels/198965819978416128/1342750267749302362).
2. Extract the files into a new directory.
3. Copy `config.example.jsonc` to `config.jsonc` and edit it (see
   [Configuration](#configuration) below).

### Running

**Linux:**

```bash
chmod +x musebot-linux-x86_64
./musebot-linux-x86_64
```

**Windows:**

Double-click `musebot-win-x86_64.exe` or run it from a terminal.

**Docker:**

```bash
docker compose up -d
```

See [Docker](#docker) below for details.

### Development

```bash
npm install
npm start
```

The repository pins its Node.js version in `.nvmrc` (Node 24, matching the
Docker and `pkg` release targets); run `nvm use` or `nvm install` to select
it.

After switching Node.js versions, rebuild the native SQLite binary against
the running Node with `npm rebuild better-sqlite3` (or rerun
`npm install`), since the version compiled into `node_modules` must match
the Node ABI.

A debugging configuration is provided for Visual Studio Code.

## Configuration

Musebot is configured via `config.jsonc` (JSON with comments). Copy
`config.example.jsonc` to get started — it contains every option with inline
documentation.

### Minimal Chat Bot

```jsonc
{
  "bots": [
    {
      "botId": "chat-bot",
      "mode": "chat",
      "chatApis": {
        "discord": {
          "token": "YOUR_DISCORD_BOT_TOKEN",
        },
      },
      "llm": {
        "hosts": [{ "url": "http://localhost:11434" }],
        "models": ["gemma4:12b"],
      },
    },
  ],
}
```

### Minimal Media Bot

```jsonc
{
  "bots": [
    {
      "botId": "media-bot",
      "mode": "media",
      "chatApis": {
        "discord": {
          "token": "YOUR_DISCORD_BOT_TOKEN",
        },
      },
      "comfyUi": {
        "hosts": ["http://localhost:8188"],
      },
    },
  ],
}
```

### Key Settings

| Setting                     | Description                                                                                                      |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `mode`                      | `"chat"` for LLM conversation, `"media"` for media generation                                                    |
| `chatApis.discord.token`    | Bot token from the [Discord Developer Portal](https://discord.com/developers/applications)                       |
| `chatApis.discord.channels` | Allowed channel IDs (empty = all channels)                                                                       |
| `llm.hosts`                 | LLM host objects, e.g. `{ "url": "http://localhost:11434" }` (required for chat mode; optional per-host `token`) |
| `llm.models`                | LLM model names to use                                                                                           |
| `llm.systemPrompt`          | Custom system prompt (string or string array)                                                                    |
| `comfyUi.hosts`             | ComfyUI/SwarmUI API URLs (required for media mode)                                                               |
| `requiresMention`           | Require @mention to respond (default: `true`)                                                                    |
| `taskQueue.strategy`        | `"serial"` or `"parallel"` execution (default: `"serial"`)                                                       |

For the full configuration reference, see
[`config.example.jsonc`](config.example.jsonc) or the
[Configuration docs](docs/musebot/02-configuration.md).

## Docker

The included `docker-compose.yml` mounts your configuration and workflows:

```yaml
services:
  musebot:
    container_name: musebot
    build: .
    restart: unless-stopped
    volumes:
      - ./config.jsonc:/app/config.jsonc
      - ./workflows:/app/workflows
```

For production deployment with multiple bot instances, see
`docker-compose.prod.yml`.

## Workflows

ComfyUI workflow JSON files live under the `workflows/` directory and are
organized by generation type (`txt2img/`, `img2img/`, `txt2vid/`, etc.). These
can be customized or replaced at runtime without code changes — just drop in
new workflow JSON files and restart.

## Documentation

Full end-user documentation is available online at [musebot.docs.xcjs.com](https://musebot.docs.xcjs.com/) or in the
[docs](docs/introduction.md) directory, including:

- [Configuration Reference](docs/musebot/02-configuration.md)
- [LLM Providers](docs/chat/01-llm.md)
- [Long-Term Memory](docs/chat/02-long-term-memory.md)
- [ComfyUI/SwarmUI Integration](docs/media/01-swarm-ui.md)
- [Migration from .env to config.jsonc](docs/musebot/03-migration-from-env-to-jsonc.md)
- [Migration to v10 (LLM Providers)](docs/musebot/04-migration-v10.md)

## License

AGPL-3.0 — see [LICENSE](LICENSE).
