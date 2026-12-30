# Chaining Tools and Editing Web Images

Tools are meant to be chained across loop iterations. Results carry the ids and
metadata the next step needs: `web_fetch`, `media_import`, and
`chat_read_message` return media store ids; workflow tools return catalog names
or validation errors; `taskqueue_enqueue` returns a job id whose settlement
event later carries `resultStoreIds`.

The two template syntaxes are deliberately separate:

- **Mustache-style store references** — `{{ mediaStore.<id>.<accessor> }}` and
  `{{ scratchpad.<key> }}` resolve once before ordinary tool calls run (use
  `\{{` to pass a literal tag). Tool parameters that must hold templates
  verbatim skip the automatic pass: `media_import.data`,
  `comfyui_update_workflow.content`, `comfyui_validate_workflow.graph`,
  `taskqueue_enqueue.graph` / `taskqueue_enqueue.workflow`, `mustache_*`
  template and context inputs, raw JSON parameters on `json_*`, and
  `encoding_json.text`. A per-call escape, `"parse_references": false`, skips
  the pass entirely: arguments are used verbatim and no unknown-reference
  errors fire (the engine strips the flag before the tool sees it). Use it when
  text must keep literal `{{ ... }}` braces.
- **ComfyUI Handlebars placeholders** — `{{{ prompt }}}`, `{{{ image }}}`,
  `{{{ seed }}}`, `{{{ width }}}`, `{{{ height }}}`, `{{{ steps }}}`,
  `{{{ cfgScale }}}`, and so on are filled during workflow rendering, not by
  the agent loop. Keep them verbatim in workflow JSON. When an adhoc graph is
  stored via `media_import` and submitted through `taskqueue_enqueue`, store
  references such as `{{ mediaStore.<id>.base64 }}` resolve at enqueue time
  while unknown Handlebars placeholders are preserved for render time.

Workflow names share one contract: exact names printed by
`comfyui_list_workflows` are canonical for `comfyui_read_workflow`,
`comfyui_validate_workflow`, `comfyui_update_workflow`,
`comfyui_delete_workflow`, and `taskqueue_enqueue workflow`. A feature-relative
form (`txt2img/scene.json`, with or without extension) or a unique bare file
name also resolves; colliding bare names are reported as ambiguous with the
candidates. `comfyui_create_workflow` takes only a plain file name (no
directories, no extension) plus `featureType` and rejects path-like names.
Create, update, and delete reload the catalog, so a created scaffold resolves
by its own name immediately. `comfyui_validate_workflow` flags dangling nodes
on every call, so orphaned wiring like an unused ReferenceLatent surfaces
before a render silently drops that conditioning.

### Typical Web-Image Edit Chain

1. `web_fetch` the image with `binary: true` (or find an existing id with
   `media_list`). Keep the returned integer media id.
2. Find a compatible img2img or Kontext workflow with `comfyui_list_workflows`
   and inspect it with `comfyui_read_workflow`. To author one instead, use
   `comfyui_create_workflow` → `comfyui_update_workflow` (preserve
   `{{{ prompt }}}` and a `{{{ image }}}` input such as `ETN_LoadImageBase64`) →
   `comfyui_validate_workflow`.
3. Submit the render with `taskqueue_enqueue`:
   `{ kind: "comfyui_render", workflow: "<catalog name>", prompt: "...", media_id: "<image id>" }`.
   The image is bound as the render's base64 image input (pinned in the store
   until the job settles). For an adhoc graph, store it via `media_import`
   (`encoding: "text"`, preserving Handlebars placeholders) and pass
   `graph: "{{ mediaStore.<graphId>.text }}"`, or pass the graph JSON directly.
4. The call returns a job id immediately. When the job settles, a follow-up
   agent turn receives a `job_event` with `status`, `resultStoreIds`, and any
   `error`; `taskqueue_list` shows the same record while waiting.
5. Inspect the parked result with `media_list` or `llm_analyze_media`, then
   deliver it with `chat_reply` `media_ids` (or resubmit for another
   refinement pass).
