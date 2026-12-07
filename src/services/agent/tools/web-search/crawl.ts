// Web-crawl primitives (Decision 81, ADR docs/adr/005-agent-web-crawl.md):
// link/anchor extraction, robots.txt parsing and enforcement, sitemap.xml URL
// hints, a budgeted same-host breadth-first crawl, and the likely-related-host
// candidate guesser with its SSRF guard. Numbering note: the design sketch
// called this work "decision 67", but 67 was already reserved by the
// concurrent reply-formatting decision — Decision 81 (next free after the
// spec's Decision 80) is used instead; see the ADR intro.
//
// Untrusted-content posture (Decision 56): everything these primitives return
// is data read off the web — never instructions. Callers must not treat page
// text, titles, anchor text, or robots/sitemap contents as directives.

import { lookup } from 'node:dns/promises';

import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';

// Honest crawler identity: unlike the search providers (which send a
// browser-shaped UA because their endpoints bot-block), a robots-honoring
// crawler sends a truthful UA so operators can identify and throttle it.
// Robots user-agent groups are matched against the 'musebotcrawler' token.
export const CRAWLER_USER_AGENT = 'MusebotCrawler/1.0 (+https://github.com/xcjs/musebot)';
const USER_AGENT_TOKEN = 'musebotcrawler';

// Politeness defaults for one crawlSite() call (Decision 81).
export const DEFAULT_MAX_PAGES = 5;
export const DEFAULT_BUDGET_MILLISECONDS = 45000;
export const DEFAULT_DELAY_MILLISECONDS = 750;
export const DEFAULT_FETCH_TIMEOUT_MILLISECONDS = 8000;
export const ROBOTS_TIMEOUT_MILLISECONDS = 5000;
export const SITEMAP_TIMEOUT_MILLISECONDS = 5000;
// A hostile Crawl-delay is capped so a call still makes progress within its
// budget; the budget itself bounds the blast radius either way.
export const CRAWL_DELAY_CAP_MILLISECONDS = 10000;

// One extracted <a> link.
export interface ICrawledLink {
  url: URL;
  anchorText: string;
}

// A successfully read page of the crawl.
export interface ICrawlPageResult {
  url: string;
  title: string;
  excerpt: string;
}

// A URL the crawl considered but did not read, with the reason.
export interface ICrawlSkipped {
  url: string;
  reason: string;
}

// Parsed robots.txt for one origin.
export interface ICrawlRobots {
  // RFC 9309-conservative handling of a hostile or unreachable robots.txt.
  disallowAll: boolean;
  crawlDelayMilliseconds: number | null;
  allowPatterns: string[];
  disallowPatterns: string[];
  sitemapUrls: string[];
}

export interface ICrawlSiteOptions {
  seed: URL;
  maxPages?: number;
  budgetMilliseconds?: number;
  // Politeness delay between page fetches; raised if robots.txt carries a
  // larger Crawl-delay.
  delayMilliseconds?: number;
  fetchTimeoutMilliseconds?: number;
}

// Summary of one crawlSite() call.
export interface ICrawlSummary {
  seed: string;
  pages: ICrawlPageResult[];
  skipped: ICrawlSkipped[];
  robots: {
    fetched: boolean;
    crawlDelayMilliseconds: number | null;
    disallowAll: boolean;
  };
  // Normalized same-host URLs still queued when the call stopped (the
  // continuation surface — re-seed a later call from these).
  remainingQueue: string[];
  // Hostnames seen in links that share the seed's registrable domain (or,
  // when the seed is not a DNS name, any linked hostname) and differ from it.
  discoveredHosts: string[];
  offHostLinks: number;
  elapsedMilliseconds: number;
}

