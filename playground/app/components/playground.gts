import Component from '@glimmer/component';
import { tracked, cached } from '@glimmer/tracking';
import { on } from '@ember/modifier';
import { fn } from '@ember/helper';
import CodeEditor from './code-editor';
import Preview from './preview';
import MockPanel from './mock-panel';
import { EXAMPLES } from 'playground/lib/examples';
import { runGx } from 'playground/lib/run-gx';
import { mock } from 'playground/lib/mock-api';

type Tab = 'preview' | 'gts' | 'js' | 'problems';

function readHash(): { example?: string; code?: string } {
  const params = new URLSearchParams(location.hash.slice(1));
  const code = params.get('code');
  let decoded: string | undefined;
  if (code) {
    try {
      decoded = new TextDecoder().decode(Uint8Array.from(atob(code.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)));
    } catch {
      decoded = undefined;
    }
  }
  return { example: params.get('example') ?? undefined, code: decoded };
}

function encode(source: string): string {
  const bytes = new TextEncoder().encode(source);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const eq = (a: unknown, b: unknown) => a === b;

export default class Playground extends Component {
  examples = EXAMPLES;
  @tracked exampleId: string;
  @tracked source: string;
  @tracked compiledSource: string;
  @tracked tab: Tab = 'preview';
  @tracked renderError: string | null = null;
  @tracked renderVersion = 0;
  @tracked copied = false;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(owner: unknown, args: object) {
    super(owner as never, args as never);
    const hash = readHash();
    const example = EXAMPLES.find((e) => e.id === hash.example) ?? EXAMPLES[0]!;
    this.exampleId = hash.code ? 'custom' : example.id;
    this.source = hash.code ?? example.source;
    this.compiledSource = this.source;
  }

  @cached get result() {
    return runGx(this.compiledSource);
  }

  get errors() {
    return this.result.diagnostics.filter((d) => d.severity === 'error');
  }

  get problemCount() {
    return this.result.diagnostics.length;
  }

  get previewError() {
    return this.result.error ?? this.renderError;
  }

  onChange = (value: string) => {
    this.source = value;
    if (this.exampleId !== 'custom') this.exampleId = 'custom';
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.compiledSource = this.source;
    }, 250);
  };

  selectExample = (e: Event) => {
    const id = (e.target as HTMLSelectElement).value;
    const example = EXAMPLES.find((x) => x.id === id);
    if (!example) return;
    this.exampleId = id;
    this.source = example.source;
    this.compiledSource = example.source;
    history.replaceState(null, '', `#example=${id}`);
    mock.reset();
  };

  setTab = (tab: Tab) => {
    this.tab = tab;
  };

  rerun = () => {
    mock.reset();
    this.renderVersion++;
  };

  share = async () => {
    const url = `${location.origin}${location.pathname}#code=${encode(this.source)}`;
    history.replaceState(null, '', url);
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      // Clipboard access can be refused; the URL is in the address bar either way.
    }
    this.copied = true;
    setTimeout(() => (this.copied = false), 1500);
  };

  onRenderError = (message: string | null) => {
    if (this.renderError !== message) this.renderError = message;
  };

  <template>
    <div class="app">
      <header class="topbar">
        <h1><a href="/" class="home-link"><span class="logo">gx</span> EmberScript</a> <span class="tag">playground</span></h1>
        <select aria-label="Example" {{on "change" this.selectExample}}>
          {{#if (eq this.exampleId "custom")}}<option value="custom" selected>Your code</option>{{/if}}
          {{#each this.examples as |ex|}}
            <option value={{ex.id}} selected={{eq ex.id this.exampleId}}>{{ex.title}}</option>
          {{/each}}
        </select>
        <div class="spacer"></div>
        <button type="button" {{on "click" this.share}}>{{if this.copied "Link copied" "Share"}}</button>
        <a href="/demo">Routing demo</a>
        <a href="https://github.com/knownasilya/emberscript#readme" target="_blank" rel="noopener">Docs</a>
      </header>
      <main class="panes">
        <section class="pane source-pane" aria-label="Source">
          <div class="pane-title">app.gx</div>
          <CodeEditor @value={{this.source}} @onChange={{this.onChange}} @diagnostics={{this.result.diagnostics}} />
        </section>
        <section class="pane output-pane" aria-label="Output">
          <nav class="tabs" role="tablist">
            <button type="button" role="tab" class={{if (eq this.tab "preview") "active"}} {{on "click" (fn this.setTab "preview")}}>Preview</button>
            <button type="button" role="tab" class={{if (eq this.tab "gts") "active"}} {{on "click" (fn this.setTab "gts")}}>.gts</button>
            <button type="button" role="tab" class={{if (eq this.tab "js") "active"}} {{on "click" (fn this.setTab "js")}}>Runtime JS</button>
            <button type="button" role="tab" class={{if (eq this.tab "problems") "active"}} {{on "click" (fn this.setTab "problems")}}>
              Problems
              {{#if this.problemCount}}<span class="badge {{if this.errors.length 'error' 'warning'}}">{{this.problemCount}}</span>{{/if}}
            </button>
          </nav>
          <div class="tab-body">
            {{#if (eq this.tab "preview")}}
              <div class="preview">
                {{#if this.errors.length}}
                  <div class="banner error">
                    <strong>Not compiled:</strong>
                    {{this.errors.length}} problem{{if (eq this.errors.length 1) "" "s"}}.
                    <button type="button" class="link" {{on "click" (fn this.setTab "problems")}}>Show</button>
                  </div>
                {{else if this.previewError}}
                  <div class="banner error"><strong>Runtime error:</strong> {{this.previewError}}</div>
                {{/if}}
                {{#unless this.errors.length}}
                  <div class="preview-toolbar"><button type="button" class="link" {{on "click" this.rerun}}>Restart</button></div>
                  <Preview @component={{this.result.component}} @version={{this.renderVersion}} @onError={{this.onRenderError}} />
                {{/unless}}
              </div>
              <MockPanel />
            {{else if (eq this.tab "gts")}}
              <pre class="code"><code>{{this.result.gts}}</code></pre>
            {{else if (eq this.tab "js")}}
              <pre class="code"><code>{{this.result.js}}</code></pre>
            {{else}}
              <ul class="problems">
                {{#each this.result.diagnostics as |d|}}
                  <li class={{d.severity}}>
                    <span class="loc">{{d.line}}:{{d.column}}</span>
                    <code class="code-name">{{d.code}}</code>
                    <span>{{d.message}}</span>
                  </li>
                {{else}}
                  <li class="muted">No problems.</li>
                {{/each}}
              </ul>
            {{/if}}
          </div>
        </section>
      </main>
    </div>
  </template>
}
