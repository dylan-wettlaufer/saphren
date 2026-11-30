const ALLOWED_EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/**
 * Validates and normalizes an external URL before handing it to the OS shell.
 * Returns null for malformed URLs or protocols outside the allowlist (`http:`, `https:`, `mailto:`).
 */
export function parseSafeExternalUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (!ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol)) {
    return null;
  }

  return parsed.toString();
}