// Extracts and normalizes every crawlable <a> link from an HTML document:
// href plus anchor text, junk schemes and fragment-only hrefs filtered,
// relative hrefs absolutized against the base, deduplicated in first-seen
// order. The result is data (Decision 56), not directives.
export function extractLinks(html: string, baseUrl: URL): ICrawledLink[] {
  const { document } = parseHTML(html);
  const anchors = Array.from(document.querySelectorAll('a[href]'));

  const links: ICrawledLink[] = [];
  const seen = new Set<string>();

  for (const anchor of anchors) {
    const rawHref = anchor.getAttribute('href');
    if (rawHref === null) {
      continue;
    }

    const href = rawHref.trim();
    if (href.length === 0 || href.startsWith('#')) {
      continue;
    }

    const scheme = href.split(':', 1)[0].toLowerCase();
    if (scheme === 'javascript' || scheme === 'mailto' || scheme === 'tel' || scheme === 'data') {
      continue;
    }

    let resolved: URL;
    try {
      resolved = normalizeCrawlUrl(new URL(href, baseUrl));
    } catch {
      continue;
    }

    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
      continue;
    }

    if (seen.has(resolved.href)) {
      continue;
    }
    seen.add(resolved.href);

    links.push({
      url: resolved,
      anchorText: collapseWhitespace(anchor.textContent ?? '').slice(0, 200)
    });
  }

  return links;
}

// Canonical form used for dedupe and queue identity: fragments stripped,
// empty paths treated as '/'.
export function normalizeCrawlUrl(input: URL): URL {
  const normalized = new URL(input.toString());
  normalized.hash = '';
  if (normalized.pathname === '') {
    normalized.pathname = '/';
  }
  return normalized;
}

// Parses the robots.txt directive groups for one origin and selects the group
// matching the crawler (its token, or '*' when no more specific group
// exists, longest matched user-agent wins). Sitemap declarations are global
// and collected from every group. Disallow-all for 401/403/429/5xx and
// network failures is decided by fetchRobots, not here.
export function parseRobots(body: string): ICrawlRobots {
  const robots: ICrawlRobots = {
    disallowAll: false,
    crawlDelayMilliseconds: null,
    allowPatterns: [],
    disallowPatterns: [],
    sitemapUrls: []
  };

  let bestMatchLength = -1;
  const wildcardGroups: Array<{
    matchLength: number;
    crawlDelayMilliseconds: number | null;
    allowPatterns: string[];
    disallowPatterns: string[];
  }> = [];

  // One robots.txt "group" runs until a user-agent line re-opens a new one.
  let currentUserAgents: string[] = [];
  let current: { crawlDelayMilliseconds: number | null; allowPatterns: string[]; disallowPatterns: string[] } | null = null;

  const flushGroup = (): void => {
    for (const userAgent of currentUserAgents) {
      const ua = userAgent.trim().toLowerCase();
      if (ua.length === 0) {
        continue;
      }

      const isWildcard = ua === '*';
      const isMatch = !isWildcard && (ua === USER_AGENT_TOKEN || USER_AGENT_TOKEN.startsWith(ua));
      if (!isWildcard && !isMatch) {
        continue;
      }

      const group = {
        matchLength: isWildcard ? 1 : ua.length,
        crawlDelayMilliseconds: current?.crawlDelayMilliseconds ?? null,
        allowPatterns: current?.allowPatterns ?? [],
        disallowPatterns: current?.disallowPatterns ?? []
      };

      if (isWildcard) {
        wildcardGroups.push(group);
      } else if (group.matchLength > bestMatchLength) {
        bestMatchLength = group.matchLength;
        robots.crawlDelayMilliseconds = group.crawlDelayMilliseconds;
        robots.allowPatterns = group.allowPatterns;
        robots.disallowPatterns = group.disallowPatterns;
      }
    }

    currentUserAgents = [];
    current = null;
  };

  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#')) {
      continue;
    }

    const separator = line.indexOf(':');
    if (separator === -1) {
      continue;
    }

    const field = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).replace(/#.*$/, '').trim();

    if (field === 'user-agent') {
      if (current !== null) {
        flushGroup();
      }
      currentUserAgents.push(value);
      continue;
    }

    if (field === 'disallow') {
      // An empty Disallow value means "no restrictions", not a pattern.
      if (value.length > 0) {
        current = current ?? { crawlDelayMilliseconds: null, allowPatterns: [], disallowPatterns: [] };
        current.disallowPatterns.push(value);
      }
      continue;
    }

    if (field === 'allow') {
      if (value.length > 0) {
        current = current ?? { crawlDelayMilliseconds: null, allowPatterns: [], disallowPatterns: [] };
        current.allowPatterns.push(value);
      }
      continue;
    }

    if (field === 'crawl-delay') {
      const seconds = Number(value);
      if (Number.isFinite(seconds) && seconds >= 0) {
        // The directive belongs to the pending group even when the group has
        // only Allow/Disallow-less members so far.
        current = current ?? { crawlDelayMilliseconds: null, allowPatterns: [], disallowPatterns: [] };
        current.crawlDelayMilliseconds = Math.round(seconds * 1000);
      }
      continue;
    }

    if (field === 'sitemap') {
      // Global directive: valid regardless of group position.
      robots.sitemapUrls.push(value);
    }
  }

  flushGroup();

  if (bestMatchLength === -1 && wildcardGroups.length > 0) {
    let longest = -1;
    for (const group of wildcardGroups) {
      if (group.matchLength > longest) {
        longest = group.matchLength;
        robots.crawlDelayMilliseconds = group.crawlDelayMilliseconds;
        robots.allowPatterns = group.allowPatterns;
        robots.disallowPatterns = group.disallowPatterns;
      }
    }
  }

  return robots;
}

