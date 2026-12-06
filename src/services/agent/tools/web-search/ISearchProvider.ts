// Web search provider interface (Decisions 62–65): provider-common, paginated.
//
// Bundled providers: Tavily (keyless first, keyed optional), Marginalia
// (keyless), Firecrawl (keyless), FreeSerp (keyless), DuckDuckGo (returns its
// entire HTML results page as a single unparsed result), and keyless
// structured verticals: Wikipedia, Stack Exchange, Hacker News (Algolia).
// SearXNG is rejected (Decision 63). All bundled providers are `always`
// available — no host probes.

import { ISearchPagination, ISearchResult } from '../IAgentTool.js';

export interface ISearchRequest {
  query: string;
  pagination?: ISearchPagination;
}

export interface ISearchProviderResponse {
  results: ISearchResult[];
  // Opaque next-page cursor when more results exist (None ends the result
  // set). Parsed providers fabricate 'page:N' cursors; DuckDuckGo carries the
  // next-page URL fragment its no-JS endpoint exposes.
  nextCursor: string | null;
}

export interface ISearchProvider {
  readonly name: string;
  // 'always' for every bundled provider; keyed configurable additions may
  // report `missing-key` instead of probing.
  readonly availability: 'always' | 'missing-key';
  search(request: ISearchRequest): Promise<ISearchProviderResponse>;
}
