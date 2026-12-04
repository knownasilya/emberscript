import type {
  TopItem,
  Span,
  ActionMember,
  AwaitMember,
  ComponentItem,
  Diagnostic,
  EffectMember,
  Attr,
  ElementNode,
  MarkupNode,
  Member,
  Module,
  Severity,
  Src,
} from './ast.js';
import { checkLink, withRoutes, type RouteTable } from './route-check.js';
import { BUILTINS, type Binding, type Read, type Resolver, type WalkResult, paramNames, walk } from './expr.js';
import { parseModule } from './parse.js';
import { parse as babelParse } from '@babel/parser';
import { ParseError, lineStarts, positionOf } from './scan.js';
import { stripTypes } from './strip.js';
import { toSourceMap, type SourceMap } from './sourcemap.js';
import { modelInterface, resolveParams, routeClass, routePage } from './route.js';
import { hashClass, scopeCss } from './css.js';

export type Target = 'gts' | 'runtime';

export interface CompileOptions {
  filename?: string;
  /**
   * `gts` (default) emits an idiomatic `.gts` module for an Ember app's build.
   * `runtime` emits plain JavaScript that compiles its templates at run time
   * with `@ember/template-compiler/runtime`, for in-browser use. Its imports
   * become `__require(…)` calls and its exports are assigned to `__exports`.
   */
  target?: Target;
  /**
   * Treat the escape hatches (raw Glimmer `{{…}}` and `class { … }` blocks)
   * as errors, so a project can require that everything goes through checked
   * .gx syntax.
   */
  strict?: boolean;
  /**
   * For `route` files: rewrites a relative import specifier of the module
   * so it works from the route class's folder (`app/routes/…` instead of
   * `app/templates/…`).
   */
  rebaseImport?: (specifier: string) => string;
  /** A route's name (`users.show`), from where its files go: types `parent(…)` and registers its model. */
  routeName?: string;
  /**
   * The app's `route` files, by name, with their params and query params:
   * `navigate`, `urlFor`, `isActive` and `<Link>` are checked against them.
   * From `routeTable(appDir)`.
   */
  routes?: RouteTable;
}

export interface CompileResult {
  ok: boolean;
  code: string;
  diagnostics: Diagnostic[];
  /** A line-level source map from the output back to the `.gx` source (null if it couldn't be made). */
  map: SourceMap | null;
  /**
   * Other files a `route` produces, keyed by role: `route` (the route class,
   * `.ts`), `controller` (`.ts`, when it has query parameters), `loading`
   * and `error` (`.gts` substate templates).
   */
  files?: Partial<Record<'route' | 'controller' | 'loading' | 'error', string>>;
}

const RESERVED = new Set([
  'args', 'store', 'router', 'constructor', 'isDestroying', 'isDestroyed', 'willDestroy', 'toString',
]);

const RUNTIME_MODULE = '@emberscript/runtime';
/** Runtime helpers that need WarpDrive; they live in their own entry point. */
const UNALIASED_HELPERS = new Set(['nonEmpty']);
const WARP_DRIVE_HELPERS = new Set(['request', 'requestState', 'save', 'create', 'destroy', 'guessField', 'storeFor']);

interface RawDiag {
  code: string;
  message: string;
  start: number;
  end: number;
  severity: Severity;
}

export function compile(source: string, options: CompileOptions = {}): CompileResult {
  return withRoutes(options.routes, options.routeName, () => compileWith(source, options));
}

function compileWith(source: string, options: CompileOptions): CompileResult {
  let files: CompileResult['files'];
  const target = options.target ?? 'gts';
  const diags: RawDiag[] = [];
  let map: SourceMap | null = null;
  const finish = (code: string): CompileResult => {
    const starts = lineStarts(source);
    const diagnostics = diags
      .sort((a, b) => a.start - b.start)
      .filter((d, i, all) => i === 0 || !(all[i - 1].start === d.start && all[i - 1].code === d.code))
      .map((d): Diagnostic => ({ ...d, ...positionOf(starts, d.start) }));
    return { ok: !diagnostics.some((d) => d.severity === 'error'), code, diagnostics, map, ...(files ? { files } : {}) };
  };

  let mod: Module;
  try {
    mod = parseModule(source);
  } catch (e) {
    if (e instanceof ParseError) {
      diags.push({ code: e.code, message: e.message, start: e.start, end: e.end, severity: 'error' });
      return finish('');
    }
    throw e;
  }

  const reportTo = (code: string, message: string, start: number, end: number, severity: Severity = 'error') => diags.push({ code, message, start, end, severity });
  const gen = new ModuleGen(mod, target, source, options.strict ?? false, reportTo);
  gen.rebase = options.rebaseImport ?? ((s) => s);
  gen.routeName = options.routeName ?? null;
  let code = gen.run();
  if (gen.routeFiles) {
    files = { ...gen.routeFiles };
    // Substate templates: the module's imports and types, plus the view.
    for (const [role, comp] of gen.substates) {
      const shared = mod.items.filter((i) => i.kind === 'import' || i.kind === 'raw' || i.kind === 'fn' || i.kind === 'const');
      const sub = new ModuleGen({ items: [...shared, comp] } as Module, target, source, options.strict ?? false, reportTo);
      files[role] = sub.run();
    }
  }
  const filename = options.filename ?? 'input.gx';
  map = toSourceMap(gen.lineMap, source, filename);
  if (target === 'runtime' && !diags.some((d) => d.severity === 'error')) {
    try {
      const lines = code.split('\n').length;
      code = stripTypes(code);
      // Type stripping keeps lines in place unless it removed some.
      if (code.split('\n').length !== lines) map = null;
    } catch (e) {
      diags.push({ code: 'INTERNAL', message: `could not strip types from the output: ${(e as Error).message}`, start: 0, end: 0, severity: 'error' });
    }
  }
  return finish(code);
}

type Report = (code: string, message: string, start: number, end: number, severity?: Severity) => void;

/** Allocates generated identifiers that don't collide with the module's own names. */
class Names {
  constructor(private taken: Set<string>) {}
  pick(preferred: string): string {
    let name = preferred;
    while (this.taken.has(name)) name = `__${name}`;
    this.taken.add(name);
    return name;
  }
}

class ModuleGen {
  moduleScope = new Map<string, Binding>();
  /** Set by `route` items: the route class and controller. */
  routeFiles: { route: string; controller?: string } | null = null;
  /** `route` substate templates to compile as their own modules. */
  substates: ['loading' | 'error', ComponentItem][] = [];
  /** How the route class rewrites the module's relative imports. */
  rebase: (specifier: string) => string = (s) => s;
  routeName: string | null = null;

  /** module → imported name → local name, for generated imports */
  genImports = new Map<string, Map<string, string>>();
  genTypeImports = new Map<string, Map<string, string>>();
  names: Names;
  local: Record<string, string> = {};

  constructor(
    public mod: Module,
    public target: Target,
    public source: string,
    public strict: boolean,
    public report: Report,
  ) {
    const taken = new Set<string>();
    for (const item of mod.items) {
      if (item.kind === 'import') for (const n of item.names) taken.add(n.local);
      if (item.kind === 'fn' || item.kind === 'const' || item.kind === 'component' || item.kind === 'cell' || item.kind === 'route') taken.add(item.name);
    }
    this.names = new Names(taken);
  }

  /** Requests a generated import and returns its local name. */
  use(module: string, name: string, preferred = name): string {
    let m = this.genImports.get(module);
    if (!m) this.genImports.set(module, (m = new Map()));
    let local = m.get(name);
    if (!local) {
      local = this.names.pick(preferred);
      m.set(name, local);
    }
    return local;
  }

  useType(module: string, name: string, preferred = name): string {
    let m = this.genTypeImports.get(module);
    if (!m) this.genTypeImports.set(module, (m = new Map()));
    let local = m.get(name);
    if (!local) {
      local = this.names.pick(preferred);
      m.set(name, local);
    }
    return local;
  }

  rt(name: string): string {
    const module = WARP_DRIVE_HELPERS.has(name) ? `${RUNTIME_MODULE}/warp-drive` : RUNTIME_MODULE;
    // Built-ins also used in templates keep their name: Glint rejects
    // template names that start with `__`.
    if (UNALIASED_HELPERS.has(name)) return this.use(module, name);
    return this.use(module, name, `__${name}`);
  }

  declare(name: string, binding: Binding, start: number, end: number) {
    if (this.moduleScope.has(name)) {
      this.report('DUPLICATE_NAME', `\`${name}\` is already defined in this module`, start, end);
      return;
    }
    this.moduleScope.set(name, binding);
  }

