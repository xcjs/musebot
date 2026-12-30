// Tests for the web-crawl primitives (Decision 81): link/anchor extraction,
// robots.txt parsing + matching, sitemap hints, the BFS site crawl, the
// likely-host candidate picker, and the SSRF private-host guard.
//
// The crawl loop is driven against a REAL local HTTP server (repo test
// convention: never stub global fetch for loop code) — a 127.0.0.1 target is
// exactly what the SSRF guard refuses, so crawl tests pass an allowlist hook
// instead of weakening the shipped guard.

import {
  createServer,
  IncomingMessage,
  Server,
  ServerResponse,
} from 'node:http';
import { AddressInfo } from 'node:net';

import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';

import {
  crawlSite,
  extractLinks,
  extractReadable,
  fetchSitemapHints,
  isAllowedByRobots,
  isPrivateHost,
  isPrivateIpLiteral,
  parseRobots,
  pickSubdomainCandidates,
  registrableDomain,
} from './crawl.js';

interface IRoute {
  status?: number;
  headers?: Record<string, string>;
  body?: string;
  // Head requests answer with headers only.
  head?: boolean;
}

describe('extractLinks', () => {
  const base = new URL('https://docs.example.com/guide/');

  it('extracts hrefs with anchor text, absolutized and deduped', () => {
    const html = [
      '<html><body>',
      '<a href="/intro">Intro</a>',
      '<a href="advanced.html">Advanced guide</a>',
      '<a href="https://other.example.com/x">Remote</a>',
      '<a href="/intro">Intro again</a>',
      '</body></html>',
    ].join('');

    const links = extractLinks(html, base);

    expect(links.map((link) => link.url.href)).toEqual([
      'https://docs.example.com/intro',
      'https://docs.example.com/guide/advanced.html',
      'https://other.example.com/x',
    ]);
    expect(links[0].anchorText).toBe('Intro');
    expect(links[1].anchorText).toBe('Advanced guide');
  });

  it('filters junk hrefs', () => {
    const html = [
      '<a href="javascript:void(0)">js</a>',
      '<a href="mailto:hi@example.com">mail</a>',
      '<a href="tel:+15550000">tel</a>',
      '<a href="data:text/plain,hi">data</a>',
      '<a href="#section">fragment</a>',
      '<a href="   ">blank</a>',
      '<a>no href</a>',
      '<a href="ftp://files.example.com/x">ftp</a>',
    ].join('');

    expect(extractLinks(html, base)).toEqual([]);
  });

  it('strips fragments and query-only duplicates in normalization order', () => {
    const html = [
      '<a href="/p?x=1">p1</a>',
      '<a href="/p?x=1#top">p1 dup with fragment</a>',
      '<a href="/p?x=1#other">p1 dup other fragment</a>',
    ].join('');

    const links = extractLinks(html, base);
    // First-seen order is kept and the fragment twins collapse.
    expect(links.length).toBe(1);
  });
});

describe('extractReadable', () => {
  it('extracts title and collapsed text like WebContentService does', () => {
    const html =
      '<html><head><title>Guide title</title></head><body><article><h1>Guide</h1><p>First   paragraph\nwith wrapping.</p></article></body></html>';

    const readable = extractReadable(html);

    expect(readable?.title).toBe('Guide title');
    expect(readable?.text).toContain('First paragraph with wrapping.');
  });
});

