// Legacy records may contain full URLs. Never fall back to the raw value.
export function sourceOrigin(value) {
  if (!value) return '';
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' || url.protocol === 'http:') {
      return url.origin;
    }
  } catch {
    // Unparseable legacy sources are displayed as manual scans.
  }
  return '';
}