  run(): string {
    const { mod } = this;
    for (const item of mod.items) {
      if (item.kind === 'import') {
        for (const n of item.names) {
          const kind = n.typeOnly ? 'type' : item.pure ? 'module' : 'module-io';
          this.declare(n.local, { kind, name: n.local }, item.span.start, item.span.end);
        }
      } else if (item.kind === 'fn' || item.kind === 'const' || item.kind === 'component') {
        this.declare(item.name, { kind: 'module', name: item.name }, item.nameSpan.start, item.nameSpan.end);
      } else if (item.kind === 'cell') {
        this.declare(item.name, { kind: 'cell', name: item.name }, item.nameSpan.start, item.nameSpan.end);
      }
    }
    const defaults = mod.items.filter((i) => i.kind === 'component' && i.isDefault);
    for (const d of defaults.slice(1)) this.report('DUPLICATE_DEFAULT', 'a module has at most one default export', d.span.start, d.span.start + 6);

    const resolveModule: Resolver = (name) =>
      this.moduleScope.get(name) ?? (BUILTINS.has(name) ? { kind: 'builtin', name } : undefined);

    const body: string[] = [];
    const exports: string[] = [];
    // The source line of each line of each body chunk, for the source map.
    const bodyMaps: number[][] = [];
    const track = () => {
      while (bodyMaps.length < body.length) {
        const item = current;
        const n = body[bodyMaps.length].split('\n').length;
        const first = item ? this.lineOf(item.span.start) : -1;
        const last = item ? this.lineOf(Math.max(item.span.end - 1, item.span.start)) : -1;
        bodyMaps.push(Array.from({ length: n }, (_, i) => (first < 0 ? -1 : Math.min(first + i, last))));
      }
    };
    let current: { span: Span } | null = null;
    for (const item of mod.items) {
      track();
      current = item;
      switch (item.kind) {
        case 'import':
          if (this.target === 'gts') body.push(item.text.replace(/;?\s*$/, ';'));
          else if (!item.typeOnly) {
            const names = item.names.filter((n) => !n.typeOnly);
            if (names.length === 0 && item.names.length > 0) break;
            const req = `__require(${JSON.stringify(item.source)})`;
            if (names.length === 0) body.push(`${req};`);
            for (const n of names) {
              if (n.imported === '*') body.push(`const ${n.local} = ${req};`);
              else if (n.imported === 'default') body.push(`const ${n.local} = ${req}.default;`);
            }
            const named = names.filter((n) => n.imported !== '*' && n.imported !== 'default');
            if (named.length) {
              body.push(
                `const { ${named.map((n) => (n.imported === n.local ? n.local : `${JSON.stringify(n.imported)}: ${n.local}`)).join(', ')} } = ${req};`,
              );
            }
          }
          break;
        case 'raw':
          if (this.target === 'gts') body.push(item.text.replace(/;?\s*$/, item.text.trimEnd().endsWith('}') ? '' : ';'));
          break;
        case 'fn': {
          const params = paramNames(item.params, this.report) ?? [];
          const isBlock = item.body.text.startsWith('{');
          const r = walk(item.body, {
            mode: isBlock ? 'block' : 'expr',
            imperative: false,
            resolve: resolveModule,
            report: this.report,
            params,
            context: `the pure function \`${item.name}\``,
          });
          const rt = item.returnType ? `: ${item.returnType}` : '';
          const fnBody = isBlock ? r.code : `{\n  return ${r.code};\n}`;
          body.push(`${item.exported && this.target === 'gts' ? 'export ' : ''}function ${item.name}${item.typeParams && this.target === 'gts' ? `<${item.typeParams}>` : ''}(${item.params.text})${rt} ${fnBody}`);
          if (item.exported) exports.push(item.name);
          break;
        }
        case 'cell': {
          const r = walk(item.init, { mode: 'expr', imperative: false, resolve: resolveModule, report: this.report, context: "a shared source's initial value" });
          const cell = this.rt('cell');
          const t = item.type ? `<${item.type}>` : '';
          body.push(`${item.exported && this.target === 'gts' ? 'export ' : ''}const ${item.name} = ${cell}${t}(${r.code});`);
          if (item.exported) exports.push(item.name);
          break;
        }
        case 'const': {
          const r = walk(item.init, { mode: 'expr', imperative: false, resolve: resolveModule, report: this.report, context: 'a module constant' });
          const t = item.type ? `: ${item.type}` : '';
          body.push(`${item.exported && this.target === 'gts' ? 'export ' : ''}const ${item.name}${t} = ${r.code};`);
          if (item.exported) exports.push(item.name);
          break;
        }
        case 'route': {
          const last = this.routeName?.split('.').pop() ?? null;
          const route = { ...item, url: item.url ?? (last == null || last === 'index' ? '/' : `/${last}`) };
          const params = resolveParams(route, this.report);
          const modelType = `${route.name}Model`;
          if (this.target === 'gts') body.push(modelInterface(route, modelType, params));
          const page = routePage(route, modelType);
          const cg = new ComponentGen(this, page, resolveModule);
          body.push(cg.run());
          bodyMaps.push(cg.lineMap);
          if (route.isDefault) exports.push(`default:${route.name}`);
          else if (route.exported) exports.push(route.name);
          const imports = mod.items
            .filter((i): i is Extract<TopItem, { kind: 'import' }> => i.kind === 'import')
            .map((i) => ({ text: i.text, locals: i.names.map((n) => n.local) }));
          const types = mod.items
            .filter((i): i is Extract<TopItem, { kind: 'raw' }> => i.kind === 'raw')
            .map((i) => (typeof i.text === 'string' ? i.text : (i.text as { text: string }).text))
            .filter((t) => /^(?:export\s+)?(?:type|interface)\s/.test(t));
          const rc = routeClass(route, params, resolveModule, this.report, imports, this.rebase, types, this.routeName);
          this.routeFiles = { route: rc.route, ...(rc.controller ? { controller: rc.controller } : {}) };
          const sub = (name: string, view: typeof route.view, args: ComponentItem['args'], members: ComponentItem['members']): ComponentItem => ({
            kind: 'component', name, exported: true, isDefault: true, args, isResource: false, typeParams: null, members, view, span: route.span, nameSpan: route.nameSpan,
          });
          if (route.loadingView) this.substates.push(['loading', sub(`${route.name}Loading`, route.loadingView, [], [])]);
          if (route.errorView) {
            const p = route.errorView.param;
            this.substates.push([
              'error',
              sub(`${route.name}Error`, route.errorView.nodes, [{ name: 'model', optional: false, type: 'Error & { status?: number }', default: null, span: route.nameSpan }], [
                { kind: 'equation', name: p, type: 'Error & { status?: number }', expr: { text: '@model', start: route.nameSpan.start }, span: route.nameSpan, nameSpan: route.nameSpan } as Member,
              ]),
            ]);
          }
          break;
        }
        case 'component': {
          const cg = new ComponentGen(this, item, resolveModule);
          body.push(cg.run());
          bodyMaps.push(cg.lineMap);
          if (item.isDefault) exports.push(`default:${item.name}`);
          else if (item.exported) exports.push(item.name);
          break;
        }
      }
    }

    track();
    current = null;
    const header: string[] = [];
    if (this.target === 'gts') {
      for (const [module, names] of this.genImports) {
        const defaultLocal = names.get('default');
        const named = [...names].filter(([k]) => k !== 'default').map(([k, v]) => (k === v ? k : `${k} as ${v}`));
        const parts = [defaultLocal, named.length ? `{ ${named.join(', ')} }` : null].filter(Boolean);
        header.push(`import ${parts.join(', ')} from '${module}';`);
      }
      for (const [module, names] of this.genTypeImports) {
        const def = names.get('default');
        if (def) header.push(`import type ${def} from '${module}';`);
        const named = [...names].filter(([k]) => k !== 'default');
        if (named.length) header.push(`import type { ${named.map(([k, v]) => (k === v ? k : `${k} as ${v}`)).join(', ')} } from '${module}';`);
      }
    } else {
      for (const [module, names] of this.genImports) {
        const req = `__require(${JSON.stringify(module)})`;
        for (const [k, v] of names) {
          header.push(k === 'default' ? `const ${v} = ${req}.default;` : `const { ${k}: ${v} } = ${req};`);
        }
      }
      for (const e of exports) {
        if (e.startsWith('default:')) body.push(`__exports.default = ${e.slice(8)};`);
        else body.push(`__exports.${e} = ${e};`);
      }
    }
    track();
    const out = [...header, ...(header.length ? [''] : []), ...body.flatMap((b) => [b, ''])].join('\n').trimEnd() + '\n';
    // Imports map to the first import; the rest to where each part came from.
    const firstImport = mod.items.find((i) => i.kind === 'import');
    const importLine = firstImport ? this.lineOf(firstImport.span.start) : -1;
    this.lineMap = [...header.map(() => importLine), ...(header.length ? [-1] : []), ...bodyMaps.flatMap((m) => [...m, -1])];
    return out;
  }

  /** For each output line, the 0-based source line it came from (-1 for none). */
  lineMap: number[] = [];
  #starts: number[] | null = null;

  lineOf(offset: number): number {
    const starts = (this.#starts ??= lineStarts(this.source));
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }
}

interface MemberInfo {
  member: Member;
  reads: Read[];
  walk?: WalkResult;
  catchWalk?: WalkResult;
}

interface RenderOut {
  tpl: string;
  /** Async roots read here that no inner `loading` boundary covers. */
  pending: Map<string, Read>;
  /** Async roots read here whose failures no inner `errored` boundary (or `catch`) handles. */
  errors: Map<string, Read>;
}

interface ViewCtx {
  locals: string[];
}

class ComponentGen {
  c: ComponentItem;
  bindings = new Map<string, Binding>();
  info = new Map<string, MemberInfo>();
  classMembers: string[] = [];
  helpers: string[] = [];
  counter = 0;
  usesStore = false;
  usesRouter = false;
  /** Blocks this component yields to (`default` for `{yield}`). */
  /** Blocks this component yields to, with the TypeScript type of each yielded value. */
  blocks = new Map<string, string[]>();
  /** `{#each … as |item index|}` index names, which are numbers. */
  indexLocals = new Set<string>();
  templateScope = new Set<string>();
  pendingRootsMemo = new Map<string, Set<string>>();
  errorRootsMemo = new Map<string, Set<string>>();
  effects: string[] = [];
  localsStack: string[] = [];
  /** Where generated members come from, for the source map. */
  origin: Span | null = null;
  classOrigins: (Span | null)[] = [];
  helperOrigins: (Span | null)[] = [];
  /** For each line `run()` returned, the 0-based source line it comes from (or -1). */
  lineMap: number[] = [];
  templateLines: number[] = [];

  addMember(...codes: string[]) {
    for (const code of codes) {
      this.classMembers.push(code);
      this.classOrigins.push(this.origin);
    }
  }

  addHelper(code: string, at?: number) {
    this.helpers.push(code);
    this.helperOrigins.push(at === undefined ? this.origin : { start: at, end: at });
  }
  /** The TypeScript type of each block local in scope (innermost last), for helper parameters. */
  localTypes = new Map<string, string[]>();

  pushLocalTypes(names: string[], types: (string | null)[]) {
    names.forEach((n, i) => {
      const t = types[i];
      const list = this.localTypes.get(n) ?? [];
      list.push(t && t !== 'unknown' ? t : 'any');
      this.localTypes.set(n, list);
    });
  }

  popLocalTypes(names: string[]) {
    for (const n of names) this.localTypes.get(n)?.pop();
  }

  /** The element type of a list, for `{#each}`'s item. */
  iterElementType(listType: string): string | null {
    return listType === 'unknown' ? null : `(NonNullable<${listType}> extends Iterable<infer U> ? U : any)`;
  }
  /** The tag `...attributes` is applied to, for the signature's `Element`. */
  /** Tags that receive `...attributes`: the signature's `Element`. */
  elementTypes = new Set<string>();
  /** For the `runtime` target: the class that scopes this component's styles. */
  scopeClass: string | null = null;

  constructor(
    public m: ModuleGen,
    c: ComponentItem,
    public resolveModule: Resolver,
  ) {
    this.c = c;
  }

  get gts() {
    return this.m.target === 'gts';
  }

  report: Report = (...args) => this.m.report(...args);

  /** Walks code in this component, registering the runtime helpers and store it uses. */
  walk(src: Src, opts: Parameters<typeof walk>[1]): WalkResult {
    const r = walk(src, opts);
    for (const name of r.runtime) this.m.rt(name);
    this.usesStore ||= r.usesStore;
    this.usesRouter ||= r.usesRouter;
    return r;
  }

  resolve: Resolver = (name) => {
    for (let i = this.localsStack.length - 1; i >= 0; i--) {
      if (this.localsStack[i] === name) return { kind: 'local', name };
    }
    return this.bindings.get(name) ?? this.resolveModule(name);
  };

