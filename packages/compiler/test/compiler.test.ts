import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from '@babel/parser';
import { describe, expect, it } from 'vitest';
import { compile, fixAll, format, parseModule, scopeCss, stripTypes } from '../src/index.js';

const EXAMPLES = join(import.meta.dirname, '../../../examples');

function codes(source: string): string[] {
  return compile(source).diagnostics.map((d) => d.code);
}

function gts(source: string): string {
  const r = compile(source);
  expect(r.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  return r.code;
}

/**
 * Wraps members and a template in a component with two arguments. The last
 * line of `body` is the template's content.
 */
const comp = (body: string, head = '') => {
  const lines = body.split('\n');
  const view = lines.pop()!;
  return `${head}\nexport default component App(@id: string, @onSave: () => void) {\n${lines.join('\n')}\n  <template>${view.trim()}</template>\n}\n`;
};

describe('examples', () => {
  const files = (readdirSync(EXAMPLES, { recursive: true }) as string[]).filter((f) => f.endsWith('.gx'));
  it('finds the examples, including the routing ones', () => expect(files).toContain(join('routing', 'demo', 'post.gx')));
  for (const file of files) {
    const source = readFileSync(join(EXAMPLES, file), 'utf8');
    if (file === 'mistakes.gx') {
      it('mistakes.gx is refused for each marked line', () => {
        expect(codes(source).sort()).toEqual(
          ['ASSIGNMENT_OPERATOR', 'ASYNC_OUTSIDE_LOADING_BOUNDARY', 'CYCLE', 'UNHANDLED_FAILURE', 'WRITE_TO_NON_SOURCE'].sort(),
        );
      });
      continue;
    }
    // Decorators in a raw `class { }` block need the build-time target.
    const buildOnly = /class \{[^}]*@[A-Za-z]/.test(source);
    it(`${file} compiles to both targets without problems`, () => {
      expect(compile(source, { target: 'gts' }).diagnostics).toEqual([]);
      const r = compile(source, { target: 'runtime' });
      expect(r.diagnostics.map((d) => d.code)).toEqual(buildOnly ? ['RAW_DECORATOR'] : []);
    });
    if (buildOnly) continue;
    it(`${file} runtime output is plain JavaScript`, () => {
      const { code } = compile(source, { target: 'runtime' });
      expect(() => parse(code, { sourceType: 'script', allowReturnOutsideFunction: true })).not.toThrow();
      expect(code).not.toMatch(/^import /m);
      expect(code).not.toMatch(/@tracked|@cached|@service/);
    });
  }
});

describe('parsing', () => {
  it('reads arguments, every member kind and the template', () => {
    const mod = parseModule(`
      import pure { fmt } from './fmt.js'
      type T = { a: number }
      fn twice(n: number): number => n * 2
      export default component App(@id: string, @count?: number, @any) {
        source count: number := 0
        double = count * 2
        user = await request(findRecord('user', @id)) catch (e) => null
        action inc(by: number) { count := count + by }
        effect (count) { console.log(count) }
        <template><div>{count}</div></template>
      }
    `);
    expect(mod.items.map((i) => i.kind)).toEqual(['import', 'raw', 'fn', 'component']);
    const c = mod.items[3];
    if (c.kind !== 'component') throw new Error();
    expect(c.args.map((a) => [a.name, a.optional, a.type])).toEqual([
      ['id', false, 'string'],
      ['count', true, 'number'],
      ['any', false, null],
    ]);
    expect(c.members.map((m) => m.kind)).toEqual(['source', 'equation', 'await', 'action', 'effect']);
    const aw = c.members[2];
    if (aw.kind !== 'await') throw new Error();
    expect(aw.expr.text).toBe("request(findRecord('user', @id))");
    expect(aw.catchParam).toBe('e');
    expect(aw.catchExpr?.text).toBe('null');
    expect(c.view[0]).toMatchObject({ kind: 'element', tag: 'div' });
  });

  it('continues an equation onto following lines', () => {
    const mod = parseModule(comp(`  source xs := [1, 2, 3]\n  evens = xs\n    .filter((x) => x % 2 === 0)\n    .map((x) => x * 10)\n<p>{evens.length}</p>`));
    const c = mod.items[0];
    if (c.kind !== 'component') throw new Error();
    expect(c.members[1]).toMatchObject({ kind: 'equation', name: 'evens' });
    expect((c.members[1] as { expr: { text: string } }).expr.text).toContain('.map((x) => x * 10)');
  });

  it('parses Glimmer-style blocks', () => {
    const mod = parseModule(
      comp(
        `  source xs := [1]\n<ul>{#if xs.length > 1}<li>many</li>{else if xs.length}<li>one</li>{else}<li>none</li>{/if}` +
          `{#unless xs}<li>no list</li>{/unless}` +
          `{#each xs key="id" as |x i|}<li>{i}: {x}</li>{else}<li>empty</li>{/each}` +
          `{#await}<p>ok</p>{else loading}<p>…</p>{/await}` +
          `{#await}<p>ok</p>{else error as |err|}<p>{err.message}</p>{/await}{yield}{!-- a comment --}</ul>`,
      ),
    );
    const c = mod.items[0];
    if (c.kind !== 'component') throw new Error();
    const ul = c.view[0];
    if (ul.kind !== 'element') throw new Error();
    expect(ul.children.map((b) => b.kind)).toEqual(['if', 'if', 'each', 'loading', 'errored', 'yield']);
    expect(ul.children[0]).toMatchObject({
      branches: [{ cond: { text: 'xs.length > 1' } }, { cond: { text: 'xs.length' } }, { cond: null }],
    });
    expect(ul.children[1]).toMatchObject({ branches: [{ cond: { text: 'xs' }, negate: true }] });
    expect(ul.children[2]).toMatchObject({ item: 'x', index: 'i', list: { text: 'xs' }, key: 'id' });
    expect((ul.children[2] as { inverse: unknown[] }).inverse).toHaveLength(1);
    expect(ul.children[4]).toMatchObject({ param: 'err' });
  });

  it('parses modifiers, arguments and interpolated attributes', () => {
    const mod = parseModule(comp(`  source on := true\n<Child @a="x" @b={on} class="c {on ? 'y' : ''}"><button {on "click" () => go()} disabled>x</button></Child>`));
    const c = mod.items[0];
    if (c.kind !== 'component') throw new Error();
    const child = c.view[0];
    if (child.kind !== 'element') throw new Error();
    expect(child.attrs.map((a) => [a.name, a.value.kind])).toEqual([
      ['@a', 'string'],
      ['@b', 'expr'],
      ['class', 'concat'],
    ]);
    const button = child.children[0];
    if (button.kind !== 'element') throw new Error();
    expect(button.modifiers).toMatchObject([{ event: 'click', handler: { text: '() => go()' } }]);
  });

  it('reports mismatched tags and blocks with their position', () => {
    expect(compile(comp('<div><span></div>')).diagnostics[0]).toMatchObject({ code: 'MISMATCHED_TAG', line: 4 });
    expect(codes(comp('{#if true}<p />{/each}'))).toEqual(['MISMATCHED_BLOCK']);
    expect(codes(comp('{#with x}{/with}'))).toEqual(['UNKNOWN_BLOCK']);
    expect(codes(comp('<p>{else}</p>'))).toEqual(['UNEXPECTED_BLOCK_TAG']);
  });

  it('requires the view to be a <template>', () => {
    expect(codes('export default component A() {\n  <div />\n}')).toEqual(['VIEW_SYNTAX']);
  });

  it('refuses a top-level write with a hint', () => {
    expect(codes(comp('  count := 1\n<p />'))).toEqual(['WRITE_OUTSIDE_ACTION']);
  });
});

describe('checks', () => {
  const cases: [string, string, string?][] = [
    ['WRITE_TO_NON_SOURCE', '  source a := 1\n  b = a + 1\n<button {on "click" () => { b := 2 }} />'],
    ['WRITE_TO_NON_SOURCE', '  source a := 1\n  action f() { f := 1 }\n<p />'],
    ['WRITE_TO_ARG', '<button {on "click" () => { @id := "x" }} />'],
    ['WRITE_OUTSIDE_ACTION', '  source a := 1\n  b = (a := 2)\n<p />'],
    ['MEMBER_WRITE', '  source a := { x: 1 }\n<button {on "click" () => { a.x := 2 }} />'],
    ['ASSIGNMENT_OPERATOR', '  source a := 1\n<button {on "click" () => { a = 2 }} />'],
    ['ASSIGNMENT_OPERATOR', '  source a := 1\n<button {on "click" () => { a++ }} />'],
    ['IO_IN_DERIVATION', '  x = load()\n<p>{x}</p>', "import { load } from './api.js'"],
    ['IO_IN_DERIVATION', '  x = fetch("/x")\n<p>{x}</p>'],
    ['IO_IN_DERIVATION', '  action go() {}\n  x = go()\n<p>{x}</p>'],
    ['IO_IN_DERIVATION', '<p>{request(findRecord("user", "1"))}</p>', "import { findRecord } from '@warp-drive/utilities/json-api'"],
    ['AWAIT_IN_EXPRESSION', '  x = 1 + await load()\n<p>{x}</p>', "import { load } from './api.js'"],
    ['AWAIT_TARGET', '  x = await 5\n<p />'],
    ['CYCLE', '  a = b\n  b = c\n  c = a\n<p />'],
    ['UNKNOWN_NAME', '<p>{nope}</p>'],
    ['UNKNOWN_ARG', '<p>{@nope}</p>'],
    ['UNKNOWN_COMPONENT', '<Nope />'],
    ['THIS', '  x = this.y\n<p />'],
    ['REFRESH_TARGET', '  source a := 1\n<button {on "click" () => refresh(a)} />'],
    ['RESERVED_NAME', '  source store := 1\n<p />'],
    ['DUPLICATE_NAME', '  source a := 1\n  a = 2\n<p />'],
    ['TYPE_AS_VALUE', '  x = T\n<p />', "import type { T } from './t.js'"],
    ['ARG_ON_ELEMENT', '<p @x="1" />'],
    ['EVENT_ATTRIBUTE', '<button onClick={() => 1} />'],
    ['MODIFIER_SYNTAX', '<button {123}>x</button>'],
    ['EACH_SYNTAX', '  source xs := [1]\n<ul>{#each xs}<li />{/each}</ul>'],
    ['SYNTAX', '  x = 1 +* 2\n<p />'],
  ];
  for (const [code, body, head] of cases) {
    it(`${code}: ${body.split('\n').slice(-1)[0].trim()}`, () => {
      expect(codes(comp(body, head))).toContain(code);
    });
  }

  describe('async boundaries', () => {
    const head = "import { findRecord } from '@warp-drive/utilities/json-api'";
    const load = '  user = await request(findRecord("user", @id))\n';

    it('requires a loading and an errored boundary around a read', () => {
      expect(codes(comp(`${load}<p>{user.name}</p>`, head)).sort()).toEqual(['ASYNC_OUTSIDE_LOADING_BOUNDARY', 'UNHANDLED_FAILURE']);
    });

    it('accepts a read inside both boundaries, in either order', () => {
      expect(codes(comp(`${load}{#await}<p>{user.name}</p>{else loading}<p>…</p>{else error as |e|}<p>{e.message}</p>{/await}`, head))).toEqual([]);
      expect(codes(comp(`${load}{#await}{#await}<p>{user.name}</p>{else error}<p>x</p>{/await}{else loading}…{/await}`, head))).toEqual([]);
    });

    it('follows equations that depend on async values', () => {
      expect(codes(comp(`${load}  name = user.name.toUpperCase()\n<p>{name}</p>`, head))).toContain('ASYNC_OUTSIDE_LOADING_BOUNDARY');
    });

    it('treats `catch` as handling the failure, but not the loading', () => {
      const c = codes(comp(`  user = await request(findRecord("user", @id)) catch (e) => null\n<p>{user?.name}</p>`, head));
      expect(c).toEqual(['ASYNC_OUTSIDE_LOADING_BOUNDARY']);
    });

    it('does not count reads inside event handlers', () => {
      expect(codes(comp(`${load}<button {on "click" () => console.log(user.name)}>x</button>`, head))).toEqual([]);
    });

    it('does not let a fallback cover itself', () => {
      expect(codes(comp(`${load}{#await}<p />{else error}<p>{user.name}</p>{/await}`, head))).toContain('UNHANDLED_FAILURE');
    });

    it('waits for upstream async values before starting a dependent request', () => {
      const code = gts(
        comp(
          `${load}  posts = await request(query("post", { author: user.id }))\n{#await}<p>{posts.length}</p>{else error}{/await}`,
          head.replace('findRecord', 'findRecord, query'),
        ),
      );
      expect(code).toContain('__when([this.__user_s], () =>');
      expect(code).toMatch(/__anyPending\(this\.__(posts|user)_s, this\.__(posts|user)_s\)/);
    });
  });
});

describe('code generation (.gts)', () => {
  it('lowers sources, equations and handlers to idiomatic Glimmer', () => {
    const code = gts(comp('  source count: number := 0\n  double = count * 2\n<button {on "click" () => { count := count + 1 }}>{double}</button>'));
    expect(code).toContain('@tracked count: number = 0;');
    expect(code).toContain('@cached get double() {\n    return this.count * 2;');
    expect(code).toContain('__e1 = () => { this.count = this.count + 1 };');
    expect(code).toContain('<button {{on "click" this.__e1}}>{{this.double}}</button>');
    expect(code).toMatch(/import \{ on \} from '@ember\/modifier';/);
  });

  it('maps @args, component arguments and HTML attributes', () => {
    const code = gts(`
      component Child(@label: string, @onPick: (v: string) => void) {
        <template><button class="c" {on "click" () => @onPick(@label)} ...attributes>{@label}</button></template>
      }
      export default component App() {
        source picked := ''
        <template><Child @label="Hi" class="x" @onPick={(v: string) => { picked := v }} /></template>
      }
    `);
    expect(code).toContain('Args: { label: string; onPick: (v: string) => void };');
    expect(code).toContain('Element: HTMLElementTagNameMap["button"];');
    expect(code).toContain('{{@label}}');
    expect(code).toContain('this.args.onPick(this.args.label)');
    expect(code).toContain('<Child @label="Hi" class="x" @onPick={{this.__e1}} />');
  });

  it('interpolates attribute strings', () => {
    const code = gts(comp(`  source on := true\n<p class="a {on ? 'b' : 'c'} d" title="t">x</p>`));
    expect(code).toContain('<p class="a {{this.__e1}} d" title="t">x</p>');
  });

  it('renders {yield} and declares the block', () => {
    const code = gts('export default component Card(@title: string) {\n  <template><div>{yield}</div></template>\n}');
    expect(code).toContain('<div>{{yield}}</div>');
    expect(code).toContain('Blocks: { default: [] };');
  });

  it('passes loop locals to helpers and keeps each/else', () => {
    const code = gts(comp(`  source xs := [{ id: 1, n: 'a' }]\n<ul>{#each xs key="id" as |x|}<li class={x.n === 'a' ? 'on' : ''}>{x.n}</li>{else}<li>none</li>{/each}</ul>`));
    expect(code).toContain('{{#each this.xs key="id" as |x|}}<li class={{this.__e1 x}}>{{x.n}}</li>{{else}}<li>none</li>{{/each}}');
    expect(code).toContain("__e1 = (x: (NonNullable<App['xs']> extends Iterable<infer U> ? U : any)) => x.n === 'a' ? 'on' : '';");
  });

  it('uses JavaScript truthiness for if and unless', () => {
    const code = gts(comp('  source xs := []\n<div>{#if xs}<p>yes</p>{/if}{#unless xs.length}<p>none</p>{/unless}</div>'));
    expect(code).toContain('{{#if (truthy this.xs)}}');
    expect(code).toContain('return !(this.xs.length);');
  });

  it('emits string literals as template literals', () => {
    const code = gts(comp('<p title={"a"}>a {"b"}</p>'));
    expect(code).toContain('<p title={{"a"}}>a {{"b"}}</p>');
  });

  it('lowers an await on request() to a store request with reload support', () => {
    const code = gts(comp('  user = await request(findRecord("user", @id))\n<button {on "click" () => refresh(user)}>r</button>', "import { findRecord } from '@warp-drive/utilities/json-api'"));
    expect(code).toContain('@service declare store: Store;');
    expect(code).toContain('__request(this.store, this.__user_v, findRecord("user", this.args.id))');
    expect(code).toContain('__refresh_user = () => {');
    expect(code).toContain('__e1 = () => this.__refresh_user();');
  });

  it('lowers mutations to runtime helpers that take the store', () => {
    const code = gts(comp('  action add() {\n    await create("todo", { title: "x" })\n  }\n<button {on "click" () => add()}>+</button>'));
    expect(code).toContain('add = __action(this, "add", async (__t: Transaction) => {');
    expect(code).toContain('await __t.step(__create(this.store, "todo", { title: "x" }))');
    expect(code).toMatch(/create as __create/);
  });

  it('keeps module-level functions and constants', () => {
    const code = gts('const LIMIT = 3\nfn clamp(n: number): number => Math.min(n, LIMIT)\nexport default component A() {\n  source n := 5\n  <template><p>{clamp(n)}</p></template>\n}');
    expect(code).toContain('function clamp(n: number): number {\n  return Math.min(n, LIMIT);\n}');
    expect(code).toContain('const LIMIT = 3;');
  });

  it('refuses I/O inside a pure function', () => {
    expect(codes('fn f() => fetch("/x")\nexport default component A() { <template /> }'.replace('<template />', '<template><p /></template>'))).toContain('IO_IN_DERIVATION');
  });
});

describe('optimistic updates', () => {
  const head = "import { query } from '@warp-drive/utilities/json-api'\ntype T = { id: string; done: boolean }";
  const base = "  source n := 0\n  todos: T[] = await request(query('todo', {}))\n";

  it('lowers guesses on sources, loaded data and record fields', () => {
    const code = gts(
      comp(
        `${base}  action go(todo: T) {\n    guess n := n + 1\n    guess todos := todos.filter((t) => t !== todo)\n    guess todo.done := !todo.done\n    await save(todo, { done: todo.done })\n  }\n<p />`,
        head,
      ),
    );
    expect(code).toContain('go = __action(this, "go", async (__t: Transaction, todo: T) => {');
    expect(code).toContain('__t.source(this, "n", this.n + 1)');
    expect(code).toContain('__t.binding(this, "todos", () => this.__todos_q, this.todos.filter((t) => t !== todo))');
    expect(code).toContain('__guessField(__t, this.store, todo, "done", !todo.done)');
    expect(code).toContain("return __guessed(this, \"todos\", () => __value(this.__todos_s, 'request'));");
  });

  it('allows a guess on a record passed as an argument', () => {
    const code = gts(comp(`  action go() {\n    guess @todo.done := true\n  }\n<p />`).replace('@onSave: () => void', '@todo: T'));
    expect(code).toContain('__guessField(__t, this.store, this.args.todo, "done", true)');
  });

  it('exposes pending(action) and failure(action) to the view', () => {
    const code = gts(comp(`  action go() {}\n<button disabled={pending(go)}>{failure(go)?.message}</button>`));
    expect(code).toContain('__actionPending(this, "go")');
    expect(code).toContain('__actionFailure(this, "go")?.message');
  });

  const refused: [string, string][] = [
    ['GUESS_OUTSIDE_ACTION', `${base}<button {on "click" () => { guess n := 1 }} />`],
    ['GUESS_TARGET', `${base}  d = n * 2\n  action go() { guess d := 1 }\n<p />`],
    ['MEMBER_WRITE', `  source s := { a: 1 }\n  action go() { guess s.a := 2 }\n<p />`],
    ['GUESS_SYNTAX', `${base}  action go() { guess n }\n<p />`],
    ['ACTION_STATE_TARGET', `${base}<p>{pending(n)}</p>`],
  ];
  for (const [code, body] of refused) {
    it(`refuses ${code}`, () => expect(codes(comp(body, head))).toContain(code));
  }
});

describe('routing', () => {
  it('lowers router built-ins and {outlet}', () => {
    const code = gts(
      comp(`  here = isActive('posts')\n  action go() {\n    await navigate('posts.show', '1')\n  }\n<nav><a href={urlFor('posts')} class={here ? 'on' : ''}>Posts</a></nav>{outlet}`),
    );
    expect(code).toContain("@service('router') declare router: RouterService;");
    expect(code).toContain("import type RouterService from '@ember/routing/router-service';");
    expect(code).toContain("__isActive(this.router, 'posts')");
    expect(code).toContain("__urlFor(this.router, 'posts')");
    expect(code).toContain("await __t.step(__navigate(this.router, 'posts.show', '1'))");
    expect(code).toContain('{{outlet}}');
  });

  it('treats navigate() as I/O', () => {
    expect(codes(comp(`  x = navigate('posts')\n<p />`))).toContain('IO_IN_DERIVATION');
  });

  it('makes an action wait for the loaded data it reads', () => {
    const code = gts(
      comp(
        `  posts: T[] = await request(query('post', {}))\n  first = posts[0]\n  action open() {\n    await navigate('post', first.id)\n  }\n<p />`,
        "import { query } from '@warp-drive/utilities/json-api'\ntype T = { id: string }",
      ),
    );
    expect(code).toContain('}, () => [this.__posts_q]);');
  });
});

describe('state machines (XState)', () => {
  const config = "{ initial: 'off', states: { off: { on: { toggle: { target: 'on' } } }, on: { on: { toggle: { target: 'off' } } } } }";

  it('runs a config literal as an actor per component, with reactive reads', () => {
    const code = gts(comp(`  machine light = ${config}\n  isOn = light.matches('on')\n<button {on "click" () => light.send('toggle')}>{isOn ? 'On' : 'Off'} {light.value}</button>`));
    expect(code).toContain("import { machine as __machine } from '@emberscript/runtime/xstate';");
    expect(code).toContain("import { createMachine as __createMachine } from 'xstate';");
    expect(code).toContain("light = __machine(this, __createMachine({ initial: 'off'");
    expect(code).toContain("return this.light.matches('on');");
    expect(code).toContain("__e1 = () => this.light.send('toggle');");
    expect(code).toContain('{{this.light.value}}');
  });

  it('accepts existing machine logic', () => {
    const code = gts(comp('  machine light = lightMachine\n<p>{light.value}</p>', "import { lightMachine } from './light.js'"));
    expect(code).toContain('light = __machine(this, lightMachine);');
    expect(code).not.toContain('createMachine');
  });

  it('treats send() as I/O and the machine as read-only', () => {
    expect(codes(comp(`  machine light = ${config}\n  x = light.send('toggle')\n<p />`))).toContain('IO_IN_DERIVATION');
    expect(codes(comp(`  machine light = ${config}\n<button {on "click" () => { light := null }} />`))).toContain('WRITE_TO_NON_SOURCE');
  });

  it('does not need loading or error boundaries', () => {
    expect(codes(comp(`  machine light = ${config}\n<p>{light.context}</p>`))).toEqual([]);
  });
});

describe('services, linked sources, debouncing, forms and named blocks', () => {
  it('injects services, including under another local name', () => {
    const code = gts(comp(`  service trpc: TrpcService\n  service routing: RouterService = 'router'\n  action go() {\n    await trpc.save()\n    routing.refresh()\n  }\n<p />`, "import type TrpcService from './trpc'\nimport type RouterService from '@ember/routing/router-service'"));
    expect(code).toContain('@service declare trpc: TrpcService;');
    expect(code).toContain('@service("router") declare routing: RouterService;');
    expect(code).toContain('await __t.step(this.trpc.save())');
    expect(code).toContain('this.routing.refresh()');
  });

  it('treats service calls as I/O except as an awaited value', () => {
    expect(codes(comp('  service trpc: any\n  x = trpc.load()\n<p>{x}</p>'))).toContain('IO_IN_DERIVATION');
    const code = gts(comp('  service trpc: any\n  x = await trpc.load(@id) catch => null\n{#await}<p>{x}</p>{/await}'));
    expect(code).toContain('(this.__x_v, this.trpc.load(this.args.id))');
  });

  it('links a source to a value, so it follows the value until written', () => {
    const code = gts(comp('  source status: string = @id\n<button {on "click" () => { status := "x" }}>{status}</button>'));
    expect(code).toContain('__s_status = __linked<string>(() => this.args.id);');
    expect(code).toContain("set status(value: this['__s_status']['value']) { this.__s_status.value = value; }");
  });

  it('debounces a value', () => {
    const code = gts(comp("  source q := ''\n  search = debounced(q.trim(), 200)\n<p>{search}</p>"));
    expect(code).toMatch(/__debounced\(this, "debounced@\d+", this\.q\.trim\(\), 200\)/);
  });

  it('handles an action failure with catch', () => {
    const code = gts(comp('  service toast: any\n  action save() {\n    await fetch("/x")\n  } catch (e) {\n    toast.show(e.message)\n  }\n<p />'));
    expect(code).toContain('}, undefined, async (e: any) => {');
    expect(code).toContain('this.toast.show(e.message)');
  });

  it('passes FormData to an action used as a submit handler', () => {
    const code = gts(comp('  action save(data: FormData) {}\n<form {on "submit" save}><button type="submit">Go</button></form>'));
    expect(code).toContain('__e1 = __submit(this.save);');
    expect(code).toContain('<form {{on "submit" this.__e1}}>');
  });

  it('passes named blocks and block params through, and yields to named blocks', () => {
    const code = gts(`
      component Panel(@title: string) {
        <template><section><header>{yield to="icon"}</header>{yield}</section></template>
      }
      export default component App() {
        <template><Panel @title="x" as |p|><:icon><b>!</b></:icon></Panel></template>
      }
    `);
    expect(code).toContain('Blocks: { icon: []; default: [] };');
    expect(code).toContain('{{yield to="icon"}}');
    expect(code).toContain('<Panel @title="x" as |p|><:icon><b>!</b></:icon></Panel>');
  });

  it('allows modifiers on components (they apply to ...attributes)', () => {
    const code = gts(`
      component Btn() { <template><button ...attributes>{yield}</button></template> }
      export default component App() { <template><Btn {on "click" () => console.log(1)}>x</Btn></template> }
    `);
    expect(code).toContain('<Btn {{on "click" this.__e1}}>x</Btn>');
  });

  it('keeps type narrowing for typed conditions', () => {
    const code = gts(comp('<p>{#if @id}{@id.length}{/if}</p>'));
    expect(code).toContain('{{#if @id}}');
  });
});

describe('concurrency', () => {
  it('compiles a policy and makes each await a cancellation point', () => {
    const code = gts(comp(`  source q := ''\n  action search() restartable {\n    await sleep(300)\n    await fetch('/s?q=' + q, { signal })\n  }\n<p />`));
    expect(code).toContain('await __t.step(__sleep(300))');
    expect(code).toContain("await __t.step(fetch('/s?q=' + this.q, { signal: __t.signal }))");
    expect(code).toContain('}, undefined, undefined, "restartable");');
  });

  it('refuses unknown policies and signal outside actions', () => {
    expect(codes(comp('  action go() sometimes {}\n<p />'))).toEqual(['ACTION_POLICY']);
    expect(codes(comp('  x = signal\n<p />'))).toContain('SIGNAL_OUTSIDE_ACTION');
    expect(codes(comp('  x = sleep(5)\n<p />'))).toContain('IO_IN_DERIVATION');
  });
});

describe('everything Ember can express', () => {
  it('passes raw Glimmer through with names resolved', () => {
    const code = gts(comp(`  source n := 1\n<p>{{if n "some" "none"}} <b {{tooltip n placement="top"}} title={{concat "#" n}}>x</b> {{page-title "Home"}}</p>`));
    expect(code).toContain('{{if this.n "some" "none"}}');
    expect(code).toContain('<b title={{concat "#" this.n}} {{tooltip this.n placement="top"}}>');
    expect(code).toContain('{{page-title "Home"}}');
  });

  it('keeps raw Glimmer blocks, with .gx markup and block params inside', () => {
    const code = gts(comp(`  source items := [1]\n{{#each-in (hash a=1) as |k v|}}<i>{k}={v} {items.length}</i>{{else}}none{{/each-in}}`));
    expect(code).toContain('{{#each-in (hash a=1) as |k v|}}<i>{{k}}={{v}} {{this.items.length}}</i>{{else}}none{{/each-in}}');
  });

  it('still checks loading data read in raw Glimmer', () => {
    const c = codes(comp('  user = await load()\n<p>{{user.name}}</p>', "import { load } from './api.js'"));
    expect(c).toContain('ASYNC_OUTSIDE_LOADING_BOUNDARY');
  });

  it('supports let, each-in, in-element, yield values and has-block', () => {
    const code = gts(`export default component List<T>(@items: T[], @into: HTMLElement) {
  <template>
    {#if hasBlock("header")}{yield to="header"}{/if}
    {#each @items as |item, i|}{yield item as T, i}{/each}
    {#let @items.length, @items[0] as |count first|}<p>{count}</p>{/let}
    {#each-in { a: 1 } as |key value|}<p>{key}</p>{/each-in}
    {#in-element @into}<p>portal</p>{/in-element}
  </template>
}`);
    expect(code).toContain('interface ListSignature<T> {');
    expect(code).toContain('class List<T> extends Component<ListSignature<T>> {');
    expect(code).toContain("Blocks: { header: []; default: [ReturnType<List<T>['__e1']>, number] };");
    expect(code).toContain('{{#if (has-block "header")}}');
    expect(code).toContain('{{yield (this.__e1 item) i}}');
    expect(code).toMatch(/\{\{#let @items\.length this\.__e\d+ as \|count first\|\}\}/);
    expect(code).toMatch(/\{\{#each-in this\.__e\d+ as \|key value\|\}\}/);
    expect(code).toContain('{{#in-element @into}}<p>portal</p>{{/in-element}}');
  });

  it('invokes yielded, argument and bound components', () => {
    const code = gts(`component Form() { <template>{yield { Field }}</template> }
component Field() { <template><label>{yield}</label></template> }
export default component App(@icon: any) {
  source Picked := Field
  <template><Form as |f|><f.Field>x</f.Field></Form><@icon /><Picked /></template>
}`);
    expect(code).toContain("Blocks: { default: [Form['__e1']] };");
    expect(code).toContain('<Form as |f|><f.Field>x</f.Field></Form><@icon /><this.Picked />');
  });

  it('passes generic modifiers through in Glimmer syntax', () => {
    const code = gts(comp('<input {autofocus} {tooltip "Hi" placement="top"} />', "import { autofocus, tooltip } from './modifiers.js'"));
    expect(code).toContain('<input {{autofocus}} {{tooltip "Hi" placement="top"}}>');
  });

  it('keeps raw class members, and their names are usable', () => {
    const code = gts(comp('  class {\n    @tracked clicks = 0\n    bump = () => { this.clicks++ }\n  }\n<button {on "click" bump}>{clicks}</button>', "import { tracked } from '@glimmer/tracking'"));
    expect(code).toContain('@tracked clicks = 0');
    expect(code).toContain('<button {{on "click" this.bump}}>{{this.clicks}}</button>');
  });

  it('flags the escape hatches in strict mode', () => {
    const r = compile(comp('  class {\n    x = 1\n  }\n<p>{{x}}</p>'), { strict: true });
    expect(r.diagnostics.map((d) => d.code).sort()).toEqual(['RAW_CLASS', 'RAW_GLIMMER']);
  });
});

describe('footgun warnings', () => {
  const warns = (src: string) => compile(src).diagnostics.filter((d) => d.severity === 'warning').map((d) => d.code);
  it('ARG_COPY', () => expect(warns(comp('  source x := @id\n<p>{x}</p>'))).toEqual(['ARG_COPY']));
  it('not for a linked source', () => expect(warns(comp('  source x = @id\n<p>{x}</p>'))).toEqual([]));
  it('UNHANDLED_ACTION_FAILURE', () => {
    expect(warns(comp('  action go() {\n    await fetch("/x")\n  }\n<button {on "click" () => go()} />'))).toEqual(['UNHANDLED_ACTION_FAILURE']);
    expect(warns(comp('  action go() {\n    await fetch("/x")\n  }\n<p>{failure(go)?.message}</p>'))).toEqual([]);
  });
  it('SUBMIT_WITHOUT_POLICY', () => {
    expect(warns(comp('  action save(f: FormData) {}\n<form {on "submit" save} />'))).toEqual(['SUBMIT_WITHOUT_POLICY']);
    expect(warns(comp('  action save(f: FormData) drop {}\n<form {on "submit" save} />'))).toEqual([]);
  });
  it('EFFECT_WRITES_DEP', () => expect(warns(comp('  source n := 0\n  effect (n) { n := n + 1 }\n<p />'))).toEqual(['EFFECT_WRITES_DEP']));
});

describe('bind, await, match and affects', () => {
  const app = (members: string, view: string) => `type S = 'a' | 'b'\nexport default component App() {\n${members}\n  <template>${view}</template>\n}\n`;
  it('{bind} picks the property and event for the element', () => {
    const out = gts(app('  source t := ""\n  source c := false\n  source n := 1\n  source r := "x"\n  source p := "a"', '<input {bind t} /><input type="checkbox" {bind c} /><input type="number" {bind n} /><input type="radio" value="x" {bind r} /><select {bind p}><option value="a">A</option></select>'));
    expect(out).toContain('value={{this.t}} {{on "input"');
    expect(out).toContain('(__e.target as HTMLInputElement).value }');
    expect(out).toContain('checked={{this.c}} {{on "change"');
    expect(out).toContain('.valueAsNumber');
    expect(out).toContain('this.r === "x"');
    expect(out).toMatch(/<select \{\{setValue this\.p\}\} \{\{on "change"/);
  });
  it('{bind} writes like any handler: only sources', () => {
    expect(codes(app('  x = 1', '<input {bind x} />'))).toContain('WRITE_TO_NON_SOURCE');
    expect(codes(app('  source x := ""', '<input value="a" {bind x} />'))).toContain('BIND_CONFLICT');
    expect(codes(app('  source x := ""', '<input type="radio" {bind x} />'))).toContain('BIND_RADIO');
  });
  it('{#await} is a loading boundary inside an error boundary', () => {
    const src = app('  u = await fetch("/u")', '{#await}<p>{u.status}</p>{else loading}<p>…</p>{else error as |e|}<p>{e.message}</p>{/await}');
    expect(codes(src)).toEqual([]);
    const out = gts(src);
    expect(out).toMatch(/\{\{#if this\.__error\d+\}\}\{\{#let this\.__error\d+ as \|e\|\}\}<p>\{\{e\.message\}\}<\/p>\{\{\/let\}\}\{\{else\}\}\{\{#if this\.__pending\d+\}\}<p>…<\/p>\{\{else\}\}/);
    // Without {else error}, failures still need handling.
    expect(codes(app('  u = await fetch("/u")', '{#await}<p>{u.status}</p>{/await}'))).toContain('UNHANDLED_FAILURE');
  });
  it('{#loading} and {#errored} are removed, and gx fix rewrites them', () => {
    const old = app('  u = await fetch("/u")', '\n{#errored}\n  {#loading}\n    <p>{u.status}</p>\n  {else}\n    <p>…</p>\n  {/loading}\n{else as |e|}\n  <p>{e.message}</p>\n{/errored}');
    expect(codes(old)).toEqual(['BLOCK_REMOVED']);
    const fixed = fixAll(old).source;
    expect(codes(fixed)).toEqual([]);
    expect(fixed).toContain('{#await}\n  <p>{u.status}</p>\n{else loading}\n  <p>…</p>\n{else error as |e|}\n  <p>{e.message}</p>\n{/await}');
    // Alone, each becomes an {#await} with the one fallback.
    expect(fixAll(app('  u = await fetch("/u") catch => null', '{#loading}<p>{u}</p>{else}…{/loading}')).source).toContain('{#await}<p>{u}</p>{else loading}…{/await}');
  });
  it('{#match} lowers to if/else-if and checks exhaustiveness', () => {
    const out = gts(app('  source s: S := "a"', '{#match s}{when "a"}A{when "b"}B{/match}'));
    expect(out).toContain('{{#if this.__e');
    expect(out).toContain('const __missingCase: never = __v;');
    expect(gts(app('  source s: S := "a"', '{#match s}{when "a"}A{else}other{/match}'))).not.toContain('__missingCase');
    expect(codes(app('  source s: S := "a"', '{#match s}<p />{when "a"}A{/match}'))).toContain('MATCH_SYNTAX');
  });
  it('affects refreshes loaded values when the action succeeds', () => {
    const out = gts(app('  u = await fetch("/u") catch => null\n  action go() drop affects u {\n    await fetch("/x")\n  } catch {}', '<button {on "click" () => go()} />'));
    expect(out).toContain('__t.onCommit(() => { this.__refresh_u(); });');
    expect(out).toContain('"drop"');
    expect(codes(app('  source u := 1\n  action go() affects u {}', '<p />'))).toContain('AFFECTS_TARGET');
  });
});

describe('gx fix', () => {
  const fixed = (src: string) => fixAll(src).source;
  it('rewrites assignment operators to :=', () => {
    expect(fixed(comp('  source n := 0\n<button {on "click" () => { n += 2 }} />'))).toContain('n := n + 2');
    expect(fixed(comp('  source n := 0\n<button {on "click" () => { n++ }} />'))).toContain('n := n + 1');
    expect(fixed(comp('  source n := 0\n  action f() {\n    n = 3\n  }\n<p />'))).toContain('n := 3');
    expect(fixed(comp('  source n := 0\n<button {on "click" () => { n *= a + 1 }} />'))).toContain('n := n * (a + 1)');
  });
  it('follows arguments, adds drop, and uses {on}', () => {
    expect(fixed(comp('  source x := @id\n<p>{x}</p>'))).toContain('source x = @id');
    expect(fixed(comp('  action save(f: FormData) {}\n<form {on "submit" save} />'))).toContain('action save(f: FormData) drop {}');
    expect(fixed(comp('<button onClick={() => @onSave()} />'))).toContain('<button {on "click" () => @onSave()} />');
  });
  it('leaves the source compiling cleanly', () => {
    const r = fixAll(comp('  source x := @id\n  action save(f: FormData) {\n    x = "a"\n  }\n<form {on "submit" save}><button onClick={() => { x += "!" }} /></form>'));
    expect(compile(r.source).diagnostics).toEqual([]);
    expect(r.fixed.map((f) => f.code).sort()).toEqual(['ARG_COPY', 'ASSIGNMENT_OPERATOR', 'ASSIGNMENT_OPERATOR', 'EVENT_ATTRIBUTE', 'SUBMIT_WITHOUT_POLICY']);
  });
});

describe('source maps', () => {
  const B = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  /** For each generated line, the 1-based source line it maps to (0 = none). */
  const lines = (src: string) => {
    const r = compile(src, { filename: 'x.gx' });
    let line = 0;
    return r.map!.mappings.split(';').map((seg) => {
      if (!seg) return 0;
      const vals: number[] = [];
      let v = 0;
      let sh = 0;
      for (const c of seg) {
        const d = B.indexOf(c);
        v += (d & 31) << sh;
        if (d & 32) sh += 5;
        else {
          vals.push(v & 1 ? -(v >> 1) : v >> 1);
          v = 0;
          sh = 0;
        }
      }
      line += vals[2];
      return line + 1;
    });
  };
  const src = 'export default component A() {\n  source n := 0\n  u = await fetch("/u") catch => null\n  action go() {\n    n := n + 1\n    await fetch("/x")\n  } catch {}\n  <template>\n    {#await}\n      <p>{n} {u?.status}</p>\n    {else loading}\n      <p>wait</p>\n    {/await}\n    <button {on "click" () => go()}>Go</button>\n  </template>\n}\n';
  it('maps members, action bodies and template lines to their .gx lines', () => {
    const r = compile(src, { filename: 'x.gx' });
    expect(r.map!.sources).toEqual(['x.gx']);
    expect(r.map!.sourcesContent).toEqual([src]);
    const gen = r.code.split('\n');
    const at = (needle: string) => lines(src)[gen.findIndex((l) => l.includes(needle))];
    expect(at('@tracked n = 0')).toBe(2);
    expect(at('this.n = this.n + 1')).toBe(5);
    expect(at('fetch("/x")')).toBe(6);
    expect(at('<p>wait</p>')).toBe(12);
    expect(at('<p>{{this.n}}')).toBe(10);
    expect(at('Go</button>')).toBe(14);
  });
});

describe('gx fmt', () => {
  const all = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? all(join(dir, e.name)) : e.name.endsWith('.gx') ? [join(dir, e.name)] : []));
  const files = all(EXAMPLES);

  it('leaves the (formatted) examples as they are', () => {
    for (const f of files) expect(format(readFileSync(f, 'utf8')).changed, f).toBe(false);
  });

  it('restores the indentation of every example from scratch', () => {
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      const flat = src.replace(/^[ \t]+/gm, '');
      const r = format(flat);
      expect(r.skipped, f).toBeUndefined();
      const a = src.split('\n');
      const b = r.source.split('\n');
      // Only lines inside multi-line attribute values are left alone.
      const differing = a.filter((l, i) => l !== b[i]);
      expect(differing.every((l) => /^\s*\{[^}]*\}"\s*$/.test(l) || /^\s+[\w-]+.*"$/.test(l)), `${f}: ${differing.join(' | ')}`).toBe(true);
    }
  });

  it('is idempotent, trims trailing space and collapses blank lines', () => {
    const messy = 'export default component A() {   \n\n\n      source n := 0\n<template>\n<p>\n{n}\n</p>\n</template>\n}\n\n\n';
    const once = format(messy).source;
    expect(once).toBe('export default component A() {\n\n  source n := 0\n  <template>\n    <p>\n      {n}\n    </p>\n  </template>\n}\n');
    expect(format(once).changed).toBe(false);
  });

  it('keeps template literals and strings exactly', () => {
    const src = 'fn f(): string => `a\n      b`\nexport default component A() {\n  <template>{f()}</template>\n}\n';
    expect(format(src).source).toContain('`a\n      b`');
  });
});

describe('nonEmpty', () => {
  it('is a helper call in the template, so Glint narrows', () => {
    const out = gts(comp('  source xs: string[] := []\n{#if nonEmpty(xs)}<p>{xs[0]}</p>{/if}'));
    expect(out).toContain('{{#if (nonEmpty this.xs)}}');
    expect(out).toMatch(/import \{[^}]*\bnonEmpty\b[^}]*\} from '@emberscript\/runtime'/);
  });
  it('works in code too', () => {
    expect(gts(comp('  source xs: string[] := []\n  some = nonEmpty(xs)\n<p>{some}</p>'))).toContain('nonEmpty(this.xs)');
  });
});

describe('loops over module values', () => {
  it('type the loop variable from the value (and terminate)', () => {
    const out = gts("const ITEMS = [{ name: 'a' }]\nexport default component A() {\n  <template>{#each ITEMS as |i|}<b>{i.name.toUpperCase()}</b>{/each}</template>\n}\n");
    expect(out).toContain('(NonNullable<typeof ITEMS> extends Iterable<infer U> ? U : any)');
  });
});

describe('argument defaults', () => {
  const src = "type Size = 'sm' | 'md'\nexport default component B(@label: string, @size: Size = 'md', @tags: string[] = [], @id: string = `b-${@label}`) {\n  c = `b-${@size}`\n  <template><b id={@id} class={c}>{@tags.length}</b></template>\n}\n";
  it('reads go through a cached getter, typed as the argument', () => {
    const out = gts(src);
    expect(out).toContain("@cached get __arg_size(): NonNullable<BSignature['Args']['size']> {\n    return this.args.size ?? 'md';");
    expect(out).toContain('return this.args.tags ?? [];');
    expect(out).toContain('return this.args.id ?? (`b-${this.args.label}`);');
    expect(out).toContain('`b-${this.__arg_size}`');
    expect(out).toContain('id={{this.__arg_id}}');
    expect(out).toContain('{{this.__arg_tags.length}}');
  });
  it('makes the argument optional for callers', () => {
    expect(gts(src)).toContain("Args: { label: string; size?: Size; tags?: string[]; id?: string };");
  });
  it("a default can't read its own argument", () => {
    expect(codes('export default component B(@n: number = @n + 1) {\n  <template>{@n}</template>\n}\n')).toContain('ARG_DEFAULT_SELF');
  });
  it('types with `=>` and generics still parse', () => {
    const out = gts('export default component B(@f: (x: number) => number = (x) => x * 2, @m: Map<string, number> = new Map()) {\n  <template>{@f(1)}{@m.size}</template>\n}\n');
    expect(out).toContain('return this.args.f ?? ((x) => x * 2);');
    expect(out).toContain('Args: { f?: (x: number) => number; m?: Map<string, number> };');
  });
});

describe('cells and resources', () => {
  it('a top-level source is a shared cell', () => {
    const out = gts("export source n := 0\nexport default component A() {\n  <template><button {on \"click\" () => { n := n + 1 }}>{n}</button></template>\n}\n");
    expect(out).toContain('export const n = __cell(0);');
    expect(out).toContain('n.value = n.value + 1');
    expect(out).toContain('{{n.value}}');
  });
  it('cells are written in actions and handlers only', () => {
    expect(codes('source n := 0\nexport default component A() {\n  m = (n := 1)\n  <template>{m}</template>\n}\n')).toContain('WRITE_OUTSIDE_ACTION');
    expect(codes('source n := { a: 1 }\nexport default component A() {\n  action f() { n.a := 2 }\n  <template><p /></template>\n}\n')).toContain('MEMBER_WRITE');
  });
  it('a resource compiles to a class with __run and no template', () => {
    const out = gts('resource Tick(@ms: number) {\n  source n := 0\n  effect (@ms) {\n    const id = setInterval(() => { n := n + 1 }, @ms)\n    return () => clearInterval(id)\n  }\n  value = n\n}\nexport default component A() {\n  t = use(Tick, { ms: 10 })\n  <template>{t}</template>\n}\n');
    expect(out).toContain('class Tick extends __Resource<{ ms: number }>');
    expect(out).toMatch(/__run\(\) \{\s*this\.__effect1;\s*return this\.value;/);
    expect(out).toContain('__use(this, "use@');
    expect(out).toContain('Tick, () => ({ ms: 10 })');
    expect(out).not.toMatch(/class Tick[^]*<template>[^]*class A/);
  });
  it('RESOURCE_VALUE and RESOURCE_TEMPLATE', () => {
    expect(codes('resource R() {\n  source n := 0\n}\n')).toContain('RESOURCE_VALUE');
    expect(codes('resource R() {\n  value = 1\n  <template><p /></template>\n}\n')).toContain('RESOURCE_TEMPLATE');
  });
});

describe('scoped styles', () => {
  const src = 'export default component Card() {\n  <template>\n    <div class="card"><h3>Hi</h3></div>\n    <style>\n      .card h3 { color: red; }\n    </style>\n  </template>\n}';

  it('emits <style scoped> for ember-scoped-css in the .gts target', () => {
    expect(gts(src)).toContain('<style scoped>');
  });

  it('scopes selectors and elements itself in the runtime target', () => {
    const { code } = compile(src, { target: 'runtime' });
    const cls = /gx-[a-z0-9]+/.exec(code)![0];
    expect(code).toContain(`<div class=\\"card ${cls}\\"><h3 class=\\"${cls}\\">Hi</h3></div>`);
    expect(code).toContain(`.card.${cls} h3.${cls} { color: red; }`);
  });

  it('leaves <style global> alone', () => {
    const code = gts(src.replace('<style>', '<style global>'));
    expect(code).toContain('<style>\n');
    expect(code).not.toContain('scoped');
  });

  it('requires scoped styles at the top level of the template', () => {
    expect(codes('export default component A() {\n  <template><div><style>p {}</style></div></template>\n}')).toContain('STYLE_PLACEMENT');
  });

  it('rewrites selector lists, combinators, pseudo-elements, at-rules and :global()', () => {
    const out = scopeCss(
      'a, .b > c:hover::before { x: 1 }\n@media (min-width: 1px) { .d + .e ~ f { y: 2 } }\n@keyframes k { from { z: 0 } }\n.g :global(.h) { }',
      's',
    );
    expect(out).toContain('a.s, .b.s > c:hover.s::before { x: 1 }');
    expect(out).toContain('.d.s + .e.s ~ f.s { y: 2 }');
    expect(out).toContain('@keyframes k { from { z: 0 } }');
    expect(out).toContain('.g.s .h { }');
  });
});

describe('code generation (runtime)', () => {
  it('uses runtime cells and the runtime template compiler', () => {
    const { code } = compile(comp('  source count: number := 0\n<p>{count}</p>'), { target: 'runtime' });
    expect(code).toContain('__s_count = __cell(0);');
    expect(code).toContain('__template("<p>{{this.count}}</p>"');
    expect(code).toContain('__exports.default = App;');
    expect(code).not.toContain(': number');
  });
});

describe('stripTypes', () => {
  it('removes annotations, casts, type declarations and type-only imports', () => {
    const out = stripTypes(
      [
        "import type { A } from './a';",
        'type B = { x: number };',
        'interface C { y: string }',
        'const f = <T,>(a: T, b?: number): T => (a as T)!;',
        'class K<T> extends Base<T> { declare z: number; w: string = "w"; m(x: T): void {} }',
        'const n = g<string>(1) satisfies unknown;',
      ].join('\n'),
    );
    expect(() => parse(out, { sourceType: 'module' })).not.toThrow();
    expect(out).not.toMatch(/\btype\b|interface|: number|: string|: T|as T|satisfies|declare/);
  });
});
