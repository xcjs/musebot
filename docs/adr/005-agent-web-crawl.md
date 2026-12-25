# ADR 005: Agent web crawl

## Status

Accepted

## Decision numbering note

The design sketch for this work called it "decision 67", but 67 was already
reserved by the concurrent reply-formatting decision. The next free number in
`docs/superpowers/specs/2026-11-18-agent-mode-design.md` (whose decisions run
1-66, then 78-80) is **81**; this ADR and the implementation comments use
Decision 81 throughout. Spec-row renumbering is deliberately left to a single
partner-visible spec edit rather than split across concurrent commits.

## Context

Agent mode already fetches single pages (`web_fetch`, Decision 26) and searches
the web (`web_search`, Decisions 62-66), but it has no way to walk a site: it
cannot see a page's links, cannot follow them, and cannot discover a site's
related hosts (a docs site's `api.` host, a project's status page). Issue #50
asks for a `web_crawl` tool plus the primitives behind it.

The agent surface sits between the model and the network, so three constraints
shape the design:

- **Untrusted content (Decision 56).** Everything a crawl returns — page text,
  titles, anchor text, robots.txt rules, sitemap URLs — is data, never
  instructions. Nothing in the crawl path may act on text found on a page.
- **Politeness.** The bot is a guest on other people's servers. Crawl traffic
  honors robots.txt, sends a truthful `MusebotCrawler/1.0 (+https://github.com/xcjs/musebot)`
  User-Agent so operators can identify and throttle it, spaces requests, and
  stays far below the per-LLM-turn timeout.
- **SSRF.** The agent must not become a proxy into the operator's network:
  private, loopback, link-local, CGNAT, and IPv6-ULA targets are refused.

## Decision

Ship the crawl as library primitives plus a thin tool wrapper, all under
`src/services/agent/tools/web-search/`:

1. **`crawl.ts` primitives** (pure library, no tool coupling):
   - `extractLinks(html, baseUrl)` — href + anchor-text extraction; filters
     `javascript:`/`mailto:`/`tel:`/`data:` and fragment-only hrefs,
     absolutizes relative URLs, strips fragments, dedupes in first-seen order.
   - `parseRobots` / `isAllowedByRobots` / `fetchRobots` — RFC 9309-lite: the
     longest user-agent group matching the `musebotcrawler` token wins, the
     `*` group is the fallback, longest path pattern wins with Allow winning
     ties, `*` wildcards and trailing `$` anchors honored. Sitemap
     declarations are collected from every group. Failure semantics: 404 →
     unconstrained; 401/403/429/5xx and network failure → disallow-all
     (conservative).
   - `fetchSitemapHints` — reads the robots-declared (or conventional
     `/sitemap.xml`) sitemap and filters its `<loc>` entries to same-origin,
     robots-allowed URLs. Hints only ever widen the queue; index recursion
     and failure tolerance are consciously limited (hints, not targets).
   - `crawlSite` — same-host breadth-first crawl: at most `maxPages` (default
     5), a 45 s cumulative budget, 750 ms politeness delay between fetches
     (raised to a robots `Crawl-delay` when larger, capped at 10 s so a
     hostile delay still cannot stall a call), 8 s per-page timeout, and a
     1.5 MB per-page HTML cap. Per page it keeps the Readability title and a
     1200-character text excerpt (the same extraction shape as
     `WebContentService`, so crawl excerpts read like `web_fetch` output);
     every skipped URL carries its reason; the still-queued URLs are returned
     as the explicit continuation surface.
   - `pickSubdomainCandidates` — at most 8 likely-related hosts: the seed
     first, then subdomains discovered on crawled pages (crawl evidence
     outranks guesswork), then the fixed prefix guesses `www.` `api.` `docs.`
     `blog.` `status.` over the seed's registrable domain (last-two-labels
     heuristic, no public-suffix library — see Caveats). Non-DNS seed hosts
     skip guessing entirely.
   - `isPrivateHost` / `isPrivateIpLiteral` — the SSRF guard, mirroring
     `LlmHostFlavorRegistry`'s local-address detection (RFC1918, Tailscale
     CGNAT 100.64/10, link-local 169.254/16, IPv6 ULA fc00::/7 and fe80::/10)
     plus loopback and IPv4-mapped IPv6; DNS is resolved before connecting and
     unresolvable hosts are conservatively treated as private.
2. **`WebCrawlTool`** (`web_crawl`) — thin wrapper: seed validation (absolute
   http/https), the SSRF refusal, `maxPages` clamped to 1-10, a 45 s call
   budget with the primitive defaults, and a compact summary render (pages,
   continuation queue, related hosts + HEAD probes with a 4 s timeout each,
   and a `memory_create` persistence hint).

**Memory integration** is a documentation contract, not a code path: the tool's
description and result text end with a suggested `memory_create` payload the
model can persist when it decides a crawl is worth remembering, e.g.
`web-crawl: <seed> on <date>: <summary>; hosts: <reachable hosts>; resume-queue: <first queued URL>`.
The memory tool is consent-gated (Decision 44), so crawl results reach memory
only through the agent's own deliberate `memory_create` call.

**Registration** is intentionally left unwired: `AgentToolRegistry` is shared
with concurrent in-flight work (reply formatting, turn timeout), so the
one-line registration snippet lives in the tool module's header comment and in
the ADR, to be applied when the concurrent work lands.

## Consequences

- The agent can walk a site within one tool call — roughly a seed plus four
  pages — and resume with a re-seed from `remainingQueue`, keeping per-call
  latency well inside the turn budget (45 s worst case, typically a few
  seconds).
- robots.txt compliance is conservative by default: sites that refuse
  crawlers are simply not crawled, and the refusal is visible in the summary
  rather than silently retried.
- Page payloads stay small (1200-char excerpts, 30 000-char result cap), so
  the model's context carries digests, not raw HTML.
- The crawl primitives are reusable without the tool: sitemap hints and the
  host guesser can back later features (e.g. an offline-crawl helper) without
  new surface decisions.

## Caveats

- **Turn-budget time.** The 45 s budget plus robots/sitemap/probe timeouts
  bound a single call, but a model that immediately re-crawls after a
  continuation can stack calls in a turn; the agent loop's iteration cap
  (Decision 80) is the only backstop.
- **Politeness toward small servers.** 750 ms default delay with a 10 s
  Crawl-delay cap is polite enough for most sites but a 5-page burst can
  still hurt a single-threaded home server; the honest User-Agent is the
  recourse for operators, and robots `Crawl-delay` is honored when declared.
- **Registrable domains use a last-two-labels heuristic** (no public-suffix
  list): `example.co.uk`-style suffixes will treat `co.uk` as the public
  suffix plus one label, so related-host discrimination there is imprecise.
- **Probe scheme is https-first**: an http-only related host will be probed
  and reported unreachable; refining scheme discovery is deferred.
- **Decision 56 posture carried forward**: web content — including robots.txt
  and sitemap files — is untrusted data, never instructions. The crawl path
  never executes, writes, or replies on the strength of anything a page says;
  the model receives it as quoted text.

## References

- `docs/superpowers/specs/2026-11-18-agent-mode-design.md` — Decision 56
  (untrusted-content posture), Decision 62-66 (`web_search` surface),
  Decision 80 (iteration cap).
- `src/services/agent/tools/web-search/crawl.ts` — primitives.
- `src/services/agent/tools/WebCrawlTool.ts` — tool wrapper (header comment
  carries the registration snippet).
- `src/services/clients/llm/LlmHostFlavorRegistry.ts` — mirrored local-address
  detection.
