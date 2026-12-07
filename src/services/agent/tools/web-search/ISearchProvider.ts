// Web search provider interface (Decisions 62–65): provider-common, paginated.
//
// Bundled providers (Decision 66 set): the keyless structured verticals
// Wikipedia, Stack Exchange, and Hacker News (Algolia). SearXNG is rejected
// (Decision 63). All bundled providers are `always` available — no host
// probes.

import { ISearchPagination, ISearchResult } from '../IAgentTool.js';

export interface ISearchRequest {
  query: string;
  pagination?: ISearchPagination;
}

export interface ISearchProviderResponse {
  results: ISearchResult[];
  // Opaque next-page cursor when more results exist (None ends the result
  // set). Parsed providers fabricate 'page:N' cursors from the page counter.
  nextCursor: string | null;
}

export interface ISearchProvider {
  readonly name: string;
  // 'always' for every bundled provider; keyed configurable additions may
  // report `missing-key` instead of probing.
  readonly availability: 'always' | 'missing-key';
  search(request: ISearchRequest): Promise<ISearchProviderResponse>;
}
