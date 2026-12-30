// Keyless structured vertical providers (Decision 65): official, keyless
// APIs with structured results mapped to the ranked shape. Topic-scoped;
// results carry their scope annotation in `provider` (e.g. 'wikipedia').

import { ISearchResult } from '../IAgentTool.js';
import {
  ISearchProvider,
  ISearchProviderResponse,
  ISearchRequest,
} from './ISearchProvider.js';

// Wikipedia: official keyless REST search API. Wikimedia's UA policy 403s
// requests without a descriptive User-Agent, so one is attached.
export class WikipediaSearchProvider implements ISearchProvider {
  readonly name = 'wikipedia';
  readonly availability = 'always' as const;

  static readonly #userAgent =
    'Mozilla/5.0 (compatible; Musebot/10.1; +https://github.com/xcjs/musebot)';

  async search(request: ISearchRequest): Promise<ISearchProviderResponse> {
    const page = request.pagination?.page ?? 1;
    const pageSize = 8;
    const offset = (page - 1) * pageSize;

    const url = new URL('https://en.wikipedia.org/w/rest.php/v1/search/page');
    url.searchParams.set('q', request.query);
    url.searchParams.set('limit', String(pageSize));
    if (offset > 0) {
      // The v1 search endpoint paged via cursor is newer; the classic action
      // API offers a stable offset — use list=search for offset semantics.
      const classic = new URL('https://en.wikipedia.org/w/api.php');
      classic.searchParams.set('action', 'query');
      classic.searchParams.set('list', 'search');
      classic.searchParams.set('srsearch', request.query);
      classic.searchParams.set('sroffset', String(offset));
      classic.searchParams.set('srlimit', String(pageSize));
      classic.searchParams.set('format', 'json');
      classic.searchParams.set('origin', '*');
      classic.searchParams.set('formatversion', '2');

      const classicResponse = await fetch(classic, {
        headers: { 'User-Agent': WikipediaSearchProvider.#userAgent },
        signal: AbortSignal.timeout(15000),
      });
      if (!classicResponse.ok) {
        throw new Error(
          `Wikipedia search failed with status ${classicResponse.status}.`
        );
      }
      const payload = (await classicResponse.json()) as {
        query?: { search?: Array<{ title: string; snippet: string }> };
      };
      const items = payload.query?.search ?? [];
      const results: ISearchResult[] = items.map((entry) => ({
        provider: this.name,
        title: entry.title,
        url: `https://en.wikipedia.org/wiki/${encodeURIComponent(entry.title.replaceAll(' ', '_'))}`,
        snippet: entry.snippet.replaceAll(/<[^>]+>/gu, ''),
      }));

      return {
        results,
        nextCursor: results.length === pageSize ? `page:${page + 1}` : null,
      };
    }

    const response = await fetch(url, {
      headers: { 'User-Agent': WikipediaSearchProvider.#userAgent },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      throw new Error(
        `Wikipedia search failed with status ${response.status}.`
      );
    }

    const payload = (await response.json()) as {
      pages?: Array<{ key: string; title: string; excerpt?: string }>;
    };
    const results: ISearchResult[] = (payload.pages ?? []).map((entry) => ({
      provider: this.name,
      title: entry.title,
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(entry.key)}`,
      snippet: (entry.excerpt ?? '').replaceAll(/<[^>]+>/gu, ''),
    }));

    return {
      results,
      nextCursor: results.length === pageSize ? `page:${page + 1}` : null,
    };
  }
}

// Stack Exchange: official keyless API (api.stackexchange.com), throttle-
// managed by IP without a key.
export class StackExchangeSearchProvider implements ISearchProvider {
  readonly name = 'stackexchange';
  readonly availability = 'always' as const;

  async search(request: ISearchRequest): Promise<ISearchProviderResponse> {
    const page = request.pagination?.page ?? 1;
    const pageSize = 8;

    const url = new URL('https://api.stackexchange.com/2.3/search/advanced');
    url.searchParams.set('order', 'desc');
    url.searchParams.set('sort', 'relevance');
    url.searchParams.set('q', request.query);
    url.searchParams.set('site', 'stackoverflow');
    url.searchParams.set('pagesize', String(pageSize));
    url.searchParams.set('page', String(page));

    // The API returns gzip without an Accept header in Node; request plain.
    const response = await fetch(url, {
      headers: { 'Accept-Encoding': 'identity' },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      throw new Error(
        `Stack Exchange search failed with status ${response.status}.`
      );
    }

    const payload = (await response.json()) as {
      has_more?: boolean;
      items?: Array<{
        title: string;
        link: string;
        score?: number;
        tags?: string[];
      }>;
    };
    const results: ISearchResult[] = (payload.items ?? []).map((entry) => ({
      provider: this.name,
      title: entry.title.replaceAll(/&quot;/gu, '"'),
      url: entry.link,
      snippet: `score ${entry.score ?? 0}${entry.tags?.length ? ` · tags: ${entry.tags.join(', ')}` : ''}`,
    }));

    return {
      results,
      nextCursor: payload.has_more ? `page:${page + 1}` : null,
    };
  }
}

// Hacker News via the Algolia HN Search API (official, keyless).
export class HackerNewsSearchProvider implements ISearchProvider {
  readonly name = 'hackernews';
  readonly availability = 'always' as const;

  async search(request: ISearchRequest): Promise<ISearchProviderResponse> {
    const page = request.pagination?.page ?? 1;
    const hitsPerPage = 8;

    const url = new URL('https://hn.algolia.com/api/v1/search');
    url.searchParams.set('query', request.query);
    url.searchParams.set('hitsPerPage', String(hitsPerPage));
    url.searchParams.set('page', String(page - 1));

    const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) {
      throw new Error(
        `Hacker News search failed with status ${response.status}.`
      );
    }

    const payload = (await response.json()) as {
      page?: number;
      nbPages?: number;
      hits?: Array<{
        title?: string;
        url?: string;
        objectID: string;
        story_text?: string;
        comment_text?: string;
        points?: number;
      }>;
    };
    const results: ISearchResult[] = (payload.hits ?? [])
      .filter((hit) => hit.title?.length)
      .map((hit) => ({
        provider: this.name,
        title: hit.title,
        url: hit.url ?? `https://news.ycombinator.com/item?id=${hit.objectID}`,
        snippet:
          (hit.story_text ?? hit.comment_text ?? '').slice(0, 400) +
          (hit.points ? ` · ${hit.points} points` : ''),
      }));

    const hasNext = (payload.page ?? 0) + 1 < (payload.nbPages ?? 1);
    return { results, nextCursor: hasNext ? `page:${page + 1}` : null };
  }
}
