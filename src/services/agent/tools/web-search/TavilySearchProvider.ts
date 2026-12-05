// Tavily search provider (Decision 63). Keyless first (per-IP daily cap),
// keyed optional via TAVILY_API_KEY. Parsed ranked results with pagination.

import { ISearchResult } from '../IAgentTool.js';
import { ISearchProvider, ISearchProviderResponse, ISearchRequest } from './ISearchProvider.js';

const ENDPOINT = 'https://api.tavily.com/search';

interface ITavilyResult {
  title?: string;
  url?: string;
  content?: string;
}

export class TavilySearchProvider implements ISearchProvider {
  readonly name = 'tavily';
  readonly availability: 'always' | 'missing-key' = 'always';

  async search(request: ISearchRequest): Promise<ISearchProviderResponse> {
    const apiKey = process.env['TAVILY_API_KEY'] ?? 'tvly-default';

    const page = request.pagination?.page ?? 1;
    const maxResults = 8;
    const body = {
      api_key: apiKey,
      query: request.query,
      max_results: maxResults,
      offset: (page - 1) * maxResults
    };

    const response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000)
    });

    if (!response.ok) {
      throw new Error(`Tavily search failed with status ${response.status}.`);
    }

    const payload = await response.json() as { results?: ITavilyResult[] };
    const results: ISearchResult[] = (payload.results ?? []).map(entry => ({
      provider: this.name,
      title: entry.title ?? '',
      url: entry.url ?? '',
      snippet: entry.content ?? ''
    }));

    return {
      results,
      nextCursor: results.length === maxResults ? `page:${page + 1}` : null
    };
  }
}
