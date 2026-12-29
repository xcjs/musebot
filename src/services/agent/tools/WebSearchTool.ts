// Web search tool (Decision 62): fans a query out across the selected
// providers (or every bundled provider when the selector is omitted), each
// result annotated with its source provider. Pagination per call (Decision
// 64). Merged in provider order — no re-ranking (builder call on merge
// policy kept simple per Decision 62).

import { WebIndexSource } from '../../clients/llm/services/web/WebIndexService.js';
import {
  IAgentTool,
  ISearchPagination,
  IToolContext,
  IToolParameters,
  IToolResult,
  truncateTextWithMediaStore,
} from './IAgentTool.js';
import {
  ISearchProvider,
  ISearchRequest,
} from './web-search/ISearchProvider.js';
import {
  HackerNewsSearchProvider,
  StackExchangeSearchProvider,
  WikipediaSearchProvider,
} from './web-search/VerticalSearchProviders.js';

export class WebSearchTool implements IAgentTool {
  readonly name = 'web_search';
  readonly parallelSafe = true;

  // Bundled providers are keyless AND alive: Tavily and Firecrawl moved to
  // key-gated access, Marginalia's public API shut down (404), FreeSerp
  // redirects to a 404, and DuckDuckGo CAPTCHAs scripted queries (the no-JS
  // endpoint is no longer reliable for an unattended bot) — all removed
  // (partner call, spec Decision 66).
  readonly #providers: ISearchProvider[] = [
    new WikipediaSearchProvider(),
    new StackExchangeSearchProvider(),
    new HackerNewsSearchProvider(),
  ];

  // Snapshot for web_search_list_providers: provider names + availability,
  // no secret material. Public because ES #private fields cannot be read
  // from outside the class.
  getProviders(): readonly ISearchProvider[] {
    return this.#providers;
  }

  get description(): string {
    return (
      'Search the web. Each result is annotated with its source provider ' +
      '(general web or a scoped vertical). Omit providers to fan out across all; ' +
      'paginate with page/cursor.'
    );
  }

  readonly parameters: IToolParameters = {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'The search query.' },
      providers: {
        type: 'array',
        items: { type: 'string' },
        description: 'Provider names to query (subset); omit for all.',
      },
      page: { type: 'number', description: '1-based page of results.' },
      cursor: {
        type: 'string',
        description: 'Opaque next-page cursor from a prior result.',
      },
    },
    required: ['query'],
    additionalProperties: false,
  };

  async execute(
    input: Record<string, unknown>,
    context: IToolContext
  ): Promise<IToolResult> {
    const query = (
      typeof input['query'] === 'string' ? input['query'] : ''
    ).trim();
    if (query.length === 0) {
      return { ok: false, content: 'The query parameter is required.' };
    }
    if (query.length > 400) {
      return { ok: false, content: 'The query exceeds the 400 character cap.' };
    }

    const pagination: ISearchPagination = {};
    const page = Number(input['page'] ?? 0);
    if (Number.isInteger(page) && page > 0) {
      pagination.page = page;
    }
    const cursor = input['cursor'];
    if (typeof cursor === 'string' && cursor.trim().length > 0) {
      pagination.cursor = cursor.trim();
    }

    const requested = Array.isArray(input['providers'])
      ? (input['providers'] as unknown[]).map((p) =>
          typeof p === 'string' ? p.toLowerCase() : ''
        )
      : null;

    const unknown = (requested ?? []).filter(
      (name) => !this.#providers.some((provider) => provider.name === name)
    );

    const selected = this.#providers.filter(
      (provider) => requested === null || requested.includes(provider.name)
    );

    if (requested !== null && selected.length === 0) {
      const known = this.#providers.map((provider) => provider.name).join(', ');
      return {
        ok: false,
        content: `No matching providers. Unknown: ${unknown.join(', ')}. Available: ${known}.`,
      };
    }

    const request: ISearchRequest = { query, pagination };

    const settled = await Promise.allSettled(
      selected.map((provider) => provider.search(request))
    );

    const successful: string[] = [];
    const failed: string[] = [];
    const annotations: string[] = [];

    for (let i = 0; i < selected.length; i++) {
      const outcome = settled[i];
      if (outcome.status === 'fulfilled') {
        successful.push(selected[i].name);
        for (const result of outcome.value.results) {
          // Full snippet text, untrimmed: providers return their complete
          // snippet content, and clipping it here would truncate long raw
          // payloads mid-sentence. Size is guarded by the tool-result cap
          // below instead.
          annotations.push(
            result.title.length === 0 && result.url.length === 0
              ? `- [${result.provider}] ${result.snippet}`
              : `- [${result.provider}] ${result.title} — ${result.url}\n  ${result.snippet}`
          );
          if (result.url.length > 0) {
            try {
              context.services?.webIndexService?.indexPage({
                url: result.url,
                title: result.title.length > 0 ? result.title : result.url,
                content: result.snippet,
                source: WebIndexSource.WebSearch,
                originChannelId: context.channelId,
                originUserId: context.userId,
              });
            } catch {
              // Search result metadata indexing is best-effort.
            }
          }
        }
      } else {
        failed.push(selected[i].name);
      }
    }

    if (successful.length === 0 && failed.length > 0) {
      return {
        ok: false,
        content: `All selected providers failed: ${failed.join(', ')}.`,
      };
    }

    const lines = [
      `Query: "${query}" across ${successful.join(', ')}` +
        (failed.length > 0 ? ` (failed: ${failed.join(', ')})` : ''),
      ...annotations,
    ];

    return truncateTextWithMediaStore(context, lines.join('\n'), {
      inlineLimit: 30000,
      filename: 'web-search.txt',
      sourceTool: this.name,
      description: `Web search results for "${query}".`,
      sourceDetail: { query, providers: successful },
    });
  }
}

// Lists available providers (names + availability, no secrets) (Decision 62).
export class WebSearchListProvidersTool implements IAgentTool {
  readonly name = 'web_search_list_providers';
  readonly parallelSafe = true;
  readonly description =
    'List available web_search providers (names and availability).';
  readonly #webSearchTool: WebSearchTool;

  parameters: IToolParameters = {
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false,
  };

  constructor(webSearchTool: WebSearchTool) {
    this.#webSearchTool = webSearchTool;
  }

  async execute(
    _input: Record<string, unknown>,
    _context: IToolContext
  ): Promise<IToolResult> {
    await Promise.resolve();
    const lines = this.#webSearchTool
      .getProviders()
      .map((provider) => `- ${provider.name}: ${provider.availability}`);

    return { ok: true, content: lines.join('\n') };
  }
}
