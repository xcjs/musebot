// Web fetch tool (Decision 15/26): WebContentService-backed page text
// (HTML-only — no binaries or PDFs). The optional binary mode downloads
// non-HTML/JSON resources into the session media registry (Decision 48:
// files held in memory), returning a media id the model can attach with
// chat_reply, analyze with llm_analyze_media, or bind into workflows.

import { WebContentService } from '../../clients/llm/services/web/WebContentService.js';
import { IAgentTool, IMediaRecord, IToolContext, IToolParameters, IToolResult, MAX_MEDIA_FILE_BYTES, tryRegisterMedia } from './IAgentTool.js';

export class WebFetchTool implements IAgentTool {
  readonly name = 'web_fetch';
  readonly description = 'Fetch a web resource. Default: a web page\'s readable text (HTML pages only). With binary=true: download a non-HTML/non-JSON file (image, audio, document, ...) into memory and return a media id usable for chat_reply attachments, llm_analyze_media, or ComfyUI media bindings.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'The http(s) URL to fetch.' },
      binary: { type: 'boolean', description: 'Download as a binary file into the media registry instead of extracting page text.' }
    },
    required: ['url'],
    additionalProperties: false
  };

  readonly #webContentService: WebContentService;

  constructor(webContentService: WebContentService) {
    this.#webContentService = webContentService;
  }

  async execute(input: Record<string, unknown>, context: IToolContext): Promise<IToolResult> {
    const rawUrl = (typeof input['url'] === 'string' ? input['url'] : '').trim();
    if (rawUrl.length === 0) {
      return { ok: false, content: 'The url parameter is required.' };
    }

    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return { ok: false, content: 'The url is not a valid absolute URL.' };
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, content: 'Only http(s) URLs are fetchable.' };
    }

    if (input['binary'] === true) {
      return await this.#fetchBinary(parsed, context);
    }

    const result = await this.#webContentService.fetchContent(parsed.toString());

    if (result === null) {
      return { ok: false, content: 'The page could not be fetched as HTML text (timeout, error, or non-HTML content).' };
    }

    return { ok: true, content: result.content.slice(0, 30000) };
  }

  // Downloads a binary resource into the session media registry. HTML and
  // JSON responses are refused — a web page (or an SPA catch-all error
  // page) is content for the text mode, not something to attach as a file.
  async #fetchBinary(parsed: URL, context: IToolContext): Promise<IToolResult> {
    let response: Response;
    try {
      response = await fetch(parsed.toString(), { signal: AbortSignal.timeout(30000) });
    } catch (error) {
      return { ok: false, content: `The download failed: ${(error as Error).message}` };
    }

    if (!response.ok) {
      return { ok: false, content: `The download failed (HTTP ${response.status}).` };
    }

    const contentType = (response.headers.get('content-type') ?? 'application/octet-stream').toLowerCase();

    const forbiddenMarker = contentType.includes('html') || contentType.includes('json');
    if (forbiddenMarker) {
      return {
        ok: false,
        content: `The URL answered ${contentType}, which is not downloadable binary content. Fetch it without binary=true for the page text instead.`
      };
    }

    const declaredSize = Number(response.headers.get('content-length') ?? '0');
    if (Number.isFinite(declaredSize) && declaredSize > MAX_MEDIA_FILE_BYTES) {
      return { ok: false, content: `The download is ${declaredSize} bytes, over the ${MAX_MEDIA_FILE_BYTES} byte cap.` };
    }

    let bytes: Buffer;
    try {
      bytes = Buffer.from(await response.arrayBuffer());
    } catch (error) {
      return { ok: false, content: `The download body could not be read: ${(error as Error).message}` };
    }

    if (bytes.length > MAX_MEDIA_FILE_BYTES) {
      return { ok: false, content: `The download is ${bytes.length} bytes, over the ${MAX_MEDIA_FILE_BYTES} byte cap.` };
    }

    const filename = this.#filenameFromUrl(parsed);
    const mediaId = `web-${Date.now()}-${this.#mediaCounter++}`;
    const record: IMediaRecord = {
      id: mediaId,
      filename,
      contentType,
      bytes,
      sourceTool: this.name,
      sourceDetail: { url: parsed.toString() },
      description: `Binary download from ${parsed.toString()}`
    };

    const registryError = tryRegisterMedia(context, record);
    if (registryError !== null) {
      return { ok: false, content: registryError };
    }

    return {
      ok: true,
      media: [record],
      content: `media id: ${mediaId}\nfilename: ${filename}\ncontentType: ${contentType}\nsize: ${bytes.length} bytes `
        + '(held in memory — reference it with the chat_reply media parameter, llm_analyze_media, or a workflow media binding;'
        + ' raw bytes are not part of this conversation).'
    };
  }

  #filenameFromUrl(url: URL): string {
    const base = url.pathname.split('/').pop() ?? '';
    let decoded: string;
    try {
      decoded = decodeURIComponent(base);
    } catch {
      decoded = base;
    }

    decoded = decoded.trim();
    return decoded.length > 0 ? decoded : `download-${Date.now()}`;
  }

  #mediaCounter: number = 0;
}