  run(): string {
    const c = this.c;
    for (const a of c.args) {
      if (this.bindings.has(`@${a.name}`)) this.report('DUPLICATE_NAME', `\`@${a.name}\` is declared twice`, a.span.start, a.span.end);
      this.bindings.set(`@${a.name}`, { kind: 'arg', name: `@${a.name}`, defaulted: !!a.default });
    }
    for (const member of c.members) {
      if (member.kind === 'effect') continue;
      if (member.kind === 'class') {
        for (const n of this.rawMemberNames(member.body)) {
          if (this.bindings.has(n)) this.report('DUPLICATE_NAME', `\`${n}\` is already defined in \`${c.name}\``, member.span.start, member.span.start + 5);
          else this.bindings.set(n, { kind: 'raw', name: n });
        }
        continue;
      }
      const { name, nameSpan } = member;
      if (RESERVED.has(name)) {
        this.report('RESERVED_NAME', `\`${name}\` is reserved in a component`, nameSpan.start, nameSpan.end);
      } else if (name.startsWith('__')) {
        this.report('RESERVED_NAME', 'names starting with `__` are reserved for generated code', nameSpan.start, nameSpan.end);
      }
      if (this.bindings.has(name)) {
        this.report('DUPLICATE_NAME', `\`${name}\` is already defined in \`${c.name}\``, nameSpan.start, nameSpan.end);
        continue;
      }
      const urlInput = (member as { urlInput?: boolean }).urlInput;
      if (this.m.moduleScope.has(name) && !urlInput) {
        this.report('SHADOWED_NAME', `\`${name}\` shadows a module-level name`, nameSpan.start, nameSpan.end, 'warning');
      }
      // A route page's `query`: `query.x` reads the URL, `query(…)` still calls the import.
      const called = urlInput ? this.resolveModule(name) : undefined;
      this.bindings.set(name, { kind: member.kind, name, ...(called ? { called } : {}) });
    }

    // Walk every member once: rewrites code and records what each reads.
    for (const member of c.members) this.walkMember(member);
    this.checkCycles();

    for (const member of c.members) {
      this.origin = member.span;
      this.emitMember(member);
    }
    this.emitArgDefaults();
    this.origin = null;

    // The view.
    if (c.isResource) {
      if (c.view.length) this.report('RESOURCE_TEMPLATE', 'a resource has no template: it computes a `value`. Use a component to render.', c.nameSpan.start, c.nameSpan.end);
      if (!this.bindings.has('value')) this.report('RESOURCE_VALUE', `\`${c.name}\` needs a \`value\`: the equation (or source) that \`use(${c.name}, …)\` returns`, c.nameSpan.start, c.nameSpan.end);
    }
    this.checkStyles(c.view, 0);
    const out = this.renderNodes(c.view, { locals: [] });
    for (const [root, read] of out.pending) {
      const what = read.name === root ? `\`${root}\` is loading on first render` : `\`${read.name}\` waits for \`${root}\`, which is loading on first render`;
      this.report(
        'ASYNC_OUTSIDE_LOADING_BOUNDARY',
        `${what}: wrap this part of the view in \`{#await} … {else loading} … {/await}\``,
        read.start,
        read.end,
      );
    }
    for (const [root, read] of out.errors) {
      this.report(
        'UNHANDLED_FAILURE',
        `\`${read.name}\` can fail${read.name === root ? '' : ` (it depends on \`${root}\`)`}: wrap this part of the view in \`{#await} … {else error as |e|} … {/await}\`, or add \`catch (e) => …\` to the \`await\``,
        read.start,
        read.end,
      );
    }
    for (const member of c.members) {
      if (member.kind !== 'action' || member.catchBody) continue;
      const w = this.info.get(member.name)?.walk;
      const shown = new RegExp(`\\bfailure\\(\\s*${member.name}\\s*\\)`).test(this.m.source.slice(c.span.start, c.span.end));
      if (w?.hasAwait && !shown) {
        this.report(
          'UNHANDLED_ACTION_FAILURE',
          `if \`${member.name}\` fails, nothing shows it: add \`catch (e) { … }\` or show \`failure(${member.name})\` (\`gx explain UNHANDLED_ACTION_FAILURE\`)`,
          member.nameSpan.start,
          member.nameSpan.end,
          'warning',
        );
      }
    }
    if (c.isResource) return this.emitResource();
    let tpl = out.tpl + this.effects.map((e) => `{{${e}}}`).join('');
    tpl = tidyTemplate(tpl);
    // Each line's source line is that of the first node starting on it (or
    // the line above's, for lines like `{{else}}`).
    let last = -1;
    this.templateLines = tpl.split('\n').map((line) => {
      const m = MARK_RE_ONE.exec(line);
      if (m) last = this.m.lineOf(Number(m[1]));
      return last;
    });
    tpl = tpl.replace(MARK_RE, '');

    return this.emitClass(tpl);
  }

  // ---------------------------------------------------------------------------
  // Members

  walkMember(member: Member) {
    const base = { resolve: this.resolve, report: this.report };
    switch (member.kind) {
      case 'source': {
        const w = this.walk(member.init, { ...base, mode: 'expr', imperative: false, context: "a source's initial value" });
        if (!member.linked && w.reads.some((r) => r.name.startsWith('@') && !r.deferred)) {
          this.report(
            'ARG_COPY',
            `\`${member.name}\` copies an argument once, so it goes stale when the parent passes a new value: write \`source ${member.name} = …\` to follow it (\`gx explain ARG_COPY\`)`,
            member.nameSpan.start,
            member.nameSpan.end,
            'warning',
          );
        }
        this.info.set(member.name, { member, reads: w.reads, walk: w });
        break;
      }
      case 'equation': {
        const w = this.walk(member.expr, { ...base, mode: 'expr', imperative: false, context: 'an equation' });
        this.info.set(member.name, { member, reads: w.reads, walk: w });
        break;
      }
      case 'await': {
        const w = this.walk(member.expr, { ...base, mode: 'expr', imperative: false, awaitCall: true, context: 'an equation' });
        let catchWalk: WalkResult | undefined;
        if (member.catchExpr) {
          catchWalk = this.walk(member.catchExpr, {
            ...base,
            mode: 'expr',
            imperative: false,
            params: member.catchParam ? [member.catchParam] : [],
            context: 'a catch fallback',
          });
        }
        this.info.set(member.name, { member, reads: [...w.reads, ...(catchWalk?.reads ?? [])], walk: w, catchWalk });
        this.usesStore ||= w.usesStore;
        break;
      }
      case 'action': {
        const params = paramNames(member.params, this.report) ?? [];
        const w = this.walk(member.body, { ...base, mode: 'block', imperative: true, guess: true, params, context: 'an action' });
        let catchWalk: WalkResult | undefined;
        if (member.catchBody) {
          catchWalk = this.walk(member.catchBody, {
            ...base,
            mode: 'block',
            imperative: true,
            params: [...(member.catchParam ? [member.catchParam] : []), ...params],
            context: "an action's catch block",
          });
        }
        this.info.set(member.name, { member, reads: w.reads, walk: w, catchWalk });
        this.usesStore ||= w.usesStore;
        break;
      }
      case 'machine': {
        const w = this.walk(member.expr, { ...base, mode: 'expr', imperative: false, context: 'a machine definition' });
        this.info.set(member.name, { member, reads: w.reads, walk: w });
        break;
      }
      case 'service':
        this.info.set(member.name, { member, reads: [] });
        break;
      case 'effect':
        break;
    }
  }

  /** The member names a `class { … }` block declares. */
  rawMemberNames(body: Src): string[] {
    try {
      const ast: any = babelParse(`class __Raw extends Object {${body.text}}`, { sourceType: 'module', plugins: ['typescript', 'decorators-legacy'] });
      const names: string[] = [];
      for (const m of ast.program.body[0].body.body) if (m.key?.type === 'Identifier' && !m.computed) names.push(m.key.name);
      return names;
    } catch (e: any) {
      this.report('SYNTAX', `in \`class { … }\`: ${String(e.message).replace(/\s*\(\d+:\d+\)$/, '')}`, body.start, body.start + 1);
      return [];
    }
  }

  /** Bindings whose value is derived from others: equations, awaits and linked sources. */
  isDerived(name: string): boolean {
    const k = this.bindings.get(name)?.kind;
    if (k === 'equation' || k === 'await') return true;
    const m = this.info.get(name)?.member;
    return m?.kind === 'source' && m.linked;
  }

  depsOf(name: string): string[] {
    const info = this.info.get(name);
    if (!info) return [];
    return info.reads
      .filter((r) => !r.deferred)
      .map((r) => r.name)
      .filter((n) => this.isDerived(n));
  }

  checkCycles() {
    const state = new Map<string, 'visiting' | 'done'>();
    const stack: string[] = [];
    const reported = new Set<string>();
    const visit = (name: string) => {
      const s = state.get(name);
      if (s === 'done') return;
      if (s === 'visiting') {
        const cycle = [...stack.slice(stack.indexOf(name)), name];
        const first = cycle[0];
        if (!reported.has(first)) {
          for (const n of cycle) reported.add(n);
          const info = this.info.get(first)!;
          const span = 'nameSpan' in info.member ? info.member.nameSpan : info.member.span;
          this.report('CYCLE', `\`${first}\` depends on itself: ${cycle.join(' → ')}`, span.start, span.end);
        }
        return;
      }
      state.set(name, 'visiting');
      stack.push(name);
      for (const d of this.depsOf(name)) visit(d);
      stack.pop();
      state.set(name, 'done');
    };
    for (const [name] of this.bindings) if (this.isDerived(name)) visit(name);
  }

  /** Every `await` binding that `name` transitively waits for. */
  pendingRoots(name: string, seen = new Set<string>()): Set<string> {
    const memo = this.pendingRootsMemo.get(name);
    if (memo) return memo;
    const out = new Set<string>();
    if (seen.has(name)) return out;
    seen.add(name);
    const kind = this.bindings.get(name)?.kind;
    if (kind === 'await') out.add(name);
    if (this.isDerived(name)) for (const d of this.depsOf(name)) for (const r of this.pendingRoots(d, seen)) out.add(r);
    this.pendingRootsMemo.set(name, out);
    return out;
  }

  /** The `await` bindings whose failure reaches a reader of `name` (stopping at `catch`). */
  errorRoots(name: string, seen = new Set<string>()): Set<string> {
    const memo = this.errorRootsMemo.get(name);
    if (memo) return memo;
    const out = new Set<string>();
    if (seen.has(name)) return out;
    seen.add(name);
    const info = this.info.get(name);
    const kind = this.bindings.get(name)?.kind;
    if (kind === 'await' && (info!.member as AwaitMember).catchExpr) {
      this.errorRootsMemo.set(name, out);
      return out;
    }
    if (kind === 'await') out.add(name);
    if (this.isDerived(name)) for (const d of this.depsOf(name)) for (const r of this.errorRoots(d, seen)) out.add(r);
    this.errorRootsMemo.set(name, out);
    return out;
  }

  /** The direct async inputs of an `await` binding (the states it must wait on before it can start). */
  upstreamStates(name: string): string[] {
    const out = new Set<string>();
    for (const d of this.depsOf(name)) for (const r of this.pendingRoots(d)) out.add(r);
    out.delete(name);
    return [...out];
  }

  typeSuffix(type: string | null): string {
    return type ? `: ${type}` : '';
  }

