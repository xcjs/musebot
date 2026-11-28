# Workflow Skill Files — Design

**Date:** 2026-11-28
**Branch:** `feature/workflow-skills` (stacked on `feature/updated-workflows`; that branch carries the music workflow templates this feature pairs with)

## Intent

Musebot's music prompt enrichment is currently tuned for one model (ACE-Step) via
guidance embedded in source. Different music models need different prompt
structures (MiniMax Music 3 wants a structured three-section caption; YuE2 wants
language-first comma tags; ACE-Step 1.5 wants comma tags plus a rich tag system).
Workflow skill files make that guidance per-workflow and data-driven: if a
workflow JSON has an identically named sibling `.md` file, its contents become
instructions for how to prompt that workflow, appended to the LLM's system
instructions when the bot builds songs.

The embedded ACE-Step prompt guidance leaves the source entirely.

## Goals

- Optional per-workflow skill text, loaded wherever workflow templates are loaded.
- Consumed today by the music prompt enrichment path (`MessageToMusicMutator`).
- Curated skill files for the three music model families, duplicated per workflow
  variant file (7 workflows → 7 skill files).
- Skill files pass `markdownlint-cli`.
- End-user documentation for the convention; generic help text in Discord.

## Non-goals

- Schema validation of LLM output (unchanged bare `JSON.parse` behavior).
- Adoption by chat-mode or other media mutators (the mechanism is workflow-level
  and extensible, but only music enrichment consumes it now).
- Runtime directory tooling or new configuration keys.
- Loading skill chains or multiple files per workflow.

## Approaches Considered

1. **WorkflowService reads the sibling `.md` at scan time and stores it on
   `IWorkflow` (chosen).** `loadWorkflows()` already rescans templates on every
   media task (`ComfyUiBaseTask.process()`), so skill text gets the same
   fresh-semantics as templates with an extra `fs.readFile` per workflow. The
   mutator needs no filesystem knowledge; one seam, no new services.
2. *Dedicated WorkflowSkillService with lazy lookup* — a second service and
   interface plus a divergent cache/staleness story for exactly one consumer.
   Over-built; rejected.
3. *Mutator reads files directly* — scatters filesystem logic into the enrichment
   path and is only testable through fs mocks; rejected.

## Decisions

### Bare no-skill system prompt

When the selected workflow has no skill file, the `SongPromptMetadata` enrichment
still runs with a bare contract system prompt (the metadata LLM call is kept, so
`bpm`/`keyScale`/`timeSignature` still fill; the JSON schema field definitions
are preserved):

> song style and song lyrics split by a double newline; encourage lyric creation
> unless an instrumental is requested or lyrics are already provided; return only
> valid JSON.

Nothing else is embedded in source: bracket-tag rules, tag lists, syllable and
multilingual guidance all move into the skill files. ("No other processing.")

### Skill-file composition

When a skill file exists: bare contract + blank line + the full `.md` contents
verbatim. Applies to the `SongPromptMetadata` enrichment request only; the
lyrical/instrumental classifier request (`SongPromptTypeRequestData`) is
untouched.

### Loading

`WorkflowService.loadWorkflows()` tries a same-basename `.md` next to each
scanned `.json` and stores it as optional `skillString` on `IWorkflow`; a missing
file is simply an absent field (silent, matching today's silent ignoring of
non-JSON files). An optional `basePath` constructor parameter supports testing
(default unchanged: `./workflows/{botId}`, per-feature directories scanned one
level deep).

### Skill files

Seven files in `workflows/examples/composer/txt2music/` (force-added;
`workflows/` is gitignored), one per workflow JSON:

- `ace-step-1.5.md`, `ace-step-1.5-sft-xl.md`, `ace-step-1.5-sft-xl-remastered.md`
  — ACE-Step 1.5 content (family-duplicated).
- `minimax-music-3.md`, `minimax-music-3-remastered.md` — MiniMax Music 3
  content. Instructs the LLM to build the official three-section structured
  caption (`Global Metadata:` / `Vocal Details:` / `Arrangement:`, ~250–450
  words, BPM/key written inside the caption), and documents the lyrics trap:
  text on the same line as a section tag is silently dropped.
- `yue2.md`, `yue2-remastered.md` — YuE2 content. Language-first comma tag list
  with an explicit BPM phrase; musical instructions never belong in lyrics.
- ACE-Step guidance: comma tags officially endorsed, metadata (BPM/key/scale)
  kept out of the caption in favor of dedicated fields, structure/performance
  tag system, 6–10 syllables, `(parentheses)` backing vocals, UPPERCASE
  intensity, blank-line section separation. The `[zh]`-style per-line language
  tags in today's help text are folklore (not in official docs) and are dropped.

### markdownlint

No markdownlint configuration exists in the repo today. Add a root
`.markdownlint-cli2.jsonc` (disable MD013 line-length and the handful of rules
prose guidance files cannot satisfy) and validate the seven skill files against
it.

### Help text

The hardcoded `### ACE-Step` section in `MediaHelpService` (~lines 91–130) is
replaced by a short generic note pointing users at the workflow skill files
convention.

### User documentation

Short "Workflow Skill Files" subsection under `## Musebot Workflow Templates`
in `docs/media/01-swarm-ui.md`.

### Verification

- New `WorkflowService.test.ts` (tmpdir-based scan: skill presence/absence).
- Updated `MessageToMusicMutator.test.ts` (assert composed system prompts:
  bare, bare + skill).
- `npm run lint`, `npm test`, `npm run build`.

## Commits

1. `docs(specs):` this design document.
2. `feat(media):` loader + mutator changes + trimmed request type + help text,
   with tests.
3. `Add music workflow skill files.` — the seven `.md` files (+ lint config).
4. `docs:` workflow skill files subsection in media docs.

## Left to the Builder

- Exact bare-prompt wording (within the bare contract rules above).
- markdownlint configuration specifics.
- Markdown prose quality for the seven skill files, grounded in the completed
  model-document research.
