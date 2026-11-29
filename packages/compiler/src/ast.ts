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

export type Member = SourceMember | EquationMember | AwaitMember | ActionMember | EffectMember | MachineMember | ServiceMember;

export interface ArgDecl {
  name: string;
  optional: boolean;
  type: string | null;
  span: Span;
}

export interface ComponentItem {
  kind: 'component';
  name: string;
  exported: boolean;
  isDefault: boolean;
  /** Declared `@args`, as in `component Card(@title: string, @count?: number)`. */
  args: ArgDecl[];
  members: Member[];
  view: MarkupNode[];
  span: Span;
  nameSpan: Span;
}

export type TopItem = ImportItem | RawItem | FnItem | ConstItem | ComponentItem;

export interface Module {
  items: TopItem[];
}

export type AttrValue =
  | { kind: 'string'; text: string }
  | { kind: 'expr'; expr: Src }
  /** `"text {expr} text"`: a string with interpolations. */
  | { kind: 'concat'; parts: (string | Src)[] }
  | { kind: 'bool' };

export interface Attr {
  /** `class`, or `@title` for a component argument. */
  name: string;
  value: AttrValue;
  span: Span;
}

/** `{on "click" handler}` in an element's attribute list. */
export interface Modifier {
  name: 'on';
  event: string;
  handler: Src;
  span: Span;
}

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
export interface IfNode {
  kind: 'if';
  branches: { cond: Src | null; negate: boolean; body: MarkupNode[] }[];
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

export type MarkupNode = ElementNode | TextNode | ExprNode | YieldNode | OutletNode | IfNode | EachNode | LoadingNode | ErroredNode;
