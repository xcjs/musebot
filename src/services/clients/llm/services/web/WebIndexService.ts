// Bot-scoped persistent web page index. Pages discovered through agent
// tools and chat link extraction are recorded here so later turns can search
// and reread them without re-fetching. Keyword scoring keeps the index
// deterministic and independent of embedding-model configuration.

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

import Database from 'better-sqlite3';

import { ILogger } from '../../../../ILogger.js';

export enum WebIndexSource {
  WebFetch = 'web_fetch',
  WebCrawl = 'web_crawl',
  WebSearch = 'web_search',
  ChatLink = 'chat_link',
  IndexAdd = 'web_index_add',
}

export interface IWebIndexPageInput {
  url: string;
  title: string;
  content: string;
  source: WebIndexSource;
  originChannelId?: string | null;
  originUserId?: string | null;
}

export interface IWebIndexPage {
  id: number;
  url: string;
  host: string;
  title: string;
  contentLength: number;
  source: string;
  originChannelId: string | null;
  originUserId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface IWebIndexStoredPage extends IWebIndexPage {
  content: string;
}

export interface IWebIndexSearchResult extends IWebIndexPage {
  score: number;
  matchedTerms: number;
  snippet: string;
}

export interface IWebIndexSearchOptions {
  query: string;
  host?: string;
  limit?: number;
  offset?: number;
}

export interface IWebIndexListOptions {
  host?: string;
  limit?: number;
  offset?: number;
}

export interface IWebIndexListResult {
  total: number;
  pages: IWebIndexPage[];
}

export interface IWebIndexRemoveFilter {
  id?: number;
  url?: string;
  host?: string;
}

export interface IWebIndexRemoveResult {
  removed: number;
}

export const MAX_WEB_INDEX_CONTENT_CHARS = 500_000;
const MAX_TITLE_CHARS = 300;
const MAX_TERMS = 16;

interface IWebPageRow {
  id: number;
  url: string;
  host: string;
  title: string;
  content: string;
  source: string;
  origin_channel_id: string | null;
  origin_user_id: string | null;
  created_at: string;
  updated_at: string;
}

export function normalizeWebIndexUrl(raw: string): string {
  const parsed = new URL(raw.trim());
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https URLs can be indexed.');
  }
  parsed.hash = '';
  if (parsed.pathname === '' || parsed.pathname === '/') {
    parsed.pathname = '/';
  }
  return parsed.toString();
}

export function webIndexHost(url: string): string {
  return new URL(url).hostname.toLowerCase().replace(/\.$/, '');
}

export function normalizeWebIndexHostFilter(host: string): string {
  return host.trim().toLowerCase().replace(/^\./, '').replace(/\.$/, '');
}

function tokenize(text: string): string[] {
  const matches = text.toLowerCase().match(/[a-z0-9_]{2,}/g);
  return matches ?? [];
}

function trimTitle(title: string): string {
  return title.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_CHARS);
}

function makeSnippet(
  content: string,
  contentLower: string,
  terms: string[]
): string {
  let first = -1;
  for (const term of terms) {
    const index = contentLower.indexOf(term);
    if (index !== -1 && (first === -1 || index < first)) {
      first = index;
    }
  }
  if (first === -1) {
    first = 0;
  }
  const start = Math.max(0, first - 140);
  const end = Math.min(content.length, first + 260);
  const excerpt = content.slice(start, end).replace(/\s+/g, ' ').trim();
  return `${start > 0 ? '…' : ''}${excerpt}${end < content.length ? '…' : ''}`;
}

const SOURCE_RANKS: Record<string, number> = {
  [WebIndexSource.WebSearch]: 0,
  [WebIndexSource.ChatLink]: 1,
};

function sourceRank(source: string): number {
  return SOURCE_RANKS[source] ?? 2;
}

