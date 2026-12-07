// Media content-type resolution (Decision 78; spec D6): registry records
// carry a filename-derived content type when a container sends none —
// ComfyUI's /view answers application/octet-stream for formats it cannot
// mime, and Blob.type is '' when no Content-Type header arrives — while a
// server-provided type always wins.

export function guessContentType(filename: string): string {
  const extension = filename.split('.').pop()?.toLowerCase() ?? '';
  const map: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    flac: 'audio/flac',
    ogg: 'audio/ogg',
    m4a: 'audio/mp4',
    mp4: 'video/mp4',
    webm: 'video/webm'
  };

  return map[extension] ?? 'application/octet-stream';
}

export function resolveContentType(blobType: string, filename: string): string {
  if (blobType.length > 0
    && blobType !== 'application/octet-stream'
    && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(blobType)
  ) {
    return blobType;
  }

  return guessContentType(filename);
}
