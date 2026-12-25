# Agent Multimodal Analysis & Per-Request Model Routing — Design

Date: 2026-12-06 · Branch: `feature/agent-mode` · Status: approved (implemented; see docs/superpowers/plans/2026-12-06-agent-multimodal.md)

## Intent and why

Musebot's agent should judge the quality of the output it generates and
decide to deliver it or retry with a different workflow/prompt. The judge
loop already exists mechanically for images (`comfyui_execute_workflow`
registers the render, `llm_analyze_media` takes its `media_id` plus a
free-form prompt, the agent decides to `chat_reply` or execute again), but
it is not dependable: the vision call runs against a randomly pooled model
with no verification it has vision, no way to aim at a specific capable
model, and video/audio records in the session media registry are rejected
outright. This design closes those gaps and, in doing so, fixes
`llm_subagent`'s model override (validated then discarded today).

## Goals

- Per-request model override for one-shot LLM calls made by agent tools;
  when no override is given, the currently configured (pool-selected)
  model is used — exactly today's behavior.
- `llm_analyze_media` accepts image, audio (wav/mp3), and video records
  from the registry, with per-modality capability checks against the
  resolved model and actionable errors.
- The judge–deliver–retry loop works end to end for rendered images and
  video; audio is analyzable for models that consume audio input.
- Same wire extension enables future tool uses (no separate "listen"
  tool — analyzing an audio record is listening).

## Non-goals

- No client-side video frame extraction (no ffmpeg dependency).
- No audio transcoding (ogg/flac are rejected with guidance, not converted).
- No model→host routing across multiple hosts; single-host/relay norm
  stands (a later design can add multi-host resolution).
- No transcription/speech endpoints (`/v1/audio/transcriptions`, `/v1/audio/speech`).
- Chat-mode user-message ingress (attachment images on chat turns) is unchanged.

## Anti-goals (failure even if it technically works)

- A video/audio record sent to a model that declares no such input
  modality must fail with an actionable tool error naming capable models —
  never a raw host 400 or a silent ignore.
- Ollama's native `/api/chat` must never receive audio through an invented
  field (Ollama silently drops unknown fields; musebot posts chat to the
  OpenAI-compatible route for all flavors, and this must stay true).

## Constraints (wire matrices, researched 2026-12)

- OpenAI `/chat/completions` content parts: `{type:'text'}`,
  `{type:'image_url', image_url:{url}}` (base64 data URIs accepted),
  `{type:'input_audio', input_audio:{data: base64, format:'wav'|'mp3'}}`.
  No official video part.
- llama.cpp server (mtmd + mmproj): image + audio input for specific
  model families (Qwen2.5-Omni, LFM3-Audio/Omni, Ultravox, …); audio rides
  OpenAI `input_audio` parts. No video input.
- Ollama: native `/api/chat` has no audio field (dropped silently);
  Ollama's OpenAI-compat `/v1/chat/completions` accepts `input_audio`
  content parts for audio-capable models; no video input.
- Video: only the vLLM/TensorRT-LLM convention
  `{type:'video_url', video_url:{url: 'data:<mediatype>;base64,…'}}`;
  reaches models only where the host stack supports it.
- Capability detection today: configured `llm.models[].inputModalities`
  wins over probes; Ollama `/api/show` reports vision (`capabilities`)
  only; router `/models` `architecture.input_modalities` covers
  image/(audio/video where the backend reports them);
  `LlamaCppSingleLifecycleStrategy` performs no probes — config only.
- Registry caps: 24 MiB per file, 96 MiB total; base64 expands payload
  ~1.37× on the wire. Hosts may still cap request size — oversized
  payloads surface host errors and are acceptable (no silent trim).

## Approaches considered

