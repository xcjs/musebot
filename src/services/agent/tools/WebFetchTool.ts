// Web fetch tool (Decision 15/26): WebContentService-backed page text
// (HTML-only — no binaries or PDFs). The optional binary mode downloads
// non-HTML/JSON resources into the session media registry (Decision 48:
// files held in memory), returning a media id the model can attach with
// chat_reply, analyze with llm_analyze_media, or bind into workflows.
// Both modes honor an optional agent-supplied Accept header (Decision 79);
// the User-Agent stays code-owned.

import {
  guardedFetch,
  PrivateAddressError,
} from '../../../utilities/network-utilities.js';
import { WebContentService } from '../../clients/llm/services/web/WebContentService.js';
import { WebIndexSource } from '../../clients/llm/services/web/WebIndexService.js';
import {
  allocateMediaId,
  IAgentTool,
  IMediaRecord,
  IToolContext,
  IToolParameters,
  IToolResult,
  mediaCleanupNudge,
  mediaObjectCapBytes,
  truncateTextWithMediaStore,
  tryRegisterMedia,
} from './IAgentTool.js';
import { isPrivateHost } from './web-search/crawl.js';

export class WebFetchTool implements IAgentTool {
  readonly name = 'web_fetch';
  readonly parallelSafe = true;
  readonly description =
    'Fetch a web resource. Default: readable text from HTML pages, JSON, XML/RSS/Atom feeds, and plain text (Markdown, CSV, logs, etc.). With binary=true: download a non-text file (image, audio, document, ...) into the channel media store and return its integer media id usable for taskqueue_enqueue media_id (e.g. editing a web image with an img2img ComfyUI workflow), chat_reply attachments, llm_analyze_media, or template references. Optionally set the HTTP Accept header the server sees.';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'The http(s) URL to fetch.' },
      binary: {
        type: 'boolean',
        description:
          'Download as a binary file into the media registry instead of extracting page text.',
      },
      accept: {
        type: 'string',
        description:
          'Optional HTTP Accept header for content negotiation (e.g. image/png, application/pdf, application/rdf+xml). Omit for a sensible default. Text mode extracts readable HTML, JSON, XML/feeds, and plain text regardless.',
      },
    },
    required: ['url'],
    additionalProperties: false,
  };

  readonly #webContentService: WebContentService;

  constructor(webContentService: WebContentService) {
    this.#webContentService = webContentService;
  }

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const rawUrl = (
      typeof input['url'] === 'string' ? input['url'] : ''
    ).trim();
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

    if (await isPrivateHost(parsed.hostname)) {
      return {
        ok: false,
        content:
          'The URL resolves to a local or private address; only public sites are fetchable.',
      };
    }

    const accept = this.#normalizeAccept(input['accept']);
    if (accept === undefined) {
      return {
        ok: false,
        content:
          'The accept parameter must be a printable single-line header value (no control characters, 256 characters or fewer).',
      };
    }

    if (input['binary'] === true) {
      return await this.#fetchBinary(parsed, accept, context);
    }

    const options = accept !== null ? { accept } : undefined;
    let result: Awaited<ReturnType<WebContentService['fetchContent']>>;
    let failureReason: string | null = null;

    if (typeof this.#webContentService.fetchResource === 'function') {
      const outcome = await this.#webContentService.fetchResource(
        parsed.toString(),
        options
      );
      if ('result' in outcome) {
        result = outcome.result;
      } else {
        result = null;
        failureReason = outcome.reason;
      }
    } else {
      // Backward-compatible path for lightweight test doubles that only mock fetchContent.
      result = await this.#webContentService.fetchContent(
        parsed.toString(),
        options
      );
    }

    if (result === null) {
      return {
        ok: false,
        content:
          failureReason === null
            ? 'The page could not be fetched as readable text (timeout, error, or unsupported content).'
            : `Could not fetch ${parsed.toString()}: ${failureReason}.`,
      };
    }

    try {
      context.services?.webIndexService?.indexPage({
        url: result.url,
        title: result.title ?? parsed.toString(),
        content: result.content,
        source: WebIndexSource.WebFetch,
        originChannelId: context.channelId,
        originUserId: context.userId,
      });
    } catch {
      // Indexing is best-effort: a failed index write must not break the fetch.
    }

    const hostName = parsed.hostname.replace(/[^a-zA-Z0-9.-]/g, '_');
    return truncateTextWithMediaStore(context, result.content, {
      inlineLimit: 30000,
      filename: `web-fetch-${hostName}.txt`,
      sourceTool: this.name,
      description: `Readable text from ${parsed.toString()}.`,
      sourceDetail: { url: parsed.toString() },
    });
  }

  // Validates the optional agent-supplied Accept header. null means "not
  // supplied"; undefined means invalid — the header is written verbatim into
  // the fetch request, so control characters (header smuggling) and
  // unreasonable lengths are rejected outright.
  #normalizeAccept(raw: unknown): string | null | undefined {
    if (raw === undefined || raw === null) {
      return null;
    }

    if (typeof raw !== 'string') {
      return undefined;
    }

    const accept = raw.trim();
    if (accept.length === 0) {
      return null;
    }

    if (accept.length > 256 || /[\u0000-\u001f\u007f]/.test(accept)) {
      return undefined;
    }

    return accept;
  }

  // Downloads a binary resource into the session media registry. HTML and
  // JSON responses are refused — a web page (or an SPA catch-all error
  // page) is content for the text mode, not something to attach as a file.
  // `accept` is null when the model did not supply one (no Accept header is
  // sent, letting the server choose its default representation).
  async #fetchBinary(
    parsed: URL,
    accept: string | null,
    context: IToolContext
  ): Promise<IToolResult> {
    let response: Response;
    try {
      response = await guardedFetch(parsed.toString(), {
        ...(accept !== null ? { headers: { Accept: accept } } : {}),
        timeoutMilliseconds: 30000,
      });
    } catch (error) {
      if (error instanceof PrivateAddressError) {
        return { ok: false, content: error.message };
      }
      return {
        ok: false,
        content: `The download failed: ${(error as Error).message}`,
      };
    }

    if (!response.ok) {
      return {
        ok: false,
        content: `The download failed (HTTP ${response.status}).`,
      };
    }

    const contentType = (
      response.headers.get('content-type') ?? 'application/octet-stream'
    ).toLowerCase();

    const forbiddenMarker =
      contentType.includes('html') || contentType.includes('json');
    if (forbiddenMarker) {
      return {
        ok: false,
        content: `The URL answered ${contentType}, which is not downloadable binary content. Fetch it without binary=true for the page text instead.`,
      };
    }

    const maxObjectBytes = mediaObjectCapBytes(context);
    const declaredSize = Number(response.headers.get('content-length') ?? '0');
    if (Number.isFinite(declaredSize) && declaredSize > maxObjectBytes) {
      return {
        ok: false,
        content: `The download is ${declaredSize} bytes, over the ${maxObjectBytes} byte cap.`,
      };
    }

    let bytes: Buffer;
    try {
      bytes = Buffer.from(await response.arrayBuffer());
    } catch (error) {
      return {
        ok: false,
        content: `The download body could not be read: ${(error as Error).message}`,
      };
    }

    if (bytes.length > maxObjectBytes) {
      return {
        ok: false,
        content: `The download is ${bytes.length} bytes, over the ${maxObjectBytes} byte cap.`,
      };
    }

    const filename = this.#filenameFromUrl(parsed);
    const mediaId = allocateMediaId(
      context,
      `web-${Date.now()}-${this.#mediaCounter++}`
    );
    const record: IMediaRecord = {
      id: mediaId,
      filename,
      contentType,
      bytes,
      sourceTool: this.name,
      sourceDetail: { url: parsed.toString() },
      description: `Binary download from ${parsed.toString()}`,
      requestedBy: { userId: context.userId, username: context.username },
    };

    const registryError = tryRegisterMedia(context, record);
    if (registryError !== null) {
      return { ok: false, content: registryError };
    }

    const nudge = mediaCleanupNudge(context);
    return {
      ok: true,
      media: [record],
      content:
        `media id: ${mediaId}\nfilename: ${filename}\ncontentType: ${contentType}\nsize: ${bytes.length} bytes ` +
        '(stored in the channel media store — reference it with the chat_reply media_ids parameter, taskqueue_enqueue media_id for image edit renders, llm_analyze_media, or {{ mediaStore.<id>.* }} templates;' +
        ' raw bytes are not part of this conversation).' +
        (nudge.length > 0 ? `\n${nudge}` : ''),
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