  emitMember(member: Member) {
    const gts = this.gts;
    const info = this.info.get('name' in member ? member.name : '');
    switch (member.kind) {
      case 'source': {
        const code = info!.walk!.code;
        if (member.linked) {
          // Follows `code` until written; a write holds until `code` changes.
          const linked = this.m.rt('linked');
          const t = member.type ? `<${member.type}>` : '';
          const vt = gts ? `: this['__s_${member.name}']['value']` : '';
          this.addMember(
            `__s_${member.name} = ${linked}${t}(() => ${wrapForArrow(code)});`,
            `get ${member.name}() { return this.__s_${member.name}.value; }`,
            `set ${member.name}(value${vt}) { this.__s_${member.name}.value = value; }`,
          );
          break;
        }
        if (gts) {
          const tracked = this.m.use('@glimmer/tracking', 'tracked');
          this.addMember(`@${tracked} ${member.name}${this.typeSuffix(member.type)} = ${code};`);
        } else {
          const cell = this.m.rt('cell');
          const t = member.type ?? 'any';
          this.addMember(
            `__s_${member.name} = ${cell}<${t}>(${code});`,
            `get ${member.name}(): ${t} { return this.__s_${member.name}.value; }`,
            `set ${member.name}(value: ${t}) { this.__s_${member.name}.value = value; }`,
          );
        }
        break;
      }
      case 'equation': {
        const code = info!.walk!.code;
        const t = this.typeSuffix(member.type);
        if (gts) {
          const cached = this.m.use('@glimmer/tracking', 'cached');
          this.addMember(`@${cached} get ${member.name}()${t} {\n  return ${code};\n}`);
        } else {
          const cached = this.m.rt('cached');
          this.addMember(`get ${member.name}()${t} {\n  return ${cached}(this, ${JSON.stringify(member.name)}, () => ${code});\n}`);
        }
        break;
      }
      case 'await':
        this.emitAwait(member, info!);
        break;
      case 'action':
        this.emitAction(member, info!.walk!);
        break;
      case 'effect':
        this.emitEffect(member);
        break;
      case 'class': {
        if (this.m.strict) this.report('RAW_CLASS', '`class { … }` is not checked (strict mode): use sources, equations and actions where they fit', member.span.start, member.span.start + 5);
        if (!gts && /^\s*@[A-Za-z]/m.test(member.body.text)) {
          this.report('RAW_DECORATOR', 'decorators in `class { … }` need a build step: they work in the .gts output (the Vite plugin or `gx compile`), not in the in-browser runtime target', member.span.start, member.span.start + 5);
        }
        this.addMember(dedent(member.body.text).trim());
        break;
      }
      case 'service': {
        if (gts) {
          const service = this.m.use('@ember/service', 'service');
          const reg = member.registryName === member.name ? '' : `(${JSON.stringify(member.registryName)})`;
          this.addMember(`@${service}${reg} declare ${member.name}${member.type ? `: ${member.type}` : ': any'};`);
        } else {
          const serviceFor = this.m.rt('serviceFor');
          this.addMember(`get ${member.name}() {\n  return ${serviceFor}(this, ${JSON.stringify(member.registryName)});\n}`);
        }
        break;
      }
      case 'machine': {
        // One actor per component instance, started now and stopped when the
        // component is destroyed. A config object literal is turned into a
        // machine with createMachine; anything else is used as actor logic.
        const w = info!.walk!;
        const machine = this.m.use('@emberscript/runtime/xstate', 'machine', '__machine');
        let ast = w.ast;
        while (ast?.type?.startsWith('TS')) ast = ast.expression;
        const logic = ast?.type === 'ObjectExpression' ? `${this.m.use('xstate', 'createMachine', '__createMachine')}(${w.code})` : w.code;
        this.addMember(`${member.name} = ${machine}(this, ${logic});`);
        break;
      }
    }
  }

