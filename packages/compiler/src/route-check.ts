/**
 * Compile-time checks of navigation: `navigate`, `urlFor`, `isActive` and
 * `<Link>` name a route that exists and pass the params it needs, by name.
 * The table comes from the app's compiled `route` files (see route-files.ts).
 */

export interface KnownRoute {
  /** Its params, its ancestors' included, in URL order. */
  params: string[];
  query: string[];
}
export type RouteTable = Record<string, KnownRoute>;

type Report = (code: string, message: string, start: number, end: number) => void;

let current: RouteTable | null = null;
/** The route the code being compiled belongs to, if it's a `route` file. */
let here: string | null = null;

/** Runs `f` with `table` as the routes navigation is checked against. */
export function withRoutes<T>(table: RouteTable | undefined, routeName: string | undefined, f: () => T): T {
  const prev = [current, here] as const;
  current = table ?? null;
  here = routeName ?? null;
  try {
    return f();
  } finally {
    [current, here] = prev;
  }
}

/**
 * The params a link from the current route may leave out: those of the
 * routes it shares with the target, which the router takes from the URL.
 */
function inherited(table: RouteTable, target: string): string[] {
  if (!here) return [];
  const a = here.split('.');
  const b = target.split('.');
  let shared: string[] = [];
  for (let i = 0; i < Math.min(a.length, b.length) && a[i] === b[i]; i++) {
    const name = a.slice(0, i + 1).join('.');
    if (table[name]) shared = table[name].params;
  }
  return shared;
}

function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/**
 * Whether `name` should be a known route: it's close to one, or it's under
 * a route that's written as a `route` file. Other names may be routes
 * written by hand (`application`, an addon's), which aren't in the table.
 */
function suggestion(table: RouteTable, name: string): string | null | undefined {
  const names = Object.keys(table);
  let best: string | null = null;
  let bestD = Infinity;
  for (const n of names) {
    const dd = distance(n, name);
    if (dd < bestD) [best, bestD] = [n, dd];
  }
  if (best && bestD <= Math.max(2, Math.floor(name.length / 5))) return best;
  const parent = name.split('.').slice(0, -1).join('.');
  if (parent && names.some((n) => n === parent || n.startsWith(parent + '.'))) return null;
  return undefined;
}

const keysOf = (node: any): { names: string[]; spread: boolean } | null => {
  while (node?.type?.startsWith('TS') || node?.type === 'ParenthesizedExpression') node = node.expression;
  if (node?.type !== 'ObjectExpression') return null;
  const names: string[] = [];
  let spread = false;
  for (const p of node.properties) {
    if (p.type !== 'ObjectProperty' || p.computed) spread = true;
    else names.push(p.key.type === 'Identifier' ? p.key.name : String(p.key.value));
  }
  return { names, spread };
};

/**
 * Checks a call to a router built-in (`navigate('users.show', { user_id }, { query })`).
 * `at(node)` gives a node's source offsets.
 */
export function checkRouteCall(fn: string, args: any[], at: (node: any) => [number, number], report: Report): void {
  const table = current;
  if (!table) return;
  const nameNode = args[0];
  if (nameNode?.type !== 'StringLiteral') return;
  checkRoute(table, fn, nameNode.value, at(nameNode), args[1], args[2], at, report);
}

/** Checks `<Link @route=… @params=… @query=…>`. Values are AST nodes, or null. */
export function checkLink(route: string, routeAt: [number, number], params: any, query: any, at: (node: any) => [number, number], report: Report): void {
  const table = current;
  if (!table) return;
  const entry = table[route];
  if (!entry) return checkRoute(table, 'Link', route, routeAt, null, null, at, report);
  checkParams(entry, 'Link', route, routeAt, params, false, at, report);
  checkQuery(entry, route, query, at, report);
}

function checkRoute(table: RouteTable, fn: string, name: string, nameAt: [number, number], second: any, third: any, at: (node: any) => [number, number], report: Report) {
  const entry = table[name];
  if (!entry) {
    const s = suggestion(table, name);
    if (s !== undefined) report('ROUTE_NAME', `there's no route named \`${name}\`${s ? `: did you mean \`${s}\`?` : ''}`, ...nameAt);
    return;
  }
  if (fn === 'Link') return;
  const options = entry.params.length ? third : second;
  if (entry.params.length) checkParams(entry, fn, name, nameAt, second, fn === 'isActive', at, report);
  else if (second && keysOf(second)?.names.some((k) => k !== 'query' && k !== 'replace')) {
    report('ROUTE_ARGS', `\`${name}\` has no params; pass options as \`{ query: { … } }\``, ...at(second));
  }
  const o = keysOf(options);
  const q = o && options.properties.find((p: any) => p.type === 'ObjectProperty' && !p.computed && (p.key.name ?? p.key.value) === 'query');
  if (q) checkQuery(entry, name, q.value, at, report);
}

function checkParams(entry: KnownRoute, fn: string, name: string, nameAt: [number, number], node: any, partial: boolean, at: (node: any) => [number, number], report: Report) {
  const list = entry.params.map((p) => `\`${p}\``).join(', ');
  if (!entry.params.length) {
    if (node) report('ROUTE_ARGS', `\`${name}\` has no params`, ...at(node));
    return;
  }
  const optional = inherited(current!, name);
  const needed = entry.params.filter((p) => !optional.includes(p));
  if (!node) {
    if (!partial && needed.length) report('ROUTE_ARGS', `\`${name}\` needs ${needed.map((p) => `\`${p}\``).join(', ')}: \`${fn === 'Link' ? `@params={${needed.map((p) => `${p}: …`).join(', ')}}` : `${fn}('${name}', { ${needed.join(', ')} })`}\``, ...nameAt);
    return;
  }
  const k = keysOf(node);
  if (!k) {
    if (['StringLiteral', 'NumericLiteral', 'TemplateLiteral'].includes(node.type)) {
      report('ROUTE_ARGS', `pass \`${name}\`'s params by name: \`{ ${entry.params.join(', ')} }\``, ...at(node));
    }
    return;
  }
  for (const n of k.names) if (!entry.params.includes(n)) report('ROUTE_ARGS', `\`${name}\` has no param \`${n}\` (it takes ${list})`, ...at(node));
  if (!k.spread && !partial) {
    const missing = needed.filter((p) => !k.names.includes(p));
    if (missing.length) report('ROUTE_ARGS', `\`${name}\` also needs ${missing.map((p) => `\`${p}\``).join(', ')}`, ...at(node));
  }
}

function checkQuery(entry: KnownRoute, name: string, node: any, at: (node: any) => [number, number], report: Report) {
  const k = keysOf(node);
  if (!k) return;
  for (const n of k.names) {
    if (!entry.query.includes(n)) {
      report('ROUTE_ARGS', `\`${name}\` has no query param \`${n}\`${entry.query.length ? ` (it has ${entry.query.map((q) => `\`${q}\``).join(', ')})` : ''}`, ...at(node));
    }
  }
}