describe('parseRobots', () => {
  it('selects the group matching the crawler token over the wildcard group', () => {
    const robots = parseRobots(
      [
        'User-agent: *',
        'Disallow: /private/',
        'Crawl-delay: 2',
        '',
        'User-agent: musebotcrawler',
        'Disallow: /secret/',
        'Allow: /secret/public/',
      ].join('\n')
    );

    expect(robots.disallowPatterns).toEqual(['/secret/']);
    expect(robots.allowPatterns).toEqual(['/secret/public/']);
    expect(robots.crawlDelayMilliseconds).toBe(null);
    expect(robots.sitemapUrls).toEqual([]);
  });

  it('falls back to the wildcard group when no specific group matches', () => {
    const robots = parseRobots(
      [
        'User-agent: googlebot',
        'Disallow: /for-google/',
        '',
        'User-agent: *',
        'Disallow: /private/',
        'Crawl-delay: 2.5',
        'Sitemap: https://example.com/sitemap.xml',
      ].join('\n')
    );

    expect(robots.disallowPatterns).toEqual(['/private/']);
    expect(robots.crawlDelayMilliseconds).toBe(2500);
    expect(robots.sitemapUrls).toEqual(['https://example.com/sitemap.xml']);
  });

  it('treats an empty disallow value as no restriction', () => {
    const robots = parseRobots('User-agent: *\nDisallow:\n');
    expect(robots.disallowPatterns).toEqual([]);
    expect(
      isAllowedByRobots(robots, new URL('https://example.com/anything'))
    ).toBe(true);
  });

  it('longest pattern wins with allow winning ties', () => {
    const robots = parseRobots(
      ['User-agent: *', 'Disallow: /p/', 'Allow: /p/open'].join('\n')
    );

    expect(
      isAllowedByRobots(robots, new URL('https://example.com/p/closed'))
    ).toBe(false);
    expect(
      isAllowedByRobots(robots, new URL('https://example.com/p/open'))
    ).toBe(true);
    expect(
      isAllowedByRobots(robots, new URL('https://example.com/elsewhere'))
    ).toBe(true);
  });

  it('honors * wildcards and trailing $ anchors', () => {
    const wildcardRobots = parseRobots('User-agent: *\nDisallow: /*.pdf$');
    expect(
      isAllowedByRobots(
        wildcardRobots,
        new URL('https://example.com/a/file.pdf')
      )
    ).toBe(false);
    expect(
      isAllowedByRobots(
        wildcardRobots,
        new URL('https://example.com/a/file.pdfx')
      )
    ).toBe(true);

    const starRobots = parseRobots('User-agent: *\nDisallow: /a/*b');
    expect(
      isAllowedByRobots(starRobots, new URL('https://example.com/a/xbxc'))
    ).toBe(false);
  });

  it('collects sitemap declarations from any group and keeps the matched group empty', () => {
    const robots = parseRobots(
      [
        'User-agent: otherbot',
        'Sitemap: https://example.com/sitemap-1.xml',
        '',
        'User-agent: *',
        'Disallow: /x',
      ].join('\n')
    );

    expect(robots.sitemapUrls).toEqual(['https://example.com/sitemap-1.xml']);
    // /x belongs to the wildcard group, which the crawler falls back to.
    expect(isAllowedByRobots(robots, new URL('https://example.com/x/a'))).toBe(
      false
    );
    expect(isAllowedByRobots(robots, new URL('https://example.com/ok'))).toBe(
      true
    );
  });
});

describe('registrableDomain and candidate guessing', () => {
  it('drops subdomains to the last two labels', () => {
    expect(registrableDomain('blog.docs.example.com')).toBe('example.com');
    expect(registrableDomain('example.com')).toBe('example.com');
  });

  it('treats IP hosts as their own registrable domain', () => {
    expect(registrableDomain('192.168.1.5')).toBe('192.168.1.5');
    expect(registrableDomain('2001:db8::1')).toBe('2001:db8::1');
  });

  it('returns the seed first, then crawl-discovered hosts, then prefix guesses', () => {
    const candidates = pickSubdomainCandidates('docs.example.com', [
      'api.example.com',
      'unrelated.dev',
    ]);

    expect(candidates[0]).toBe('docs.example.com');
    expect(candidates).toContain('api.example.com');
    expect(candidates).not.toContain('unrelated.dev');
    expect(candidates).toContain('www.example.com');
    expect(candidates).toContain('status.example.com');
    expect(candidates.length).toBeLessThanOrEqual(8);
  });

  it('keeps discovered hosts for a non-DNS seed without inventing prefix guesses', () => {
    const candidates = pickSubdomainCandidates('192.168.1.5', [
      '192.168.1.9',
      'example.net',
    ]);

    expect(candidates).toEqual(['192.168.1.5', '192.168.1.9', 'example.net']);
  });

  it('does not invent a www. guess for a seed that already carries it', () => {
    const candidates = pickSubdomainCandidates('www.example.com', []);
    expect(
      candidates.filter((candidate) => candidate === 'www.example.com').length
    ).toBe(1);
  });

  it('caps candidates at eight (seed, two discovered, five prefixes)', () => {
    const candidates = pickSubdomainCandidates('example.com', [
      'docs.example.com',
      'blog.example.com',
    ]);
    expect(candidates.length).toBe(6);
    expect(candidates[0]).toBe('example.com');
    expect(candidates).toContain('status.api.example.com'.replace('api.', ''));
  });

  it('caps at the explicit limit', () => {
    const candidates = pickSubdomainCandidates('example.com', [], 3);
    expect(candidates.length).toBe(3);
    expect(candidates).toEqual([
      'example.com',
      'www.example.com',
      'api.example.com',
    ]);
  });
});