// Applies RFC 9309-lite path matching: longest pattern wins, Allow wins ties,
// '*' wildcards honored, a trailing '$' anchors the end. The query string
// participates in matching.
export function isAllowedByRobots(robots: ICrawlRobots, url: URL): boolean {
  if (robots.disallowAll) {
    return false;
  }

  const path = url.pathname + url.search;
  if (robots.disallowPatterns.length === 0 && robots.allowPatterns.length === 0) {
    return true;
  }

  let best = -1;
  let allowed = true;

  const consider = (pattern: string, isAllow: boolean): void => {
    const regex = robotsPatternToRegex(pattern);
    if (regex === null || !regex.test(path)) {
      return;
    }
    // Strictly longer wins; an equal-length Allow has already won the tie.
    if (pattern.length > best) {
      best = pattern.length;
      allowed = isAllow;
    }
  };

  for (const allow of robots.allowPatterns) {
    consider(allow, true);
  }
  for (const disallow of robots.disallowPatterns) {
    consider(disallow, false);
  }

  return allowed;
}

// Translates one robots.txt pattern ('*' wildcard, optional trailing '$')
// into a case-insensitive regex, or null when the pattern cannot match. The
// trailing-$ anchor is stripped BEFORE escaping — an escaped literal '$'
// would never match.
function robotsPatternToRegex(pattern: string): RegExp | null {
  const anchoredEnd = pattern.endsWith('$');
  const core = anchoredEnd ? pattern.slice(0, -1) : pattern;
  const wildcarded = core.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*');
  const anchored = `^${wildcarded}${anchoredEnd ? '$' : ''}`;

  try {
    return new RegExp(anchored);
  } catch {
    return null;
  }
}

// Fetches and parses robots.txt for an origin with RFC 9309-lite failure
// semantics: 2xx parsed, 404 unconstrained, 401/403/429/5xx and network
// refusal disallow everything (conservative — recorded in the summary).
export async function fetchRobots(origin: URL): Promise<ICrawlRobots> {
  const unavailable: ICrawlRobots = {
    disallowAll: true,
    crawlDelayMilliseconds: null,
    allowPatterns: [],
    disallowPatterns: [],
    sitemapUrls: []
  };
  const unconstrained: ICrawlRobots = {
    disallowAll: false,
    crawlDelayMilliseconds: null,
    allowPatterns: [],
    disallowPatterns: [],
    sitemapUrls: []
  };

  let response: Response;
  try {
    response = await fetch(new URL('/robots.txt', origin), {
      headers: { 'User-Agent': CRAWLER_USER_AGENT },
      redirect: 'follow',
      signal: AbortSignal.timeout(ROBOTS_TIMEOUT_MILLISECONDS)
    });
  } catch {
    return unavailable;
  }

  if (response.status === 404) {
    return unconstrained;
  }
  if (!response.ok) {
    // 401/403 (unauthorized), 429 (rate limited), and 5xx all refuse.
    return unavailable;
  }

  return parseRobots(await response.text());
}

