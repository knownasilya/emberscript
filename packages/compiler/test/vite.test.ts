import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { emberscript } from '../src/vite.js';

const COUNTER = `export default component Counter() {
  source count := 0
  <template><button {on "click" () => { count := count + 1 }}>{count}</button></template>
}
`;

function project() {
  const root = mkdtempSync(join(tmpdir(), 'gx-vite-'));
  mkdirSync(join(root, 'app/components'), { recursive: true });
  writeFileSync(join(root, 'app/components/counter.gx'), COUNTER);
  writeFileSync(join(root, 'app/components/broken.gx'), COUNTER.replace('count := count + 1', 'count += 1'));
  return root;
}

function context() {
  const warnings: string[] = [];
  const watched: string[] = [];
  return {
    warnings,
    watched,
    ctx: {
      warn: (m: string) => warnings.push(m),
      addWatchFile: (f: string) => watched.push(f),
      error: (e: { message: string }) => {
        throw new Error(e.message);
      },
      resolve: async () => null,
    },
  };
}

describe('vite plugin', () => {
  it('serves an imported .gx file as compiled .gts', async () => {
    const root = project();
    const plugin = emberscript();
    plugin.configResolved({ root });
    const { ctx, watched } = context();
    const id = await plugin.resolveId.call(ctx as never, './counter.gx', join(root, 'app/components/app.gts'));
    expect(id).toBe(join(root, 'app/components/counter.gx.gts'));
    const out = plugin.load.call(ctx as never, id as string) as { code: string };
    expect(out.code).toContain('@tracked count = 0;');
    expect(out.code).toContain('<button {{on "click" this.__e1}}>{{this.count}}</button>');
    expect(watched).toEqual([join(root, 'app/components/counter.gx')]);
  });

  it('reports checker errors through Vite', async () => {
    const root = project();
    const plugin = emberscript();
    plugin.configResolved({ root });
    const { ctx } = context();
    expect(() => plugin.load.call(ctx as never, join(root, 'app/components/broken.gx.gts'))).toThrow(/ASSIGNMENT_OPERATOR/);
  });

  it('leaves query imports (?raw) and other files to Vite', async () => {
    const plugin = emberscript();
    const { ctx } = context();
    expect(await plugin.resolveId.call(ctx as never, './counter.gx?raw', '/x/app.gts')).toBeNull();
    expect(await plugin.resolveId.call(ctx as never, './counter.gts', '/x/app.gts')).toBeNull();
    expect(plugin.load.call(ctx as never, '/x/counter.gts')).toBeNull();
  });

  it('marks .gx files external during the dependency scan', async () => {
    const plugin = emberscript();
    const { ctx } = context();
    expect(await plugin.resolveId.call(ctx as never, '/x/counter.gx', undefined, { scan: true })).toEqual({ id: '/x/counter.gx', external: true });
  });

  it('mirrors a directory of .gx files to .gts files at startup', () => {
    const root = project();
    mkdirSync(join(root, 'gx/posts'), { recursive: true });
    writeFileSync(join(root, 'gx/posts/show.gx'), COUNTER);
    writeFileSync(join(root, 'gx/broken.gx'), COUNTER.replace('count := count + 1', 'count += 1'));
    const plugin = emberscript({ mirror: [{ from: 'gx', to: 'app/templates' }] });
    plugin.configResolved({ root });
    const { ctx, warnings } = context();
    plugin.buildStart.call(ctx as never);
    const out = readFileSync(join(root, 'app/templates/posts/show.gts'), 'utf8');
    expect(out).toMatch(/^\/\/ Compiled from ..\/..\/..\/gx\/posts\/show.gx by EmberScript/);
    expect(out).toContain('@tracked count = 0;');
    expect(existsSync(join(root, 'app/templates/broken.gts'))).toBe(false);
    expect(warnings.join('\n')).toContain('ASSIGNMENT_OPERATOR');
  });
});

describe('types for .gx imports', () => {
  it('writes each .gx file as .gx-types/<path>.gx.gts at build start', () => {
    const root = project();
    const plugin = emberscript();
    plugin.configResolved({ root });
    const { ctx } = context();
    plugin.buildStart.call(ctx as never);
    const types = join(root, '.gx-types/app/components/counter.gx.gts');
    expect(readFileSync(types, 'utf8')).toContain('export default class Counter extends Component<CounterSignature>');
    // A file that doesn't compile gets no types (the build reports it).
    expect(existsSync(join(root, '.gx-types/app/components/broken.gx.gts'))).toBe(false);
  });

  it('says how to set up tsconfig when it lacks the types directory', () => {
    const root = project();
    writeFileSync(join(root, 'tsconfig.json'), '{ "include": ["app"] }');
    const plugin = emberscript();
    plugin.configResolved({ root });
    const { ctx, warnings } = context();
    plugin.buildStart.call(ctx as never);
    expect(warnings.some((w) => w.includes('"rootDirs": [".", ".gx-types"]'))).toBe(true);
  });

  it('can be turned off', () => {
    const root = project();
    const plugin = emberscript({ types: false });
    plugin.configResolved({ root });
    plugin.buildStart.call(context().ctx as never);
    expect(existsSync(join(root, '.gx-types'))).toBe(false);
  });
});
