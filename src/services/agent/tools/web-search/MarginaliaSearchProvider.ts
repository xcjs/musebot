// Marginalia search provider (Decision 63): keyless public index, strong on
// niche / long-tail / old-web content. Parsed ranked results.

import { ISearchResult } from '../IAgentTool.js';
import { ISearchProvider, ISearchProviderResponse, ISearchRequest } from './ISearchProvider.js';

const ENDPOINT = 'https://api.marginalia.nu/search/'
  + (process.env['MARGINALIA_API_KEY'] ?? 'public');

interface IMarginaliaResult {
  url?: string;
  title?: string;
  description?: string;
}

export class MarginaliaSearchProvider implements ISearchProvider {
  readonly name = 'marginalia';
  readonly availability = 'always' as const;

  async search(request: ISearchRequest): Promise<ISearchProviderResponse> {
    const page = request.pagination?.page ?? 1;

    const url = new URL(ENDPOINT);
    url.searchParams.set('query', request.query);
    url.searchParams.set('page', String(page));

    const response = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(15000)
    });

    if (!response.ok) {
      throw new Error(`Marginalia search failed with status ${response.status}.`);
    }

    const payload = await response.json() as { results?: IMarginaliaResult[] };
    const results: ISearchResult[] = (payload.results ?? []).map(entry => ({
      provider: this.name,
      title: entry.title ?? '',
      url: entry.url ?? '',
      snippet: entry.description ?? ''
    }));

    return {
      results,
      nextCursor: results.length > 0 ? `page:${page + 1}` : null
    };
  }
}
