// Agent media-registry tools. Held media lives only for the current agent
// session (AgentLoopTask's registry); these surfaces give the model explicit
// control over it (browse, annotate, release) instead of insert-only growth.
//
// media_list: every held record with its metadata and the combined budget.
// media_release: drop held records by id (or all) to free registry budget.
// media_describe: set a record's filename and/or description.
// media_import: store text, base64, or hex data as a new registry object.

import {
  allocateMediaId,
  getMediaRecord,
  IAgentTool,
  IMediaRecord,
  IToolContext,
  IToolParameters,
  IToolResult,
  MAX_MEDIA_FILE_BYTES,
  MAX_MEDIA_TOTAL_BYTES,
  mediaCleanupNudge,
  mediaObjectCapBytes,
  tryRegisterMedia,
} from './IAgentTool.js';
import { resolveContentType } from './MediaContentType.js';

// Lists every held media record with its descriptor metadata.
export class MediaListTool implements IAgentTool {
  readonly name = 'media_list';
  readonly parallelSafe = true;
  readonly description =
    'List media held in memory for this session (ids, filenames, content types, sizes, descriptions). Media ids are referenced by chat_reply attachments, llm_analyze_media, ComfyUI workflow media bindings, and released with media_release.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false,
  };

  execute(
    _input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const records = Array.from(context.mediaRegistry.values());
    const heldBytes = records.reduce(
      (sum, record) => sum + record.bytes.length,
      0
    );

    if (records.length === 0) {
      const nudge = mediaCleanupNudge(context);
      return Promise.resolve({
        ok: true,
        content: [
          'No media is currently held in memory.',
          ...(nudge.length > 0 ? [nudge] : []),
        ].join('\n'),
      });
    }

    const lines = records.map((record) => {
      const kind = record.kind !== undefined ? `, kind ${record.kind}` : '';
      const meta: string[] = [
        `${record.id}: ${record.filename} (${record.contentType}${kind}, ${record.bytes.length} bytes)`,
        `  source: ${record.sourceTool}`,
        `  description: ${record.description ?? '(none)'}`,
      ];
      if (record.createdAt !== undefined) {
        meta.push(
          `  created: ${record.createdAt}${record.lastAccessedAt !== undefined ? `, last accessed: ${record.lastAccessedAt}` : ''}`
        );
      }
      if (record.requestedBy !== undefined && record.requestedBy !== null) {
        meta.push(
          `  requested by: ${record.requestedBy.username} (${record.requestedBy.userId}), delivered: ${record.delivered === true}`
        );
      }
      if (context.mediaStore?.isPinned(record.id) === true) {
        meta.push('  pinned by an active job');
      }
      return meta.join('\n');
    });

    if (context.mediaStore !== undefined) {
      lines.push(
        `total: ${records.length} record(s), ${heldBytes} bytes (${context.mediaStore.limitsDescription()})`
      );
    } else {
      lines.push(
        `total: ${records.length} record(s), ${heldBytes} bytes ` +
          `(per-file cap ${MAX_MEDIA_FILE_BYTES}, session budget ${MAX_MEDIA_TOTAL_BYTES})`
      );
    }
    const nudge = mediaCleanupNudge(context);
    if (nudge.length > 0) {
      lines.push(nudge);
    }

    return Promise.resolve({ ok: true, content: lines.join('\n') });
  }
}

// Sets or updates a held record's filename and/or description.
export class MediaDescribeTool implements IAgentTool {
  readonly name = 'media_describe';
  readonly description =
    "Set a media record's filename and/or description. Media must be held in memory (see media_list).";
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The media id to update.' },
      name: { type: 'string', description: 'Optional replacement filename.' },
      description: {
        type: 'string',
        description:
          'Optional description of what the media contains or is for.',
      },
    },
    required: ['id'],
    additionalProperties: false,
  };

  execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const id = (typeof input['id'] === 'string' ? input['id'] : '').trim();
    if (id.length === 0) {
      return Promise.resolve({
        ok: false,
        content: 'The id parameter is required.',
      });
    }

    const record: IMediaRecord | undefined = getMediaRecord(context, id);
    if (record === undefined) {
      return Promise.resolve({
        ok: false,
        content: `Media id ${id} is not held in memory (see media_list).`,
      });
    }

    const name = typeof input['name'] === 'string' ? input['name'].trim() : '';
    const description =
      typeof input['description'] === 'string'
        ? input['description'].trim()
        : '';

    if (name.length === 0 && description.length === 0) {
      return Promise.resolve({
        ok: false,
        content: 'Provide at least one of name or description.',
      });
    }

    if (name.length > 0) {
      record.filename = name;
    }

    if (description.length > 0) {
      record.description = description;
    }

    const nudge = mediaCleanupNudge(context);
    return Promise.resolve({
      ok: true,
      content:
        `${record.id}: updated to ${record.filename} — description: ${record.description ?? '(none)'}` +
        (nudge.length > 0 ? `\n${nudge}` : ''),
    });
  }
}

