/**
 * Routes: `route Name url '…' (params { … }, query { … }) { before / load /
 * after / defer / members / templates }`.
 *
 * A route compiles to up to five Ember files:
 * - the page (`templates/<path>.gts`): a component whose `load` values are
 *   plain (they're loaded before the page renders) and whose `defer` values
 *   are loaded values with boundaries, exactly as in a component;
 * - the route class (`routes/<path>.ts`): `beforeModel`/`model`/`afterModel`,
 *   with `model()` running the loading plan (parallel where independent,
 *   in order where a line reads another, every request with the route's
 *   abort signal);
 * - a controller declaring the query parameters, when there are any;
 * - `<path>-loading.gts` and `<path>-error.gts` for the substate templates.
 */
import { parse as babelParse } from '@babel/parser';
import type { ArgDecl, AwaitMember, ComponentItem, EquationMember, LoadEntry, Member, RouteItem, Src, UrlInput } from './ast.js';
import { IO_GLOBALS, walk, type Binding, type Resolver } from './expr.js';

type Report = (code: string, message: string, start: number, end: number, severity?: 'error' | 'warning') => void;

/** Params read from a URL template: `/posts/:post_id` → `post_id`. */
export function urlParams(url: string): string[] {
  return [...url.matchAll(/:([A-Za-z_$][\w$]*)/g)].map((m) => m[1]);
}

