import Component from '@glimmer/component';
import { cached } from '@glimmer/tracking';
import { on } from '@ember/modifier';
import { service } from '@ember/service';
import { htmlSafe } from '@ember/template';
import type RouterService from '@ember/routing/router-service';
import MarkdownIt from 'markdown-it';
import type Token from 'markdown-it/lib/token.mjs';
import { parser as jsParser } from '@lezer/javascript';
import { highlightCode, tagHighlighter, tags as t } from '@lezer/highlight';
import { REPO, urlForPath, type DocPage } from 'playground/lib/docs';
import { playgroundUrl } from 'playground/lib/share';

// Renders a docs page's markdown: headings get ids and anchor links, code
// is highlighted (with an "Open in playground" link on complete .gx
// modules), and links between the repository's markdown files point at
// their pages on this site.

const ts = jsParser.configure({ dialect: 'ts jsx' });

const highlighter = tagHighlighter([
  { tag: [t.keyword, t.controlKeyword, t.operatorKeyword, t.definitionKeyword, t.moduleKeyword], class: 'syn-keyword' },
  { tag: [t.string, t.special(t.string), t.regexp], class: 'syn-string' },
  { tag: [t.number, t.bool, t.null], class: 'syn-number' },
  { tag: [t.comment, t.lineComment, t.blockComment], class: 'syn-comment' },
  { tag: [t.tagName, t.angleBracket], class: 'syn-tag' },
  { tag: [t.attributeName, t.propertyName], class: 'syn-attr' },
  { tag: [t.typeName, t.className], class: 'syn-type' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], class: 'syn-fn' },
]);

