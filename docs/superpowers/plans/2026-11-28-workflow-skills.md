# Workflow Skill Files Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** If a workflow JSON has an identically named sibling `.md`, its contents are appended to the song-building LLM system instructions; embedded model-specific guidance leaves the source; seven curated skill files ship for the music workflows.

**Architecture:** `WorkflowService.loadWorkflows()` reads the optional sibling `.md` while scanning each `.json` and stores it as `IWorkflow.skillString`. `MessageToMusicMutator` composes a per-call `IStructuredRequestData` whose `systemPrompt` is the trimmed "bare contract" plus the skill text when present. `SongPromptMetadataRequestType` keeps only field semantics; `MediaHelpService` help prose becomes convention-generic.

**Tech Stack:** TypeScript ESM (`* .js` relative imports), Node `node:fs/promises`, Jest 30 + ts-jest, markdownlint-cli.

**Spec:** `docs/superpowers/specs/2026-11-28-workflow-skills-design.md`

## Global Constraints

- ES modules: relative imports use `.js` extensions (Jest `moduleNameMapper` strips them; tsconfig requires them).
- Class private fields use the `#` prefix; explicit return types on all functions; no floating promises (use `await`); enums for string identifiers; logger via `services.getLogger`/injected `ILogger`.
- `tsconfig.build.json` excludes `**/*.test.ts`; ts-jest emits benign TS151002 warnings (already silenced in `jest.config.ts`).
- Files under `workflows/` are gitignored; example workflow content must be staged with `git add -f <file>` (never `git add -f workflows`); tracked-modified files stage with `git add -u workflows`.
- Text files: LF line endings (`.gitattributes`/`.editorconfig`), final newline, 2-space indent.
- Commits are conventional (`feat(media):`, `docs:`) or plain imperative for content files, matching branch precedent.
- Task commits supersede the spec's 4-commit sketch: each task commits its own work.

## Review Focus

1. A deployed bot's runtime copy of a workflow has no `.md` sibling → no skill must be appended and loading must not warn/fail. → Task 1 test `loads a workflow without a skill file with no skillString`.
2. A `.md` file exists with no `.json` sibling in the scanned dir → it must be ignored entirely (scan only reads JSON templates). → Task 1 test `ignores .md files without a .json sibling`.
3. An empty (0-byte) skill file → `skillString` must be `''` and composition appends an empty string rather than breaking the prompt. → Task 1 test asserts `skillString === ''`.
4. The deployed instance has `Txt2Txt` disabled → the mutator takes its random-metadata branch and never composes a skill prompt. → Task 2 test `does not call the LLM when Txt2Txt is disabled` (already exists — keep passing).
5. A non-Txt2Music workflow (e.g. txt2img) with a skill file → skill text must load onto its `IWorkflow` (loader is generic) but no current consumer appends it. → Task 1 test scans `txt2img` fixture too.

---

### Task 1: `IWorkflow.skillString` + sibling-`.md` scan in `WorkflowService`

**Files:**

- Modify: `src/services/clients/media/comfy-ui/models/IWorkflow.ts`
- Modify: `src/services/clients/media/comfy-ui/services/WorkflowService.ts`
- Create: `src/services/clients/media/comfy-ui/services/WorkflowService.test.ts`

**Interfaces:**

- Consumes: existing `WorkflowService(logger, botId?)` ctor; `IWorkflow { name, workflowString, type }`; `BufferEncoding`, `SupportedFeature` enums already imported in the service.
- Produces: `IWorkflow.skillString?: string` (verbatim file contents; absent when no file); `WorkflowService` constructor third parameter `basePath: string = './workflows'`.

