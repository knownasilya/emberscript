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

export type Member = SourceMember | EquationMember | AwaitMember | ActionMember | EffectMember;

export interface ComponentItem {
  kind: 'component';
  name: string;
  exported: boolean;
  isDefault: boolean;
  propsName: string | null;
  propsType: string | null;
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
  | { kind: 'bool' };

export interface Attr {
  name: string;
  value: AttrValue;
  span: Span;
}

export interface ElementNode {
  kind: 'element';
  tag: string;
  attrs: Attr[];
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

export interface IfNode {
  kind: 'if';
  branches: { cond: Src | null; body: MarkupNode[] }[];
  span: Span;
}

export interface ForNode {
  kind: 'for';
  item: string;
  index: string | null;
  list: Src;
  key: Src | null;
  body: MarkupNode[];
  span: Span;
}

export interface LoadingNode {
  kind: 'loading';
  fallback: MarkupNode[];
  body: MarkupNode[];
  span: Span;
}

export interface ErroredNode {
  kind: 'errored';
  param: string;
  fallback: MarkupNode[];
  body: MarkupNode[];
  span: Span;
}

export type MarkupNode = ElementNode | TextNode | ExprNode | IfNode | ForNode | LoadingNode | ErroredNode;