function toPage(row: IWebPageRow): IWebIndexPage {
  return {
    id: row.id,
    url: row.url,
    host: row.host,
    title: row.title,
    contentLength: row.content.length,
    source: row.source,
    originChannelId: row.origin_channel_id,
    originUserId: row.origin_user_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class WebIndexService {
  readonly #db: Database.Database;
  readonly #logger: ILogger;

  constructor(databasePath: string, logger: ILogger) {
    this.#logger = logger;
    if (databasePath !== ':memory:') {
      const directory = dirname(databasePath);
      if (directory !== '.' && directory.length > 0) {
        mkdirSync(directory, { recursive: true });
      }
    }
    this.#db = new Database(databasePath);
    this.#initialize();
  }

  #initialize(): void {
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS web_pages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        url TEXT NOT NULL UNIQUE,
        host TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        source TEXT NOT NULL,
        origin_channel_id TEXT,
        origin_user_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_web_pages_host ON web_pages(host);
      CREATE INDEX IF NOT EXISTS idx_web_pages_updated_at ON web_pages(updated_at);
    `);
  }

  indexPage(input: IWebIndexPageInput): IWebIndexPage {
    const url = normalizeWebIndexUrl(input.url);
    const host = webIndexHost(url);
    const title = trimTitle(input.title.length > 0 ? input.title : url);
    const content = input.content.trim().slice(0, MAX_WEB_INDEX_CONTENT_CHARS);
    const now = new Date().toISOString();

    const existing = this.#db
      .prepare('SELECT * FROM web_pages WHERE url = ?')
      .get(url) as IWebPageRow | undefined;
    if (existing !== undefined) {
      const keepExistingContent =
        sourceRank(existing.source) > sourceRank(input.source);
      const nextTitle =
        title === url && existing.title !== url ? existing.title : title;

      if (keepExistingContent) {
        this.#db
          .prepare(
            `
          UPDATE web_pages
          SET origin_channel_id = COALESCE(?, origin_channel_id),
              origin_user_id = COALESCE(?, origin_user_id)
          WHERE id = ?
        `
          )
          .run(
            input.originChannelId ?? null,
            input.originUserId ?? null,
            existing.id
          );
      } else {
        this.#db
          .prepare(
            `
          UPDATE web_pages
          SET host = ?, title = ?, content = ?, source = ?,
              origin_channel_id = COALESCE(?, origin_channel_id),
              origin_user_id = COALESCE(?, origin_user_id),
              updated_at = ?
          WHERE id = ?
        `
          )
          .run(
            host,
            nextTitle,
            content,
            input.source,
            input.originChannelId ?? null,
            input.originUserId ?? null,
            now,
            existing.id
          );
      }
      const updated = this.#db
        .prepare('SELECT * FROM web_pages WHERE id = ?')
        .get(existing.id) as IWebPageRow;
      this.#logger.debug(`Updated web index page #${existing.id}: ${url}`);
      return toPage(updated);
    }

    const result = this.#db
      .prepare(
        `
      INSERT INTO web_pages (url, host, title, content, source, origin_channel_id, origin_user_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `
      )
      .run(
        url,
        host,
        title,
        content,
        input.source,
        input.originChannelId ?? null,
        input.originUserId ?? null,
        now,
        now
      );
    const page = this.#db
      .prepare('SELECT * FROM web_pages WHERE id = ?')
      .get(result.lastInsertRowid) as IWebPageRow;
    this.#logger.debug(
      `Indexed web page #${page.id}: ${url} (${content.length} chars)`
    );
    return toPage(page);
  }

  search(options: IWebIndexSearchOptions): IWebIndexSearchResult[] {
    const query = options.query.trim();
    if (query.length === 0) {
      return [];
    }
    const limit = Math.min(Math.max(options.limit ?? 5, 1), 20);
    const offset = Math.max(options.offset ?? 0, 0);
    const terms = Array.from(new Set(tokenize(query))).slice(0, MAX_TERMS);
    if (terms.length === 0) {
      return [];
    }

    const hostFilter =
      options.host !== undefined && options.host.trim().length > 0
        ? normalizeWebIndexHostFilter(options.host)
        : null;

    const rows =
      hostFilter === null
        ? (this.#db.prepare('SELECT * FROM web_pages').all() as IWebPageRow[])
        : (this.#db
            .prepare('SELECT * FROM web_pages WHERE host = ? OR host LIKE ?')
            .all(hostFilter, `%.${hostFilter}`) as IWebPageRow[]);

    const phrase = query.toLowerCase();
    const scored: IWebIndexSearchResult[] = [];

    for (const row of rows) {
      const titleLower = row.title.toLowerCase();
      const hostLower = row.host.toLowerCase();
      const contentLower = row.content.toLowerCase();

      let score = 0;
      let matchedTerms = 0;
      for (const term of terms) {
        const titleHits = titleLower.split(term).length - 1;
        const hostHits = hostLower.split(term).length - 1;
        const contentHits = contentLower.split(term).length - 1;
        if (titleHits + hostHits + contentHits === 0) {
          continue;
        }
        matchedTerms++;
        score += titleHits * 6 + hostHits * 3 + Math.min(contentHits, 20);
      }
      if (matchedTerms === 0) {
        continue;
      }
      score += matchedTerms * 2;
      if (titleLower.includes(phrase) || contentLower.includes(phrase)) {
        score += 10;
      }
      score = score / (1 + Math.log1p(row.content.length / 4000));

      scored.push({
        ...toPage(row),
        score: Math.round(score * 100) / 100,
        matchedTerms,
        snippet: makeSnippet(row.content, contentLower, terms),
      });
    }

    scored.sort((a, b) => b.score - a.score || a.id - b.id);
    return scored.slice(offset, offset + limit);
  }

  readById(id: number): IWebIndexStoredPage | null {
    const row = this.#db
      .prepare('SELECT * FROM web_pages WHERE id = ?')
      .get(id) as IWebPageRow | undefined;
    if (row === undefined) {
      return null;
    }
    return { ...toPage(row), content: row.content };
  }

  readByUrl(url: string): IWebIndexStoredPage | null {
    let normalized: string;
    try {
      normalized = normalizeWebIndexUrl(url);
    } catch {
      return null;
    }
    const row = this.#db
      .prepare('SELECT * FROM web_pages WHERE url = ?')
      .get(normalized) as IWebPageRow | undefined;
    if (row === undefined) {
      return null;
    }
    return { ...toPage(row), content: row.content };
  }

  list(options: IWebIndexListOptions = {}): IWebIndexListResult {
    const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
    const offset = Math.max(options.offset ?? 0, 0);
    const hostFilter =
      options.host !== undefined && options.host.trim().length > 0
        ? normalizeWebIndexHostFilter(options.host)
        : null;

    const where = hostFilter === null ? '' : 'WHERE host = ? OR host LIKE ?';
    const params = hostFilter === null ? [] : [hostFilter, `%.${hostFilter}`];
    const totalRow = this.#db
      .prepare(`SELECT COUNT(*) AS total FROM web_pages ${where}`)
      .get(...params) as { total: number };
    const rows = this.#db
      .prepare(
        `SELECT * FROM web_pages ${where} ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset) as IWebPageRow[];

    return { total: totalRow.total, pages: rows.map(toPage) };
  }

  remove(filter: IWebIndexRemoveFilter): IWebIndexRemoveResult {
    if (filter.id !== undefined) {
      const result = this.#db
        .prepare('DELETE FROM web_pages WHERE id = ?')
        .run(filter.id);
      return { removed: result.changes };
    }
    if (filter.url !== undefined) {
      const url = normalizeWebIndexUrl(filter.url);
      const result = this.#db
        .prepare('DELETE FROM web_pages WHERE url = ?')
        .run(url);
      return { removed: result.changes };
    }
    if (filter.host !== undefined && filter.host.trim().length > 0) {
      const host = normalizeWebIndexHostFilter(filter.host);
      const result = this.#db
        .prepare('DELETE FROM web_pages WHERE host = ? OR host LIKE ?')
        .run(host, `%.${host}`);
      return { removed: result.changes };
    }
    return { removed: 0 };
  }

  close(): void {
    this.#db.close();
  }
}