// Drops held records (specific ids or all) to free registry budget.
export class MediaReleaseTool implements IAgentTool {
  readonly name = 'media_release';
  readonly destructive = true;
  readonly description =
    'Release held media from memory to free the registry budget. Pass comma-separated media ids, or "all" to release everything. Referenced ids must come from media_list or earlier results.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      ids: {
        type: 'string',
        description: 'Comma-separated media ids to release, or "all".',
      },
    },
    required: ['ids'],
    additionalProperties: false,
  };

  execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const raw = (typeof input['ids'] === 'string' ? input['ids'] : '').trim();
    if (raw.length === 0) {
      return Promise.resolve({
        ok: false,
        content:
          'The ids parameter is required (comma-separated ids, or "all").',
      });
    }

    if (raw.toLowerCase() === 'all') {
      if (context.mediaStore !== undefined) {
        const result = context.mediaStore.releaseAll();
        const lines = [
          `Released ${result.released} media record(s); ${result.freed} bytes freed.`,
        ];
        if (result.blocked.length > 0) {
          lines.push(
            `Pinned by active jobs and kept: ${result.blocked.join(', ')}.`
          );
        }
        if (context.mediaStore.map.size === 0) {
          lines.push('The registry is now empty.');
        } else {
          lines.push(`${context.mediaStore.map.size} record(s) remain held.`);
        }
        const nudgeAll = mediaCleanupNudge(context);
        if (nudgeAll.length > 0) {
          lines.push(nudgeAll);
        }
        return Promise.resolve({
          ok: result.released > 0 || result.blocked.length === 0,
          content: lines.join('\n'),
        });
      }
      const count = context.mediaRegistry.size;
      const freed = this.#heldBytes(context);
      context.mediaRegistry.clear();
      return Promise.resolve({
        ok: true,
        content: `Released ${count} media record(s); ${freed} bytes freed. The registry is now empty.`,
      });
    }

    const requested = raw
      .split(',')
      .map((id) => id.trim())
      .filter((id) => id.length > 0);

    if (requested.length === 0) {
      return Promise.resolve({
        ok: false,
        content: 'No media ids were provided (comma-separated ids, or "all").',
      });
    }

    const released: string[] = [];
    const missing: string[] = [];
    const blocked: string[] = [];
    let freed = 0;

    for (const id of requested) {
      const record = context.mediaRegistry.get(id);
      if (record === undefined) {
        missing.push(id);
        continue;
      }

      if (context.mediaStore !== undefined) {
        const result = context.mediaStore.release(id);
        if (!result.ok) {
          blocked.push(result.error ?? `${id}: release refused.`);
          continue;
        }
      } else {
        context.mediaRegistry.delete(id);
      }
      freed += record.bytes.length;
      released.push(id);
    }

    const lines =
      released.length > 0
        ? [`Released ${released.length} media record(s); ${freed} bytes freed.`]
        : ['No matching media was released.'];
    const remaining = context.mediaRegistry.size;
    lines.push(`${remaining} record(s) remain held.`);

    if (missing.length > 0) {
      lines.push(`Not held in memory: ${missing.join(', ')}.`);
    }
    if (blocked.length > 0) {
      lines.push(...blocked.map((message) => `Cannot release: ${message}`));
    }
    const nudge = mediaCleanupNudge(context);
    if (nudge.length > 0) {
      lines.push(nudge);
    }

    return Promise.resolve({
      ok: released.length > 0,
      content: lines.join('\n'),
    });
  }

  #heldBytes(context: IToolContext): number {
    return Array.from(context.mediaRegistry.values()).reduce(
      (sum, record) => sum + record.bytes.length,
      0
    );
  }
}

const MAX_IMPORT_FILENAME_CHARS = 200;

