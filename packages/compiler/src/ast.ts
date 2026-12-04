/** A slice of the source file: its text and the absolute offset it starts at. */
export interface Src {
  text: string;
  start: number;
}

export interface Span {
  start: number;
  end: number;
}

export type Severity = 'error' | 'warning';

export interface Diagnostic {
  code: string;
  message: string;
  start: number;
  end: number;
  severity: Severity;
  line: number;
  column: number;
}

export interface ImportName {
  /** `default`, `*` for a namespace import, or the exported name. */
  imported: string;
  local: string;
  typeOnly: boolean;
}

export interface ImportItem {
  kind: 'import';
  pure: boolean;
  typeOnly: boolean;
  source: string;
  names: ImportName[];
  /** The import statement as written, with the `pure` marker removed. */
  text: string;
  span: Span;
}

/** TypeScript-only declarations (`type`, `interface`), passed through to `.gts`. */
export interface RawItem {
  kind: 'raw';
  text: string;
  span: Span;
}

export interface FnItem {
  kind: 'fn';
  exported: boolean;
  name: string;
  /** `fn first<T>(…)`: the text between the angle brackets. */
  typeParams: string | null;
  params: Src;
  returnType: string | null;
  /** Either an expression or a `{ … }` block. */
  body: Src;
  span: Span;
  nameSpan: Span;
}

export interface ConstItem {
  kind: 'const';
  exported: boolean;
  name: string;
  type: string | null;
  init: Src;
  span: Span;
  nameSpan: Span;
}

export interface SourceMember {
  kind: 'source';
  name: string;
  type: string | null;
  init: Src;
  /**
   * `source x = expr` (linked): starts as `expr` and goes back to it whenever
   * `expr` changes; writes override it until then. `source x := expr` is a
   * one-time initial value.
   */
  linked: boolean;
  span: Span;
  nameSpan: Span;
}

export interface EquationMember {
  kind: 'equation';
  name: string;
  type: string | null;
  expr: Src;
  span: Span;
  nameSpan: Span;
}

export interface AwaitMember {
  kind: 'await';
  name: string;
  type: string | null;
  /** The awaited call, without the `await` keyword. */
  expr: Src;
  catchParam: string | null;
  catchExpr: Src | null;
  span: Span;
  nameSpan: Span;
}

export interface ActionMember {
  kind: 'action';
  name: string;
  params: Src;
  /** The body including its braces. */
  body: Src;
  /** How overlapping runs are handled: `drop`, `restartable`, `enqueue` or `keepLatest` (default: run them all). */
  policy: 'drop' | 'restartable' | 'enqueue' | 'keepLatest' | null;
  /** `affects users, posts`: loaded values to refresh when the action succeeds. */
  affects: { name: string; span: Span }[];
  /** `action f() { … } catch (e) { … }`: handles the action's failure. */
  catchParam: string | null;
  catchBody: Src | null;
  span: Span;
  nameSpan: Span;
}

/** `service name: Type` or `service name: Type = 'registry-name'`: an injected Ember service. */
export interface ServiceMember {
  kind: 'service';
  name: string;
  type: string | null;
  /** The service's registry name (defaults to `name`). */
  registryName: string;
  span: Span;
  nameSpan: Span;
}

export interface EffectMember {
  kind: 'effect';
  deps: Src[];
  /** The body including its braces. */
  body: Src;
  span: Span;
}

/** `machine name = …`: an XState machine config (object literal) or actor logic, run as an actor per component. */
export interface MachineMember {
  kind: 'machine';
  name: string;
  expr: Src;
  span: Span;
  nameSpan: Span;
}

/**
 * `class { … }`: class members passed through to the generated component
 * class as written (decorators, `this`, anything). The escape hatch for what
 * EmberScript has no syntax for; the checker doesn't look inside.
 */
export interface RawClassMember {
  kind: 'class';
  body: Src;
  span: Span;
}

export type Member = SourceMember | EquationMember | AwaitMember | ActionMember | EffectMember | MachineMember | ServiceMember | RawClassMember;

export interface ArgDecl {
  name: string;
  optional: boolean;
  type: string | null;
  /** `@size: Size = 'md'`: used when the caller passes nothing (or null). */
  default: Src | null;
  span: Span;
}

export interface ComponentItem {
  kind: 'component';
  name: string;
  exported: boolean;
  isDefault: boolean;
  /** Declared `@args`, as in `component Card(@title: string, @count?: number)`. */
  args: ArgDecl[];
  /** `resource Name(…) { … }`: no template; its result is its `value`. */
  isResource: boolean;
  /** `component List<T>(…)`: type parameters, as written between the angle brackets. */
  typeParams: string | null;
  members: Member[];
  view: MarkupNode[];
  span: Span;
  nameSpan: Span;
}

/** `source name := value` at the top level: one reactive value shared by the module (a cell). */
export interface CellItem {
  kind: 'cell';
  exported: boolean;
  name: string;
  type: string | null;
  init: Src;
  span: Span;
  nameSpan: Span;
}

/** A line in a route's (or state's) `load` or `defer` block. */
export interface LoadEntry {
  name: string;
  type: string | null;
  /** `fresh` (always re-request) or `background` (show cached, refresh in place). */
  cache: 'fresh' | 'background' | null;
  /** `x = await call()`: a promise rather than a store request. */
  isAwait: boolean;
  expr: Src;
  catchParam: string | null;
  catchExpr: Src | null;
  span: Span;
  nameSpan: Span;
}

