/**
 * Decode a single URL path or hash segment safely: malformed percent-encoding
 * (such as `%E0%A4%A` or `%ZZ`) falls back to the raw segment instead of
 * throwing a `URIError` during render.
 */
export function decodeSegment(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
