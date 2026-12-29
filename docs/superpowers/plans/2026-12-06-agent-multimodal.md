# Agent Multimodal Analysis & Per-Request Model Routing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `llm_analyze_media` a dependable judge surface — images, audio (wav/mp3), and video from the session media registry, aimed at a capability-verified model via a per-request override — by extending the LLM transport with multimodal content parts.

**Architecture:** Per-request model override rides a trailing options bag (`ILlmRequestOptions.model`) through `LlmClient.generate` and a new `interpretMedia`; `LlmMessage` gains `audios`/`videos` segments rendered into OpenAI-compatible content parts (`input_audio`, `video_url`) by the existing wire builder; capability detection generalizes to `hasInputModality` (config-wins, lifecycle probes); feature probes and the tool gate broaden accordingly.

**Tech Stack:** TypeScript (ES2022, ESM), Jest 30 + ts-jest, undici, no new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-06-agent-multimodal-design.md` (read both; decision rows live in `docs/superpowers/specs/2026-11-18-agent-mode-design.md`).

## Global Constraints

- Validation per task: `npm run build` clean, `npm run lint` zero findings, targeted jest suites green, then commit (user approves each commit).
- Full-suite gate when tool-level tasks land: `npx jest src/services/agent src/services/clients/llm src/services/features --silent` (34+ suites today; count may grow).
- ESM imports end in `.js`; private fields use `#`; explicit return types on all functions; imports sorted (simple-import-sort); enums for string identifiers.
- Tests co-located as `*.test.ts` beside sources (registry tests live in `src/services/agent/__tests__/`).
- The chat POST stays OpenAI-compatible `/chat/completions` for every host flavor; Ollama native endpoints (`/api/generate`, `/api/ps`, `/api/show`) are lifecycle-only. `/chat/completions` must never gain an `audio` field.
- No-override request bodies must stay byte-for-byte identical to today's.
- PowerShell: single commands only; jest via `$LASTEXITCODE` or `Out-File` logs.

## Review Focus

Input classes the spec implies but single-path tests may miss, most likely first:

1. A registry record whose `contentType` is `''` or `application/octet-stream` (ComfyUI `/view` habit) with a tell-tale filename — expected: filename-derived typing applies (ingest and tool layer), never an instant rejection. Test: Task 6 pin (`resolveContentType`), Task 7 pin (analyze accepts derived wav).
2. A video/audio record aimed at a model that declares no such input modality — expected: tool-level error naming the model, the modality, and which configured models declare it, with **no host call** (no raw 400 propagation). Test: Task 7 pin.
3. An Ollama host + an overridden one-shot call — expected: `/api/generate` `keep_alive: 0` posted for the override model after the call; never for the pool model (no unload of the resident default). Test: Task 4 pin.
4. Legacy `media_id` single-record agents — expected: silently normalized to one-element `media_ids`; old flows unchanged. Test: Task 7 pin.
5. A `media_ids` array of 9+ entries or an absent id key — expected: parameter-error string from the tool, not a host call. Test: Task 7 pin.

---

### Task 1: Per-request model override (options bag)

**Files:**

- Create: `src/services/clients/llm/models/ILlmRequestOptions.ts`
- Modify: `src/services/clients/llm/LlmClient.ts` (`generate` line ~88, `#buildChatRequest` line ~606)
- Modify: `src/services/clients/llm/ILlmClient.ts` (line 16, `generate` signature)
- Test: `src/services/clients/llm/LlmClient.test.ts`

**Interfaces:**

- Consumes: existing `#buildChatRequest(messages, temperature?)` → `ILlmRequest` (`model: this.#model` at line 608), `fetchMock` pattern (module-level `jest.mock('undici')`, requests inspected via `fetchMock.mock.calls[n]` `[url, init]`, JSON body at `init.body`).
- Produces: `ILlmRequestOptions { model?: string }` (Task 3 `interpretMedia` and Task 7/8 pass this bag); `generate(prompt: string, temperature?: number, options?: ILlmRequestOptions)` — old two-arg callers unchanged.