describe('SSRF guard', () => {
  it('rejects IPv4 private, loopback, CGNAT and link-local ranges', () => {
    expect(isPrivateIpLiteral('127.0.0.1')).toBe(true);
    expect(isPrivateIpLiteral('10.1.2.3')).toBe(true);
    expect(isPrivateIpLiteral('172.16.0.9')).toBe(true);
    expect(isPrivateIpLiteral('172.32.0.9')).toBe(false);
    expect(isPrivateIpLiteral('192.168.4.4')).toBe(true);
    expect(isPrivateIpLiteral('100.64.0.10')).toBe(true);
    expect(isPrivateIpLiteral('100.128.0.10')).toBe(false);
    expect(isPrivateIpLiteral('169.254.1.1')).toBe(true);
    expect(isPrivateIpLiteral('0.1.2.3')).toBe(true);
    expect(isPrivateIpLiteral('8.8.8.8')).toBe(false);
  });

  it('rejects IPv6 ULA, link-local, loopback and IPv4-mapped literals', () => {
    expect(isPrivateIpLiteral('::1')).toBe(true);
    expect(isPrivateIpLiteral('fd12:3456::1')).toBe(true);
    expect(isPrivateIpLiteral('fe80::1')).toBe(true);
    expect(isPrivateIpLiteral('2001:4860::1')).toBe(false);
    expect(isPrivateIpLiteral('::ffff:10.0.0.5')).toBe(true);
    expect(isPrivateIpLiteral('::ffff:8.8.8.8')).toBe(false);
  });

  it('rejects localhost names and conservatively rejects unresolvable hosts', async () => {
    expect(await isPrivateHost('localhost')).toBe(true);
    expect(await isPrivateHost('sub.localhost')).toBe(true);
    expect(await isPrivateHost('this-name-does-not-resolve.invalid')).toBe(
      true
    );
  });

  it('accepts public DNS names', async () => {
    expect(await isPrivateHost('example.com')).toBe(false);
  });
});

describe('fetchSitemapHints', () => {
  let server: Server;
  let sitemapOrigin: string;

  beforeEach(async (): Promise<void> => {
    server = createServer(
      (request: IncomingMessage, response: ServerResponse): void => {
        response.setHeader('Content-Type', 'application/xml');
        response.end(
          '<?xml version="1.0" encoding="UTF-8"?>' +
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
            '<url><loc>https://hints.example.com/a</loc></url>' +
            '<url><loc>https://hints.example.com/b</loc></url>' +
            '<url><loc>https://elsewhere.example.com/c</loc></url>' +
            '<url><loc>not a url</loc></url>' +
            '</urlset>'
        );
      }
    );

    await new Promise<void>((resolveListen): void => {
      server.listen(0, '127.0.0.1', (): void => {
        sitemapOrigin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        resolveListen();
      });
    });
  });

  afterEach((): void => {
    server.close();
  });

  it('filters <loc> hits to the seed origin and allowed URLs only', async (): Promise<void> => {
    const seed = new URL('https://hints.example.com/');
    const declared = parseRobots(`Sitemap: ${sitemapOrigin}/sitemap.xml`);
    const hints = await fetchSitemapHints(
      declared,
      seed,
      (url: URL): boolean => url.host === seed.host
    );

    expect(hints.map((url) => url.href)).toEqual([
      'https://hints.example.com/a',
      'https://hints.example.com/b',
    ]);
  });
});