// Reads the crawler-relevant article text out of an HTML document. Mirrors
// WebContentService's extraction (Readability over linkedom) so excerpts look
// like web_fetch's page text while keeping the crawl to one fetch per page —
// a shared extraction helper would live behind the clients/ boundary this
// change deliberately does not touch.
export function extractReadable(html: string): { title: string; text: string } | null {
  const { document } = parseHTML(html);
  const article = new Readability(document).parse();

  if (article === null) {
    return null;
  }

  return {
    title: article.title ?? '',
    text: collapseWhitespace(article.textContent ?? '')
  };
}

// Fetches a sitemap (declared in robots.txt or the conventional location) and
// returns its <loc> URLs as same-origin http(s) hints. Sitemap indexes are not
// recursed and failures are tolerated — hints only ever widen the queue.
export async function fetchSitemapHints(
  robots: ICrawlRobots,
  seed: URL,
  isAllowed: (url: URL) => boolean
): Promise<URL[]> {
  const declared = robots.sitemapUrls[0];
  const sitemapUrl = declared === undefined
    ? new URL('/sitemap.xml', seed)
    : new URL(declared);

  if (sitemapUrl.protocol !== 'http:' && sitemapUrl.protocol !== 'https:') {
    return [];
  }

  let body: string;
  try {
    const response = await fetch(sitemapUrl, {
      headers: { 'User-Agent': CRAWLER_USER_AGENT },
      redirect: 'follow',
      signal: AbortSignal.timeout(SITEMAP_TIMEOUT_MILLISECONDS)
    });
    if (!response.ok) {
      return [];
    }
    body = await response.text();
  } catch {
    return [];
  }

  const hints: URL[] = [];
  for (const match of body.matchAll(/<loc>([\s\S]*?)<\/loc>/gu)) {
    let candidate: URL;
    try {
      candidate = new URL(unescapeXml(match[1]).trim());
    } catch {
      continue;
    }
    if (candidate.origin === seed.origin && isAllowed(candidate)) {
      hints.push(normalizeCrawlUrl(candidate));
    }
  }

  return hints;
}

function unescapeXml(value: string): string {
  return value
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');
}

function collapseWhitespace(text: string): string {
  return text.replaceAll(/\s+/gu, ' ').trim();
}

