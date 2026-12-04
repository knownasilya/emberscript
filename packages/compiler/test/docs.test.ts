import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compile } from '../src/index.js';

// Every complete `.gx` example in the guides (and AGENTS.md) must compile, so
// the docs can't drift from the language.
const ROOT = join(import.meta.dirname, '../../..');
const GUIDES = join(ROOT, 'docs/guides');

/** A ```gx block that declares a component, route or resource is a complete module. */
const COMPLETE = /^(?:export\s+(?:default\s+)?)?(?:component|route|resource)\s/m;

function blocks(file: string): { code: string; line: number }[] {
  const text = readFileSync(file, 'utf8');
  const out: { code: string; line: number }[] = [];
  for (const m of text.matchAll(/^```gx[^\n]*\n([\s\S]*?)^```/gm)) {
    if (COMPLETE.test(m[1])) out.push({ code: m[1], line: text.slice(0, m.index).split('\n').length });
  }
  return out;
}

const files = [
  ...readdirSync(GUIDES)
    .filter((f) => f.endsWith('.md'))
    .map((f) => join(GUIDES, f)),
  join(ROOT, 'AGENTS.md'),
];

describe('docs examples compile', () => {
  for (const file of files) {
    for (const b of blocks(file)) {
      it(`${file.slice(ROOT.length + 1)}:${b.line}`, () => {
        // A route example's name decides which `parent(…)` calls are allowed:
        // give it one deep enough for the examples' ancestors.
        const routeName = /\broute\s/.test(b.code) ? 'guard.browse.profile' : undefined;
        const r = compile(b.code, { filename: 'doc.gx', ...(routeName ? { routeName } : {}) });
        const errors = r.diagnostics.filter((d) => d.severity === 'error').map((d) => `${d.code} (line ${d.line}): ${d.message}`);
        expect(errors).toEqual([]);
      });
    }
  }
});
