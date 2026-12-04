// Share links: `/playground#code=<source>`, with the source as base64url
// (UTF-8, no padding). The playground and the docs' "Open in playground"
// links both use these.

export function encode(source: string): string {
  const bytes = new TextEncoder().encode(source);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The source in a `code=` value, or undefined if it isn't valid. */
export function decode(code: string): string | undefined {
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(code.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)));
  } catch {
    return undefined;
  }
}

/** A link that opens `source` in the playground. */
export function playgroundUrl(source: string): string {
  return `/playground#code=${encode(source)}`;
}
