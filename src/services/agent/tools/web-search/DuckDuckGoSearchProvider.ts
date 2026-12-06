// DuckDuckGo provider (Decision 63): deliberately simple — its single result
// carries the provider's entire HTML results page from the no-JS endpoint
// (html.duckduckgo.com), unparsed. Pagination re-fetches the requested page
// via the endpoint's paging parameters (Decision 64). The ToS-gray keyless
// path was consciously adopted with this no-parsing simplification.

import { ISearchResult } from '../IAgentTool.js';
import { ISearchProvider, ISearchProviderResponse, ISearchRequest } from './ISearchProvider.js';

const ENDPOINT = 'https://html.duckduckgo.com/html/';

export class DuckDuckGoSearchProvider implements ISearchProvider {
  readonly name = 'duckduckgo';
  readonly availability = 'always' as const;

  async search(request: ISearchRequest): Promise<ISearchProviderResponse> {
    const page = request.pagination?.page ?? 1;

    const url = new URL(ENDPOINT);
    url.searchParams.set('q', request.query);
    if (page > 1) {
      // no-JS paging offset (s = 20 per page on this endpoint).
      url.searchParams.set('s', String((page - 1) * 20));
    }

    const response = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; Musebot/10.1; +https://github.com/xcjs/musebot)'
      },
      signal: AbortSignal.timeout(15000)
    });

    if (!response.ok) {
      throw new Error(`DuckDuckGo search failed with status ${response.status}.`);
    }

    const html = await response.text();

    const result: ISearchResult = {
      provider: this.name,
      title: `DuckDuckGo results for "${request.query}" (page ${page})`,
      url: url.toString(),
      snippet: html
    };

    return {
      results: [result],
      // Another page always nominally exists; the caller reads the returned
      // HTML and recognizes exhaustion itself.
      nextCursor: `page:${page + 1}`
    };
  }
}
