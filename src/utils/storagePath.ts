const CHAPTERS_MARKER = 'easyread_chapters/';

/**
 * Rewrites a stored local chapter or comic image URI onto the current iOS/Android
 * Documents container root so app reinstalls / re-signing (which rotate the iOS
 * Application container UUID) never break previously saved local books or caches.
 */
export function relocateChapterStorageUri(
  storedPath: string | null | undefined,
  currentDocumentsUri: string
): string | null {
  if (!storedPath) return null;
  const trimmed = storedPath.trim();
  if (!trimmed) return null;

  const baseDoc = currentDocumentsUri.replace(/\/+$/, '');
  const markerIdx = trimmed.indexOf(CHAPTERS_MARKER);
  if (markerIdx >= 0) {
    const relativeTail = trimmed.slice(markerIdx).replace(/^\/+/, '');
    return `${baseDoc}/${relativeTail}`;
  }

  // Already a relative path like `bookId/ch_0.txt`
  if (!trimmed.includes('://') && !trimmed.startsWith('/')) {
    return `${baseDoc}/${CHAPTERS_MARKER}${trimmed.replace(/^\/+/, '')}`;
  }

  return trimmed;
}

/**
 * Rewrites any stale `file://.../easyread_chapters/...` image URIs inside a cached
 * comic manifest so offline comic episodes keep working after iOS container rotation.
 */
export function relocateComicManifestUris(
  content: string,
  currentDocumentsUri: string
): string {
  if (!content.startsWith('__EASYREAD_COMIC_IMAGES__\n')) {
    return content;
  }
  const lines = content.split('\n');
  let changed = false;
  const mapped = lines.map((line, index) => {
    if (index === 0 || !line.includes(CHAPTERS_MARKER)) return line;
    const relocated = relocateChapterStorageUri(line, currentDocumentsUri);
    if (relocated && relocated !== line) {
      changed = true;
      return relocated;
    }
    return line;
  });
  return changed ? mapped.join('\n') : content;
}
