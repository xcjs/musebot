# ComfyUI Multi-Render Fan-Out — Design (small change)

Date: 2026-12-07 · Branch: `feature/agent-mode` · Status: approved (implemented; see docs/superpowers/plans/2026-12-07-comfyui-multi-render.md)

> Amended post-implementation (partner follow-up): the render cap tracks Discord's
> per-message attachment limit via `DiscordConstants.MaxAttachmentsPerMessage`
> (10 when amended) instead of the approved fixed 4 — every render's outputs
> leave the session as Discord message attachments via `chat_reply`, so the cap
> equals that limit and both parameter error strings interpolate the constant.

## Intent

The agent should queue several renders in one tool call — variations, A/B prompt
trials, batches — instead of calling `comfyui_execute_workflow` once per render.
A single render stays a one-element call.

## Approaches

- **A (picked):** a `renders` array of per-render parameter sets replaces the
  flat fields. Each entry is fully self-contained; "reuse" is repeating values
  across entries (partner call: "Each workflow should have its own parameters -
  or they agent can reuse them, but it should still be one parameter set per
  workflow.").
- **B (rejected):** keep the flat form and add the array alongside — two
  competing shapes in one schema; rejected for model confusion and mixed
  result semantics.
- **Shared overrides (rejected before approaches):** one override set applied
  to an array of workflow names — partner rejected; per-entry params required.

## Decisions

1. **Schema:** `renders: array` (minItems 1, maxItems 4) of objects; each entry
   additionalProperties-false with today's flat fields (`workflow`, `graph`,
   `prompt`, `seed`, `width`, `height`, `steps`, `cfgScale`, `randomize_prompt`,
   `expand_prompt`, `adjust_guidance`, `media_id`; `required: []`). The flat
   top-level fields are gone from the schema — no dual shape.
2. **Cap 4 renders per call** (builder call): the 96MiB/24MiB registry budgets
   back this up; `llm_analyze_media` reviews up to 8 records, so 4 renders
   (often >1 record each) stay judgeable.
3. **All-settled blocking:** entries execute via `Promise.allSettled` over the
   existing per-render `#enqueueRender` path; the call blocks until every
   render settles. No new concurrency control — the TaskQueue already
   serializes ComfyUI work per host (`global.taskQueue.strategy`).
4. **Per-render outcome lines:** content lists one block per render
   (`Render complete…` / `Render failed: …` with entry index and workflow
   name); `ok` is true when at least one render succeeded, false only when
   every render failed (mirrors `web_search`'s all-providers-failed pattern).
   `IToolResult.media` aggregates successful renders' records; failed renders
   register nothing.
5. **Per-render behavior unchanged:** defaults lookup, Decision 23 mutator
   order, `media_id` binding, adhoc-graph validation, `recordEstimate`, and
   media-registration ids all run per entry exactly as the single-render path
   does today.

## Anti-goals

- No shared-override factoring (per-entry params, by partner call).
- No cross-host routing (existing non-goal).
- No schema carrying both array and flat forms (ambiguity anti-goal).

## Left to the builder

Exact error strings, test list (TDD), spec decision rows appended to
`docs/superpowers/specs/2026-11-18-agent-mode-design.md` (numbering continues;
90 is the last today), tool-description/help wording, TODO.md watch item.