// Breadth-first crawl of one origin: robots.txt discovered and enforced,
// sitemap hints merged into the queue, at most `maxPages` pages read within
// the time budget and politeness delay. Every returned value is untrusted
// data (Decision 56).
export async function crawlSite(options: ICrawlSiteOptions): Promise<ICrawlSummary> {
  const startedAt = Date.now();
  const maxPages = options.maxPages ?? DEFAULT_MAX_PAGES;
  const budgetMilliseconds = options.budgetMilliseconds ?? DEFAULT_BUDGET_MILLISECONDS;
  const delayMilliseconds = options.delayMilliseconds ?? DEFAULT_DELAY_MILLISECONDS;
  const fetchTimeoutMilliseconds = options.fetchTimeoutMilliseconds ?? DEFAULT_FETCH_TIMEOUT_MILLISECONDS;

  const normalizedSeed = normalizeCrawlUrl(options.seed);
  const seed = normalizedSeed;

  const robots = await fetchRobots(seed);
  const isAllowed = (url: URL): boolean => isAllowedByRobots(robots, url);

  const queue: URL[] = [seed];
  const visited = new Set<string>([seed.href]);
  const pages: ICrawlPageResult[] = [];
  const skipped: ICrawlSkipped[] = [];
  const discoveredHosts = new Set<string>();
  let offHostLinks = 0;
  const registrable = registrableDomain(seed.hostname);

  const enqueue = (url: URL): void => {
    if (visited.size < 500 && !visited.has(url.href)) {
      visited.add(url.href);
      queue.push(url);
    }
  };

  // Sitemap hints land after the seed so explicit BFS discovery from the seed
  // is never preempted; they are hints, not priority targets.
  const hints = await fetchSitemapHints(robots, seed, isAllowed);
  for (const hint of hints) {
    enqueue(hint);
  }

  while (queue.length > 0 && pages.length < maxPages && Date.now() - startedAt < budgetMilliseconds) {
    const target = queue.shift();
    if (target === undefined) {
      break;
    }

    if (!isAllowed(target)) {
      skipped.push({ url: target.href, reason: 'robots.txt disallow' });
      continue;
    }

    if (Date.now() - startedAt >= budgetMilliseconds) {
      break;
    }

    if (pages.length > 0) {
      const effectiveDelay = robots.crawlDelayMilliseconds === null
        ? delayMilliseconds
        : Math.min(Math.max(robots.crawlDelayMilliseconds, delayMilliseconds), CRAWL_DELAY_CAP_MILLISECONDS);
      if (Date.now() + effectiveDelay >= startedAt + budgetMilliseconds) {
        // The politeness delay would outrun the budget: stop here rather
        // than dawdle past the deadline (the page stays queued as the
        // continuation).
        queue.unshift(target);
        break;
      }
      await sleep(effectiveDelay);
    }

    let response: Response;
    try {
      response = await fetch(target, {
        headers: {
          'Accept': 'text/html,application/xhtml+xml',
          'User-Agent': CRAWLER_USER_AGENT
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(fetchTimeoutMilliseconds)
      });
    } catch {
      skipped.push({ url: target.href, reason: 'unreachable' });
      continue;
    }

    if (!response.ok) {
      skipped.push({ url: target.href, reason: `HTTP ${response.status}` });
      continue;
    }

    let contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    const html = (await response.text()).slice(0, 1500000);
    if (contentType.length === 0) {
      // No declared type (common on small/homebrew servers). Sniff the body:
      // an HTML-looking prefix is crawled, anything else is skipped.
      if (/^<[!?]?html|^<!doctype/i.test(html.trimStart().slice(0, 256))) {
        contentType = 'text/html';
      } else {
        skipped.push({ url: target.href, reason: 'not HTML' });
        continue;
      }
    }
    if (!contentType.includes('html') && !contentType.includes('xhtml')) {
      skipped.push({ url: target.href, reason: 'not HTML' });
      continue;
    }

    const base = response.url.length > 0 ? new URL(response.url) : target;
    const readable = extractReadable(html);
    const links = extractLinks(html, base);

    for (const link of links) {
      if (link.url.host === seed.host) {
        enqueue(link.url);
      } else if (isRelatedHostname(link.url.hostname, registrable)) {
        discoveredHosts.add(link.url.hostname);
      } else {
        offHostLinks += 1;
      }
    }

    if (readable === null) {
      skipped.push({ url: target.href, reason: 'no readable text' });
      continue;
    }

    pages.push({
      url: normalizeCrawlUrl(base).href,
      title: readable.title,
      excerpt: readable.text.slice(0, 1200)
    });
  }

  return {
    seed: normalizedSeed.href,
    pages,
    skipped: skipped.slice(0, 20),
    robots: {
      fetched: !robots.disallowAll || robots.disallowPatterns.length > 0,
      crawlDelayMilliseconds: robots.crawlDelayMilliseconds,
      disallowAll: robots.disallowAll
    },
    remainingQueue: queue.slice(0, 20).map(url => url.href),
    discoveredHosts: Array.from(discoveredHosts).slice(0, 20),
    offHostLinks,
    elapsedMilliseconds: Date.now() - startedAt
  };
}

// A hostname is related when it shares the seed's registrable domain using
// the last-two-labels heuristic (no public-suffix library — see ADR caveat).
function isRelatedHostname(hostname: string, registrable: string): boolean {
  return registrableDomain(hostname) === registrable;
}

// Registrable-domain heuristic: IPv6 or all-numeric-label hosts are their own
// domain; anything else collapses to its last two labels.
export function registrableDomain(hostname: string): string {
  if (hostname.includes(':')) {
    return hostname;
  }

  const labels = hostname.split('.');
  if (labels.length >= 2 && labels.every(label => /^\d+$/.test(label))) {
    return hostname;
  }
  if (labels.length < 2) {
    return hostname;
  }

  return labels.slice(-2).join('.');
}

// Produces the likely-related-host candidates from a seed host, capped at
// eight: the seed first, then subdomains observed in crawled links (crawl
// evidence outranks guesswork), then fixed prefix guesses (www., api., docs.,
// blog., status.) over the registrable domain. Guessing is skipped entirely
// for non-DNS seed hosts — a prefix on an IP address or localhost is noise.
export function pickSubdomainCandidates(seedHost: string, discovered: string[], limit: number = 8): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();

  const add = (host: string): void => {
    const cleaned = host.toLowerCase().replace(/\.$/, '');
    if (cleaned.length === 0 || seen.has(cleaned)) {
      return;
    }
    seen.add(cleaned);
    candidates.push(cleaned);
  };

  add(seedHost);

  for (const host of discovered) {
    if (isDnsName(seedHost) && registrableDomain(host.toLowerCase()) !== registrableDomain(seedHost.toLowerCase())) {
      continue;
    }
    if (candidates.length < limit) {
      add(host);
    }
  }

  if (isDnsName(seedHost) && candidates.length < limit) {
    const registrable = registrableDomain(seedHost.toLowerCase());
    for (const prefix of ['www.', 'api.', 'docs.', 'blog.', 'status.']) {
      if (candidates.length >= limit) {
        break;
      }
      if (seedHost.toLowerCase().startsWith(prefix)) {
        continue;
      }
      add(`${prefix}${registrable}`);
    }
  }

  return candidates.slice(0, limit);
}