/** The type and validation of one URL input, as runtime data. */
export function inputSpec(input: { type: string }): string {
  const t = input.type.trim();
  const arr = /^(.*)\[\]$/.exec(t);
  const one = (x: string): string => {
    x = x.trim();
    if (x === 'string' || x === 'number' || x === 'boolean') return JSON.stringify(x);
    const parts = x.split('|').map((p) => p.trim());
    if (parts.every((p) => /^(['"]).*\1$/.test(p))) return `{ oneOf: [${parts.join(', ')}] }`;
    return '"any"';
  };
  return arr ? `{ array: ${one(arr[1])} }` : one(t);
}

/**
 * The page component of a route: its `load` values come in as plain values
 * on `@model`, its `defer` values as promises on `@model` (so they get
 * loading and error states), and `params`/`query` as plain values.
 */
export function routePage(item: RouteItem, modelType: string): ComponentItem {
  const synth = (text: string, at: number): Src => ({ text, start: at });
  const members: Member[] = [];
  const at = item.nameSpan.start;
  members.push({ kind: 'equation', name: 'params', type: `${modelType}['__params']`, expr: synth('@model.__params', at), span: item.nameSpan, nameSpan: item.nameSpan, urlInput: true } as EquationMember);
  members.push({ kind: 'equation', name: 'query', type: `${modelType}['__query']`, expr: synth('@model.__query', at), span: item.nameSpan, nameSpan: item.nameSpan, urlInput: true } as EquationMember);
  for (const e of item.load) {
    members.push({ kind: 'equation', name: e.name, type: `${modelType}['${e.name}']`, expr: synth(`@model.${e.name}`, e.nameSpan.start), span: e.span, nameSpan: e.nameSpan } as EquationMember);
  }
  for (const e of item.defer) {
    // The route applied any `catch`, so the promise never rejects: the
    // `catch` here only tells the checker that no error branch is needed.
    members.push({
      kind: 'await',
      name: e.name,
      type: `Awaited<${modelType}['${e.name}']>`,
      expr: synth(`__deferred(@model.${e.name})`, e.nameSpan.start),
      catchParam: null,
      catchExpr: e.catchExpr ? synth('undefined as never', e.nameSpan.start) : null,
      span: e.span,
      nameSpan: e.nameSpan,
    } as AwaitMember);
  }
  members.push(...item.members);
  const args: ArgDecl[] = [{ name: 'model', optional: false, type: modelType, default: null, span: item.nameSpan }];
  return {
    kind: 'component',
    name: item.name,
    exported: item.exported,
    isDefault: item.isDefault,
    args,
    isResource: false,
    typeParams: null,
    members,
    view: item.view,
    span: item.span,
    nameSpan: item.nameSpan,
  };
}

/** The model's type, for the page: load values, deferred promises, params and query. */
export function modelInterface(item: RouteItem, name: string, params: UrlInput[]): string {
  const t = (e: LoadEntry) => e.type ?? 'any';
  const lines = [
    ...item.load.map((e) => `  ${e.name}: ${t(e)};`),
    ...item.defer.map((e) => `  ${e.name}: Promise<${t(e)}>;`),
    `  __params: { ${params.map((p) => `${p.name}${p.optional ? '?' : ''}: ${p.type}`).join('; ')} };`,
    `  __query: { ${item.query.map((q) => `${q.name}: ${q.type}`).join('; ')} };`,
  ];
  return `export interface ${name} {\n${lines.join('\n')}\n}`;
}

/** The params of a route: from its URL template, narrowed by `params { … }`. */
export function resolveParams(item: RouteItem & { url: string }, report: Report): UrlInput[] {
  if (/[()]/.test(item.url)) {
    report('ROUTE_URL_OPTIONAL', 'optional URL parts `(…)` aren\'t supported yet: declare a second route for the shorter URL', item.urlSpan.start, item.urlSpan.end);
  }
  const names = urlParams(item.url);
  for (const p of item.params) {
    if (!names.includes(p.name)) {
      report('PARAM_MISMATCH', `\`${p.name}\` isn't a segment of \`${item.url}\`: params come from the URL (\`:${p.name}\`), and \`params { … }\` only narrows their types`, p.span.start, p.span.end);
    }
  }
  return names.map((n) => {
    const declared = item.params.find((p) => p.name === n);
    return declared ?? { name: n, type: 'string', optional: false, default: null, span: item.urlSpan };
  });
}

interface RouteFiles {
  route: string;
  controller: string | null;
}

/**
 * The route class (and controller). `resolveModule` resolves module-level
 * names (imports, fns, consts); `imports` are the module's import
 * statements, from which the ones the class uses are copied.
 */
export function routeClass(
  item: RouteItem,
  params: UrlInput[],
  resolveModule: Resolver,
  report: Report,
  imports: { text: string; locals: string[] }[],
  rebase: (specifier: string) => string,
  types: string[] = [],
  routeName: string | null = null,
): RouteFiles {
  const services = item.members.filter((m): m is Extract<Member, { kind: 'service' }> => m.kind === 'service');
  const entryNames = [...item.load, ...item.defer].map((e) => e.name);
  const loadNames = new Set(item.load.map((e) => e.name));
  const baseLocals = ['params', 'query', 'parent', 'redirect', 'signal', 'notFound'];

  const resolverFor = (locals: string[]): Resolver => (n) => {
    if (n === 'query' && locals.includes(n)) {
      // `query.x` is the URL's query; `query(…)` is still an imported builder.
      const mod = resolveModule(n);
      return { kind: 'local', name: n, as: '__query', ...(mod ? { called: mod } : {}) } as Binding;
    }
    if (locals.includes(n)) return { kind: 'local', name: n } as Binding;
    const svc = services.find((s) => s.name === n);
    if (svc) return { kind: 'service', name: n } as Binding;
    return resolveModule(n);
  };

  const code: string[] = [];
  const used = new Set<string>();
  const note = (text: string) => {
    for (const m of text.matchAll(/[A-Za-z_$][\w$]*/g)) used.add(m[0]);
    return text;
  };

  // ---- entries
  const entryLines: string[] = [];
  const seen: string[] = [];
  const typeOf = (n: string) => [...item.load, ...item.defer].find((e) => e.name === n)?.type ?? null;
  const resolveEntry = resolverFor([...baseLocals, ...entryNames]);
  const rootOf = (node: any): any => {
    while (node?.type?.startsWith('TS')) node = node.expression;
    return node;
  };
  /** Whether a call can do I/O: a service's method, an import, or fetch & co. */
  const ioCalls = (text: string) =>
    [...text.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*(?:\??\.\s*[\w$]+\s*)*\(/g)].some((m) => {
      const b = resolveEntry(m[1]);
      return b ? b.kind === 'service' || b.kind === 'module-io' : IO_GLOBALS.has(m[1]);
    });
  const checkEntry = (e: LoadEntry, block: 'load' | 'defer') => {
    // What kind of entry: a request (a call to an imported builder), an
    // awaited call, or a value computed from what's already loaded.
    const probe = walk(e.expr, { mode: 'expr', imperative: true, resolve: resolveEntry, report: () => {}, context: '' });
    const top = rootOf(probe.ast);
    const topBinding = top?.type === 'CallExpression' && top.callee.type === 'Identifier' ? resolveEntry(top.callee.name) : undefined;
    const topCallee = topBinding?.called ?? topBinding;
    const kind: 'request' | 'await' | 'value' = e.isAwait ? 'await' : topCallee && (topCallee.kind === 'module' || topCallee.kind === 'module-io') ? 'request' : 'value';
    if (!e.type) {
      report('LOAD_TYPE_REQUIRED', `give \`${e.name}\` a type, e.g. \`${e.name}: User = …\`: it's what the page and child routes' \`parent(…)\` see, and requests aren't typed`, e.nameSpan.start, e.nameSpan.end);
    }
    if (kind === 'value' && e.cache) {
      report('LOAD_CACHE_ON_VALUE', `\`${e.cache}\` is a cache option for requests, and \`${e.name}\` isn't a request`, e.span.start, e.nameSpan.end);
    }
    const w = walk(e.expr, {
      mode: 'expr',
      imperative: kind !== 'value',
      resolve: resolveEntry,
      report: (c, m, s, en) =>
        c === 'IO_IN_DERIVATION'
          ? report('LOAD_VALUE_IO', `\`${e.name}\` isn't a request, so it's computed from what's loaded and can't do I/O: start it with a request builder (\`findRecord(…)\`, \`query(…)\`) or write \`await …(…, { signal })\``, s, en)
          : report(c, m, s, en),
      context: `\`${e.name}\` in \`${block}\``,
    });
    const reads = [...w.locals].filter((n) => entryNames.includes(n));
    for (const r of reads) {
      if (!seen.includes(r)) {
        const below = entryNames.indexOf(r) > entryNames.indexOf(e.name);
        if (block === 'load' && !loadNames.has(r)) report('LOAD_READS_DEFER', `\`${e.name}\` is in \`load\` but reads \`${r}\` from \`defer\`: the page would wait for something meant to fill in later`, e.span.start, e.span.end);
        else if (below || r === e.name) report('LOAD_ORDER', `\`${e.name}\` reads \`${r}\`, which comes after it: move \`${r}\` above \`${e.name}\``, e.span.start, e.span.end);
      }
    }
    let callee: any = w.ast;
    while (callee?.type?.startsWith('TS')) callee = callee.expression;
    if (!e.isAwait && callee?.type === 'CallExpression' && callee.callee.type === 'Identifier' && callee.callee.name === 'request') {
      report('LOAD_REQUEST_IMPLIED', `in \`${block}\`, \`request(…)\` is implied: write \`${e.name} = findRecord(…)\` (or another request)`, e.expr.start, e.expr.start + 7);
    }
    if (e.isAwait && ioCalls(e.expr.text) && !/\bsignal\b/.test(e.expr.text)) {
      report('AWAIT_WITHOUT_SIGNAL', `pass \`signal\` to the call so leaving the route cancels it: \`await …(…, { signal })\`. Only the function you call can stop its work`, e.span.start, e.nameSpan.end, 'warning');
    }
    seen.push(e.name);
    const deps = reads.filter((r) => r !== e.name);
    const opts: string[] = [];
    opts.push(`kind: ${JSON.stringify(kind)}`);
    if (e.cache) opts.push(`cache: ${JSON.stringify(e.cache)}`);
    if (e.catchExpr) {
      const cw = walk(e.catchExpr, { mode: 'expr', imperative: false, resolve: resolverFor([...baseLocals, ...entryNames, ...(e.catchParam ? [e.catchParam] : [])]), report: (c, m, s, en) => report(c, m, s, en), context: 'a catch fallback' });
      opts.push(`fallback: (${e.catchParam ?? '_error'}: any) => (${cw.code})`);
    }
    const body = e.isAwait ? `await ${w.code}` : w.code;
    entryLines.push(
      note(`const ${e.name} = plan.entry${e.type ? `<${e.type}>` : ''}(${JSON.stringify(e.name)}, ${JSON.stringify(block)}, [${deps.join(', ')}], async (${/\bsignal\b/.test(e.expr.text) ? '{ signal }' : '_ctx'}${deps.map((d) => `, ${d}${typeOf(d) ? `: ${typeOf(d)}` : ''}`).join('')}) => ${/^\{/.test(body.trim()) ? `(${body})` : body}, { ${opts.join(', ')} });`),
    );
  };
  for (const e of item.load) checkEntry(e, 'load');
  for (const e of item.defer) checkEntry(e, 'defer');

  // `parent(name)` reads an ancestor's loaded values: only ancestors are
  // guaranteed to have loaded.
  for (const e of [...item.load, ...item.defer]) {
    for (const m of e.expr.text.matchAll(/(?<![.\w$])parent\s*\(\s*(?:(['"])([^'"]*)\1)?/g)) {
      const at = e.expr.start + m.index!;
      if (m[2] == null) report('PARENT_NAME', '`parent(…)` takes a route name as a string, e.g. `parent(\'users.show\')`', at, at + m[0].length);
      else if (routeName && !(routeName.startsWith(m[2] + '.') || m[2] === 'application')) {
        report('PARENT_NOT_ANCESTOR', `\`${m[2]}\` isn't a parent of \`${routeName}\`, so its data may not be loaded: only ancestors are entered before this route`, at, at + m[0].length);
      }
    }
  }

  // ---- guards
  const guard = (body: Src, locals: string[], context: string) => {
    const w = walk(body, { mode: 'block', imperative: true, resolve: resolverFor([...baseLocals, ...locals]), report: (c, m, s, en) => report(c, m, s, en), context });
    for (const wr of w.writes) report('GUARD_WRITE', `guards decide where to go; they don't change state (\`${wr}\`)`, body.start, body.start + 6);
    return note(w.code);
  };

  const spec = (inputs: UrlInput[], withDefault: boolean) =>
    `{ ${inputs
      .map((p) => {
        const d = withDefault && p.default ? walk(p.default, { mode: 'expr', imperative: false, resolve: resolveModule, report: (c, m, s, en) => report(c, m, s, en), context: 'a default' }).code : null;
        return `${p.name}: { type: ${inputSpec(p)}, optional: ${p.optional}${d ? `, default: () => (${d})` : ''} }`;
      })
      .join(', ')} }`;

  const readsQuery = (e: LoadEntry, q: string) => new RegExp(`\\bquery\\.${q}\\b`).test(e.expr.text);
  const qp = item.query.map((q) => `${q.name}: { refreshModel: ${[...item.load, ...item.defer].some((e) => readsQuery(e, q.name))} }`);

  const paramsType = `{ ${params.map((p) => `${p.name}${p.optional ? '?' : ''}: ${p.type}`).join('; ')} }`;
  const queryType = `{ ${item.query.map((q) => `${q.name}: ${q.type}`).join('; ')} }`;
  // Every query param is optional when navigating: missing ones take their default.
  const queryNavType = `{ ${item.query.map((q) => `${q.name}?: ${q.type}`).join('; ')} }`;
  // Read by the route map generator (route-files.ts): the URL lives only here.
  code.push(`export const url = ${JSON.stringify(item.url)};`);
  // Read by the route map generator too, to type navigation to this route.
  code.push(`export const paramNames = ${JSON.stringify(params.map((p) => p.name))};`);
  code.push(`export const queryNames = ${JSON.stringify(item.query.map((q) => q.name))};`);
  code.push(note(`export type Params = ${paramsType};`));
  code.push(note(`export type Query = ${queryNavType};`));
  code.push('');
  code.push(`export default class ${item.name}Route extends Route {`);
  code.push(`  @service declare store: Store;`);
  code.push(`  @service('router') declare router: RouterService;`);
  for (const s of services) {
    code.push(note(`  @service${s.registryName !== s.name ? `(${JSON.stringify(s.registryName)})` : ''} declare ${s.name}: ${s.type ?? 'any'};`));
  }
  if (qp.length) code.push(`  queryParams = { ${qp.join(', ')} };`);
  code.push('');
  const inputs = note(`    const params = __urlParams(raw, ${spec(params, false)}) as ${paramsType};\n    const __query = __urlQuery(raw, ${spec(item.query, true)}) as ${queryType};`);
  if (item.before) {
    code.push(`  async beforeModel(transition: Transition) {`);
    code.push(`    const raw = __rawInputs(this, transition);`);
    code.push(inputs);
    code.push(`    const redirect = __redirect(this, transition);`);
    code.push(`    const notFound = __notFound;`);
    code.push(`    void params; void __query; void redirect; void notFound;`);
    code.push(`    ${guard(item.before, [], 'the `before` guard')}`);
    code.push(`  }`);
    code.push('');
  }
  code.push(`  async model(raw: Record<string, unknown>, transition: Transition) {`);
  code.push(`    return this.#run(raw, __plan(this, transition));`);
  code.push(`  }`);
  code.push('');
  code.push(`  /** Sends this route's cacheable requests ahead of a visit (\`<Link>\` on hover). */`);
  code.push(`  async prefetch(raw: Record<string, unknown>): Promise<void> {`);
  code.push(`    await this.#run(raw, __prefetchPlan(this)).catch(() => {});`);
  code.push(`  }`);
  code.push('');
  code.push(`  async #run(raw: Record<string, unknown>, plan: __Plan) {`);
  code.push(inputs);
  code.push(
    routeName
      ? `    const parent = <N extends keyof __RouteModels>(name: N): __RouteModels[N] => this.modelFor(name) as __RouteModels[N];`
      : `    const parent = (name: string): any => this.modelFor(name);`,
  );
  code.push(`    const notFound = __notFound;`);
  code.push(`    void parent; void notFound;`);
  for (const l of entryLines) code.push(`    ${l}`);
  code.push(
    `    return plan.settle({ ${item.load.map((e) => e.name).join(', ')} }, { ${item.defer.map((e) => e.name).join(', ')} }, { __params: params, __query });`,
  );
  code.push(`  }`);
  if (item.after) {
    code.push('');
    code.push(`  async afterModel(model: any, transition: Transition) {`);
    code.push(`    const { ${['__params: params', '__query', ...item.load.map((e) => e.name)].join(', ')} } = model;`);
    code.push(`    const redirect = __redirect(this, transition);`);
    code.push(`    void params; void __query; void redirect;`);
    code.push(`    ${guard(item.after, item.load.map((e) => e.name), 'the `after` guard')}`);
    code.push(`  }`);
  }
  code.push('');
  code.push(`  deactivate() {`);
  code.push(`    __abortPlan(this);`);
  code.push(`  }`);
  code.push(`}`);

  // The route's loaded values, by route name, for children's `parent(…)`.
  if (routeName) {
    const t = (e: LoadEntry) => e.type ?? 'any';
    const fields = [...item.load.map((e) => `${e.name}: ${t(e)}`), ...item.defer.map((e) => `${e.name}: Promise<${t(e)}>`)];
    code.push('');
    code.push(note(`declare module '@emberscript/runtime/routes' {\n  interface RouteModels {\n    ${JSON.stringify(routeName)}: { ${fields.join('; ')} };\n  }\n}`));
  }

  // Module-level types the class uses (and the types those use).
  const decls: string[] = [];
  const declName = (t: string) => /^(?:export\s+)?(?:type|interface)\s+([A-Za-z_$][\w$]*)/.exec(t)?.[1];
  for (let grew = true; grew; ) {
    grew = false;
    for (const t of types) {
      const n = declName(t);
      if (n && used.has(n) && !decls.includes(t)) {
        decls.push(t);
        note(t);
        grew = true;
      }
    }
  }
  // Imports the class uses, rebased to the route file's folder.
  const header = [
    "import Route from '@ember/routing/route';",
    "import { service } from '@ember/service';",
    "import type Transition from '@ember/routing/transition';",
    "import type RouterService from '@ember/routing/router-service';",
    "import type { Store } from '@warp-drive/core';",
    "import { plan as __plan, abortPlan as __abortPlan, urlParams as __urlParams, urlQuery as __urlQuery, redirect as __redirect, notFound as __notFound, rawInputs as __rawInputs, prefetchPlan as __prefetchPlan, type Plan as __Plan } from '@emberscript/runtime/routes';",
    ...(routeName ? ["import type { RouteModels as __RouteModels } from '@emberscript/runtime/routes';"] : []),
  ];
  for (const imp of imports) {
    const needed = imp.locals.filter((l) => used.has(l));
    if (!needed.length) continue;
    header.push(filterImport(imp.text, needed, rebase));
  }
  const ordered = types.filter((t) => decls.includes(t)).map((t) => t.replace(/^export\s+/, ''));
  const route = `${header.join('\n')}\n\n${ordered.length ? ordered.join('\n\n') + '\n\n' : ''}${code.join('\n')}\n`;

  let controller: string | null = null;
  if (item.query.length) {
    const props = item.query.map((q) => {
      const d = q.default ? walk(q.default, { mode: 'expr', imperative: false, resolve: resolveModule, report: () => {}, context: 'a default' }).code : 'undefined';
      return `  @tracked ${q.name}: ${q.type}${q.default ? '' : ' | undefined'} = ${d};`;
    });
    controller = [
      "import Controller from '@ember/controller';",
      "import { tracked } from '@glimmer/tracking';",
      '',
      `export default class ${item.name}Controller extends Controller {`,
      `  queryParams = [${item.query.map((q) => JSON.stringify(q.name)).join(', ')}];`,
      ...props,
      '}',
      '',
    ].join('\n');
  }
  return { route, controller };
}

/** Keeps only `needed` names of an import statement, with its specifier rebased. */
function filterImport(text: string, needed: string[], rebase: (s: string) => string): string {
  let ast: any;
  try {
    ast = babelParse(text.replace(/^import\s+pure\b/, 'import'), { sourceType: 'module', plugins: ['typescript'] }).program.body[0];
  } catch {
    return text;
  }
  const spec = rebase(ast.source.value);
  const typeOnly = ast.importKind === 'type';
  const def = ast.specifiers.find((s: any) => s.type === 'ImportDefaultSpecifier' && needed.includes(s.local.name));
  const ns = ast.specifiers.find((s: any) => s.type === 'ImportNamespaceSpecifier' && needed.includes(s.local.name));
  const named = ast.specifiers
    .filter((s: any) => s.type === 'ImportSpecifier' && needed.includes(s.local.name))
    .map((s: any) => {
      const imported = s.imported.name ?? s.imported.value;
      return `${s.importKind === 'type' && !typeOnly ? 'type ' : ''}${imported === s.local.name ? imported : `${imported} as ${s.local.name}`}`;
    });
  const parts = [def?.local.name, ns ? `* as ${ns.local.name}` : null, named.length ? `{ ${named.join(', ')} }` : null].filter(Boolean);
  return `import ${typeOnly ? 'type ' : ''}${parts.join(', ')} from '${spec}';`;
}