  emitAwait(member: AwaitMember, info: MemberInfo) {
    const name = member.name;
    const w = info.walk!;
    const gts = this.gts;
    const call = info.walk!.ast;
    let callNode = call;
    while (callNode && callNode.type?.startsWith('TS')) callNode = callNode.expression;
    const isRequest = callNode?.type === 'CallExpression' && callNode.callee.type === 'Identifier' && callNode.callee.name === 'request' && this.resolve('request')?.kind === 'builtin';
    if (isRequest) this.usesStore = true;
    const kind = isRequest ? 'request' : 'promise';
    const version = `this.__${name}_v`;
    let callCode: string;
    if (isRequest) {
      const reqFn = this.m.rt('request');
      callCode = w.code.replace(/^this\.store\.request\(/, `${reqFn}(this.store, ${version}, `);
    } else {
      callCode = `(${version}, ${w.code})`;
    }
    const upstream = this.upstreamStates(name).map((u) => `this.__${u}_s`);
    const when = this.m.rt('when');
    const stateFn = this.m.rt(kind === 'request' ? 'requestState' : 'promiseState');
    const valueFn = this.m.rt('value');
    const stateType = this.m.useType(RUNTIME_MODULE, 'AsyncState');

    if (gts) {
      const tracked = this.m.use('@glimmer/tracking', 'tracked');
      const cached = this.m.use('@glimmer/tracking', 'cached');
      this.addMember(`@${tracked} __${name}_v = 0;`);
      this.addMember(`@${cached} get __${name}_q() {\n  return ${when}([${upstream.join(', ')}], () => ${callCode});\n}`);
    } else {
      const cell = this.m.rt('cell');
      const cached = this.m.rt('cached');
      this.addMember(`__s___${name}_v = ${cell}(0);`);
      this.addMember(`get __${name}_v(): number { return this.__s___${name}_v.value; }`);
      this.addMember(`set __${name}_v(value: number) { this.__s___${name}_v.value = value; }`);
      this.addMember(`get __${name}_q() {\n  return ${cached}(this, ${JSON.stringify(`__${name}_q`)}, () => ${when}([${upstream.join(', ')}], () => ${callCode}));\n}`);
    }
    const settle = this.m.rt('settle');
    this.addMember(
      `get __${name}_s(): ${stateType} {\n  return ${settle}(this, ${JSON.stringify(name)}, ${version}, ${stateFn}(this.__${name}_q));\n}`,
    );
    const t = this.typeSuffix(member.type);
    const guessed = this.m.rt('guessed');
    if (member.catchExpr) {
      const param = member.catchParam ?? '__error';
      this.addMember(
        `get ${name}()${t} {\n  return ${guessed}(this, ${JSON.stringify(name)}, () => {\n    const s = this.__${name}_s;\n    if (s.isError) {\n      const ${param} = s.reason;\n      return ${info.catchWalk!.code};\n    }\n    return ${valueFn}(s, '${kind}');\n  });\n}`,
      );
    } else {
      this.addMember(`get ${name}()${t} {\n  return ${guessed}(this, ${JSON.stringify(name)}, () => ${valueFn}(this.__${name}_s, '${kind}'));\n}`);
    }
    this.addMember(`__refresh_${name} = () => {\n  this.__${name}_v++;\n};`);
  }

  /**
   * `@size: Size = 'md'` → a cached `__arg_size` getter (`this.args.size ??
   * 'md'`), which every read of `@size` uses. Cached, so a default like `[]`
   * is the same array on every read.
   */
  emitArgDefaults() {
    for (const a of this.c.args) {
      if (!a.default) continue;
      this.origin = a.span;
      const w = this.walk(a.default, { resolve: this.resolve, report: this.report, mode: 'expr', imperative: false, context: "an argument's default" });
      if (w.reads.some((r) => r.name === `@${a.name}`)) {
        this.report('ARG_DEFAULT_SELF', `the default of \`@${a.name}\` can't read \`@${a.name}\` itself`, a.default.start, a.default.start + a.default.text.length);
      }
      const code = `this.args.${a.name} ?? ${/^[\w$.'"\[\]-]+$/.test(w.code) ? w.code : `(${w.code})`}`;
      const id = `__arg_${a.name}`;
      if (this.gts) {
        const cached = this.m.use('@glimmer/tracking', 'cached');
        // Typed as the argument (never missing): a default of the wrong type
        // fails here, and a function default gets its parameter types.
        const tp = this.c.typeParams ? `<${splitTypeParams(this.c.typeParams).join(', ')}>` : '';
        const t = a.type ? `: NonNullable<${this.c.name}Signature${tp}['Args']['${a.name}']>` : '';
        this.addMember(`@${cached} get ${id}()${t} {\n  return ${code};\n}`);
      } else {
        this.addMember(`get ${id}() {\n  return ${this.m.rt('cached')}(this, ${JSON.stringify(id)}, () => ${code});\n}`);
      }
    }
    this.origin = null;
  }

  emitAction(member: ActionMember, w: WalkResult) {
    // Every action runs as a transaction: `__t` records its guesses, and the
    // runtime tracks whether it is pending and how it last failed.
    const action = this.m.rt('action');
    const transaction = this.gts ? `__t: ${this.m.useType(RUNTIME_MODULE, 'Transaction')}` : '__t';
    const params = member.params.text.trim() ? `${transaction}, ${member.params.text}` : transaction;
    // An action that reads loaded data waits for it before its body runs
    // (a click can come before the data has arrived).
    const roots = new Set<string>();
    for (const r of w.reads) for (const root of this.pendingRoots(r.name)) roots.add(root);
    const waitFor = roots.size ? `() => [${[...roots].map((r) => `this.__${r}_q`).join(', ')}]` : 'undefined';
    const info = this.info.get(member.name)!;
    // `catch (e) { … }` handles the failure: guesses are still undone and
    // `failure(action)` still reports it, but it is not rethrown or logged.
    // The catch sees the error and the action's parameters.
    const errParam = member.catchParam ? (this.gts ? `${member.catchParam}: any` : member.catchParam) : this.gts ? '__error: any' : '__error';
    const catchParams = member.params.text.trim() ? `${errParam}, ${member.params.text}` : member.catchParam ? errParam : '';
    const onError = info.catchWalk ? `, async (${catchParams}) => ${info.catchWalk.code}` : '';
    const policy = member.policy ? `, ${JSON.stringify(member.policy)}` : '';
    const extra = policy
      ? `, ${waitFor}, ${onError ? onError.slice(2) : 'undefined'}${policy}`
      : onError
        ? `, ${waitFor}${onError}`
        : waitFor === 'undefined'
          ? ''
          : `, ${waitFor}`;
    let body = w.code;
    const refreshes: string[] = [];
    for (const a of member.affects) {
      if (this.resolve(a.name)?.kind !== 'await') {
        this.report('AFFECTS_TARGET', `\`affects ${a.name}\`: only values loaded with \`${a.name} = await …\` can be refreshed`, a.span.start, a.span.end);
        continue;
      }
      refreshes.push(`this.__refresh_${a.name}();`);
    }
    // Refreshed on success, before the action's guesses are released, so the
    // guessed values stay up until the new data arrives.
    if (refreshes.length) body = `{ __t.onCommit(() => { ${refreshes.join(' ')} });${body.slice(1)}`;
    this.addMember(`${member.name} = ${action}(this, ${JSON.stringify(member.name)}, async (${params}) => ${body}${extra});`);
  }

  emitEffect(member: EffectMember) {
    const base = { resolve: this.resolve, report: this.report };
    const deps = member.deps.map((d) => this.walk(d, { ...base, mode: 'expr', imperative: false, context: "an effect's dependency list" }));
    const body = this.walk(member.body, { ...base, mode: 'block', imperative: true, context: 'an effect' });
    const depNames = new Set(deps.flatMap((d) => d.reads.map((r) => r.name)));
    for (const w of new Set(body.writes)) {
      if (depNames.has(w)) {
        this.report('EFFECT_WRITES_DEP', `this effect writes \`${w}\`, which it reacts to, so it re-runs itself (\`gx explain EFFECT_WRITES_DEP\`)`, member.span.start, member.span.start + 6, 'warning');
      }
    }
    this.usesStore ||= body.usesStore || deps.some((d) => d.usesStore);
    const id = `__effect${++this.counter}`;
    const effect = this.m.rt('effect');
    const asyncKw = body.hasAwait ? 'async ' : '';
    this.addMember(
      `get ${id}() {\n  return ${effect}(this, ${JSON.stringify(id)}, [${deps.map((d) => d.code).join(', ')}], ${asyncKw}() => ${body.code});\n}`,
    );
    this.effects.push(`this.${id}`);
  }

  // ---------------------------------------------------------------------------
  // View

  renderNodes(nodes: MarkupNode[], ctx: ViewCtx): RenderOut {
    const out: RenderOut = { tpl: '', pending: new Map(), errors: new Map() };
    for (const node of nodes) merge(out, this.renderNode(node, ctx));
    return out;
  }

  renderNode(node: MarkupNode, ctx: ViewCtx): RenderOut {
    const out = this.renderNodeInner(node, ctx);
    // Marks where this node came from, for the source map (removed after tidying).
    if (node.kind !== 'text') out.tpl = `${MARK_OPEN}${node.span.start}${MARK_CLOSE}${out.tpl}`;
    return out;
  }

  renderNodeInner(node: MarkupNode, ctx: ViewCtx): RenderOut {
    this.origin = { start: node.span.start, end: node.span.start };
    switch (node.kind) {
      case 'text':
        // Glimmer treats whitespace like HTML, so the source's layout is kept.
        return { tpl: escapeText(node.text), pending: new Map(), errors: new Map() };
      case 'yield': {
        const name = node.to ?? 'default';
        const out: RenderOut = { tpl: '', pending: new Map(), errors: new Map() };
        const types: string[] = [];
        const vals = node.values.map((v) => {
          const r = this.value(v, ctx, 'value', true);
          merge(out, { tpl: '', pending: r.pending, errors: r.errors });
          types.push(this.typeOfTemplateValue(r.sub));
          return r.sub;
        });
        const prev = this.blocks.get(name);
        this.blocks.set(name, prev && prev.length >= types.length ? prev : types);
        out.tpl = `{{yield${vals.map((v) => ` ${v}`).join('')}${node.to ? ` to=${JSON.stringify(node.to)}` : ''}}}`;
        return out;
      }
      case 'raw': {
        const r = this.rewriteRaw(node.text);
        return { tpl: `{{${r.text}}}`, pending: r.pending, errors: r.errors };
      }
      case 'rawBlock': {
        const out: RenderOut = { tpl: '', pending: new Map(), errors: new Map() };
        const open = this.rewriteRaw(node.open);
        merge(out, { tpl: '', pending: open.pending, errors: open.errors });
        out.tpl = `{{#${open.text}}}`;
        node.branches.forEach((b, i) => {
          if (b.head) {
            const h = this.rewriteRaw(b.head);
            merge(out, { tpl: '', pending: h.pending, errors: h.errors });
            out.tpl += `{{${h.text}}}`;
          }
          const body = this.withLocals(i === 0 ? node.params : [], ctx, (c) => this.renderNodes(b.body, c));
          out.tpl += body.tpl;
          merge(out, { ...body, tpl: '' });
        });
        out.tpl += `{{/${node.name}}}`;
        return out;
      }
      case 'let':
      case 'eachIn':
      case 'inElement': {
        const out: RenderOut = { tpl: '', pending: new Map(), errors: new Map() };
        const lower = (v: Src) => {
          const r = this.value(v, ctx);
          merge(out, { tpl: '', pending: r.pending, errors: r.errors });
          return r.sub;
        };
        const params = node.kind === 'inElement' ? [] : node.params;
        let types: (string | null)[] = [];
        let head: string;
        if (node.kind === 'let') {
          const subs = node.values.map(lower);
          types = subs.map((v) => this.typeOfTemplateValue(v));
          head = `{{#let ${subs.join(' ')} as |${params.join(' ')}|}}`;
        } else if (node.kind === 'eachIn') {
          const obj = lower(node.object);
          const ot = this.typeOfTemplateValue(obj);
          types = ['string', ot === 'unknown' ? null : `NonNullable<${ot}>[keyof NonNullable<${ot}>]`];
          head = `{{#each-in ${obj} as |${params.join(' ')}|}}`;
        } else {
          head = `{{#in-element ${lower(node.target)}}}`;
        }
        this.pushLocalTypes(params, types);
        const body = this.withLocals(params, ctx, (c) => this.renderNodes(node.body, c));
        this.popLocalTypes(params);
        merge(out, { ...body, tpl: '' });
        let inverse = '';
        if (node.kind === 'eachIn' && node.inverse) {
          const inv = this.renderNodes(node.inverse, ctx);
          merge(out, { ...inv, tpl: '' });
          inverse = `{{else}}${inv.tpl}`;
        }
        const close = node.kind === 'let' ? 'let' : node.kind === 'eachIn' ? 'each-in' : 'in-element';
        out.tpl = `${head}${body.tpl}${inverse}{{/${close}}}`;
        return out;
      }
      case 'outlet':
        return { tpl: '{{outlet}}', pending: new Map(), errors: new Map() };
      case 'expr': {
        const v = this.value(node.expr, ctx);
        return { tpl: `{{${v.mustache}}}`, pending: v.pending, errors: v.errors };
      }
      case 'element':
        return this.renderElement(node, ctx);
      case 'if': {
        const out: RenderOut = { tpl: '', pending: new Map(), errors: new Map() };
        node.branches.forEach((b, i) => {
          let open: string;
          if (b.cond) {
            const v = this.value(b.cond, ctx, b.negate ? 'not' : 'cond');
            merge(out, { tpl: '', pending: v.pending, errors: v.errors });
            open = i === 0 ? `{{#if ${v.sub}}}` : `{{else if ${v.sub}}}`;
          } else {
            open = '{{else}}';
          }
          const body = this.renderNodes(b.body, ctx);
          out.tpl += open + body.tpl;
          merge(out, { ...body, tpl: '' });
        });
        out.tpl += '{{/if}}';
        if (node.match && this.gts) {
          // `{#match}` without `{else}`: TypeScript checks every case is covered.
          const quiet = () => {};
          const opts = { mode: 'expr' as const, imperative: false, resolve: this.resolve, report: quiet };
          const subject = walk(node.match.subject, opts).code;
          const cases = node.match.cases.map((c) => `__v === (${walk(c, opts).code})`).join(' || ');
          const locals = ctx.locals.filter((l) => new RegExp(`\\b${l}\\b`).test(node.match!.subject.text));
          const params = locals.map((l) => `${l}: ${this.typeOfLocal(l)}`).join(', ');
          this.addHelper(
            `// {#match} without {else}: a missing case fails to type-check here.\n__match${++this.counter} = (${params}): void => {\n  const __v = ${subject};\n  if (${cases}) return;\n  const __missingCase: never = __v;\n  void __missingCase;\n};`,
          );
        }
        return out;
      }
      case 'each': {
        const list = this.value(node.list, ctx);
        const keyAttr = node.key ? ` key=${JSON.stringify(node.key)}` : '';
        const locals = [node.item, ...(node.index ? [node.index] : [])];
        if (node.index) this.indexLocals.add(node.index);
        this.localsStack.push(...locals);
        this.pushLocalTypes(locals, [this.iterElementType(this.typeOfTemplateValue(list.sub)), 'number']);
        const body = this.renderNodes(node.body, { locals: [...ctx.locals, ...locals] });
        this.popLocalTypes(locals);
        this.localsStack.length -= locals.length;
        const inverse = node.inverse ? this.renderNodes(node.inverse, ctx) : null;
        const out: RenderOut = {
          tpl: `{{#each ${list.sub}${keyAttr} as |${locals.join(' ')}|}}${body.tpl}${inverse ? `{{else}}${inverse.tpl}` : ''}{{/each}}`,
          pending: new Map(),
          errors: new Map(),
        };
        merge(out, { tpl: '', pending: list.pending, errors: list.errors });
        merge(out, { ...body, tpl: '' });
        if (inverse) merge(out, { ...inverse, tpl: '' });
        return out;
      }
      case 'loading': {
        const body = this.renderNodes(node.body, ctx);
        const fallback = this.renderNodes(node.fallback, ctx);
        const states = [...body.pending.keys()].map((r) => `this.__${r}_s`);
        const out: RenderOut = { tpl: '', pending: fallback.pending, errors: new Map() };
        merge(out, { tpl: '', pending: new Map(), errors: body.errors });
        merge(out, { tpl: '', pending: new Map(), errors: fallback.errors });
        if (states.length === 0) {
          out.tpl = body.tpl;
          return out;
        }
        const id = `__pending${++this.counter}`;
        const anyPending = this.m.rt('anyPending');
        this.addHelper(`get ${id}(): boolean {\n  return ${anyPending}(${states.join(', ')});\n}`);
        out.tpl = `{{#if this.${id}}}${fallback.tpl}{{else}}${body.tpl}{{/if}}`;
        return out;
      }
      case 'errored': {
        const body = this.renderNodes(node.body, ctx);
        this.localsStack.push(node.param);
        this.pushLocalTypes([node.param], ['Error']);
        const fallback = this.renderNodes(node.fallback, { locals: [...ctx.locals, node.param] });
        this.popLocalTypes([node.param]);
        this.localsStack.length -= 1;
        const states = [...body.errors.keys()].map((r) => `this.__${r}_s`);
        const out: RenderOut = { tpl: '', pending: new Map(), errors: fallback.errors };
        merge(out, { tpl: '', pending: body.pending, errors: new Map() });
        merge(out, { tpl: '', pending: fallback.pending, errors: new Map() });
        if (states.length === 0) {
          out.tpl = body.tpl;
          return out;
        }
        const id = `__error${++this.counter}`;
        const firstError = this.m.rt('firstError');
        this.addHelper(`get ${id}(): Error | null {\n  return ${firstError}(${states.join(', ')});\n}`);
        out.tpl = `{{#if this.${id}}}{{#let this.${id} as |${node.param}|}}${fallback.tpl}{{/let}}{{else}}${body.tpl}{{/if}}`;
        return out;
      }
    }
  }

  /**
   * Scoped `<style>` blocks belong at the top level of the view (where
   * ember-scoped-css expects them). For the `runtime` target, picks the class
   * that scopes them.
   */
  checkStyles(nodes: MarkupNode[], depth: number) {
    const visit = (list: MarkupNode[], d: number) => {
      for (const n of list) {
        if (n.kind === 'element') {
          if (n.tag === 'style' && !n.attrs.some((a) => a.name === 'global')) {
            if (d > 0) {
              this.report('STYLE_PLACEMENT', 'a scoped `<style>` goes at the top level of the view (write `<style global>` for global CSS)', n.span.start, n.span.start + 6);
            } else if (!this.gts) {
              const css = n.children.map((c) => (c.kind === 'text' ? c.text : '')).join('');
              this.scopeClass ??= hashClass(`${this.c.name}\n${css}`);
            }
          }
          visit(n.children, d + 1);
        } else if (n.kind === 'if') n.branches.forEach((b) => visit(b.body, d + 1));
        else if (n.kind === 'each') {
          visit(n.body, d + 1);
          if (n.inverse) visit(n.inverse, d + 1);
        }
        else if (n.kind === 'loading' || n.kind === 'errored') {
          visit(n.body, d + 1);
          visit(n.fallback, d + 1);
        }
      }
    };
    visit(nodes, depth);
  }

  /**
   * `<Link @route="users.show" @params={user_id: u.id} @query={tab: 'posts'}>`:
   * the `<LinkTo>` arguments, and the modifier that prefetches the route
   * when the pointer rests on the link or it gets focus.
   */
  linkParts(node: ElementNode, ctx: ViewCtx, out: RenderOut): string[] {
    const attr = (n: string) => node.attrs.find((a) => a.name === n);
    const route = attr('@route');
    const params = attr('@params');
    const query = attr('@query');
    const prefetch = attr('@prefetch');
    const sub = (a: Attr | undefined): string | null => {
      if (!a) return null;
      const v = objectSugar(a.value);
      if (v.kind === 'string') return JSON.stringify(v.text);
      if (v.kind !== 'expr') {
        this.report('LINK_ARGS', `give \`${a.name}\` a value: \`${a.name}={…}\``, a.span.start, a.span.end);
        return null;
      }
      const r = this.value(v.expr, ctx);
      merge(out, { tpl: '', pending: r.pending, errors: r.errors });
      return r.sub;
    };
    if (!route) {
      this.report('LINK_ARGS', '`<Link>` needs `@route`: `<Link @route="users.show" @params={user_id: user.id}>`', node.span.start, node.span.start + 5);
      return [];
    }
    const routeSub = sub(route) ?? '""';
    const paramsSub = sub(params);
    const querySub = sub(query);
    // Checked against the app's route files when the name is written out.
    if (route.value.kind === 'string') {
      const astOf = (a: Attr | undefined) => {
        const v = a && objectSugar(a.value);
        if (v?.kind !== 'expr') return null;
        return this.walk(v.expr, { mode: 'expr', imperative: false, resolve: this.resolve, report: () => {}, context: 'a link' }).ast;
      };
      checkLink(route.value.text, [route.span.start, route.span.end], astOf(params), astOf(query), () => [(params ?? query ?? route).span.start, (params ?? query ?? route).span.end], (c, m, st, en) => this.report(c, m, st, en));
    }
    const parts = [`@route=${route.value.kind === 'string' ? JSON.stringify(route.value.text) : `{{${routeSub}}}`}`];
    if (paramsSub) {
      const models = this.m.use('@emberscript/runtime/routes', 'gxLinkModels');
      this.templateScope.add(models);
      parts.push(`@models={{${models} ${routeSub} ${paramsSub}}}`);
    }
    if (querySub) parts.push(`@query={{${querySub}}}`);
    const off = prefetch && prefetch.value.kind === 'expr' && prefetch.value.expr.text.trim() === 'false';
    if (!off) {
      const pre = this.m.use('@emberscript/runtime/routes', 'gxPrefetch');
      this.templateScope.add(pre);
      const pf = prefetch && prefetch.value.kind === 'expr' && prefetch.value.expr.text.trim() !== 'true' ? sub(prefetch) : null;
      const call = `${pre} ${routeSub} ${paramsSub ?? '(hash)'} ${querySub ?? '(hash)'}`;
      parts.push(pf ? `{{${pre} ${routeSub} ${paramsSub ?? '(hash)'} ${querySub ?? '(hash)'} enabled=${pf}}}` : `{{${call}}}`);
    }
    return parts;
  }

  renderElement(node: ElementNode, ctx: ViewCtx): RenderOut {
    const out: RenderOut = { tpl: '', pending: new Map(), errors: new Map() };
    const rootName = node.tag.split('.')[0];
    const isComponent =
      /^[A-Z]/.test(node.tag) || node.tag.startsWith('@') || (node.tag.includes('.') && !node.tag.startsWith(':')) || this.resolve(rootName)?.kind === 'local';
    if (/^[a-z][a-z0-9]*$/.test(node.tag) && ctx.locals.includes(node.tag)) {
      // Glimmer treats `<p>` as an invocation of the block param `p`.
      this.report('LOCAL_SHADOWS_ELEMENT', `the block param \`${node.tag}\` hides the \`<${node.tag}>\` element inside its block: rename the param (e.g. \`as |${node.tag}Item|\`)`, node.span.start, node.span.start + node.tag.length + 1);
    }
    if (node.tag === 'style') {
      const css = node.children.map((c) => (c.kind === 'text' ? c.text : '')).join('');
      const global = node.attrs.some((a) => a.name === 'global');
      if (global) out.tpl = `<style>${css}</style>`;
      else if (this.gts) out.tpl = `<style scoped>${css}</style>`;
      else out.tpl = `<style>${this.scopeClass ? scopeCss(css, this.scopeClass) : css}</style>`;
      return out;
    }
    if (node.tag.startsWith(':')) return this.renderNamedBlock(node, ctx);
    if (node.blockParams.length && !isComponent) {
      this.report('BLOCK_PARAMS', 'only components and named blocks take `as |…|` block parameters', node.span.start, node.span.start + node.tag.length + 1);
    }
    // Runtime target with scoped styles: every element of this component gets the scope class.
    const scope = !isComponent && node.tag !== 'script' ? this.scopeClass : null;
    let scoped = false;
    // The tag as written in the template: `<this.x.Y>` for a component held in
    // a binding, `<@x>` for one passed in, `<f.Field>` for a yielded one.
    let tag = node.tag;
    // `<Link>`: the built-in link to a route, with params by name and
    // prefetching on hover. (An imported or local `Link` wins.)
    const link = node.tag === 'Link' && !this.resolve('Link') ? this.linkParts(node, ctx, out) : null;
    if (link) {
      tag = this.m.use('@ember/routing', 'LinkTo');
      this.templateScope.add(tag);
    } else if (isComponent) {
      const b = this.resolve(rootName);
      if (!b) {
        const what = rootName.startsWith('@') ? `\`${rootName}\` is not an argument of this component` : `\`<${node.tag}>\` is not defined: define it with \`component ${rootName}\` or import it`;
        this.report(rootName.startsWith('@') ? 'UNKNOWN_ARG' : 'UNKNOWN_COMPONENT', what, node.span.start, node.span.start + node.tag.length + 1);
      } else if (b.kind === 'module' || b.kind === 'module-io') {
        this.templateScope.add(rootName);
      } else if (['source', 'equation', 'await', 'machine', 'service', 'raw'].includes(b.kind)) {
        tag = `this.${node.tag}`;
      }
    }
    const parts: string[] = [];
    /** Lowers an attribute value to template syntax: `"text"`, `{{expr}}` or `"text {{expr}}"`. */
    const attrValue = (value: Attr['value'], suffix = ''): string => {
      if (value.kind === 'bool') return suffix ? JSON.stringify(suffix.trim()) : '';
      if (value.kind === 'string') return JSON.stringify(value.text + suffix).replace(/\{\{/g, '\\{{');
      if (value.kind === 'expr' && !suffix) {
        const v = this.value(value.expr, ctx);
        merge(out, { tpl: '', pending: v.pending, errors: v.errors });
        return `{{${v.mustache}}}`;
      }
      if (value.kind === 'raw') {
        const r = this.rewriteRaw(value.text);
        merge(out, { tpl: '', pending: r.pending, errors: r.errors });
        return suffix ? `"{{${r.text}}}${suffix}"` : `{{${r.text}}}`;
      }
      const items = value.kind === 'expr' ? [value.expr] : value.parts;
      let text = '';
      for (const p of items) {
        if (typeof p === 'string') {
          text += p.replace(/"/g, '&quot;').replace(/\{\{/g, '\\{{');
          continue;
        }
        const v = this.value(p, ctx);
        merge(out, { tpl: '', pending: v.pending, errors: v.errors });
        text += `{{${v.mustache}}}`;
      }
      return `"${text}${suffix}"`;
    };
    if (link) parts.push(...link);
    for (const attr of node.attrs) {
      if (link && ['@route', '@params', '@query', '@prefetch'].includes(attr.name)) continue;
      if (attr.name === '...attributes') {
        parts.push('...attributes');
        // On a component, the element is that component's: typed as a DOM Element.
        this.elementTypes.add(isComponent ? '*' : node.tag);
        continue;
      }
      if (attr.name.startsWith('@')) {
        if (!isComponent) {
          this.report('ARG_ON_ELEMENT', `\`${attr.name}\` is a component argument, but \`<${node.tag}>\` is an HTML element`, attr.span.start, attr.span.end);
          continue;
        }
        parts.push(attr.value.kind === 'bool' ? `${attr.name}={{true}}` : `${attr.name}=${attrValue(objectSugar(attr.value))}`);
        continue;
      }
      if (/^on[A-Z]/.test(attr.name) && !isComponent) {
        const event = attr.name.slice(2).toLowerCase();
        this.report('EVENT_ATTRIBUTE', `listen to events with a modifier: \`{on "${event}" handler}\``, attr.span.start, attr.span.end);
        continue;
      }
      if (scope && attr.name === 'class') {
        scoped = true;
        parts.push(`class=${attrValue(attr.value, ` ${scope}`)}`);
        continue;
      }
      const v = attrValue(attr.value);
      parts.push(v ? `${attr.name}=${v}` : attr.name);
    }
    for (const mod of node.modifiers) {
      // On a component, modifiers apply to the element it spreads `...attributes` onto.
      if (mod.name === 'raw') {
        const r = this.rewriteRaw(mod.text);
        merge(out, { tpl: '', pending: r.pending, errors: r.errors });
        parts.push(`{{${r.text}}}`);
        continue;
      }
      if (mod.name === 'setValue') {
        const v = this.value(mod.value, ctx);
        merge(out, { tpl: '', pending: v.pending, errors: v.errors });
        const setValue = this.m.use(RUNTIME_MODULE, 'setValue');
        this.templateScope.add(setValue);
        parts.push(`{{${setValue} ${v.sub}}}`);
        continue;
      }
      const on = this.m.use('@ember/modifier', 'on');
      this.templateScope.add(on);
      // `{on "submit" save}` with an action: the action gets the form's
      // FormData, and the browser's own submit is prevented.
      const name = mod.handler.text.trim();
      if (mod.event === 'submit' && /^[A-Za-z_$][\w$]*$/.test(name) && this.resolve(name)?.kind === 'action') {
        const id = `__e${++this.counter}`;
        const am = this.info.get(name)?.member;
        if (am?.kind === 'action' && !am.policy) {
          this.report('SUBMIT_WITHOUT_POLICY', `\`${name}\` can run twice if the form is submitted twice: add \`drop\` (\`action ${name}(…) drop { … }\`)`, mod.span.start, mod.span.end, 'warning');
        }
        this.addHelper(`${id} = ${this.m.rt('submit')}(this.${name});`);
        parts.push(`{{${on} "submit" this.${id}}}`);
        continue;
      }
      const v = this.value(mod.handler, ctx);
      merge(out, { tpl: '', pending: v.pending, errors: v.errors });
      parts.push(`{{${on} ${JSON.stringify(mod.event)} ${v.sub}}}`);
    }
    if (scope && !scoped) parts.push(`class="${scope}"`);
    if (isComponent && node.blockParams.length) parts.push(`as |${node.blockParams.join(' ')}|`);
    const open = `<${tag}${parts.length ? ' ' + parts.join(' ') : ''}`;
    const lower = node.tag.toLowerCase();
    const isVoid = !isComponent && VOID.has(lower);
    if (node.children.length === 0) {
      out.tpl = isVoid ? `${open}>` : isComponent ? `${open} />` : `${open}></${tag}>`;
      return out;
    }
    if (lower === 'style' || lower === 'script') {
      out.tpl = `${open}>${node.children.map((c) => (c.kind === 'text' ? c.text : '')).join('')}</${node.tag}>`;
      return out;
    }
    const children = this.withLocals(node.blockParams, ctx, (c) => this.renderNodes(node.children, c));
    merge(out, { ...children, tpl: '' });
    out.tpl = `${open}>${children.tpl}</${tag}>`;
    return out;
  }

  /**
   * Resolves `.gx` names in raw Glimmer (`{{…}}`): component bindings become
   * `this.name`, imports are put in scope, and `@args`, block locals and
   * Glimmer keywords and helpers are left alone. Reads of loaded data still
   * count for the loading and error checks.
   */
  rewriteRaw(src: Src): { text: string; pending: Map<string, Read>; errors: Map<string, Read> } {
    if (this.m.strict) this.report('RAW_GLIMMER', 'raw Glimmer `{{…}}` is not checked (strict mode): use .gx syntax where it exists', src.start - 2, src.start + src.text.length + 2);
    const pending = new Map<string, Read>();
    const errors = new Map<string, Read>();
    const t = src.text;
    const asMatch = /\bas\s*\|[^|]*\|\s*$/.exec(t);
    const limit = asMatch ? asMatch.index : t.length;
    let out = '';
    let i = 0;
    while (i < t.length) {
      const ch = t[i];
      if (i >= limit) {
        out += t.slice(i);
        break;
      }
      if (ch === '"' || ch === "'") {
        const close = t.indexOf(ch, i + 1);
        const end = close === -1 ? t.length : close + 1;
        out += t.slice(i, end);
        i = end;
        continue;
      }
      const m = /^[A-Za-z_$][\w$]*/.exec(t.slice(i));
      const prev = t[i - 1];
      if (m && !(prev && /[\w$.@:-]/.test(prev))) {
        const name = m[0];
        const after = t.slice(i + name.length);
        const isKey = /^\s*=(?!=)/.test(after);
        const dashed = after.startsWith('-');
        const b = isKey || dashed ? undefined : this.resolve(name);
        if (b && ['source', 'equation', 'await', 'action', 'machine', 'service', 'raw'].includes(b.kind)) {
          out += `this.${name}`;
          const read = { name, deferred: false, start: src.start + i, end: src.start + i + name.length };
          for (const root of this.pendingRoots(name)) if (!pending.has(root)) pending.set(root, read);
          for (const root of this.errorRoots(name)) if (!errors.has(root)) errors.set(root, read);
        } else {
          if (b && (b.kind === 'module' || b.kind === 'module-io')) this.templateScope.add(name);
          out += name;
        }
        i += name.length;
        continue;
      }
      out += ch;
      i++;
    }
    return { text: out, pending, errors };
  }

  /** Renders with block locals in scope. */
  withLocals<T>(locals: string[], ctx: ViewCtx, fn: (ctx: ViewCtx) => T): T {
    this.localsStack.push(...locals);
    try {
      return fn({ locals: [...ctx.locals, ...locals] });
    } finally {
      this.localsStack.length -= locals.length;
    }
  }

  /** `<:name as |x|>…</:name>`: a named block passed to the enclosing component. */
  renderNamedBlock(node: ElementNode, ctx: ViewCtx): RenderOut {
    if (node.attrs.length || node.modifiers.length) {
      this.report('NAMED_BLOCK', `named blocks take no attributes`, node.span.start, node.span.start + node.tag.length + 1);
    }
    const params = node.blockParams.length ? ` as |${node.blockParams.join(' ')}|` : '';
    const children = this.withLocals(node.blockParams, ctx, (c) => this.renderNodes(node.children, c));
    return { ...children, tpl: `<${node.tag}${params}>${children.tpl}</${node.tag}>` };
  }

  /**
   * Lowers an expression used in the view. Returns it as a mustache body
   * (`this.x`, `this.__e1 item`) and as a sub-expression (`this.x`, `(this.__e1 item)`).
   */
  value(e: Src, ctx: ViewCtx, use: 'value' | 'cond' | 'not' = 'value', typed = false): { mustache: string; sub: string; pending: Map<string, Read>; errors: Map<string, Read> } {
    const hb = /^!?\s*hasBlock\(\s*(?:(["'])([\w-]+)\1)?\s*\)$/.exec(e.text.trim());
    if (hb && this.resolve('hasBlock')?.kind === 'builtin') {
      const neg = e.text.trim().startsWith('!');
      const inner = `(has-block${hb[2] ? ` ${JSON.stringify(hb[2])}` : ''})`;
      const sub = neg ? `(if ${inner} false true)` : inner;
      return { mustache: sub.slice(1, -1), sub, pending: new Map(), errors: new Map() };
    }
    const w = this.walk(e, { mode: 'expr', imperative: false, resolve: this.resolve, report: this.report, context: 'the view' });
    this.usesStore ||= w.usesStore;
    const pending = new Map<string, Read>();
    const errors = new Map<string, Read>();
    for (const r of w.reads) {
      if (r.deferred) continue;
      for (const root of this.pendingRoots(r.name)) if (!pending.has(root)) pending.set(root, r);
      for (const root of this.errorRoots(r.name)) if (!errors.has(root)) errors.set(root, r);
    }
    const res = (mustache: string, sub: string) => ({ mustache, sub, pending, errors });
    if (!w.ok) return res('null', 'null');

    let ast = w.ast;
    const path = use === 'value' ? this.asPath(ast) : null;
    if (path) return res(path, path);
    const lit = use === 'value' ? literal(ast) : null;
    if (lit !== null) return res(lit, lit);

    if (use === 'cond') {
      const p = this.asPath(ast);
      // A plain name whose declared type can't be an array has the same
      // truthiness in Glimmer as in JavaScript, so use it directly: that keeps
      // TypeScript's narrowing (`{#if @church}` makes `@church` non-null).
      if (p && this.declaredNonArray(ast)) return res(p, p);
      if (p) {
        const truthy = this.m.use(RUNTIME_MODULE, 'truthy');
        this.templateScope.add(truthy);
        return res(`${truthy} ${p}`, `(${truthy} ${p})`);
      }
    }

    // `nonEmpty(a.b)`: a helper call in the template, so Glint narrows `a.b`
    // inside the block (it's a type guard).
    if ((use === 'value' || use === 'cond') && ast?.type === 'CallExpression' && ast.callee.type === 'Identifier' && ast.callee.name === 'nonEmpty' && this.resolve('nonEmpty')?.kind === 'builtin' && ast.arguments.length === 1) {
      const p = this.asPath(ast.arguments[0]);
      if (p) {
        const ne = this.m.use(RUNTIME_MODULE, 'nonEmpty');
        this.templateScope.add(ne);
        return res(`${ne} ${p}`, `(${ne} ${p})`);
      }
    }
    // `f(a.b, "x")` with a module function and plain arguments: a helper call in
    // the template, so it sees what an enclosing `{#if}` narrowed.
    if (use === 'value' && ast?.type === 'CallExpression' && ast.callee.type === 'Identifier' && ast.arguments.length) {
      const fb = this.resolve(ast.callee.name);
      const args = ast.arguments.map((a: any) => this.asPath(a) ?? literal(a));
      if (fb && (fb.kind === 'module' || fb.kind === 'module-io') && args.every((a: string | null) => a !== null)) {
        this.templateScope.add(ast.callee.name);
        const inv = `${ast.callee.name} ${args.join(' ')}`;
        return res(inv, `(${inv})`);
      }
    }
    const code = use === 'cond' ? `!!(${w.code})` : use === 'not' ? `!(${w.code})` : w.code;
    const locals = ctx.locals.filter((l) => w.locals.has(l));
    const id = `__e${++this.counter}`;
    while (ast?.type?.startsWith('TS')) ast = ast.expression;
    const isFn = ast?.type === 'ArrowFunctionExpression' || ast?.type === 'FunctionExpression';
    if (locals.length) {
      // Block locals come from `{{#each}}`/`{{#let}}`: typed from what they range over.
      const params = locals.map((l) => (this.gts ? `${l}: ${this.typeOfLocal(l)}` : l)).join(', ');
      this.addHelper(`${id} = (${params}) => ${wrapForArrow(code)};`, e.start);
      return res(`this.${id} ${locals.join(' ')}`, `(this.${id} ${locals.join(' ')})`);
    }
    if (isFn) this.addHelper(`${id} = ${code};`, e.start);
    else this.addHelper(`get ${id}() {\n  return ${code};\n}`, e.start);
    return res(`this.${id}`, `this.${id}`);
  }

  /**
   * The TypeScript type of a lowered template value, for the signature:
   * a generated getter or field's type, a helper's return type, or the
   * declared type of an argument or binding.
   */
  typeOfTemplateValue(sub: string): string {
    const cls = `${this.c.name}${this.c.typeParams ? `<${splitTypeParams(this.c.typeParams).join(', ')}>` : ''}`;
    let m = /^this\.(__e\d+)$/.exec(sub);
    if (m) return `${cls}['${m[1]}']`;
    m = /^\(this\.(__e\d+) /.exec(sub);
    if (m) return `ReturnType<${cls}['${m[1]}']>`;
    m = /^@([\w$]+)$/.exec(sub);
    if (m) return `${this.c.name}Signature${this.c.typeParams ? `<${splitTypeParams(this.c.typeParams).join(', ')}>` : ''}['Args']['${m[1]}']`;
    m = /^this\.([\w$]+)$/.exec(sub);
    if (m) return `${cls}['${m[1]}']`;
    if (/^[\w$]+$/.test(sub) && this.localTypes.get(sub)?.length) {
      const t = this.typeOfLocal(sub);
      return t === 'any' ? 'unknown' : t;
    }
    if (this.indexLocals.has(sub)) return 'number';
    // A longer path: the base's type, then each property.
    m = /^(@?[\w$]+(?:\.[\w$]+)*)$/.exec(sub);
    if (m) {
      const segs = sub.split('.');
      if (segs.length === 1) {
        // A module-level value (a const, fn or import): its own type.
        const k = this.resolve(sub)?.kind;
        return k === 'module' || k === 'module-io' ? `typeof ${sub}` : 'unknown';
      }
      let base: string;
      let rest: string[];
      if (segs[0] === 'this' && segs.length > 2) {
        base = `${cls}['${segs[1]}']`;
        rest = segs.slice(2);
      } else {
        base = this.typeOfTemplateValue(segs[0]);
        rest = segs.slice(1);
      }
      if (base === 'unknown' || !rest.length) return 'unknown';
      return rest.reduce((t, seg) => `NonNullable<${t}>['${seg}']`, base);
    }
    return 'unknown';
  }

  typeOfLocal(name: string): string {
    const list = this.localTypes.get(name);
    return list?.length ? list[list.length - 1] : 'any';
  }

  /** True if `ast` is a bare name declared with a type that can't be an array. */
  declaredNonArray(ast: any): boolean {
    if (ast?.type !== 'Identifier') return false;
    let type: string | null | undefined;
    if (ast.name.startsWith('\u00aa')) type = this.c.args.find((a) => a.name === ast.name.slice(1))?.type;
    else {
      const m = this.info.get(ast.name)?.member;
      if (m && (m.kind === 'source' || m.kind === 'equation' || m.kind === 'await')) type = m.type;
    }
    return !!type && !/\[\]|Array|any|unknown|object|Iterable|\bT\b/.test(type);
  }

  /** If `ast` is a plain property path, returns it in template syntax. */
  asPath(ast: any): string | null {
    const segs: string[] = [];
    let n = ast;
    while (n.type === 'MemberExpression' || n.type === 'OptionalMemberExpression') {
      if (n.computed || n.property.type !== 'Identifier') return null;
      segs.unshift(n.property.name);
      n = n.object;
    }
    if (n.type !== 'Identifier') return null;
    if (n.name.startsWith('\u00aa')) {
      const ab = this.resolve('@' + n.name.slice(1));
      if (ab?.defaulted) return ['this', `__arg_${n.name.slice(1)}`, ...segs].join('.');
      return ab ? ['@' + n.name.slice(1), ...segs].join('.') : null;
    }
    const b = this.resolve(n.name);
    if (!b) return null;
    switch (b.kind) {
      case 'source':
      case 'equation':
      case 'await':
      case 'action':
      case 'machine':
      case 'service':
      case 'raw':
        return ['this', n.name, ...segs].join('.');
      case 'local':
        return [n.name, ...segs].join('.');
      case 'cell':
        this.templateScope.add(n.name);
        return [n.name, 'value', ...segs].join('.');
      case 'module':
      case 'module-io':
        this.templateScope.add(n.name);
        return [n.name, ...segs].join('.');
      default:
        return null;
    }
  }

  emitResource(): string {
    const c = this.c;
    const Resource = this.m.rt('Resource');
    const args = c.args.length
      ? `{ ${c.args.map((a) => `${a.name}${a.optional || a.default ? '?' : ''}: ${a.type ?? 'unknown'}`).join('; ')} }`
      : '{}';
    const tp = c.typeParams ? `<${c.typeParams}>` : '';
    const exp = this.gts && c.exported ? (c.isDefault ? 'export default ' : 'export ') : '';
    const members: Entry[] = [];
    if (this.usesStore) members.push({ code: `get store() {\n  return ${this.m.rt('storeFor')}(this);\n}`, origin: null });
    if (this.usesRouter) members.push({ code: `get router() {\n  return ${this.m.rt('routerFor')}(this);\n}`, origin: null });
    members.push(...this.originEntries());
    const run = this.effects.map((e) => `${e};\n`).join('');
    members.push({ code: `__run() {\n${indent(`${run}return this.value;`, '  ')}\n}`, origin: c.nameSpan });
    return this.assemble(
      [{ code: `${exp}class ${c.name}${tp} extends ${Resource}<${args}> {`, origin: c.nameSpan }],
      members,
      [{ code: '}', origin: { start: c.span.end - 1, end: c.span.end - 1 } }],
    );
  }

  emitClass(tpl: string): string {
    const c = this.c;
    const gts = this.gts;
    const Component = this.m.use('@glimmer/component', 'default', 'Component');
    const sigName = `${c.name}Signature`;
    const blocks = this.blocks.size
      ? `\n  Blocks: { ${[...this.blocks].map(([b, ts]) => `${/^[A-Za-z_$][\w$]*$/.test(b) ? b : JSON.stringify(b)}: [${ts.join(', ')}]`).join('; ')} };`
      : '';
    const elementOf = (tag: string) =>
      tag === '*' ? 'Element' : SVG_TAGS.has(tag) ? `SVGElementTagNameMap[${JSON.stringify(tag)}]` : `HTMLElementTagNameMap[${JSON.stringify(tag.toLowerCase())}]`;
    if (this.elementTypes.has('*') && this.elementTypes.size > 1) this.elementTypes.delete('*');
    const element = this.elementTypes.size ? `\n  Element: ${[...this.elementTypes].map(elementOf).join(' | ')};` : '';
    const args = c.args.length
      ? `{ ${c.args.map((a) => `${a.name}${a.optional || a.default ? '?' : ''}: ${a.type ?? 'unknown'}`).join('; ')} }`
      : '{}';
    const tp = c.typeParams ? `<${c.typeParams}>` : '';
    const tpNames = c.typeParams ? `<${splitTypeParams(c.typeParams).join(', ')}>` : '';
    const head: Entry[] = [];
    // Exported with the component, so callers can type what they pass.
    const sigExport = gts && c.exported ? 'export ' : '';
    head.push({ code: `${sigExport}interface ${sigName}${tp} {\n  Args: ${args};${blocks}${element}\n}`, origin: c.nameSpan });
    head.push({ code: '', origin: null });
    const exp = gts && c.exported ? (c.isDefault ? 'export default ' : 'export ') : '';
    head.push({ code: `${exp}class ${c.name}${tp} extends ${Component}<${sigName}${tpNames}> {`, origin: c.nameSpan });
    const members: Entry[] = [];
    if (this.usesStore) {
      if (gts) {
        const service = this.m.use('@ember/service', 'service');
        const Store = this.m.useType('@warp-drive/core', 'Store');
        members.push({ code: `@${service} declare store: ${Store};`, origin: null });
      } else {
        const storeFor = this.m.rt('storeFor');
        members.push({ code: `get store() {\n  return ${storeFor}(this);\n}`, origin: null });
      }
    }
    if (this.usesRouter) {
      if (gts) {
        const service = this.m.use('@ember/service', 'service');
        const RouterService = this.m.useType('@ember/routing/router-service', 'default', 'RouterService');
        members.push({ code: `@${service}('router') declare router: ${RouterService};`, origin: null });
      } else {
        const routerFor = this.m.rt('routerFor');
        members.push({ code: `get router() {\n  return ${routerFor}(this);\n}`, origin: null });
      }
    }
    members.push(...this.originEntries());
    if (gts) members.push({ code: `<template>\n${indent(tpl, '  ')}\n</template>`, origin: null, template: true });
    const tail: Entry[] = [{ code: '}', origin: { start: c.span.end - 1, end: c.span.end - 1 } }];
    if (!gts) {
      const template = this.m.use('@ember/template-compiler/runtime', 'template', '__template');
      const scope = [...this.templateScope].sort();
      tail.push({ code: '', origin: null });
      tail.push({
        code: `${template}(${JSON.stringify(tpl)}, {\n  component: ${c.name},\n  scope: () => ({ ${scope.join(', ')} }),\n});`,
        origin: c.nameSpan,
      });
    }
    return this.assemble(head, members, tail);
  }

  originEntries(): Entry[] {
    return [
      ...this.classMembers.map((code, i) => ({ code, origin: this.classOrigins[i] })),
      ...this.helpers.map((code, i) => ({ code, origin: this.helperOrigins[i] })),
    ];
  }

  /**
   * Joins the class's pieces (members indented, separated by blank lines) and
   * records, in `lineMap`, the source line each output line comes from.
   */
  assemble(head: Entry[], members: Entry[], tail: Entry[]): string {
    const lineOf = (o: number) => this.m.lineOf(o);
    const out: string[] = [];
    const map: number[] = [];
    const add = (e: Entry, ind: string) => {
      const lines = (ind ? indent(e.code, ind) : e.code).split('\n');
      if (e.template) {
        // The template keeps the source's layout: line j of its content is
        // line j after the source's `<template>`.
        const src = this.m.source;
        const open = src.lastIndexOf('<template', this.c.view[0]?.span.start ?? this.c.span.end);
        const close = src.lastIndexOf('</template>', this.c.span.end);
        const gt = src.indexOf('>', open) + 1;
        let first = gt;
        while (first < close && /\s/.test(src[first])) first++;
        const l0 = lineOf(first);
        const last = lineOf(close);
        lines.forEach((l, j) => {
          out.push(l);
          const t = this.templateLines[j - 1];
          map.push(j === 0 ? lineOf(open) : j === lines.length - 1 ? last : t !== undefined && t >= 0 ? t : Math.min(l0 + j - 1, last));
        });
        return;
      }
      const startLine = e.origin ? lineOf(e.origin.start) : -1;
      const span = e.origin ? lineOf(Math.max(e.origin.end - 1, e.origin.start)) - startLine + 1 : 1;
      lines.forEach((l, i) => {
        out.push(l);
        map.push(startLine < 0 ? -1 : startLine + Math.min(i, span - 1));
      });
    };
    for (const e of head) add(e, '');
    members.forEach((e, i) => {
      if (i > 0) {
        out.push('');
        map.push(-1);
      }
      add(e, '  ');
    });
    for (const e of tail) add(e, '');
    this.lineMap = map;
    return out.join('\n');
  }

}

const SVG_TAGS = new Set(['svg', 'g', 'path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'ellipse', 'text', 'tspan', 'use', 'defs', 'symbol', 'image', 'foreignObject', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'mask', 'pattern']);

const MARK_OPEN = '\uE000';
const MARK_CLOSE = '\uE001';
const MARK_RE = /\uE000\d+\uE001/g;
const MARK_RE_ONE = /\uE000(\d+)\uE001/;

interface Entry {
  code: string;
  origin: Span | null;
  template?: boolean;
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

function merge(into: RenderOut, from: RenderOut) {
  into.tpl += from.tpl;
  for (const [k, v] of from.pending) if (!into.pending.has(k)) into.pending.set(k, v);
  for (const [k, v] of from.errors) if (!into.errors.has(k)) into.errors.set(k, v);
}

function literal(ast: any): string | null {
  switch (ast.type) {
    case 'StringLiteral':
      return /["\\\n]/.test(ast.value) ? null : JSON.stringify(ast.value);
    case 'NumericLiteral':
      return String(ast.value);
    case 'BooleanLiteral':
      return String(ast.value);
    case 'NullLiteral':
      return 'null';
    case 'Identifier':
      return ast.name === 'undefined' ? 'undefined' : null;
    default:
      return null;
  }
}

/**
 * `@query={tab: 'posts', page: 2}`: an argument written as `key: value, …`
 * is an object (that's never an expression on its own), so you don't need
 * `{ {…} }`.
 */
function objectSugar(value: Attr['value']): Attr['value'] {
  if (value.kind !== 'expr') return value;
  const t = value.expr.text;
  if (!/^\s*(?:[A-Za-z_$][\w$]*|"[^"]*"|'[^']*')\s*:(?!:)/.test(t) && !/^\s*\.\.\./.test(t)) return value;
  return { ...value, expr: { text: `{${t}}`, start: value.expr.start - 1 } };
}

function wrapForArrow(code: string): string {
  return code.trimStart().startsWith('{') ? `(${code})` : code;
}

function escapeText(text: string): string {
  return text.replace(/\{\{/g, '\\{{');
}

/** `T, K extends keyof T = any` → `['T', 'K']` */
function splitTypeParams(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of text) {
    if ('<([{'.includes(ch)) depth++;
    else if ('>)]}'.includes(ch)) depth--;
    if (ch === ',' && depth === 0) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out.map((p) => /^\s*(?:const\s+)?([A-Za-z_$][\w$]*)/.exec(p)?.[1] ?? p.trim()).filter(Boolean);
}

function dedent(text: string): string {
  const lines = text.split('\n');
  const indents = lines.filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)![0].length);
  const min = indents.length ? Math.min(...indents) : 0;
  return lines.map((l) => l.slice(Math.min(min, /^[ \t]*/.exec(l)![0].length))).join('\n');
}

function indent(text: string, pad: string): string {
  return text
    .split('\n')
    .map((l) => (l ? pad + l : l))
    .join('\n');
}

function tidyTemplate(tpl: string): string {
  const lines = tpl.replace(/^\s*\n/, '').replace(/\s+$/, '').split('\n');
  const indents = lines.filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)![0].length);
  const min = indents.length ? Math.min(...indents) : 0;
  return lines.map((l) => l.slice(Math.min(min, /^[ \t]*/.exec(l)![0].length))).join('\n').trim();
}

export { RESERVED };
export type { MemberInfo };