/** The parts of .gx the JavaScript grammar doesn't know, in otherwise plain text. */
const GX_WORDS =
  /\b(?:component|route|resource|source|action|effect|guess|machine|service|load|defer|before|after|affects|drop|restartable|enqueue|keepLatest|fresh|background|fn|url)\b(?=\s+[@\w('{])|:=|(?<![\w$])@\w+/g;

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function highlight(code: string, gx: boolean): string {
  let out = '';
  const put = (text: string, classes: string) => {
    if (classes) {
      out += `<span class="${classes}">${escape(text)}</span>`;
    } else if (gx) {
      let last = 0;
      for (const m of text.matchAll(GX_WORDS)) {
        out += escape(text.slice(last, m.index));
        out += `<span class="${m[0].startsWith('@') ? 'syn-attr' : 'syn-keyword gx'}">${escape(m[0])}</span>`;
        last = m.index + m[0].length;
      }
      out += escape(text.slice(last));
    } else {
      out += escape(text);
    }
  };
  highlightCode(code, ts.parse(code), highlighter, put, () => (out += '\n'));
  return out;
}

/**
 * A .gx block that declares a component or resource runs on its own in the
 * playground. (A route needs a router and its model, which the playground
 * doesn't have.)
 */
const RUNNABLE = /^(?:export\s+(?:default\s+)?)?(?:component|resource)\s/m;
const ROUTE = /^(?:export\s+(?:default\s+)?)?route\s/m;
const HIGHLIGHTED = new Set(['gx', 'ts', 'js', 'gts', 'gjs', 'typescript', 'javascript']);

/** Like GitHub's heading ids. */
export function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

/** `a/b/../c.md` → `a/c.md` */
function normalize(path: string): string {
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
}

/** Where a link in the file at `from` (a repository path) should go. */
export function resolveLink(href: string, from: string | null): string {
  if (/^([a-z]+:|#|\/\/)/i.test(href)) return href;
  const [target = '', hash = ''] = href.split(/(?=#)/);
  if (!from) return href;
  const dir = from.split('/').slice(0, -1).join('/');
  const path = normalize(target.startsWith('/') ? target.slice(1) : `${dir}/${target}`);
  const page = urlForPath(path);
  if (page) return page + hash;
  return `${REPO}/blob/main/${path}${hash}`;
}

export interface Heading {
  id: string;
  text: string;
}

function render(page: DocPage): { html: string; toc: Heading[] } {
  const md = new MarkdownIt({ html: false, linkify: false, typographer: false });
  const toc: Heading[] = [];

  md.core.ruler.push('docs', (state) => {
    const seen = new Map<string, number>();
    const tokens = state.tokens;
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!;
      if (token.type === 'heading_open') {
        const inline = tokens[i + 1]!;
        const text = (inline.children ?? []).map((c: Token) => c.content).join('');
        let id = slugify(text);
        const n = seen.get(id) ?? 0;
        seen.set(id, n + 1);
        if (n) id = `${id}-${n}`;
        token.attrSet('id', id);
        if (token.tag === 'h2') toc.push({ id, text });
        if (token.tag !== 'h1') token.meta = { anchor: id };
      }
      for (const child of token.children ?? []) {
        if (child.type === 'link_open') {
          const href = child.attrGet('href') ?? '';
          const resolved = resolveLink(href, page.path);
          child.attrSet('href', resolved);
          if (/^https?:/.test(resolved)) child.attrSet('rel', 'noopener');
        }
      }
    }
  });

  // The anchor link goes after the heading's text: heading_open, inline, heading_close.
  md.renderer.rules.heading_close = (tokens, idx, options, _env, self) => {
    const anchor = (tokens[idx - 2]?.meta as { anchor?: string } | null)?.anchor;
    const link = anchor ? `<a class="anchor" href="#${anchor}" aria-label="Link to this section">#</a>` : '';
    return link + self.renderToken(tokens, idx, options);
  };

  md.renderer.rules.fence = (tokens, idx) => {
    const token = tokens[idx]!;
    const lang = token.info.trim().split(/\s+/)[0] ?? '';
    const code = token.content;
    const body = HIGHLIGHTED.has(lang) ? highlight(code.replace(/\n$/, ''), lang === 'gx') : escape(code.replace(/\n$/, ''));
    const open = lang === 'gx' && RUNNABLE.test(code) && !ROUTE.test(code) ? `<a class="open" href="${playgroundUrl(code)}">Open in playground</a>` : '';
    const label = lang ? `<span class="lang">${escape(lang)}</span>` : '';
    return `<div class="md-code">${label || open ? `<div class="md-code-bar">${label}${open}</div>` : ''}<pre><code>${body}</code></pre></div>\n`;
  };

  // Tables can be wider than a phone: let them scroll on their own.
  md.renderer.rules.table_open = () => '<div class="table"><table>\n';
  md.renderer.rules.table_close = () => '</table></div>\n';

  return { html: md.render(page.markdown), toc };
}

interface MarkdownSignature {
  Element: HTMLElement;
  Args: { page: DocPage };
}

export default class Markdown extends Component<MarkdownSignature> {
  @service declare router: RouterService;

  @cached get rendered() {
    return render(this.args.page);
  }

  get html() {
    return htmlSafe(this.rendered.html);
  }

  get toc() {
    return this.rendered.toc;
  }

  get hasToc() {
    return this.toc.length > 1;
  }

  /** Links to other docs pages stay in the app instead of reloading it. */
  follow = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const a = (event.target as Element).closest('a');
    const href = a?.getAttribute('href');
    if (!href?.startsWith('/docs/')) return;
    event.preventDefault();
    const [path, hash] = href.split('#');
    void this.router.transitionTo(path!).then(() => {
      if (hash) document.getElementById(hash)?.scrollIntoView();
      else window.scrollTo(0, 0);
    });
  };

  <template>
    <div class="doc {{if this.hasToc 'with-toc'}}">
      {{! template-lint-disable no-invalid-interactive }}
      <article class="markdown" ...attributes {{on "click" this.follow}}>
        {{#if this.hasToc}}
          {{! On narrow screens the contents fold into the top of the page. }}
          <details class="toc-fold">
            <summary>On this page</summary>
            <ul>
              {{#each this.toc as |h|}}
                <li><a href="#{{h.id}}">{{h.text}}</a></li>
              {{/each}}
            </ul>
          </details>
        {{/if}}
        {{this.html}}
      </article>
      {{#if this.hasToc}}
        <nav class="toc" aria-label="On this page">
          <strong>On this page</strong>
          <ul>
            {{#each this.toc as |h|}}
              <li><a href="#{{h.id}}">{{h.text}}</a></li>
            {{/each}}
          </ul>
        </nav>
      {{/if}}
    </div>
  </template>
}
