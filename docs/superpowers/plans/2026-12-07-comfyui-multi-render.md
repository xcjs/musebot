# ComfyUI Multi-Render Fan-Out Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the agent queue up to 4 ComfyUI renders in one `comfyui_execute_workflow` call by passing a `renders` array of per-render parameter sets.

**Architecture:** The tool's flat parameter fields and single-render `execute` are replaced by a `renders` array whose entries are exactly the old flat shape (`workflow`/`graph`, overrides, mutator toggles, `media_id`). `execute` validates the shape once, then runs the existing per-render pipeline for each entry through `Promise.allSettled`, collecting per-render outcome lines; `ok` is true when at least one render succeeded and false only when every entry failed. The enqueue path, mutators, media binding, and registry behavior are unchanged per render.

**Tech Stack:** TypeScript (ES2022, nodenext), Jest 30 with ts-jest, typed `@jest/globals`.

**Spec:** `docs/superpowers/specs/2026-12-07-comfyui-multi-render-design.md` (D1–D6; uncommitted — this plan's task commits it together with the plan file itself, per repo convention of committing plans).

## Global Constraints

- Exact strings, verbatim: `renders` array param description `One parameter set per render; up to 4.`; parameter errors `Provide a renders array (1-4 parameter sets).` (missing or not an array), `At most 4 renders per call; received <n>.`, and the empty-array error is identical to the missing-array error (design decision).
- Per-render failure lines: `Render <i> failed: <message>` (failures counted by 1-based position); success lines keep today's `media: <id> (<filename>, <bytes> bytes)` format on a line prefixed `Render <i> (<seconds>s):`.
- Result content line count = number of rendered entries (one line per entry); `ok: true` when ≥1 render succeeded with media; `ok: false` only when every render failed. `media` on the result aggregates successfully registered records (empty array when none).
- Global cap: a call renders at most 4; cap enforced before any enqueue.
- Entry-level failures (unknown workflow, missing workflow+graph, bad media_id, invalid graph JSON) fail their render only — never the whole call, never the other renders.
- Registry budget rejection during registration is not a render failure: a render whose outputs are all budget-rejected resolves as today with `The render completed with no fetchable outputs.` as its outcome error line.
- Tool description must say: pass `renders`, an array of parameter sets (one per render, up to 4); single render = one-element array.
- Validation bar: `npm run build`, `npm run lint`, `npx jest src/services/agent --silent` all green before commit. PowerShell: single commands (chained with `;` OK); jest runs via `Out-File` to a log + `$LASTEXITCODE`.
- Tests use typed `@jest/globals` imports (`import { describe, expect, it, jest } from '@jest/globals'`) and `createMockServiceContainer` from `src/test-utils/mockBotServiceContainer.js`; ts-jest RED failures are usually compile-gated (TS2339) rather than behavioral counts.

## Review Focus

1. An entry with neither `workflow` nor `graph` (or an unknown workflow name, a bad `media_id`, or invalid graph JSON) inside a multi-render call fails only that render and leaves the others' media intact; a single-entry call whose entry fails reads as a failed render line, not a crash. → Pinned by the entry-validation test.
2. Malformed calls (missing/empty/non-array `renders`, more than 4) reject with a parameter error BEFORE any task is enqueued. → Pinned by the schema-shape test asserting the task queue was never touched.
3. Per-entry isolation: the overrides, mutator toggles, and `media_id` of one entry never leak into another entry's render request. → Pinned by the two-entry test asserting each entry's captured render request matches only its own overrides.
4. Outcome readability: every line carries its 1-based render index so the model can re-address a failing entry; `ok` is false only when all renders fail. → Pinned by the partial-failure and all-fail tests.
5. A render whose outputs are entirely rejected by the media budget still completes (registry rejection is not a render failure). → Behavior inherited from the unchanged `#enqueueRender`, asserted indirectly by the success-path test (registration errors would appear as the no-fetchable-outputs error line).

---

### Task 1: `renders` array replaces the flat fields in ComfyUiExecuteWorkflowTool

**Files:**

- Modify: `src/services/agent/tools/ComfyUiTools.ts:810-953` (ComfyUiExecuteWorkflowTool: `description`, `parameters`, `execute`; `#collectMutators`/`#applyMutator`/`#enqueueRender` stay as-is per render)
- Test: `src/services/agent/tools/ComfyUiTools.test.ts` (new `describe('ComfyUiExecuteWorkflowTool')`)
- Modify: `docs/superpowers/specs/2026-12-07-comfyui-multi-render-design.md` (status line → `approved (implemented...)`)
- Modify: `docs/superpowers/specs/2026-11-18-agent-mode-design.md` (decision rows appended, numbering continues from the last row; one row per design decision D1–D6, each ending `Decision number N follows N-1.`; tool-inventory `comfyui_execute_workflow` row updated to the array shape)
- Modify: `docs/agent/01-agent-mode.md` (tool bullet: workflows execute with per-render parameter sets, up to 4 renders per call)
- Modify: `TODO.md` (gitignored, NOT committed — add the live-test watch item: multi-render call → per-render lines)
- Commit (includes): `src/services/agent/tools/ComfyUiTools.ts`, `src/services/agent/tools/ComfyUiTools.test.ts`, `docs/superpowers/specs/2026-12-07-comfyui-multi-render-design.md`, `docs/superpowers/plans/2026-12-07-comfyui-multi-render.md` (this plan file, per repo convention), `docs/superpowers/specs/2026-11-18-agent-mode-design.md`, `docs/agent/01-agent-mode.md`

**Interfaces:**

- Consumes: unchanged per-render pipeline — `#enqueueRender(context, prompt, workflowName, renderRequest)` (mocked via `services.taskQueue.add` in tests), `#collectMutators`/`#applyMutator` (get the ENTRY as `input`), `#renderAdhocGraph`, `WorkflowService.getWorkflowDefaults`/`renderWorkflow`/`workflows`, `tryRegisterMedia`.
- Produces: `comfyui_execute_workflow` parameters schema `{ renders: { type: 'array', items: { ...per-render set: workflow, graph, prompt, seed, width, height, steps, cfgScale, randomize_prompt, expand_prompt, adjust_guidance, media_id }, minItems: 1, maxItems: 4 }, additionalProperties: false, required: ['renders'] }`; result content format pinned by tests below. No other tool, task, or service changes.

- [ ] **Step 1: Write the failing tests**

Append to `src/services/agent/tools/ComfyUiTools.test.ts` a `describe('ComfyUiExecuteWorkflowTool')` with typed imports (the file already imports `createMockServiceContainer` and `@jest/globals`; extend its import lines for what's new: `ComfyUiExecuteWorkflowTool`, `SupportedFeature`, `IWorkflow`-compatible fixture typing, j `jest` if absent). Helpers:

- `makeRenderServices()` → `createMockServiceContainer()` with overridden `workflowService` = `{ workflows: [{ name: 'test-flow' }], getWorkflowDefaults: () => new SerializableRenderRequest(), renderWorkflow: stub that records the renderRequest arg per call and returns 'render-prompt' }` and `taskQueue` = `{ add: (task) => { ... } }`. The `taskQueue.add` stub records the task and resolves it via a settable behavior: keep a `next` callback slot (default fires `task.onSuccess(fixtureCollection)` on `setImmediate`) so tests can script per-render success/failure order. `fixtureCollection(filename)` = `{ outputs: [{ blob: new Blob(['rendered-bytes']), media: { filename } }] }` (cast `as never` — MediaCollectionResponse's real type is satisfied structurally at the call site).
- `makeToolContext()` (or reuse the existing pattern from the file's other describes) → `IToolContext` with a real empty `Map` `mediaRegistry`, the services object, `channelId`, `originMessageId` — mirror the helper shape used in `LlmTools.test.ts`'s `makeContext()`.
- A registered media record for media_id tests: `context.mediaRegistry.set('m1', { id: 'm1', filename: 'in.png', contentType: 'image/png', bytes: Buffer.from('payload'), sourceTool: 'test', sourceDetail: {} })`.

Tests (exact assertions; 1-based indices in failure lines):

1. `rejects missing or non-array renders with a parameter error` — `execute({}, ctx)` and `execute({ renders: 'two' }, ctx)` → `{ ok: false, content: 'Provide a renders array (1-4 parameter sets).' }`; stub `renderWorkflow` never called and `taskQueue.add` never called.
2. `rejects an empty renders array with the parameter error` — `execute({ renders: [] })` → same string; no enqueue.
3. `rejects more than four renders before enqueueing` — five entries → `At most 4 renders per call; received 5.`; no enqueue.
4. `runs a single-element renders array like the previous flat call` — `execute({ renders: [{ workflow: 'test-flow' }] })` → ok true; result `media` has 1 record with `filename: 'out.png'`; content matches `/^Render 1 \(\d+s\):\nmedia: test-flow-\d+-0 \(out\.png, /`.
5. `queues one render per entry and isolates their render requests` — two entries with different overrides (`[{ workflow: 'test-flow', prompt: 'first' }, { workflow: 'test-flow', prompt: 'second' }]`) → `renderWorkflow` called twice, `taskQueue.add` twice; both captured requests show the entry's own prompt (no cross-leak); content contains two `media:` lines, one per registered record; ok true.
6. `reports per-render failure lines and keeps the successful render` — script the queue: first `add` fires `onSuccess`, second fires `onFailure(new Error('boom'))` → ok true; content contains `Render 2 failed: boom`; `media` carries only the successful render's record.
7. `fails only when every render fails` — both fire `onFailure` → ok false; content contains both `Render 1 failed:` and `Render 2 failed:` lines; media empty.
8. `fails an entry with a bad catalog name without touching the queue` — `[ { workflow: 'nope' } ]` → ok false; content contains `Render 1 failed: Workflow 'nope' was not found in the catalog.`; `taskQueue.add` never called.
9. `propagates per-entry validation failures for bad media ids` — entry with `media_id: 'gone'` → content contains `Render 1 failed: Media id 'gone' is not registered in this session.`.
10. `binds media per entry into the render request` — entry with `media_id: 'm1'` → captured renderRequest `image` equals `'cGF5bG9hZA=='` (`Buffer.from('payload').toString('base64')`).
11. `applies mutators per entry` — `jest.mock('../../clients/media/comfy-ui/services/workflow-mutators/RandomPromptMutator.js', factory)` where the factory returns `{ RandomPromptMutator: class { calls = 0; async mutate(req) { this.calls++; return { ...req, prompt: 'randomized!', workflow: req.workflow }; } } }` (specifier must match ComfyUiTools.ts's import path; cast the factory result through `as never` if TS objects). Entry 1 `{ workflow: 'test-flow', randomize_prompt: true }`, entry 2 `{ workflow: 'test-flow' }` → first captured renderRequest `prompt === 'randomized!'`, second does not.
12. `renders an adhoc graph entry per render` — entry `{ graph: '{"a":1}' }` → ok true with media from the fixture; the registered record id prefix is `agent/adhoc-graph-` (registry capture via result `media[0].id`); an entry `{ graph: 'not json' }` → content contains `Render <i> failed: Graph JSON is invalid:`.

Note on RED expectations: with today's flat-shape code, every test fails behaviorally (calls carry no `workflow`/`graph`, so they return `Provide either a catalog workflow name or a full graph.`); none is a compile-gate failure.

- [ ] **Step 2: Run the test file to verify RED**

Run: `npx jest src/services/agent/tools/ComfyUiTools.test.ts 2>&1 | Out-File -FilePath C:\Users\Zack\AppData\Local\Temp\opencode\multirender-red.log; $LASTEXITCODE`
Expected: exit 1; the new describe's tests fail behaviorally (parameter-error mismatch, not compile errors).

- [ ] **Step 3: Implement the array shape and the fan-out loop in ComfyUiExecuteWorkflowTool**

Replace the `parameters` schema: single `renders` property per Interfaces; description per Global Constraints; drop all flat fields.

Rewrite `execute` in three phases: (1) shape validation → the exact parameter-error returns (also the >4 cap using `received <n>` string interpolation); (2) per entry, run today's pipeline verbatim (catalog lookup, defaults, flat-override copies, media_id binding, `#collectMutators(entry, context)` — pass the ENTRY as `input` so `_username`-style keys behave as before — mutators, adhoc-graph, renderWorkflow call; any rejection becomes that render's failure line `Render ${i} failed: ${message}` instead of a whole-call return); (3) `Promise.allSettled` over wrappers resolving `{ ok, content }` per render, then aggregate: success lines `Render ${i} (${seconds}s):\n${media lines}`, `media` concatenation in render order, ok true iff at least one render succeeded, content = all outcome lines joined `\n`. Keep `recordEstimate` per successful render as today's success path runs it. The success-path duration seconds calculation, `#enqueueRender`, and id generation are unchanged.

- [ ] **Step 4: Run the test file to verify GREEN**

Run: `npx jest src/services/agent/tools/ComfyUiTools.test.ts 2>&1 | Out-File -FilePath C:\Users\Zack\AppData\Local\Temp\opencode\multirender-green.log; $LASTEXITCODE`
Expected: exit 0 — all tests in the file pass (old describes included).

- [ ] **Step 5: Full validation, then docs, then commit**

Run in order (each must be exit 0):

1. `npx jest src/services/agent --silent 2>&1 | Out-File -FilePath C:\Users\Zack\AppData\Local\Temp\opencode\multirender-suite.log; $LASTEXITCODE`
2. `npm run build`
3. `npm run lint`

Docs edits while validation is green:

- Flip the design doc's status line to `approved (implemented; see docs/superpowers/plans/2026-12-07-comfyui-multi-render.md)`.
- Append decision rows to the 2026-11-18 spec after its last row (verify the table tail first): one row per D1–D6 (array shape + cap; per-entry self-contained sets; per-render failure lines with 1-based indices; ≥1-success ok + all-failed false; blocking `Promise.allSettled` single call; entry-level failures stay per-render) plus update the tool-inventory `comfyui_execute_workflow` row to the array shape.
- Agent doc bullet + TODO.md watch item per Files list (TODO.md never committed).

Commit (single commit; TODO.md excluded):

```powershell
git add src/services/agent/tools/ComfyUiTools.ts src/services/agent/tools/ComfyUiTools.test.ts docs/superpowers/specs/2026-12-07-comfyui-multi-render-design.md docs/superpowers/plans/2026-12-07-comfyui-multi-render.md docs/superpowers/specs/2026-11-18-agent-mode-design.md docs/agent/01-agent-mode.md
git commit -m "feat(agent): fan out comfyui_execute_workflow over per-render parameter sets"
```

- [ ] **Step 6: task-done + ledger**

WSL task-done pattern (proven):
`wsl bash "/mnt/c/Users/Zack/.agents/skills/executing-plans/scripts/task-done" docs/superpowers/plans/2026-12-07-comfyui-multi-render.md 1 <base7> -- powershell.exe -NoProfile -Command 'npx jest src/services/agent/tools/ComfyUiTools.test.ts --silent | Out-Null; exit $LASTEXITCODE'`
Then the ledger line lands in `.superpowers/sdd/2026-12-07-comfyui-multi-render/progress.md`; any deviations get `Ruling:` lines appended (ASCII, separate Add-Content call).