- [ ] **Step 1: Write the failing test** in `WorkflowService.test.ts` using a temp dir (create in `beforeEach` under `os.tmpdir()`, recursive-rm in `afterEach`):

  Fixtures: `<tmp>/workflows/testbot/txt2music/alpha.json` + `alpha.md` (contents `Skill alpha content.`), `beta.json` (no `.md`), `gamma.md` (no `.json`); `<tmp>/workflows/testbot/txt2img/delta.json` + `delta.md`.

  ```ts
  import { WorkflowService } from './WorkflowService.js';
  // mock logger per the MessageToMusicMutator.test.ts pattern

  it('loads a sibling skill file when present', async () => {
    service = new WorkflowService(mockLogger, 'testbot', tmpRoot);
    await service.loadWorkflows();
    const alpha = service.workflows.find(x => x.name.endsWith('txt2music/alpha.json'))!;
    expect(alpha.skillString).toBe('Skill alpha content.');
  });

  it('loads a workflow without a skill file with no skillString', ... /* beta.skillString === undefined */);
  it('ignores .md files without a .json sibling', ... /* only 3 workflows loaded */);
  it('loads skill files for non-music feature types', ... /* delta.skillString === contents */);
  it('treats an empty skill file as an empty string', ... /* epsilon.json + epsilon.md === '' */);
  ```

- [ ] **Step 2: Run test to verify it fails**

  Run: `npx jest src/services/clients/media/comfy-ui/services/WorkflowService.test.ts`
  Expected: FAIL — `skillString` does not exist on `IWorkflow` / constructor rejects a third argument.

- [ ] **Step 3: Implement**

  In `IWorkflow.ts` add `skillString?: string;`. In `WorkflowService.ts`: add `readonly #basePath: string;` assigned from a new third ctor param (`logger`, `botId = null`, `basePath = './workflows'`); line 41 becomes ``const workflowPathBase = this.#botId ? `${this.#basePath}/${this.#botId}` : this.#basePath;``. Inside the `.json` branch, after reading the template, derive `const skillPath = path.join(workflowDir, fsItem.name.replace(/\.json$/, '.md'));` and read it:

  ```ts
  let skillString: string | undefined;
  try {
    skillString = await fs.readFile(skillPath, BufferEncoding.UTF8);
  } catch {
    skillString = undefined;
  }
  ```

  and push `skillString` into the `#workflows` entry.

- [ ] **Step 4: Run test to verify it passes** — same command; expect PASS (5 tests).

- [ ] **Step 5: Commit**

  ```bash
  git add src/services/clients/media/comfy-ui/models/IWorkflow.ts src/services/clients/media/comfy-ui/services/WorkflowService.ts src/services/clients/media/comfy-ui/services/WorkflowService.test.ts
  git commit -m "feat(media): load optional workflow skill files."
  ```

### Task 2: Bare-contract prompt + skill composition in `MessageToMusicMutator`

**Files:**

- Modify: `src/services/clients/media/comfy-ui/services/workflow-mutators/MessageToMusicMutator.ts`
- Modify: `src/services/clients/media/comfy-ui/services/workflow-mutators/MessageToMusicMutator.test.ts`

**Interfaces:**

- Consumes: `IWorkflow.skillString` (Task 1); `songPromptMetadataRequestData` (module const; `schema` shared by reference, `systemPrompt` as composition base).
- Produces: `#getSongPromptMetadata(prompt: string, songPromptRequestType: SongPromptRequestType & { tags: string[]; lyrics: string }, skillString: string | undefined): Promise<SongPromptMetadata>` — `mutate()` passes `workflow.skillString`. Per-call request data: `{ schema: songPromptMetadataRequestData.schema, systemPrompt: skillString ? `${songPromptMetadataRequestData.systemPrompt}\\n\\n${skillString}` : songPromptMetadataRequestData.systemPrompt }`.

- [ ] **Step 1: Write the failing tests** (extend the nested describe covering `#getSongPromptMetadata`; type the mock workflow as `{ name: string, skillString?: string }`):

  ```ts
  it('appends skill file contents to the metadata system prompt', async () => {
    workflow = {
      name: 'music-workflow',
      skillString: 'MiniMax caption guidance.',
    };
    // arrange metadata success + lyrical type payloads as existing tests do
    await mutator.mutate(
      createBaseRenderRequest(),
      interaction as never,
      workflow as never
    );
    expect(mockGetLlmGenerateStructuredTask).toHaveBeenNthCalledWith(
      2,
      'The song should be lyrical (with lyrics).\nrock, upbeat, guitar',
      expect.objectContaining({
        schema: songPromptMetadataRequestData.schema,
        systemPrompt:
          songPromptMetadataRequestData.systemPrompt +
          '\n\nMiniMax caption guidance.',
      })
    );
  });

  it('uses the bare metadata system prompt when no skill file is loaded', async () => {
    workflow = { name: 'music-workflow' };
    // same assertion shape: systemPrompt === songPromptMetadataRequestData.systemPrompt
  });
  ```

  Import `songPromptMetadataRequestData` (currently only `SongPromptMetadata` is imported at line 16) and keep existing `expect.any(Object)` assertions untouched.