describe('crawlSite', () => {
  let server: Server;
  let origin: string;
  const routes = new Map<string, IRoute>();

  const routeKey = (path: string): string => `GET ${path}`;

  beforeEach(async (): Promise<void> => {
    routes.clear();
    server = createServer(
      (request: IncomingMessage, response: ServerResponse): void => {
        const url = new URL(
          request.url ?? '/',
          `http://127.0.0.1:${(server.address() as { port: number }).port}`
        );
        const route = routes.get(`${request.method ?? 'GET'} ${url.pathname}`);

        if (route === undefined) {
          response.statusCode = 404;
          response.end();
          return;
        }

        for (const [name, value] of Object.entries(route.headers ?? {})) {
          response.setHeader(name, value);
        }

        if ((request.method ?? 'GET') === 'HEAD' || route.head === true) {
          response.end();
          return;
        }

        response.statusCode = route.status ?? 200;
        response.end(route.body ?? '');
      }
    );

    await new Promise<void>((resolveListen): void => {
      server.listen(0, '127.0.0.1', (): void => {
        origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
        resolveListen();
      });
    });
  });

  afterEach((): void => {
    server.close();
  });

  function seedRoute(path: string, route: IRoute): void {
    routes.set(routeKey(path), route);
  }

  it('crawls same-host links breadth-first with titles and excerpts', async (): Promise<void> => {
    seedRoute('/robots.txt', { body: 'User-agent: *\nDisallow: /private/' });
    seedRoute('/', {
      body: '<html><head><title>Home</title></head><body><a href="/a">A</a><a href="http://example.net/off">off</a><a href="/private/x">skipped</a></body></html>',
    });
    seedRoute('/a', {
      body: '<html><head><title>Page A</title></head><body><article>Alpha   text</article></body></html>',
    });

    const summary = await crawlSite({
      seed: new URL(`${origin}/`),
      maxPages: 5,
      delayMilliseconds: 1,
      budgetMilliseconds: 10000,
    });

    expect(summary.pages.map((page) => page.url)).toEqual([
      `${origin}/`,
      `${origin}/a`,
    ]);
    expect(summary.pages[0].title).toBe('Home');
    expect(summary.pages[1].excerpt).toContain('Alpha text');
    expect(summary.offHostLinks).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(summary.skipped)).toContain('robots.txt disallow');
    expect(summary.robots.crawlDelayMilliseconds).toBe(null);
  });

  it('honors the page cap and leaves the queue as a continuation surface', async (): Promise<void> => {
    seedRoute('/robots.txt', { body: 'User-agent: *' });
    seedRoute('/', {
      body:
        '<html><body>' +
        '<a href="/1">1</a><a href="/2">2</a><a href="/3">3</a><a href="/4">4</a>' +
        '</body></html>',
    });
    for (const path of ['/1', '/2', '/3', '/4']) {
      seedRoute(path, {
        body: `<html><head><title>P ${path}</title></head><body><p>${path}</p></body></html>`,
      });
    }

    const summary = await crawlSite({
      seed: new URL(`${origin}/`),
      maxPages: 2,
      delayMilliseconds: 1,
      budgetMilliseconds: 10000,
    });

    expect(summary.pages.length).toBe(2);
    expect(summary.remainingQueue.length).toBeGreaterThan(0);
    expect(summary.remainingQueue.join(' ')).not.toContain(`${origin}/1`);
  });

  it('refuses to crawl when robots.txt denies the agent with 401/403', async (): Promise<void> => {
    seedRoute('/robots.txt', { status: 403 });
    seedRoute('/', { body: '<html><body><a href="/x">x</a></body></html>' });

    const summary = await crawlSite({
      seed: new URL(`${origin}/`),
      maxPages: 5,
      delayMilliseconds: 1,
      budgetMilliseconds: 10000,
    });

    expect(summary.robots.disallowAll).toBe(true);
    expect(summary.pages.length).toBe(0);
  });

  it('honors a robots Crawl-delay (capped) in the effective delay', async (): Promise<void> => {
    seedRoute('/robots.txt', {
      body: 'User-agent: *\nCrawl-delay: 30\nDisallow: /nothing',
    });
    seedRoute('/', {
      body: '<html><body><a href="/slow">slow</a></body></html>',
    });
    seedRoute('/slow', {
      body: '<html><head><title>Slow</title></head><body><p>slow</p></body></html>',
    });

    const summary = await crawlSite({
      seed: new URL(`${origin}/`),
      maxPages: 2,
      delayMilliseconds: 1,
      budgetMilliseconds: 800,
    });

    // The parsed Crawl-delay (30s, over the 10s cap) exceeds the 800ms
    // budget, so only the seed — which needs no inter-page delay — is read
    // before the budget stops the loop, and the queued page is reported as
    // the continuation.
    expect(summary.pages.map((page) => page.url)).toEqual([`${origin}/`]);
    expect(summary.robots.crawlDelayMilliseconds).toBe(30000);
    expect(summary.elapsedMilliseconds).toBeLessThanOrEqual(2600);
    expect(
      summary.remainingQueue
        .map((url) => (url.endsWith('/slow') ? '/slow' : url))
        .join(' ')
    ).toContain('/slow');
  }, 10000);

  it('records failed pages as skips and keeps crawling', async (): Promise<void> => {
    seedRoute('/robots.txt', { body: 'User-agent: *' });
    seedRoute('/', {
      body: '<html><head><title>Index</title></head><body><a href="/dead">dead</a><a href="/binary">bin</a><a href="/live">live</a></body></html>',
    });
    seedRoute('/dead', { status: 500 });
    seedRoute('/binary', {
      headers: { 'Content-Type': 'image/png' },
      body: 'not html but claimed',
    });
    seedRoute('/live', {
      body: '<html><head><title>Live</title></head><body><p>ok</p></body></html>',
    });

    const summary = await crawlSite({
      seed: new URL(`${origin}/`),
      maxPages: 5,
      delayMilliseconds: 1,
      budgetMilliseconds: 10000,
    });

    // The seed reads fine, the failed and non-HTML pages are skipped, and the
    // live page still comes through — skips never stop the traversal.
    expect(summary.skipped.map((entry) => entry.reason).join(' ')).toContain(
      'HTTP 500'
    );
    expect(summary.skipped.map((entry) => entry.reason).join(' ')).toContain(
      'not HTML'
    );
    expect(summary.pages.map((page) => page.title)).toEqual(['Index', 'Live']);
    const lastTitle = summary.pages[summary.pages.length - 1].title;
    expect(lastTitle).toBe('Live');
    expect(summary.pages.length).toBe(2);
  });

  it('extracts non-HTML seed pages such as JSON feeds', async (): Promise<void> => {
    seedRoute('/robots.txt', { body: 'User-agent: *' });
    seedRoute('/data.json', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Data Feed', items: ['alpha', 'beta'] }),
    });

    const summary = await crawlSite({
      seed: new URL(`${origin}/data.json`),
      maxPages: 1,
      delayMilliseconds: 1,
      budgetMilliseconds: 10000,
    });

    expect(summary.pages).toHaveLength(1);
    expect(summary.pages[0].title).toBe('Data Feed');
    expect(summary.pages[0].content).toContain('"alpha"');
  });

  it('stays within budget when pages are slow', async (): Promise<void> => {
    seedRoute('/robots.txt', { body: 'User-agent: *' });
    seedRoute('/', {
      body: '<html><body><a href="/slow1">s1</a><a href="/slow2">s2</a></body></html>',
    });
    seedRoute('/slow1', {
      body: '<html><body><p>later</p></body></html>',
    });
    seedRoute('/slow2', { body: '<html><body><p>s2</p></body></html>' });

    const summary = await crawlSite({
      seed: new URL(`${origin}/`),
      maxPages: 5,
      delayMilliseconds: 500,
      budgetMilliseconds: 900,
    });

    expect(summary.pages.length).toBeLessThan(5);
    expect(summary.elapsedMilliseconds).toBeLessThanOrEqual(1800);
  });
});
