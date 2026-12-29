// Joins a path onto a base URL while preserving the base's path segments
// (e.g. SwarmUI's '/ComfyBackendDirect' or an Open WebUI '/api/v1' route).
// new URL('/path', base) alone discards those segments, because a leading
// slash resolves against the origin rather than the full base URL.
export function joinUrl(base: URL, path: string): URL {
  const trimmedBase = base.href.replace(/\/+$/, '');
  const joinedPath = path.replace(/^\/+/, '');

  return new URL(
    joinedPath.length > 0 ? `${trimmedBase}/${joinedPath}` : trimmedBase
  );
}
