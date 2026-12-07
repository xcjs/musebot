// Agent media-registry tools. Held media lives only for the current agent
// session (AgentLoopTask's registry); these surfaces give the model explicit
// control over it (browse, annotate, release) instead of insert-only growth.
//
// media_list: every held record with its metadata and the combined budget.
// media_release: drop held records by id (or all) to free registry budget.
// media_describe: set a record's filename and/or description.

import { IAgentTool, IMediaRecord, IToolContext, IToolParameters, IToolResult, MAX_MEDIA_FILE_BYTES, MAX_MEDIA_TOTAL_BYTES } from './IAgentTool.js';

// Lists every held media record with its descriptor metadata.
export class MediaListTool implements IAgentTool {
  readonly name = 'media_list';
  readonly description = 'List media held in memory for this session (ids, filenames, content types, sizes, descriptions). Media ids are referenced by chat_reply attachments, llm_analyze_media, ComfyUI workflow media bindings, and released with media_release.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false
  };

  execute(_input: Record<string, unknown>, context: IToolContext): Promise<IToolResult> {
    const records = Array.from(context.mediaRegistry.values());
    const heldBytes = records.reduce((sum, record) => sum + record.bytes.length, 0);

    if (records.length === 0) {
      return Promise.resolve({ ok: true, content: 'No media is currently held in memory.' });
    }

    const lines = records.map(record => [
      `${record.id}: ${record.filename} (${record.contentType}, ${record.bytes.length} bytes)`,
      `  source: ${record.sourceTool}`,
      `  description: ${record.description ?? '(none)'}`
    ].join('\n'));

    lines.push(`total: ${records.length} record(s), ${heldBytes} bytes `
      + `(per-file cap ${MAX_MEDIA_FILE_BYTES}, session budget ${MAX_MEDIA_TOTAL_BYTES})`);

    return Promise.resolve({ ok: true, content: lines.join('\n') });
  }
}

// Sets or updates a held record's filename and/or description.
export class MediaDescribeTool implements IAgentTool {
  readonly name = 'media_describe';
  readonly description = 'Set a media record\'s filename and/or description. Media must be held in memory (see media_list).';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The media id to update.' },
      name: { type: 'string', description: 'Optional replacement filename.' },
      description: { type: 'string', description: 'Optional description of what the media contains or is for.' }
    },
    required: ['id'],
    additionalProperties: false
  };

  execute(input: Record<string, unknown>, context: IToolContext): Promise<IToolResult> {
    const id = (typeof input['id'] === 'string' ? input['id'] : '').trim();
    if (id.length === 0) {
      return Promise.resolve({ ok: false, content: 'The id parameter is required.' });
    }

    const record: IMediaRecord | undefined = context.mediaRegistry.get(id);
    if (record === undefined) {
      return Promise.resolve({ ok: false, content: `Media id ${id} is not held in memory (see media_list).` });
    }

    const name = typeof input['name'] === 'string' ? input['name'].trim() : '';
    const description = typeof input['description'] === 'string' ? input['description'].trim() : '';

    if (name.length === 0 && description.length === 0) {
      return Promise.resolve({ ok: false, content: 'Provide at least one of name or description.' });
    }

    if (name.length > 0) {
      record.filename = name;
    }

    if (description.length > 0) {
      record.description = description;
    }

    return Promise.resolve({
      ok: true,
      content: `${record.id}: updated to ${record.filename} — description: ${record.description ?? '(none)'}`
    });
  }
}

// Drops held records (specific ids or all) to free registry budget.
export class MediaReleaseTool implements IAgentTool {
  readonly name = 'media_release';
  readonly description = 'Release held media from memory to free the registry budget. Pass comma-separated media ids, or "all" to release everything. Referenced ids must come from media_list or earlier results.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      ids: { type: 'string', description: 'Comma-separated media ids to release, or "all".' }
    },
    required: ['ids'],
    additionalProperties: false
  };

  execute(input: Record<string, unknown>, context: IToolContext): Promise<IToolResult> {
    const raw = (typeof input['ids'] === 'string' ? input['ids'] : '').trim();
    if (raw.length === 0) {
      return Promise.resolve({ ok: false, content: 'The ids parameter is required (comma-separated ids, or "all").' });
    }

    if (raw.toLowerCase() === 'all') {
      const count = context.mediaRegistry.size;
      const freed = this.#heldBytes(context);
      context.mediaRegistry.clear();
      return Promise.resolve({ ok: true, content: `Released ${count} media record(s); ${freed} bytes freed. The registry is now empty.` });
    }

    const requested = raw.split(',').map(id => id.trim()).filter(id => id.length > 0);

    if (requested.length === 0) {
      return Promise.resolve({ ok: false, content: 'No media ids were provided (comma-separated ids, or "all").' });
    }

    const released: string[] = [];
    const missing: string[] = [];
    let freed = 0;

    for (const id of requested) {
      const record = context.mediaRegistry.get(id);
      if (record === undefined) {
        missing.push(id);
        continue;
      }

      freed += record.bytes.length;
      context.mediaRegistry.delete(id);
      released.push(id);
    }

    const lines = released.length > 0
      ? [`Released ${released.length} media record(s); ${freed} bytes freed.`]
      : ['No matching media was released.'];
    const remaining = context.mediaRegistry.size;
    lines.push(`${remaining} record(s) remain held.`);

    if (missing.length > 0) {
      lines.push(`Not held in memory: ${missing.join(', ')}.`);
    }

    return Promise.resolve({ ok: released.length > 0, content: lines.join('\n') });
  }

  #heldBytes(context: IToolContext): number {
    return Array.from(context.mediaRegistry.values())
      .reduce((sum, record) => sum + record.bytes.length, 0);
  }
}