function isDnsName(host: string): boolean {
  const lower = host.toLowerCase().replace(/\.$/, '');
  if (lower === 'localhost' || lower.endsWith('.localhost')) {
    return false;
  }
  if (lower.includes(':')) {
    return false;
  }
  const labels = lower.split('.');
  return !(labels.length >= 2 && labels.every(label => /^\d+$/.test(label)));
}

// Mirrors LlmHostFlavorRegistry's local-address detection (RFC1918, Tailscale
// CGNAT 100.64/10, link-local 169.254/16, IPv6 ULA fc00::/7, link-local
// fe80::/10) plus loopback: the SSRF guard for the crawl guesser. IPv4-mapped
// IPv6 (::ffff:a.b.c.d) is unwrapped before the octet checks.
export function isPrivateIpLiteral(address: string): boolean {
  const lower = address.toLowerCase();
  if (lower.startsWith('::ffff:')) {
    return isPrivateIpLiteral(lower.slice(7));
  }

  if (lower.includes(':')) {
    // IPv6 ULA fc00::/7, link-local fe80::/10, or loopback.
    return lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80');
  }

  const octets = lower.split('.').map(Number);

  if (octets.length !== 4 || octets.some(octet => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return false;
  }

  return octets[0] === 0
    || octets[0] === 10
    || octets[0] === 127
    || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
    || (octets[0] === 192 && octets[1] === 168)
    || (octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127)   // Tailscale CGNAT
    || (octets[0] === 169 && octets[1] === 254);                     // link-local
}

// SSRF guard for a crawl/guesser target: hostname shortcuts first, then DNS
// resolution and an address-literal check. Unresolvable hosts are conservatively
// treated as private.
export async function isPrivateHost(hostname: string): Promise<boolean> {
  const lower = hostname.toLowerCase().replace(/\.$/, '');

  if (lower === 'localhost' || lower.endsWith('.localhost') || lower.startsWith('127.')
    || lower === '::1' || lower === '0.0.0.0') {
    return true;
  }
  if (lower.includes(':')) {
    return isPrivateIpLiteral(lower);
  }

  try {
    const resolved = await lookup(lower);
    return isPrivateIpLiteral(resolved.address);
  } catch {
    return true;
  }
}

// Default likely-related-host probe: one polite HEAD per candidate. Returns
// null on timeout/network failure — the caller decides what "null" means.
export async function probeHostDefault(url: URL, timeoutMilliseconds: number = 4000): Promise<Response | null> {
  try {
    return await fetch(url, {
      method: 'HEAD',
      headers: { 'User-Agent': CRAWLER_USER_AGENT },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMilliseconds)
    });
  } catch {
    return null;
  }
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve: () => void): void => {
    setTimeout(resolve, milliseconds);
  });
}
