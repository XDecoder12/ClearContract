export function sourceOrigin(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' || url.protocol === 'http:') {
      return url.origin;
    }
  } catch {
    // Missing and malformed sources have no site attribution.
  }
  return '';
}
