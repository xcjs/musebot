import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';

export enum WebContentFormat {
  Html = 'html',
  Json = 'json',
  Xml = 'xml',
  Text = 'text',
}

export interface IExtractedWebContent {
  readonly title: string;
  readonly content: string;
}

export const MAX_WEB_CONTENT_EXTRACT_CHARS = 500_000;

const BINARY_MIME_PREFIXES = [
  'image/',
  'audio/',
  'video/',
  'font/',
  'application/pdf',
  'application/zip',
  'application/gzip',
  'application/x-gzip',
  'application/x-tar',
  'application/x-7z-compressed',
  'application/x-rar-compressed',
  'application/msword',
  'application/vnd.',
  'application/wasm',
  'application/octet-stream',
];

export function mimeTypeOf(contentType: string): string {
  return contentType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
}

// True when a declared content type clearly names a binary resource. Generic
// octet-stream is not treated as binary because servers often use it for
// text files; those are sniffed from the body instead.
export function isDeclaredBinaryContentType(contentType: string): boolean {
  const mime = mimeTypeOf(contentType);
  if (mime.length === 0 || mime === 'application/octet-stream') {
    return false;
  }
  if (
    mime.includes('html') ||
    mime.includes('xml') ||
    mime.includes('json') ||
    mime.startsWith('text/')
  ) {
    return false;
  }
  return BINARY_MIME_PREFIXES.some(
    (prefix) =>
      mime === prefix || (prefix.endsWith('/') && mime.startsWith(prefix))
  );
}

export function detectWebContentFormat(
  contentType: string,
  body: string
): WebContentFormat | null {
  const mime = mimeTypeOf(contentType);
  if (mime.length > 0 && mime !== 'application/octet-stream') {
    if (mime.includes('html') || mime.includes('xhtml')) {
      return WebContentFormat.Html;
    }
    if (
      mime === 'application/json' ||
      mime.endsWith('+json') ||
      mime.includes('json')
    ) {
      return WebContentFormat.Json;
    }
    if (
      mime === 'application/xml' ||
      mime === 'text/xml' ||
      mime.endsWith('+xml') ||
      mime.includes('xml')
    ) {
      return WebContentFormat.Xml;
    }
    if (mime.startsWith('text/')) {
      return WebContentFormat.Text;
    }
    if (isDeclaredBinaryContentType(contentType)) {
      return null;
    }
  }

  const trimmed = body.trimStart().slice(0, 512);
  const prefix = trimmed.slice(0, 256).toLowerCase();
  if (/^<!doctype\s+html|^<html\b/.test(prefix)) {
    return WebContentFormat.Html;
  }
  if (
    /^<\?xml\b|^<rss\b|^<feed\b|^<rdf:rdf\b|^<urlset\b|^<sitemapindex\b/.test(
      prefix
    )
  ) {
    return WebContentFormat.Xml;
  }
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      JSON.parse(body);
      return WebContentFormat.Json;
    } catch {
      // Not valid JSON; fall through to text sniffing.
    }
  }
  if (body.length > 0 && isMostlyPrintable(body.slice(0, 4096))) {
    return WebContentFormat.Text;
  }
  return null;
}

export function extractWebContent(
  format: WebContentFormat,
  body: string,
  url: string
): IExtractedWebContent | null {
  switch (format) {
    case WebContentFormat.Html:
      return extractHtml(body, url);
    case WebContentFormat.Json:
      return extractJson(body, url);
    case WebContentFormat.Xml:
      return extractXml(body, url);
    case WebContentFormat.Text:
      return extractText(body, url);
  }
}

function extractHtml(body: string, url: string): IExtractedWebContent | null {
  const { document } = parseHTML(body);
  const article = new Readability(document).parse();
  if (
    article !== null &&
    typeof article.textContent === 'string' &&
    article.textContent.trim().length > 0
  ) {
    return {
      title: cleanTitle(article.title) || url,
      content: cap(article.textContent),
    };
  }

  const stripped = collapseLines(stripTags(stripNonContentElements(body)));
  if (stripped.length === 0) {
    return null;
  }
  return {
    title: extractTagText(body, 'title') || url,
    content: cap(stripped),
  };
}

function extractJson(body: string, url: string): IExtractedWebContent | null {
  const trimmed = body.trim();
  if (trimmed.length === 0) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(trimmed);
    const pretty = JSON.stringify(parsed, null, 2);
    return {
      title: extractJsonTitle(parsed) || url,
      content: cap(pretty),
    };
  } catch {
    // Malformed or truncated JSON: fall back to the raw text so the model can
    // still inspect what the server sent.
    const fallback = collapseLines(trimmed);
    if (fallback.length === 0) {
      return null;
    }
    return {
      title: url,
      content: cap(fallback),
    };
  }
}