- [ ] **Step 2: Run test to verify it fails**

  Run: `npx jest src/services/clients/media/comfy-ui/services/workflow-mutators/MessageToMusicMutator.test.ts`
  Expected: FAIL — new tests (third arg unused / bare const passed regardless of skillString).

- [ ] **Step 3: Implement**: `mutate()` line 59 → `await this.#getSongPromptMetadata(prompt, songRequestType, workflow.skillString)`; `#getSongPromptMetadata` gains `skillString: string | undefined` parameter and builds `requestData` as in the Interfaces block, passing it to `getLlmGenerateStructuredTask`. Import `IStructuredRequestData` (`../../../../llm/models/IStructuredRequestData.js`).

- [ ] **Step 4: Run test to verify it passes** — expect PASS (whole file).

- [ ] **Step 5: Commit**

  ```bash
  git add src/services/clients/media/comfy-ui/services/workflow-mutators/
  git commit -m "feat(media): append workflow skill files to song prompt instructions."
  ```

### Task 3: Trim `SongPromptMetadataRequestType` to the bare contract + generic help text

**Files:**

- Modify: `src/services/clients/media/comfy-ui/models/music/SongPromptMetadataRequestType.ts` (lines 7–11, 20–50)
- Modify: `src/services/clients/media/help/MediaHelpService.ts` (lines 96–129)

**Interfaces:**

- Consumes: nothing new. `KeyScale`, `TimeSignature`, `JavaScriptType` imports, enums, `required` list, and `SongPromptMetadata` type stay exactly as-is.
- Produces: `songPromptMetadataRequestData.systemPrompt` is the bare contract Task 2's tests already key off; `schema` is `{ systemPrompt, schema }`-compatible unchanged structurally.

- [ ] **Step 1: Trim the schema** — replace the `systemPrompt` (lines 7–11) with exactly:

  ```ts
  systemPrompt: 'You assist with building a song from a prompt. The prompt contains a song style (descriptive tags) and song lyrics, separated by a double newline. '
    + 'The prompt may contain only a song style. '
    + 'Unless an instrumental song is requested or lyrics are already provided, write and include lyrics. '
    + 'Return only valid JSON.',
  ```

  Replace the `tags.description` (lines 20–30) with exactly `'Short descriptive tags for the song style. Do not include lyrics here.'` and the `lyrics.description` (lines 34–50) with exactly `'The song lyrics. Do not include song tags here.'`. Keep `keyScale`/`bpm`/`timeSignature` descriptions, enums, and `required` untouched.

- [ ] **Step 2: Run the mutator tests** — `npx jest src/services/clients/media/comfy-ui/services/workflow-mutators/MessageToMusicMutator.test.ts` → PASS (tests compose from the imported const, so the trim is transparent).

- [ ] **Step 3: Replace the help block** (lines 96–129 of `MediaHelpService.ts`) with exactly:

  ```ts
  helpArticle += '### Workflow Skill Files\n\n';
  helpArticle +=
    'Some workflow templates are accompanied by an identically named `.md` skill file that describes' +
    ' how to prompt that specific music model. When this instance uses a workflow with a skill file, that' +
    ` guidance is applied automatically whenever ${applicationName} builds song prompts for it.\n\n`;
  ```

- [ ] **Step 4: Grep for removed guidance**

  Run: `git grep -niE "ace.?step" -- src`
  Expected: no matches (this runs after both the schema trim and the help block replacement).

- [ ] **Step 5: Commit**

  ```bash
  git add src/services/clients/media/comfy-ui/models/music/SongPromptMetadataRequestType.ts src/services/clients/media/help/MediaHelpService.ts
  git commit -m "feat(media): remove embedded model prompt guidance."
  ```

### Task 4: markdownlint config + seven skill files

**Files:**

