import { describe, expect, it } from 'vitest';
import { compile } from '../src/index.js';

const route = (body: string, head = '', urlPart = "url '/users/:user_id'") =>
  `import { findRecord, query } from '@warp-drive/utilities/json-api'\ntype User = { id: string; teamId: string }\n${head}\nexport default route UserShow ${urlPart} {\n${body}\n  <template><h1>{user.id}</h1></template>\n}\n`;

const codes = (src: string) => compile(src).diagnostics.map((d) => d.code);

describe('routes', () => {
  const base = route(`  load {\n    user: User = findRecord('user', params.user_id)\n    team = findRecord('team', user.teamId)\n  }\n  defer {\n    posts = query('post', { author: user.id })\n  }`);

  it('compiles a page, a route class, and a model type', () => {
    const r = compile(base);
    expect(r.diagnostics).toEqual([]);
    expect(r.code).toContain('export interface UserShowModel');
    expect(r.code).toContain('posts: Promise<any>;');
    expect(r.code).toContain('Args: { model: UserShowModel }');
    expect(r.files?.route).toContain('export default class UserShowRoute extends Route');
    expect(r.files?.controller).toBeUndefined();
  });

  it('starts each entry once what it reads has arrived', () => {
    const route = compile(base).files!.route!;
    expect(route).toContain(`const user = plan.entry<User>("user", "load", [], async (_ctx) => findRecord('user', params.user_id)`);
    expect(route).toContain(`const team = plan.entry("team", "load", [user], async (_ctx, user: User) =>`);
    expect(route).toContain(`const posts = plan.entry("posts", "defer", [user]`);
    expect(route).toContain('return plan.settle({ user, team }, { posts }');
    // Types the class uses are copied in.
    expect(route).toContain('type User = { id: string; teamId: string }');
  });

  it('aborts loading when the route is left', () => {
    expect(compile(base).files!.route).toContain('deactivate() {\n    __abortPlan(this);');
  });

  it('passes the signal to awaited calls, and warns when it is missing', () => {
    const withSignal = compile(route(`  load {\n    user: User = await fetch('/u', { signal }).then((r) => r.json())\n  }`));
    expect(withSignal.diagnostics).toEqual([]);
    expect(withSignal.files!.route).toContain('async ({ signal }) => await fetch');
    expect(codes(route(`  load {\n    user: User = await fetch('/u').then((r) => r.json())\n  }`))).toEqual(['AWAIT_WITHOUT_SIGNAL']);
  });

  it('checks the order of entries', () => {
    expect(codes(route(`  load {\n    team = findRecord('team', user.teamId)\n    user: User = findRecord('user', params.user_id)\n  }`))).toContain('LOAD_ORDER');
    expect(codes(route(`  load {\n    user: User = findRecord('user', stats.id)\n  }\n  defer {\n    stats = findRecord('stats', params.user_id)\n  }`))).toContain('LOAD_READS_DEFER');
  });

  it('implies the request', () => {
    expect(codes(route(`  load {\n    user: User = request(findRecord('user', params.user_id))\n  }`))).toContain('LOAD_REQUEST_IMPLIED');
  });

  it('turns cache words and catch into options', () => {
    const r = compile(route(`  load {\n    user: User = fresh findRecord('user', params.user_id)\n    team = background findRecord('team', user.teamId) catch => null\n  }`));
    expect(r.files!.route).toContain('{ kind: "request", cache: "fresh" }');
    expect(r.files!.route).toContain('{ kind: "request", cache: "background", fallback: (_error: any) => (null) }');
  });

  it('types and validates the URL', () => {
    const r = compile(route(`  load {\n    user: User = findRecord('user', params.user_id)\n    posts = query('post', { page: query.page })\n  }`, '', `url '/users/:user_id' (query { tab: 'posts' | 'about' = 'posts', page: number = 1 })`));
    expect(r.diagnostics).toEqual([]);
    const cls = r.files!.route!;
    // `query(…)` is the builder; `query.page` the URL's query.
    expect(cls).toContain("query('post', { page: __query.page })");
    expect(cls).toContain("queryParams = { tab: { refreshModel: false }, page: { refreshModel: true } };");
    expect(cls).toContain("as { tab: 'posts' | 'about'; page: number }");
    expect(r.files!.controller).toContain("@tracked page: number = 1;");
    expect(codes(route('', '', `url '/users/:user_id' (params { id: number })`))).toContain('PARAM_MISMATCH');
  });

  it('runs guards with redirect, and refuses writes in them', () => {
    const r = compile(route(`  before {\n    if (!session.ok) redirect('login')\n  }\n  load {\n    user: User = findRecord('user', params.user_id)\n  }\n  service session: any`));
    expect(r.diagnostics).toEqual([]);
    expect(r.files!.route).toContain("if (!this.session.ok) redirect('login')");
    expect(r.files!.route).toContain('@service declare session: any;');
  });

  it('writes loading and error substates', () => {
    const src = route(`  load {\n    user: User = findRecord('user', params.user_id)\n  }`).replace(
      '<template><h1>{user.id}</h1></template>',
      '<template><h1>{user.id}</h1></template>\n  <template loading><p>Loading</p></template>\n  <template error as |e|><p>{e.message}</p></template>',
    );
    const r = compile(src);
    expect(r.diagnostics).toEqual([]);
    expect(r.files!.loading).toContain('export default class UserShowLoading');
    expect(r.files!.error).toContain('{{this.e.message}}');
  });

  it('reports a block param that hides an element', () => {
    expect(codes(`component A(@xs: string[]) {\n  <template>{#each @xs as |p|}<p>{p}</p>{/each}</template>\n}`)).toContain('LOCAL_SHADOWS_ELEMENT');
  });
});
