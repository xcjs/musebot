# Agent Mode

Agent mode turns Musebot into a Discord-based agent harness: an LLM loop that
decides when to call tools from a deliberately limited, closed registry.

Enable it per bot in `config.jsonc`:

```jsonc
"mode": "agent"
```

## Documentation

Agent mode documentation is split by topic:

- [Configuration](./02-configuration.md) — loop limits, context and access, media store, scratchpad, jobs, and runtime behavior.
- [How It Works](./03-how-it-works.md) — threads, workspaces, templating, async jobs, skills, and workflows.
- [Tool Reference](./04-tool-reference.md) — every agent tool and its purpose.
- [Chaining Tools and Editing Web Images](./05-chaining-tools.md) — multi-step chains and workflow/template contracts.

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