// Stores text, base64, or hex data from the conversation as a held media
// object, making it addressable by media id for attachments, analysis, and
// workflow bindings.
export class MediaImportTool implements IAgentTool {
  readonly name = 'media_import';
  readonly description =
    'Store data from the conversation in the channel media store as a new media object and return its media id. Use this to turn base64/hex strings or large text into stored records that chat_reply can attach, llm_analyze_media can analyze, ComfyUI media_id can bind as an image input, or {{ mediaStore.<id>.<accessor> }} templates can pull into later tool inputs. encoding: "text" stores the string as UTF-8 bytes, "base64" decodes standard or URL-safe base64 (whitespace ignored, padding optional) into bytes, and "hex" decodes hex (whitespace and optional 0x prefix ignored) into bytes. data is stored verbatim (not mustache-expanded), which makes this the way to park a ComfyUI workflow/graph JSON that still contains Handlebars placeholders ({{{ prompt }}}, {{{ image }}}, ...) and/or deferred {{ mediaStore.<id>.* }} references; reference the stored graph at enqueue time with taskqueue_enqueue graph="{{ mediaStore.<id>.text }}".';
  readonly rawParameters = ['data'];
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      encoding: {
        type: 'string',
        enum: ['text', 'base64', 'hex'],
        description:
          '"text" stores UTF-8 text, "base64" decodes base64/base64url, "hex" decodes hex digits.',
      },
      data: {
        type: 'string',
        description: 'The text or encoded data to store.',
      },
      filename: {
        type: 'string',
        description:
          'Filename for the stored object; also used to infer content_type when omitted.',
      },
      content_type: {
        type: 'string',
        description:
          'Optional MIME type (e.g. "text/plain", "image/png"); inferred from filename when omitted.',
      },
      description: {
        type: 'string',
        description: 'Optional description of what the stored object contains.',
      },
    },
    required: ['encoding', 'data', 'filename'],
    additionalProperties: false,
  };

  execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const encoding = input['encoding'];
    if (encoding !== 'text' && encoding !== 'base64' && encoding !== 'hex') {
      return Promise.resolve({
        ok: false,
        content: 'The encoding parameter must be "text", "base64", or "hex".',
      });
    }

    const data = input['data'];
    if (typeof data !== 'string' || data.length === 0) {
      return Promise.resolve({
        ok: false,
        content: 'The data parameter is required.',
      });
    }

    const filename =
      typeof input['filename'] === 'string' ? input['filename'].trim() : '';
    if (filename.length === 0) {
      return Promise.resolve({
        ok: false,
        content: 'The filename parameter is required.',
      });
    }
    if (filename.length > MAX_IMPORT_FILENAME_CHARS) {
      return Promise.resolve({
        ok: false,
        content: `The filename is too long (max ${MAX_IMPORT_FILENAME_CHARS} characters).`,
      });
    }

    let bytes: Buffer;
    if (encoding === 'text') {
      bytes = Buffer.from(data, 'utf8');
    } else if (encoding === 'base64') {
      const decoded = this.#decodeBase64(data);
      if ('error' in decoded) {
        return Promise.resolve({ ok: false, content: decoded.error });
      }
      bytes = decoded.bytes;
    } else {
      const decoded = this.#decodeHex(data);
      if ('error' in decoded) {
        return Promise.resolve({ ok: false, content: decoded.error });
      }
      bytes = decoded.bytes;
    }

    const maxObjectBytes = mediaObjectCapBytes(context);
    if (bytes.length > maxObjectBytes) {
      return Promise.resolve({
        ok: false,
        content: `The stored object is ${bytes.length} bytes, over the ${maxObjectBytes} byte cap.`,
      });
    }

    const rawContentType =
      typeof input['content_type'] === 'string'
        ? input['content_type'].trim().toLowerCase()
        : '';
    const contentType = resolveContentType(rawContentType, filename);
    const description =
      typeof input['description'] === 'string'
        ? input['description'].trim()
        : '';
    const mediaId = allocateMediaId(
      context,
      `import-${Date.now()}-${this.#mediaCounter++}`
    );
    const record: IMediaRecord = {
      id: mediaId,
      filename,
      contentType,
      bytes,
      sourceTool: this.name,
      sourceDetail: { encoding },
      ...(description.length > 0 ? { description } : {}),
      requestedBy: { userId: context.userId, username: context.username },
    };

    const registryError = tryRegisterMedia(context, record);
    if (registryError !== null) {
      return Promise.resolve({ ok: false, content: registryError });
    }

    const nudge = mediaCleanupNudge(context);
    return Promise.resolve({
      ok: true,
      media: [record],
      content:
        `media id: ${mediaId}\nfilename: ${filename}\ncontentType: ${contentType}\nsize: ${bytes.length} bytes ` +
        '(stored in the channel media store — reference it with the chat_reply media_ids attachment parameter, taskqueue_enqueue media_id for image edits, llm_analyze_media, or {{ mediaStore.' +
        mediaId +
        '.* }} templates).' +
        (nudge.length > 0 ? `\n${nudge}` : ''),
    });
  }

  #decodeBase64(text: string): { bytes: Buffer } | { error: string } {
    const compact = text.replace(/\s+/g, '');
    if (compact.length === 0) {
      return { error: 'The base64 data is empty.' };
    }
    if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(compact)) {
      return { error: 'The data is not valid base64.' };
    }

    const unpadded = compact.replace(/=+$/, '');
    if (unpadded.length % 4 === 1) {
      return { error: 'The data is not valid base64.' };
    }

    const standard = unpadded.replace(/-/g, '+').replace(/_/g, '/');
    const padded = standard + '='.repeat((4 - (standard.length % 4)) % 4);
    return { bytes: Buffer.from(padded, 'base64') };
  }

  #decodeHex(text: string): { bytes: Buffer } | { error: string } {
    const normalized = text.replace(/\s+/g, '').replace(/^0x/i, '');
    if (normalized.length === 0) {
      return { error: 'The hex data is empty.' };
    }
    if (!/^[0-9a-fA-F]+$/.test(normalized)) {
      return { error: 'The data contains non-hex characters.' };
    }
    if (normalized.length % 2 !== 0) {
      return { error: 'The hex data must have an even number of digits.' };
    }
    return { bytes: Buffer.from(normalized, 'hex') };
  }

  #mediaCounter = 0;
}