- [ ] **Step 1: Write the failing tests** (in `LlmClient.test.ts`, following the existing generate-test pattern): a test asserting `init.body`'s `model` equals the override model when `client.generate(prompt, undefined, { model: 'vision-model' })`; a test asserting no-override bodies carry the pool model (same value as today's behavior).

- [ ] **Step 2: Run** `npx jest src/services/clients/llm/LlmClient.test.ts` — expected: the two new tests FAIL (the third `generate` arg is ignored today).

- [ ] **Step 3: Implement.** `ILlmRequestOptions.ts`:

```ts
export interface ILlmRequestOptions {
  model?: string;
}
```

`generate` gains `options?: ILlmRequestOptions` and passes it through; `#buildChatRequest(messages: LlmMessage[], temperature: number | undefined = undefined, options?: ILlmRequestOptions)` sets `model: options?.model ?? this.#model`. Interface `ILlmClient.generate` signature updated to match. Comment at `#buildChatRequest`: "No override keeps the byte-for-byte pool-model body (spec D1)."

- [ ] **Step 4: Run** `npx jest src/services/clients/llm/LlmClient.test.ts` — expected: PASS.

- [ ] **Step 5: Commit** (include the spec doc, still uncommitted):

```bash
git add src/services/clients/llm/models/ILlmRequestOptions.ts src/services/clients/llm/LlmClient.ts src/services/clients/llm/ILlmClient.ts src/services/clients/llm/LlmClient.test.ts docs/superpowers/specs/2026-12-06-agent-multimodal-design.md
git commit -m "feat(llm): per-request model override options bag on generate"
```

### Task 2: Capability detection — `hasInputModality`

**Files:**

- Modify: `src/services/clients/llm/ILlmClient.ts` (add member)
- Modify: `src/services/clients/llm/LlmClient.ts` (`hasVisionCapability` line ~346; new `hasInputModality`)
- Modify: `src/services/clients/llm/lifecycle/ILlmLifecycleStrategy.ts`, `OllamaLifecycleStrategy.ts` (lines 123-141), `LlamaCppRouterLifecycleStrategy.ts` (lines 95-99), `LlamaCppSingleLifecycleStrategy.ts` (lines 66-68), `NullLifecycleStrategy.ts` (lines 38-42)
- Test: `src/services/clients/llm/LlmClient.test.ts`, `src/services/clients/llm/lifecycle/*.test.ts` (router/Null/Single/Ollama co-located tests)

**Interfaces:**

- Consumes: catalog strings are lowercase and equal the `LlmModality` values (`'image' | 'audio' | 'video'`; `ModelsCatalog.inputModalities(model): Promise<string[] | null>` line 21).
- Produces: `ILlmClient.hasInputModality(model: string, modality: LlmModality): Promise<boolean>` (config-wins → strategy fallback) and `ILlmLifecycleStrategy.hasInputModality(model: string, modality: LlmModality): Promise<boolean>`; `hasVisionCapability` remains an `ILlmClient` member that delegates. Strategy-level `hasVisionCapability` is removed from the interface so the client is the only route.

- [ ] **Step 1: Write the failing tests:** config-wins (a model configured with `inputModalities: ['audio']` returns true for Audio without any fetch), delegation (unconfigured model consults the strategy), router/Null catalog audio+video via `ModelsCatalog` mock, Ollama Image via `/api/show` capabilities and Audio/Video → false (config-only per spec D3), LlamaCppSingle always false for every modality.

- [ ] **Step 2: Run** `npx jest src/services/clients/llm` — expected: FAIL on the new tests (method missing).

- [ ] **Step 3: Implement.** Interface: add `hasInputModality(model: string, modality: LlmModality): Promise<boolean>`, remove `hasVisionCapability` from `ILlmLifecycleStrategy`. Client:

```ts
async hasInputModality(model: string, modality: LlmModality): Promise<boolean> {
  const declared = this.#configurationService.llmModelConfigs.find(config => config.name === model);

  if (declared !== undefined) {
    return declared.inputModalities.includes(modality);
  }

  return await this.#lifecycleStrategy.hasInputModality(model, modality);
}

async hasVisionCapability(model: string = this.#model): Promise<boolean> {
  return await this.hasInputModality(model, LlmModality.Image);
}
```