1. **Model routing** — picked **A**: per-request model override carried on
   the request (body `model` = override, else the client's configured
   model). Matches the note already in `LlmTools.ts` ("per-request model
   override left to a follow-up wire-layer extension"). Rejected B
   (container-level model→host resolution with dedicated clients): correct
   for split-host fleets, machinery not needed while a relay serves the pool.
2. **Media transport** — picked **A**: grow the content-part union with
   `input_audio` and `video_url` parts, `video_url` gated on the model
   declaring video input. Rejected B (client-side frame extraction):
   adds a binary dependency, loses the timeline. Rejected C (audio only):
   leaves txt2vid renders unjudgeable.
3. **Tool surface** — picked: upgrade `LlmAnalyzeMediaTool` as the single
   seam (multi-record, multi-modality, model override). Rejected a new
   dedicated listen/see tool pair: same transport, two names, no benefit.

## Design

### D1 — Per-request model override (client layer)

- New `ILlmRequestOptions { model?: string }`.
- `LlmClient.generate(prompt, temperature?, options?)` and the new media
  analysis method accept a trailing options bag; `#buildChatRequest` sets
  the body `model` to `options.model ?? this.#model`. No override → byte-for-byte
  today's behavior.
- `LlmSubagentTool` passes its validated `model` through options; the
  `void model;` discard (Decision 45 validation preserved) is removed.
- **Post-override unload** (partner call, 2026-12-06): when a call carries
  a model override that differs from the client's pool model on an
  Ollama-flavored host, the client unloads the override model after the
  call — the existing unload choreography (`POST /api/generate`
  `keep_alive: 0`, verified via `/api/ps`) generalized to an arbitrary
  model. Ollama's default ~5-minute `keep_alive` would otherwise hold the
  override model on the GPU across the judge→retry cycle, beside
  ComfyUI renders. llama.cpp single/router and generic hosts no-op.
- Streaming agent turns are out of scope: the loop itself stays on the
  pool model; overrides are for tool-initiated one-shots this round.

### D2 — Media segments on the wire (transport layer)

- `LlmMessage` gains optional `audios?: Array<{data: string; format: 'wav'|'mp3'}>`
  and `videos?: Array<{data: string; mediaType: string}>` (base64 payloads,
  alongside the existing `images?: string[]`).
- `#toWireMessages` emits a content-parts array when any segment is
  present, in stable order: text, images (`image_url`, existing
  `data:image/jpeg;base64,…` shape), audios (`input_audio`), videos
  (`video_url`, `data:<mediaType>;base64,…`).
- New wire part types are added alongside `LlmTextContentPart` /
  `LlmImageContentPart`; the chat transport remains OpenAI-compatible
  `/chat/completions` for all host flavors (native Ollama endpoints are
  lifecycle management only — asserted by an existing/added test).

### D3 — Capability detection (client layer)

- New `ILlmClient.hasInputModality(model: string, modality: LlmModality): Promise<boolean>`;
  `hasVisionCapability(model)` is retained and delegates to it with
  `LlmModality.Image` (existing callers: FeatureService, LlmEmbedTask).
- Resolution order unchanged: configured `inputModalities` for the named
  model wins; otherwise lifecycle probes (Ollama `/api/show` covers vision
  only; router/generic `/models` `architecture.input_modalities` covers
  audio/video when the backend reports them); LlamaCppSingle → config only.

### D4 — Feature probing (startup)

- `SupportedFeature` gains `AudioInput` and `VideoInput`; `FeatureService`
  probes each configured model via `hasInputModality` (same startup probe
  pass as vision).
- `LlmAnalyzeMediaTool` registration gate broadens from
  `hasFeature(Vision)` to any of `Vision | AudioInput | VideoInput`.

### D5 — `llm_analyze_media` upgrade (tool layer)

- Parameters: `media_ids: string[]` (1–8, new) with legacy `media_id: string`
  still accepted (normalized to a one-element array); optional `prompt`
  (default wording becomes media-generic); optional `model` validated
  Decision-45-style (configured pool, else host catalog check, host
  unreachable → reject rather than silently fall back).
- Execution: load records from the registry (per-id missing-record
  errors); derive segments by `contentType` — `image/*` → image part;
  `audio/mpeg|mp3` → mp3 audio part; `audio/wav|x-wav|vnd.wave` → wav
  audio part; `video/*` → video part carrying its mediaType; anything
  else → per-record error (ogg/flac/octet-stream: "not accepted by
  input_audio (wav|mp3 only); re-generate or convert"). Records whose
  contentType is empty or `application/octet-stream` first attempt
  filename-extension derivation (the extension map shared with
  `guessContentType`); only records still unmappable are rejected
  (builder call, 2026-12-06 — ComfyUI `/view` commonly answers
  `application/octet-stream` for audio/video, and the render path is the
  judge loop's primary input).
- Modality gate: every segment kind must be declared by the resolved
  model (`hasInputModality`); on mismatch the tool error names the model,
  the missing modality, and which configured models declare it (config
  first; live probe only when config is silent, to keep tool latency low).
- One client call: `interpretMedia(segments, prompt, options)` — all
  records ride a single request, enabling side-by-side comparison.
  Result capped at 20 000 chars (existing behavior).
- The judge loop needs no further tooling: execute → analyze (evaluation
  prompt) → deliver via `chat_reply` or retry via `comfyui_execute_workflow`.

### D6 — Content-type detection fixes

- `ComfyUiTools.guessContentType` gains audio mappings (`.wav` →
  `audio/wav`, `.flac` → `audio/flac`, `.ogg` → `audio/ogg`, `.m4a` →
  `audio/mp4`) so registry records carry real audio types; acceptance is
  still narrowed to wav/mp3 at the tool layer per D5.
- Render-path ingest (`ComfyUiTools.ts:1020`,
  `contentType: mediaContainer.blob.type ?? guessContentType(...)`) is
  fixed to an explicit empty/generic check: `blob.type` is never nullish
  (it is `''` when ComfyUI sends no Content-Type), so the `??` fallback
  is dead code today; the filename mapping must actually apply.

### D7 — Docs and help

- Agent help text (`AgentHelpService`) mentions analyzing held media with
  an explicit model override and the supported media types.
- Spec decision rows appended to `docs/superpowers/specs/2026-11-18-agent-mode-design.md`
  during implementation (numbering continues from the last row).

## What's left to the builder

- Exact type/file layout and names for the new wire part types
  (`LlmAudioContentPart`, `LlmVideoContentPart` or similar).
- Test matrix: wire parts per modality (`LlmClient.test.ts`), capability
  resolution (config-win vs probes vs LlamaCppSingle), analyze tool flows
  (multi-record, mixed media, modality-gate errors, model override pass-
  through, legacy `media_id` compat), `llm_subagent` model routing,
  `guessContentType` additions, feature probing for AudioInput/VideoInput.
- Wording of tool errors and default prompts.
- Whether `interpretImages` delegates to the new media method or stays
  independent (either is fine; no Chat-mode callers change).
