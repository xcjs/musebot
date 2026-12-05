// Firecrawl provider (Decision 65): keyless, no signup, per-IP daily cap;
// ranked parsed results with pagination (the second full parsed general-web
// provider, backing Tavily up).

import { ISearchResult } from '../IAgentTool.js';
import { ISearchProvider, ISearchProviderResponse, ISearchRequest } from './ISearchProvider.js';

const ENDPOINT = 'https://api.firecrawl.dev/v1/search';

interface IFirecrawlResult {
  title?: string;
  url?: string;
  description?: string;
}

export class FirecrawlSearchProvider implements ISearchProvider {
  readonly name = 'firecrawl';
  readonly availability = 'always' as const;

  async search(request: ISearchRequest): Promise<ISearchProviderResponse> {
    const page = request.pagination?.page ?? 1;
    const maxResults = 8;

    const response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: request.query,
        limit: maxResults,
        page
      }),
      signal: AbortSignal.timeout(15000)
    });

    if (!response.ok) {
      throw new Error(`Firecrawl search failed with status ${response.status}.`);
    }

    const payload = await response.json() as { data?: { results?: IFirecrawlResult[] } };
    const results: ISearchResult[] = (payload.data?.results ?? []).map(entry => ({
      provider: this.name,
      title: entry.title ?? '',
      url: entry.url ?? '',
      snippet: entry.description ?? ''
    }));

    return {
      results,
      nextCursor: results.length === maxResults ? `page:${page + 1}` : null
    };
  }
}