- Create: `.markdownlint.jsonc` (repo root)
- Create: `workflows/examples/composer/txt2music/ace-step-1.5.md`, `ace-step-1.5-sft-xl.md`, `ace-step-1.5-sft-xl-remastered.md`, `minimax-music-3.md`, `minimax-music-3-remastered.md`, `yue2.md`, `yue2-remastered.md`

**Interfaces:**

- Consumes: research findings (MiniMax 3-section caption, own-line lyrics tags, instrumental placeholder; YuE2 language-first tags + no music in lyrics; ACE-Step tag system, metadata exclusion, syllable/uppercase/parentheses/multilingual guidance).
- Produces: skill-file content is the system-prompt addendum the LLM reads (Task 2 composition); filenames must match each workflow JSON's basename exactly.

- [ ] **Step 1: Create `.markdownlint.jsonc`** with exactly:

  ```jsonc
  {
    "MD013": false,
  }
  ```

  All 7 files must otherwise satisfy default rules (single H1 first line for MD041, headings increment, no trailing spaces, final newline, no inline HTML, fenced code only, blanks around headings/lists).

- [ ] **Step 2: Author the three canonical files** (then duplicate per variant). Each starts with an H1 naming the model and is written as LLM system-prompt guidance (imperative voice), grounded in the research brief; family scope: ACE-Step file covers comma-tag style dimensions + conflict resolution, metadata-into-dedicated-fields rule, full structure/performance/energy tag system with single-modifier hyphen combos, 6–10 syllables, `(backing vocals)` + UPPERCASE conventions, blank-line sections, caption↔lyrics consistency, one-metaphor rule, instrumental handling, and multilingual guidance (write lyrics in the language; no per-line `[zh]` prefixes); MiniMax file covers building the caption as three own-line labeled paragraphs (`Global Metadata:`, `Vocal Details:`, `Arrangement:`) of ~250–450 words with BPM/key inside Global Metadata, markdown-stripping caveat, never lyric text in the caption, and lyrics: the fixed tag vocabulary with each tag on its own line plus the `(instrumental)` placeholder for instrumentals; YuE2 file covers the style field as comma-separated phrases led by the language, an explicit BPM phrase, allowed exclusions (`no guitar`), language declared only via the style prefix, and lyrics containing only sung words with `[Verse]`/`[Chorus]`/`[Bridge]`/`[Outro]` + blank-line sections. No file may contain text the spec forbids leaving in source (no "ACE Step only recognizes" phrasing tied to source defaults).

- [ ] **Step 3: Lint**

  Run: `npx markdownlint-cli "workflows/examples/composer/txt2music/*.md" ".markdownlint.jsonc"`
  Expected: exit 0, no output. Fix any violations until clean.

- [ ] **Step 4: Confirm basenames match their JSONs exactly** (`ls` of the directory): each `.json`/`.md` pair shares its name; no `.md` without a `.json`.

- [ ] **Step 5: Commit**

  ```bash
  git add -f workflows/examples/composer/txt2music/*.md
  git add .markdownlint.jsonc
  git commit -m "Add music workflow skill files."
  ```

### Task 5: End-user docs + full verification gate

**Files:**

- Modify: `docs/media/01-swarm-ui.md` (inside `## 5. Musebot Workflow Templates`, after `#### Template Placeholders`)

**Interfaces:**

- Consumes: Tasks 1–4 behavior as documented fact.
- Produces: user-facing description of the convention.

- [ ] **Step 1: Add `### Workflow Skill Files`** subsection: optional same-named `.md` next to a workflow JSON; contents are appended to the bot's LLM instructions when it builds prompts for that workflow; bundled examples ship with model-specific files; runtime copies must include the `.md` for it to take effect. Cross-check every claim against Tasks 1–2 behavior.

- [ ] **Step 2: Whole-repo gate**

  Run: `npm run lint && npm test && npm run build`
  Expected: lint clean (also lint the edited docs file with the markdownlint CLI), all Jest suites pass (note: pre-existing benign TS151002 warnings), `tsc` compiles.

- [ ] **Step 3: Commit**

  ```bash
  git add docs/media/01-swarm-ui.md
  git commit -m "docs: document workflow skill files."
  ```