Strategies: Ollama — Image routes through the existing `/api/show` `capabilities` path (extract the current body into a private helper), Audio/Video return false; Router and Null — `(await this.#readInputModalities(model))?.includes(modality) ?? false`; Single — always false. Each strategy's old `hasVisionCapability` member is folded into `hasInputModality` (no separate survivor). Grep `\.hasVisionCapability\(` under `src/` afterward: the only references must be `LlmClient` and `FeatureService`.

- [ ] **Step 4: Run** `npx jest src/services/clients/llm src/services/features` — expected: PASS (FeatureService's vision probe flows through the delegate unchanged).

- [ ] **Step 5: Commit**

```bash
git add src/services/clients/llm src/services/features/FeatureService.ts
git commit -m "feat(llm): hasInputModality capability resolution with config-wins"
```

### Task 3: Media segments on the wire + `interpretMedia`

**Files:**

- Create: `src/services/clients/llm/models/ILlmMediaSegment.ts`
- Create: `src/services/clients/llm/models/LlmAudioContentPart.ts`, `LlmVideoContentPart.ts`
- Modify: `src/services/clients/llm/models/LlmMessage.ts`, `LlmWireMessage.ts`
- Modify: `src/services/clients/llm/ILlmClient.ts`, `LlmClient.ts` (`#toWireMessages` line ~505, `#buildContentParts` line ~518; new `interpretMedia`)
- Test: `src/services/clients/llm/LlmClient.test.ts`

**Interfaces:**

- Consumes: Task 1 `ILlmRequestOptions`; `#buildChatRequest(messages, temperature?, options?)`.
- Produces (Tasks 7/8 consume): `LlmMessage.audios?: LlmAudioSegment[]`, `LlmMessage.videos?: LlmVideoSegment[]` where

```ts
// LlmMessage.ts
export interface LlmAudioSegment {
  data: string;
  format: 'wav' | 'mp3';
}
export interface LlmVideoSegment {
  data: string;
  mediaType: string;
}
// ILlmMediaSegment.ts
export interface ILlmImageSegment {
  kind: 'image';
  data: string;
}
export interface ILlmAudioSegment {
  kind: 'audio-wav' | 'audio-mp3';
  data: string;
}
export interface ILlmVideoSegment {
  kind: 'video';
  data: string;
  mediaType: string;
}
export type ILlmMediaSegment =
  ILlmImageSegment | ILlmAudioSegment | ILlmVideoSegment;
```

`ILlmClient.interpretMedia(segments: ILlmMediaSegment[], prompt: string, options?: ILlmRequestOptions): Promise<string>`; wire part types `LlmAudioContentPart { type: 'input_audio'; input_audio: { data: string; format: 'wav' | 'mp3' } }` and `LlmVideoContentPart { type: 'video_url'; video_url: { url: string } }` (alias `LlmWireContentPart` for the four-part union, exported from `LlmWireMessage.ts`).

- [ ] **Step 1: Write the failing tests:** `interpretMedia` sends one user message whose wire `content` is a parts array in stable order text → images (`data:image/jpeg;base64,…` shape preserved) → audios (`{ type: 'input_audio', input_audio: { data: '<base64>', format: 'wav' | 'mp3' } }`) → videos (`{ type: 'video_url', video_url: { url: 'data:video/mp4;base64,…' } }`); body `model` follows the options bag; text-only messages still serialize as plain strings; mixed segments of all three kinds in a single call; empty segments returns `''` without a fetch.

- [ ] **Step 2: Run** `npx jest src/services/clients/llm/LlmClient.test.ts` — expected: FAIL.

- [ ] **Step 3: Implement.** `#toWireMessages` emits the parts array when any of `images`/`audios`/`videos` is non-empty; `#buildContentParts(message: LlmMessage): LlmWireContentPart[]` builds in the stable order (existing image `data:image/jpeg;base64,${image}` untouched; audio parts carry the segment's format verbatim; video url `data:${mediaType};base64,${data}`). `interpretMedia` maps segments onto a single `{ role: LlmRole.User, content: prompt }` message, posts via `#buildChatRequest([...], undefined, options)` + `#postChat`, returns the trimmed first-choice content; logs `Calling the LLM API to interpret N media segment(s).`.

- [ ] **Step 4: Run** `npx jest src/services/clients/llm` — expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/services/clients/llm
git commit -m "feat(llm): input_audio/video_url wire segments and interpretMedia"
```

### Task 4: Post-override model unload (Ollama)

**Files:**

- Modify: `src/services/clients/llm/lifecycle/ILlmLifecycleStrategy.ts` (add `freeModel(model: string): Promise<boolean>`), `OllamaLifecycleStrategy.ts` (lines 43-57), `LlamaCppRouterLifecycleStrategy.ts`, `LlamaCppSingleLifecycleStrategy.ts`, `NullLifecycleStrategy.ts`
- Modify: `src/services/clients/llm/LlmClient.ts` (`generate`, `interpretMedia`)
- Test: `src/services/clients/llm/lifecycle/OllamaLifecycleStrategy.test.ts`, `LlmClient.test.ts`

**Interfaces:**

- Produces: `ILlmLifecycleStrategy.freeModel(model: string): Promise<boolean>` — Ollama posts `/api/generate` `{ model, keep_alive: 0 }` and returns `response.ok`; router/single/null return false (no-op). `free()` now delegates to `freeModel(this.#model)`.

- [ ] **Step 1: Write the failing tests:** Ollama `freeModel('other-model')` posts `/api/generate` with `{ model: 'other-model', keep_alive: 0 }`; non-Ollama strategies return false; `LlmClient.generate` with `{ model: X }` where X ≠ pool model triggers the strategy `freeModel` call (spy via test-local strategy stub or observed `fetchMock` call to `/api/generate`); no `freeModel` when the override equals the pool model or when no options bag; `interpretMedia` behaves the same.

- [ ] **Step 2: Run** `npx jest src/services/clients/llm` — expected: FAIL.

- [ ] **Step 3: Implement.** Strategy method per the interface note above; `OllamaLifecycleStrategy.free()` body becomes `return await this.freeModel(this.#model);`. Client private helper `#maybeUnloadOverride(options?: ILlmRequestOptions): Promise<void>` — if `options?.model !== undefined && options.model !== this.#model`, call `this.#lifecycleStrategy.freeModel(options.model)` best-effort (never throws); invoke it in `generate` and `interpretMedia` **after** the POST completes (success path; on LlmHttpError the unload attempt is skipped so a failed analysis call doesn't churn host state — log a debug either way).

- [ ] **Step 4: Run** `npx jest src/services/clients/llm` — expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/services/clients/llm
git commit -m "feat(llm): unload overridden model after one-shot Ollama calls"
```

### Task 5: Feature probes AudioInput/VideoInput + tool gate

**Files:**

- Modify: `src/services/features/enum/SupportedFeature.ts` (add `AudioInput = 'audioinput'`, `VideoInput = 'videoinput'`)
- Modify: `src/services/features/FeatureService.ts` (`#probeVisionCapability` lines 74-93)
- Modify: `src/services/agent/AgentToolRegistry.ts` (line 59-61)
- Test: `src/services/features/FeatureService.test.ts`, `src/services/agent/__tests__/AgentToolRegistry.test.ts`

**Interfaces:**

- Consumes: Task 2 `hasInputModality`.
- Produces: `SupportedFeature.AudioInput` / `SupportedFeature.VideoInput`; tool registration gate `hasFeature(Vision) || hasFeature(AudioInput) || hasFeature(VideoInput)` (Task 7's tests rely on the analyze tool being registrable from an AudioInput-only configuration).

- [ ] **Step 1: Write the failing tests:** FeatureService registers `AudioInput` when any configured model resolves audio input (config-declared or catalog-probed) and `VideoInput` analogously; a model set with neither registers nothing (vision probe behavior unchanged). AgentToolRegistryTest: `hasFeature(SupportedFeature.AudioInput)` true (vision false) → `LlmAnalyzeMediaTool` present; all three false → absent. NOTE: the workflow feature loop (`Object.values(SupportedFeature)` at FeatureService.ts:65) harmlessly no-ops for the new values just as it does for `Vision`/`LongTermMemory`; no special-casing — this note exists so the implementer does not "fix" it.

- [ ] **Step 2: Run** `npx jest src/services/features src/services/agent/__tests__/AgentToolRegistry.test.ts` — expected: FAIL.

- [ ] **Step 3: Implement.** Generalize `#probeVisionCapability` into `#probeInputCapability(feature: SupportedFeature, modality: LlmModality): Promise<void>` keeping the exact any-model semantics (try/catch per model, first hit registers and stops); vision probe calls it with (`Vision`, `Image`); `loadFeatures` adds audio (`AudioInput`, `Audio`) and video (`VideoInput`, `Video`) probes after the vision probe. Registry gate: `featureService?.hasFeature(SupportedFeature.Vision) === true || featureService?.hasFeature(SupportedFeature.AudioInput) === true || featureService?.hasFeature(SupportedFeature.VideoInput) === true`.

- [ ] **Step 4: Run** `npx jest src/services/features src/services/agent/__tests__/AgentToolRegistry.test.ts` — expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/services/features src/services/agent/AgentToolRegistry.ts
git commit -m "feat(agent): AudioInput/VideoInput feature probes widen analyze tool gate"
```

### Task 6: Media content-type module (D6)

**Files:**

- Create: `src/services/agent/tools/MediaContentType.ts` (`guessContentType`, `resolveContentType` exports)
- Modify: `src/services/agent/tools/ComfyUiTools.ts` (remove local `guessContentType` lines 1232-1246; render ingest line 1017-1020; any other usage found by grep)
- Test: `src/services/agent/tools/ComfyUiTools.test.ts` (or a new co-located `MediaContentType.test.ts` — pick ComfyUiTools.test.ts and cover via the exported functions)

**Interfaces:**

- Produces (Task 7 consumes): `guessContentType(filename: string): string` and `resolveContentType(blobType: string, filename: string): string` — `resolveContentType` passes non-empty types through **unless** `''` or `application/octet-stream` (or otherwise not a `type/subtype` pair), in which case it derives from the filename extension; still-unmappable input returns `application/octet-stream`.

- [ ] **Step 1: Write the failing tests:** `guessContentType('song.wav')` → `audio/wav`, `.flac` → `audio/flac`, `.ogg` → `audio/ogg`, `.m4a` → `audio/mp4`; existing map unchanged for png/jpg/jpeg/webp/gif/mp3/mp4/webm. `resolveContentType('application/octet-stream', 'clip.mp4')` → `video/mp4`; `resolveContentType('', 'voice.wav')` → `audio/wav`; `resolveContentType('image/png', 'x.wav')` → `image/png` (real header wins); `resolveContentType('application/octet-stream', 'mystery.bin')` → `application/octet-stream`.

- [ ] **Step 2: Run** `npx jest src/services/agent/tools/ComfyUiTools.test.ts` — expected: FAIL.

- [ ] **Step 3: Implement.** Move the map into `MediaContentType.ts` with the four audio additions; `resolveContentType` as specified above; `ComfyUiTools.ts` imports both and replaces its local function (update the render-path ingest at line 1020 to `contentType: resolveContentType(mediaContainer.blob.type, mediaContainer.media.filename ?? '')`; grep `guessContentType(` across `src/` for stray call sites and route them through `resolveContentType` where a blob type exists).

- [ ] **Step 4: Run** `npx jest src/services/agent` — expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/services/agent/tools
git commit -m "feat(agent): filename-derived media typing with audio extensions"
```

### Task 7: `llm_analyze_media` upgrade (the judge surface)

**Files:**

- Modify: `src/services/agent/tools/LlmTools.ts` (`LlmAnalyzeMediaTool` lines 139-188; add module-level `validateModelOverride`)
- Create: `src/services/agent/tools/LlmTools.test.ts`

**Interfaces:**

- Consumes: Task 2 `hasInputModality`, Task 3 `interpretMedia` + `ILlmMediaSegment` types, Task 4 options bag, Task 5 gate (the tool can now be registered in tests), Task 6 `resolveContentType`.
- Produces (Task 8 reuses): module-level `async function validateModelOverride(services: IBotServiceContainer, model: string, context: IToolContext): Promise<string | null>` — `null` when the model passes Decision-45 validation (configured pool OR any host catalog listing it), otherwise the exact error string `Model '<model>' was not found on any configured host.` / `Model '<model>' could not be validated (host catalog unreachable).` (wording preserved from `LlmSubagentTool` line 110/115).

- [ ] **Step 1: Write the failing tests** (`LlmTools.test.ts`; mock services pattern from `src/test-utils/mockBotServiceContainer` — stub `llmClient` with spies for `interpretMedia`/`hasInputModality`, `featureService` with `hasFeature(SupportedFeature.Vision)` true, `configurationService.llmModelConfigs` for capable-model naming):
  1. legacy `media_id` with an image record → one `interpretMedia` call with one `{ kind: 'image' }` segment;
  2. `media_ids` with two image records → single `interpretMedia` call, two segments (one request);
  3. mixed records (1 image + 1 `video/mp4` + 1 `audio/mpeg`) → segments of all three kinds; `hasInputModality` consulted for Image/Video/Audio; single client call on success;
  4. audio record with a model whose config lacks Audio (e.g. configured `llmModelConfigs: [{ name: 'qwen', inputModalities: ['image'] }]` and resolved model `qwen`) → `ok: false` content includes `Model 'qwen' does not accept audio input.` and `Models declaring audio input:` with the capable names, and `interpretMedia` is **never** called;
  5. `contentTypes` mapping: `audio/wav|x-wav|vnd.wave` → `audio-wav`, `audio/mpeg|audio/mp3` → `audio-mp3`, `video/*` → `{ kind: 'video', mediaType: record.contentType }`;
  6. record with `contentType: 'application/octet-stream'` and filename `song.wav` → derived `audio-wav` segment (Review Focus 1);
  7. unmappable record (`text/plain`) → per-record error string content naming the id, type, and filename;
  8. missing registry id → `Media id '<id>' is not registered in this session.`;
  9. nine `media_ids` → parameter error; neither `media_ids` nor `media_id` → parameter error;
  10. `model: 'vision-model'` (configured) → `interpretMedia` called with `{ model: 'vision-model' }` in the options bag; invalid model → validation error string.

- [ ] **Step 2: Run** `npx jest src/services/agent/tools/LlmTools.test.ts` — expected: FAIL.

- [ ] **Step 3: Implement.** Exact parameter schema: `properties: { media_ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 8 }, media_id: { type: 'string' }, prompt: { type: 'string' }, model: { type: 'string' } }`, `required: []`, `additionalProperties: false` (no schema-level "either" — runtime check returns `Provide media_ids (1-8) or legacy media_id.` when both absent, and `At most 8 media ids; received <n>.` when >8). Description updated: multimodal (image, audio wav/mp3, video), multi-record, optional model override. Execution order: normalize ids → load records (missing → per-id error) → map to segments via `resolveContentType(record.contentType, record.filename)` + the mapping in test 5 (unmappable → the test-7 error, never a guest of another gate) → resolve `modelName = model ?? client.model` → modality gate per distinct kind (config-first capable-model naming; live probe over `configurationService.llmModels` only when configuration declares none) → single `interpretMedia(segments, prompt, model !== undefined ? { model } : undefined)` → `{ ok: content.length > 0, content: content.slice(0, 20000) || 'Media analysis returned empty content.' }`, catch-all `Media analysis failed: <message>`. Default prompt (both absent): `Describe each media record concisely and factually, then compare them. Plain text.` Move `LlmSubagentTool`'s Decision-45 validation into `validateModelOverride` (used in Task 8). Keep the header comment block updated to reference the spec decisions.

- [ ] **Step 4: Run** `npx jest src/services/agent/tools/LlmTools.test.ts` then the full agent suite `npx jest src/services/agent --silent` — expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/services/agent/tools/LlmTools.ts src/services/agent/tools/LlmTools.test.ts
git commit -m "feat(agent): llm_analyze_media accepts audio/video records with model override"
```

### Task 8: `llm_subagent` model routing

**Files:**

- Modify: `src/services/agent/tools/LlmTools.ts` (`LlmSubagentTool` lines 120-135 collapse)
- Test: `src/services/agent/tools/LlmTools.test.ts`

**Interfaces:**

- Consumes: Task 1 options bag, Task 7 `validateModelOverride`.

- [ ] **Step 1: Write the failing tests:** (a) `model: 'vision-model'` (configured pool) → `client.generate` called with `{ model: 'vision-model' }` options and the validated model reaches the wire body; (b) no `model` → generate options `{ model: undefined }` (body keeps the pool model); (c) invalid non-configured model → existing error string; (d) configured-pool model name skips the catalog probe (no `llm_list_models` fetch).

- [ ] **Step 2: Run** `npx jest src/services/agent/tools/LlmTools.test.ts` — expected: FAIL.

- [ ] **Step 3: Implement.** Replace lines 99-129: extract validation to `validateModelOverride` from Task 7 (the inline block is deleted — identical semantics), then `const exchange = await client.generate(prompt, temperature, { model });`. Update the stale comment (the "follow-up wire-layer extension" note is gone).

- [ ] **Step 4: Run** `npx jest src/services/agent/tools/LlmTools.test.ts` — expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/services/agent/tools/LlmTools.ts src/services/agent/tools/LlmTools.test.ts
git commit -m "feat(agent): llm_subagent routes validated model override to the wire"
```

### Task 9: Docs and help (D7)

**Files:**

- Modify: `docs/superpowers/specs/2026-11-18-agent-mode-design.md` (append decision rows continuing from the last row)
- Modify: `docs/superpowers/specs/2026-12-06-agent-multimodal-design.md` (status: draft → approved)
- Modify: `src/services/clients/llm/help/AgentHelpService.ts` (capabilities lines 40-43)
- Test: none (docs; the build/lint gate applies)

**Interfaces:** none.

- [ ] **Step 1: Append decision rows** to `docs/superpowers/specs/2026-11-18-agent-mode-design.md` numbered from the current last row + 1 (verify by reading the table tail; 83 is expected): per-request model override with post-call Ollama unload; `input_audio`/`video_url` wire segments + `LlmMessage` audios/videos message segments; `hasInputModality` capability resolution (config-wins, Ollama audio/video config-only); `AudioInput`/`VideoInput` feature probes + gate; analyze-tool upgrade (multi-record, modality gate, filename-derived typing fallback); content-type ingest fix + audio extension mappings; `llm_subagent` routing. One row per decision, each a one-line body with the exact names shipped.

- [ ] **Step 2: Help text** — add one bullet to `AgentHelpService`: "It can analyze media it holds (images, audio (wav/mp3), and video) with `llm_analyze_media`, optionally naming a specific model."

- [ ] **Step 3: Update** `TODO.md` (gitignored, NOT committed): live-test watch list gains the judge-loop item (execute render → `llm_analyze_media` on the held output → deliver/retry) and any config guidance (`llm.models[].inputModalities: ['image', 'audio']` sample).

- [ ] **Step 4: Validate** `npm run build` + `npm run lint` + `npx jest src/services/agent src/services/clients/llm src/services/features --silent` — expected: all green.

- [ ] **Step 5: Commit**

```bash
git add docs/superpowers/specs/2026-11-18-agent-mode-design.md docs/superpowers/specs/2026-12-06-agent-multimodal-design.md src/services/clients/llm/help/AgentHelpService.ts
git commit -m "docs(agent): multimodal analysis decision rows and help text"
```

---

## Self-Review Notes

- Spec coverage: D1 (Tasks 1/4/8), D2 (Task 3), D3 (Task 2), D4 (Task 5), D5 (Task 7), D6 (Task 6), D7 (Task 9) — every design section maps to a task.
- Type consistency: `ILlmRequestOptions` is used by Tasks 1/3/4/7/8 with the exact same shape; `ILlmMediaSegment` kinds (`image`, `audio-wav | audio-mp3`, `video`) match the wire formats (`input_audio` wav|mp3; `video_url` carries mediaType).
- The transient `services.llmClient` random-pool pick is the no-override path everywhere (spec: no-override = today's behavior); with an override the same client instance posts the override `model` (single-host/relay norm per spec non-goals).
