import Modifier from 'ember-modifier';
import { registerDestructor } from '@ember/destroyable';
import { EditorState } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  MatchDecorator,
  ViewPlugin,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { javascript } from '@codemirror/lang-javascript';
import { bracketMatching, indentOnInput, syntaxHighlighting, HighlightStyle } from '@codemirror/language';
import { lintGutter, setDiagnostics } from '@codemirror/lint';
import { tags as t } from '@lezer/highlight';
import type { Diagnostic } from '@emberscript/compiler';
import type { TOC } from '@ember/component/template-only';

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.operatorKeyword, t.definitionKeyword, t.moduleKeyword], color: 'var(--syn-keyword)' },
  { tag: [t.string, t.special(t.string)], color: 'var(--syn-string)' },
  { tag: [t.number, t.bool, t.null], color: 'var(--syn-number)' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--syn-comment)', fontStyle: 'italic' },
  { tag: [t.tagName, t.angleBracket], color: 'var(--syn-tag)' },
  { tag: [t.attributeName, t.propertyName], color: 'var(--syn-attr)' },
  { tag: [t.typeName, t.className], color: 'var(--syn-type)' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: 'var(--syn-fn)' },
]);

/** Colours the parts of `.gx` that the JavaScript grammar doesn't know about. */
const gxKeywords = new MatchDecorator({
  regexp: /\b(component|source|action|effect|guess|fn)\b(?=\s+[@\w(])|:=|\{[#/]?(?:if|unless|each|await|match|let)\b|\{else(?: if| as| loading| error)?\b|\{when\b|\{yield\}|\{on\b|\{\/(?:if|unless|each|await|match|let)\}|(?<=[{\s(])@\w+/g,
  decoration: (m) => Decoration.mark({ class: m[0].startsWith('@') ? 'cm-gx-arg' : 'cm-gx-keyword' }),
});

const gxHighlight = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = gxKeywords.createDeco(view);
    }
    update(update: ViewUpdate) {
      this.decorations = gxKeywords.updateDeco(update, this.decorations);
    }
  },
  { decorations: (v) => v.decorations },
);

const theme = EditorView.theme({
  '.cm-gx-keyword, .cm-gx-keyword span': { color: 'var(--syn-keyword) !important', fontWeight: '600' },
  '.cm-gx-arg, .cm-gx-arg span': { color: 'var(--syn-attr) !important' },
  '&': { height: '100%', fontSize: '13.5px', backgroundColor: 'var(--editor-bg)', color: 'var(--fg)' },
  '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.55' },
  '.cm-gutters': { backgroundColor: 'var(--editor-bg)', color: 'var(--muted)', border: 'none' },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--active-line)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-cursor': { borderLeftColor: 'var(--fg)' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection': { backgroundColor: 'var(--selection) !important' },
});

interface CodeMirrorSignature {
  Element: HTMLElement;
  Args: {
    Named: {
      value: string;
      onChange: (value: string) => void;
      diagnostics: Diagnostic[];
    };
  };
}

class CodeMirror extends Modifier<CodeMirrorSignature> {
  view: EditorView | null = null;
  onChange: (value: string) => void = () => {};

  modify(element: HTMLElement, _: [], { value, onChange, diagnostics }: CodeMirrorSignature['Args']['Named']) {
    this.onChange = onChange;
    if (!this.view) {
      this.view = new EditorView({
        parent: element,
        state: EditorState.create({
          doc: value,
          extensions: [
            lineNumbers(),
            highlightActiveLineGutter(),
            highlightActiveLine(),
            history(),
            indentOnInput(),
            bracketMatching(),
            lintGutter(),
            javascript({ jsx: true, typescript: true }),
            syntaxHighlighting(highlight),
            gxHighlight,
            keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
            EditorState.tabSize.of(2),
            theme,
            EditorView.updateListener.of((update) => {
              if (update.docChanged) this.onChange(update.state.doc.toString());
            }),
          ],
        }),
      });
      registerDestructor(this, () => this.view?.destroy());
    } else if (value !== this.view.state.doc.toString()) {
      this.view.dispatch({ changes: { from: 0, to: this.view.state.doc.length, insert: value } });
    }
    const len = this.view.state.doc.length;
    this.view.dispatch(
      setDiagnostics(
        this.view.state,
        diagnostics.map((d) => ({
          from: Math.min(d.start, len),
          to: Math.min(Math.max(d.end, d.start + 1), len),
          severity: d.severity,
          message: `${d.code}: ${d.message}`,
        })),
      ),
    );
  }
}

const CodeEditor: TOC<{ Args: CodeMirrorSignature['Args']['Named'] }> = <template>
  <div class="editor" {{CodeMirror value=@value onChange=@onChange diagnostics=@diagnostics}}></div>
</template>;

export default CodeEditor;
