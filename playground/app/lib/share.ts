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

/** What a playground program can import (`run-gx.ts` provides each one). */
export const PLAYGROUND_MODULES = [
  '@glimmer/component',
  '@glimmer/tracking',
  '@ember/modifier',
  '@ember/helper',
  'xstate',
  '@warp-drive/utilities/json-api',
  '@warp-drive/core/reactive',
];

/**
 * Whether a docs example runs on its own in the playground, and so gets an
 * "Open in playground" link. Every one that does is run by
 * `tests/acceptance/docs-examples-test.gts`. It must:
 * - declare a component or resource (a route needs a router and a model);
 * - import only what the playground has (not the app's own files);
 * - be on a page that shows working code: design notes are proposals, and
 *   the codes page's examples are fragments, half of them refused on purpose;
 * - not be marked as a sketch (` ```gx sketch `), an outline with `…` in it.
 */
export function runsInPlayground(code: string, page?: { section: string; slug: string }, info = 'gx'): boolean {
  if (page && (page.section === 'design' || page.slug === 'codes')) return false;
  if (/\bsketch\b/.test(info)) return false;
  if (!/^(?:export\s+(?:default\s+)?)?(?:component|resource)\s/m.test(code)) return false;
  if (/^(?:export\s+(?:default\s+)?)?route\s/m.test(code)) return false;
  const imports = [...code.matchAll(/^import\s[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1]!);
  return imports.every((m) => PLAYGROUND_MODULES.includes(m));
}
