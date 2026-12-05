// FreeSerp provider (Decision 65): keyless, own index. The watchlist flag on
// the young single-vendor service was consciously adopted (Decision 56 posture).

import { ISearchResult } from '../IAgentTool.js';
import { ISearchProvider, ISearchProviderResponse, ISearchRequest } from './ISearchProvider.js';

const ENDPOINT = 'https://www.freeserp.com/api/search';

interface IFreeSerpResult {
  title?: string;
  link?: string;
  description?: string;
}

export class FreeSerpSearchProvider implements ISearchProvider {
  readonly name = 'freeserp';
  readonly availability = 'always' as const;

  async search(request: ISearchRequest): Promise<ISearchProviderResponse> {
    const page = request.pagination?.page ?? 1;

    const url = new URL(ENDPOINT);
    url.searchParams.set('q', request.query);
    url.searchParams.set('page', String(page));

    const response = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(15000)
    });

    if (!response.ok) {
      throw new Error(`FreeSerp search failed with status ${response.status}.`);
    }

    const payload = await response.json() as { results?: IFreeSerpResult[] };
    const results: ISearchResult[] = (payload.results ?? []).map(entry => ({
      provider: this.name,
      title: entry.title ?? '',
      url: entry.link ?? '',
      snippet: entry.description ?? ''
    }));

    return {
      results,
      nextCursor: results.length > 0 ? `page:${page + 1}` : null
    };
  }
}