/** A typed URL input: a param (from the URL template) or a query parameter. */
export interface UrlInput {
  name: string;
  type: string;
  optional: boolean;
  default: Src | null;
  span: Span;
}

/** `route Name url '…' (params { … }, query { … }) { before / load / after / defer / members / templates }` */
export interface RouteItem {
  kind: 'route';
  exported: boolean;
  isDefault: boolean;
  name: string;
  nameSpan: Span;
  /** Null when left out: `/` for an index route, `/<name>` otherwise. */
  url: string | null;
  urlSpan: Span;
  params: UrlInput[];
  query: UrlInput[];
  before: Src | null;
  after: Src | null;
  load: LoadEntry[];
  defer: LoadEntry[];
  members: Member[];
  view: MarkupNode[];
  loadingView: MarkupNode[] | null;
  errorView: { param: string; nodes: MarkupNode[] } | null;
  span: Span;
}

export type TopItem = ImportItem | RawItem | FnItem | ConstItem | ComponentItem | CellItem | RouteItem;

export interface Module {
  items: TopItem[];
}

export type AttrValue =
  | { kind: 'string'; text: string }
  | { kind: 'expr'; expr: Src }
  /** `"text {expr} text"`: a string with interpolations. */
  | { kind: 'concat'; parts: (string | Src)[] }
  /** `={{glimmer}}`: a raw Glimmer mustache. */
  | { kind: 'raw'; text: Src }
  | { kind: 'bool' };

export interface Attr {
  /** `class`, or `@title` for a component argument. */
  name: string;
  value: AttrValue;
  span: Span;
}

/**
 * A modifier in an element's attribute list: `{on "click" handler}` (the
 * handler is JavaScript), or any other modifier in Glimmer syntax,
 * `{tooltip "Hi" placement="top"}` or `{{tooltip "Hi"}}`.
 */
export type Modifier =
  | { name: 'on'; event: string; handler: Src; span: Span }
  | { name: 'raw'; text: Src; span: Span }
  /** From `{bind x}` on a `<select>`: sets its value once its options exist. */
  | { name: 'setValue'; value: Src; span: Span };

export interface ElementNode {
  kind: 'element';
  /** A tag name, a component name, or `:name` for a named block. */
  tag: string;
  attrs: Attr[];
  modifiers: Modifier[];
  /** `<Comp as |a b|>` or `<:item as |a|>` block parameters. */
  blockParams: string[];
  children: MarkupNode[];
  span: Span;
}

export interface TextNode {
  kind: 'text';
  text: string;
  span: Span;
}

export interface ExprNode {
  kind: 'expr';
  expr: Src;
  span: Span;
}

export interface YieldNode {
  kind: 'yield';
  /** Values passed to the block's parameters: `{yield item, index}`. */
  values: Src[];
  /** `{yield to="name"}`: a named block; null for the default block. */
  to: string | null;
  span: Span;
}

/** `{outlet}`: where a route template renders its child route. */
export interface OutletNode {
  kind: 'outlet';
  span: Span;
}

/** `{#if}` / `{#unless}` with `{else if}` and `{else}` branches. */
export interface IfBranch {
  cond: Src | null;
  negate: boolean;
  body: MarkupNode[];
}

export interface IfNode {
  kind: 'if';
  branches: IfBranch[];
  /** From `{#match subject}` without `{else}`: checked for exhaustiveness. */
  match?: { subject: Src; cases: Src[] };
  span: Span;
}

/** `{#each list key="id" as |item index|} … {else} … {/each}` */
export interface EachNode {
  kind: 'each';
  item: string;
  index: string | null;
  list: Src;
  key: string | null;
  body: MarkupNode[];
  inverse: MarkupNode[] | null;
  span: Span;
}

/** `{#loading} body {else} fallback {/loading}` */
export interface LoadingNode {
  kind: 'loading';
  fallback: MarkupNode[];
  body: MarkupNode[];
  span: Span;
}

/** `{#errored} body {else as |e|} fallback {/errored}` */
export interface ErroredNode {
  kind: 'errored';
  param: string;
  fallback: MarkupNode[];
  body: MarkupNode[];
  span: Span;
}

/** `{{…}}`: a raw Glimmer mustache, passed through with names resolved. */
export interface RawNode {
  kind: 'raw';
  text: Src;
  span: Span;
}

/** `{{#name …}} … {{else …}} … {{/name}}`: a raw Glimmer block; its contents are `.gx` markup. */
export interface RawBlockNode {
  kind: 'rawBlock';
  name: string;
  /** The opening tag's text after `#`, e.g. `my-helper x as |y|`. */
  open: Src;
  params: string[];
  branches: { head: Src | null; body: MarkupNode[] }[];
  span: Span;
}

/** `{#let a, b as |x y|}` */
export interface LetNode {
  kind: 'let';
  values: Src[];
  params: string[];
  body: MarkupNode[];
  span: Span;
}

/** `{#each-in object as |key value|} … {else} … {/each-in}` */
export interface EachInNode {
  kind: 'eachIn';
  object: Src;
  params: string[];
  body: MarkupNode[];
  inverse: MarkupNode[] | null;
  span: Span;
}

/** `{#in-element target}` renders its contents into another element. */
export interface InElementNode {
  kind: 'inElement';
  target: Src;
  body: MarkupNode[];
  span: Span;
}

export type MarkupNode =
  | ElementNode
  | TextNode
  | ExprNode
  | YieldNode
  | OutletNode
  | IfNode
  | EachNode
  | LoadingNode
  | ErroredNode
  | RawNode
  | RawBlockNode
  | LetNode
  | EachInNode
  | InElementNode;
