// Media content-type resolution (Decision 78; spec D6): registry records
// carry a filename-derived content type when a container sends none —
// ComfyUI's /view answers application/octet-stream for formats it cannot
// mime, and Blob.type is '' when no Content-Type header arrives — while a
// server-provided type always wins.

export function guessContentType(filename: string): string {
  const extension = filename.split('.').pop()?.toLowerCase() ?? '';
  const map: Record<string, string> = {
    csv: 'text/csv',
    flac: 'audio/flac',
    gif: 'image/gif',
    htm: 'text/html',
    html: 'text/html',
    jpeg: 'image/jpeg',
    jpg: 'image/jpeg',
    json: 'application/json',
    m4a: 'audio/mp4',
    markdown: 'text/markdown',
    md: 'text/markdown',
    mp3: 'audio/mpeg',
    mp4: 'video/mp4',
    ogg: 'audio/ogg',
    pdf: 'application/pdf',
    png: 'image/png',
    txt: 'text/plain',
    wav: 'audio/wav',
    webm: 'video/webm',
    webp: 'image/webp',
    xml: 'application/xml',
  };

  return map[extension] ?? 'application/octet-stream';
}

export function resolveContentType(blobType: string, filename: string): string {
  if (
    blobType.length > 0 &&
    blobType !== 'application/octet-stream' &&
    /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(blobType)
  ) {
    return blobType;
  }

  return guessContentType(filename);
}

// Coarse media kind stored as metadata on channel-store records.
export function resolveMediaKind(contentType: string): string {
  const normalized = contentType.toLowerCase();
  if (normalized === 'application/json' || normalized.endsWith('+json')) {
    return 'json';
  }
  const slash = normalized.indexOf('/');
  if (slash > 0) {
    return normalized.slice(0, slash);
  }
  return 'binary';
}
