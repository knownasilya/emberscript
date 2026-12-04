import { describe, expect, it } from 'vitest';
import { compile } from '../src/index.js';
import { buildRouteMap } from '../src/route-files.js';

const route = (body: string, head = '', urlPart = "url '/users/:user_id'") =>
  `import { findRecord, query } from '@warp-drive/utilities/json-api'\ntype User = { id: string; teamId: string }\n${head}\nexport default route UserShow ${urlPart} {\n${body}\n  <template><h1>{user.id}</h1></template>\n}\n`;

const codes = (src: string) => compile(src).diagnostics.map((d) => d.code);

describe('routes', () => {
  const base = route(`  load {\n    user: User = findRecord('user', params.user_id)\n    team: any = findRecord('team', user.teamId)\n  }\n  defer {\n    posts: any[] = query('post', { author: user.id })\n  }`);

  it('compiles a page, a route class, and a model type', () => {
    const r = compile(base);
    expect(r.diagnostics).toEqual([]);
    expect(r.code).toContain('export interface UserShowModel');
    expect(r.code).toContain('posts: Promise<any[]>;');
    expect(r.code).toContain('Args: { model: UserShowModel }');
    expect(r.files?.route).toContain('export default class UserShowRoute extends Route');
    expect(r.files?.controller).toBeUndefined();
  });

  it('starts each entry once what it reads has arrived', () => {
    const route = compile(base).files!.route!;
    expect(route).toContain(`const user = plan.entry<User>("user", "load", [], async (_ctx) => findRecord('user', params.user_id)`);
    expect(route).toContain(`const team = plan.entry<any>("team", "load", [user], async (_ctx, user: User) =>`);
    expect(route).toContain(`const posts = plan.entry<any[]>("posts", "defer", [user]`);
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
    expect(codes(route(`  load {\n    team: any = findRecord('team', user.teamId)\n    user: User = findRecord('user', params.user_id)\n  }`))).toContain('LOAD_ORDER');
    expect(codes(route(`  load {\n    user: User = findRecord('user', stats.id)\n  }\n  defer {\n    stats: any = findRecord('stats', params.user_id)\n  }`))).toContain('LOAD_READS_DEFER');
  });

  it('implies the request', () => {
    expect(codes(route(`  load {\n    user: User = request(findRecord('user', params.user_id))\n  }`))).toContain('LOAD_REQUEST_IMPLIED');
  });

  it('turns cache words and catch into options', () => {
    const r = compile(route(`  load {\n    user: User = fresh findRecord('user', params.user_id)\n    team: any = background findRecord('team', user.teamId) catch => null\n  }`));
    expect(r.files!.route).toContain('{ kind: "request", cache: "fresh" }');
    expect(r.files!.route).toContain('{ kind: "request", cache: "background", fallback: (_error: any) => (null) }');
  });

  it('types and validates the URL', () => {
    const r = compile(route(`  load {\n    user: User = findRecord('user', params.user_id)\n    posts: any[] = query('post', { page: query.page })\n  }`, '', `url '/users/:user_id' (query { tab: 'posts' | 'about' = 'posts', page: number = 1 })`));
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

describe('route values, parents and notFound', () => {
  const child = (body: string, name = 'guard.browse.profile') =>
    compile(`import { findRecord } from '@warp-drive/utilities/json-api'\ntype P = { id: string }\nexport default route Profile url '/profile/:profile_id' {\n${body}\n  <template>x</template>\n}\n`, { routeName: name });

  it('computes values from parents without a request', () => {
    const r = child(`  load {\n    kid: P = parent('guard.browse').child\n    p: P = findRecord('profile', params.profile_id)\n  }`);
    expect(r.diagnostics).toEqual([]);
    expect(r.files!.route).toContain(`parent('guard.browse').child, { kind: "value" }`);
    expect(r.files!.route).toContain('const parent = <N extends keyof __RouteModels>(name: N): __RouteModels[N]');
    expect(r.files!.route).toContain(`"guard.browse.profile": { kid: P; p: P }`);
  });

  it('fails with notFound', () => {
    const r = child(`  load {\n    kid: P = parent('guard.browse').list.find((c: P) => c.id === params.profile_id) ?? notFound('nope')\n  }`);
    expect(r.diagnostics).toEqual([]);
    expect(r.files!.route).toContain("?? notFound('nope')");
    expect(r.files!.route).toContain('const notFound = __notFound;');
  });

  it('only reads ancestors', () => {
    expect(child(`  load {\n    x: any = parent('guard.invites').x\n  }`).diagnostics.map((d) => d.code)).toEqual(['PARENT_NOT_ANCESTOR']);
    expect(child(`  load {\n    x: any = parent('application').x\n  }`).diagnostics).toEqual([]);
  });

  it('refuses I/O and cache words on values', () => {
    const io = child(`  load {\n    x: any = fetch('/x')\n  }`).diagnostics.map((d) => d.code);
    expect(io).toContain('LOAD_VALUE_IO');
    expect(child(`  load {\n    x: any = fresh parent('guard').x\n  }`).diagnostics.map((d) => d.code)).toEqual(['LOAD_CACHE_ON_VALUE']);
  });

  it('does not ask for a signal when nothing awaited does I/O', () => {
    expect(child(`  load {\n    x: string = await Promise.resolve(params.profile_id)\n  }`).diagnostics).toEqual([]);
  });
});

describe('the route map', () => {
  const r = (name: string, url: string) => ({ name, url, file: `${name}.gx` });

  it('nests routes by name and takes paths from their URLs', () => {
    const { code, problems } = buildRouteMap([
      r('guard', '/guard'),
      r('guard.index', '/'),
      r('guard.invites', '/invites'),
      r('guard.browse', '/browse/:child_id'),
      r('guard.browse.index', '/'),
      r('guard.browse.profile', '/profile/:profile_id'),
    ]);
    expect(problems).toEqual([]);
    expect(code).toContain(
      [
        '  this.route("guard", function () {',
        '    this.route("browse", { path: "/browse/:child_id" }, function () {',
        '      this.route("profile", { path: "/profile/:profile_id" });',
        '    });',
        '    this.route("invites");',
        '  });',
      ].join('\n'),
    );
  });

  it('refuses URLs that clash', () => {
    const { problems } = buildRouteMap([r('a', '/a'), r('a.x', '/:id'), r('a.y', '/:slug'), r('a.x.z', '/z/:id')]);
    expect(problems.join('\n')).toContain('both have the URL `/:slug`');
    expect(problems.join('\n')).toContain('`:id` is already a param of a parent route');
    expect(buildRouteMap([r('a.index', '/home')]).problems.join()).toContain("must be `url '/'`");
    expect(buildRouteMap([r('a', 'a')]).problems.join()).toContain('must start with `/`');
  });

  it('records the URL in the route class', () => {
    const out = compile(`export default route A url '/a/:id' {\n  <template>x</template>\n}\n`);
    expect(out.files!.route).toContain('export const url = "/a/:id";');
  });
});

describe('route decisions', () => {
  it('requires types on entries', () => {
    expect(codes(route(`  load {\n    user = findRecord('user', params.user_id)\n  }`))).toEqual(['LOAD_TYPE_REQUIRED']);
  });

  it('defaults the url', () => {
    const src = `export default route A {\n  <template>x</template>\n}\n`;
    expect(compile(src, { routeName: 'guard.invites' }).files!.route).toContain('export const url = "/invites";');
    expect(compile(src, { routeName: 'guard.index' }).files!.route).toContain('export const url = "/";');
  });
});