function extractJsonTitle(parsed: unknown): string {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return '';
  }
  const record = parsed as Record<string, unknown>;
  for (const key of ['title', 'name', 'headline']) {
    const value = record[key];
    if (typeof value === 'string' && value.trim().length > 0) {
      return cleanTitle(value);
    }
  }
  return '';
}

function extractXml(body: string, url: string): IExtractedWebContent | null {
  const trimmed = body.trim();
  if (trimmed.length === 0) {
    return null;
  }

  const feedTitle = cleanTitle(
    decodeXmlEntities(extractTagText(trimmed, 'title'))
  );
  const isFeed = /<(rss|feed|rdf:rdf)\b/i.test(trimmed);
  if (isFeed) {
    const entryPattern = /<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi;
    const entries: string[] = [];
    let match: RegExpExecArray | null;
    while (
      (match = entryPattern.exec(trimmed)) !== null &&
      entries.length < 200
    ) {
      const entry = match[2] ?? '';
      const title = cleanTitle(
        decodeXmlEntities(extractTagText(entry, 'title'))
      );
      const link = extractFeedLink(entry);
      const summary = collapseLines(
        decodeXmlEntities(
          stripTags(
            extractTagText(entry, 'description') ||
              extractTagText(entry, 'summary') ||
              extractTagText(entry, 'content') ||
              extractTagText(entry, 'content:encoded')
          )
        )
      );
      const lines: string[] = [];
      if (title.length > 0) {
        lines.push(title);
      }
      if (link.length > 0) {
        lines.push(`URL: ${link}`);
      }
      if (summary.length > 0) {
        lines.push(summary);
      }
      if (lines.length > 0) {
        entries.push(lines.join('\n'));
      }
    }

    if (entries.length > 0) {
      const header = feedTitle.length > 0 ? `Feed: ${feedTitle}\n\n` : '';
      return {
        title: feedTitle || url,
        content: cap(header + entries.join('\n\n---\n\n')),
      };
    }
  }

  const readable = collapseLines(
    decodeXmlEntities(stripTags(stripNonContentElements(trimmed)))
  );
  if (readable.length === 0) {
    return null;
  }
  return {
    title: feedTitle || url,
    content: cap(readable),
  };
}

function extractFeedLink(entry: string): string {
  const hrefMatch = /<link\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>/i.exec(
    entry
  );
  if (hrefMatch?.[1] !== undefined) {
    return decodeXmlEntities(hrefMatch[1].trim());
  }
  const textLink = decodeXmlEntities(extractTagText(entry, 'link')).trim();
  if (textLink.length > 0) {
    return textLink;
  }
  const guid = decodeXmlEntities(extractTagText(entry, 'guid')).trim();
  return /^https?:\/\//i.test(guid) ? guid : '';
}

function extractText(body: string, url: string): IExtractedWebContent | null {
  const normalized = body
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim();
  if (normalized.length === 0) {
    return null;
  }

  const headingMatch = /^#{1,6}\s+(.+?)\s*#*\s*$/m.exec(normalized);
  let title = headingMatch?.[1]?.trim() ?? '';
  if (title.length === 0) {
    try {
      const pathname = new URL(url).pathname;
      const segment = pathname
        .split('/')
        .filter((part) => part.length > 0)
        .at(-1);
      title = segment !== undefined ? decodeURIComponent(segment) : '';
    } catch {
      title = '';
    }
  }

  return {
    title: cleanTitle(title) || url,
    content: cap(normalized),
  };
}

function extractTagText(body: string, tag: string): string {
  const escapedTag = tag.replace(/[:.]/g, '\\$&');
  const match = new RegExp(
    `<${escapedTag}\\b[^>]*>([\\s\\S]*?)<\\/${escapedTag}>`,
    'i'
  ).exec(body);
  if (match?.[1] === undefined) {
    return '';
  }
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(match[1]);
  return (cdata?.[1] ?? match[1]).trim();
}

function stripNonContentElements(body: string): string {
  return body
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
}

function stripTags(value: string): string {
  return value.replace(/<[^>]+>/g, ' ');
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16))
    )
    .replace(/&#([0-9]+);/g, (_match, decimal: string) =>
      String.fromCodePoint(Number.parseInt(decimal, 10))
    )
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function collapseLines(value: string): string {
  return value
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function cleanTitle(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
}

function cap(value: string): string {
  return value.length > MAX_WEB_CONTENT_EXTRACT_CHARS
    ? value.slice(0, MAX_WEB_CONTENT_EXTRACT_CHARS)
    : value;
}

function isMostlyPrintable(body: string): boolean {
  if (body.length === 0) {
    return false;
  }
  let printable = 0;
  for (const char of body) {
    const code = char.codePointAt(0) ?? 0;
    if (code === 0) {
      continue;
    }
    if (code === 9 || code === 10 || code === 13 || code >= 32) {
      printable += 1;
    }
  }
  return printable / body.length > 0.95;
}
