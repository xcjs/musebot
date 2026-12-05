// Web fetch tool (Decision 15/26): WebContentService-backed page text
// (HTML-only — no binaries or PDFs).

import { WebContentService } from '../../clients/llm/services/web/WebContentService.js';
import { IAgentTool, IToolContext, IToolParameters, IToolResult } from './IAgentTool.js';

export class WebFetchTool implements IAgentTool {
  readonly name = 'web_fetch';
  readonly description = 'Fetch a web page and return its readable text (HTML pages; no binaries or PDFs).';
  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'The http(s) URL to fetch.' }
    },
    required: ['url'],
    additionalProperties: false
  };

  readonly #webContentService: WebContentService;

  constructor(webContentService: WebContentService) {
    this.#webContentService = webContentService;
  }

  async execute(input: Record<string, unknown>, _context: IToolContext): Promise<IToolResult> {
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

    const result = await this.#webContentService.fetchContent(parsed.toString());

    if (result === null) {
      return { ok: false, content: 'The page could not be fetched as HTML text (timeout, error, or non-HTML content).' };
    }

    return { ok: true, content: result.content.slice(0, 30000) };
  }
}
