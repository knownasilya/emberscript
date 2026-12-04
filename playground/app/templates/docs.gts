// Compiled from ../routes/docs.gx by EmberScript. Do not edit.
import { cached, tracked } from '@glimmer/tracking';
import { gxPrefetch, gxLinkModels } from '@emberscript/runtime/routes';
import { LinkTo } from '@ember/routing';
import { on } from '@ember/modifier';
import Component from '@glimmer/component';

import { REPO, SECTIONS } from 'playground/lib/docs';

export interface DocsModel {
  __params: {  };
  __query: {  };
}

export interface DocsSignature {
  Args: { model: DocsModel };
}

export default class Docs extends Component<DocsSignature> {
  @cached get params(): DocsModel['__params'] {
    return this.args.model.__params;
  }

  @cached get query(): DocsModel['__query'] {
    return this.args.model.__query;
  }

  @tracked menuOpen: boolean = false;

  get __e1() {
    return this.menuOpen ? 'open' : '';
  }

  get __e2() {
    return this.menuOpen ? 'true' : 'false';
  }

  __e3 = () => { this.menuOpen = !this.menuOpen };

  get __e4() {
    return this.menuOpen ? 'Close contents' : 'Contents';
  }

  __e5 = (e: MouseEvent) => { if ((e.target as Element).closest('a')) this.menuOpen = false };

  __e6 = (page: (NonNullable<NonNullable<(NonNullable<typeof SECTIONS> extends Iterable<infer U> ? U : any)>['pages']> extends Iterable<infer U> ? U : any)) => ({section: page.section, slug: page.slug});

  <template>
    <div class="docs">
      <header class="top">
        <LinkTo @route="index" {{gxPrefetch "index" (hash) (hash)}} class="brand">EmberScript</LinkTo>
        <nav>
          <LinkTo @route="docs" {{gxPrefetch "docs" (hash) (hash)}}>Docs</LinkTo>
          <LinkTo @route="playground" {{gxPrefetch "playground" (hash) (hash)}}>Playground</LinkTo>
          <LinkTo @route="compiled" {{gxPrefetch "compiled" (hash) (hash)}}>Examples</LinkTo>
          <a href={{REPO}}>GitHub</a>
        </nav>
      </header>
      <div class="layout">
        <aside class={{this.__e1}}>
          <button type="button" class="menu" aria-expanded={{this.__e2}} {{on "click" this.__e3}}>
            {{this.__e4}}
          </button>
          <nav class="sidebar" aria-label="Docs" {{on "click" this.__e5}}>
            <LinkTo @route="docs.index" {{gxPrefetch "docs.index" (hash) (hash)}}>Overview</LinkTo>
            {{#each SECTIONS as |section|}}
              <h2>{{section.title}}</h2>
              <ul>
                {{#each section.pages as |page|}}
                  <li><LinkTo @route="docs.page" @models={{gxLinkModels "docs.page" (this.__e6 page)}} {{gxPrefetch "docs.page" (this.__e6 page) (hash)}}>{{page.title}}</LinkTo></li>
                {{/each}}
              </ul>
            {{/each}}
          </nav>
        </aside>
        <main>{{outlet}}</main>
      </div>
    </div>
    <style scoped>
      .docs { max-width: 1240px; margin: 0 auto; padding: 0 24px 48px; font-family: var(--sans); color: var(--fg); }
      .top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; padding: 18px 0; border-bottom: 1px solid var(--border); }
      .top nav { display: flex; gap: 8px 20px; font-size: 14px; flex-wrap: wrap; }
      /* <Link> renders its own <a>, which scoped styles don't reach: :global. */
      .top :global(a) { color: var(--fg); text-decoration: none; }
      .top :global(a:hover) { color: var(--accent); }
      .top :global(a.brand) { font-weight: 700; letter-spacing: -0.01em; }
      .layout { display: grid; grid-template-columns: 220px minmax(0, 1fr); gap: 48px; padding-top: 32px; }
      aside { position: sticky; top: 16px; align-self: start; max-height: calc(100vh - 32px); overflow-y: auto; font-size: 14px; }
      .menu { display: none; }
      .sidebar h2 { font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); margin: 22px 0 6px; }
      .sidebar ul { list-style: none; margin: 0; padding: 0; }
      .sidebar li { margin: 0; }
      .sidebar :global(a) { display: block; padding: 4px 10px; margin-left: -10px; border-radius: 6px; color: var(--fg); text-decoration: none; line-height: 1.4; }
      .sidebar :global(a:hover) { color: var(--accent); }
      .sidebar :global(a.active) { background: var(--accent-soft); color: var(--accent); font-weight: 600; }
      main { min-width: 0; }
      @media (max-width: 860px) {
        .docs { padding: 0 16px 40px; }
        .layout { grid-template-columns: minmax(0, 1fr); gap: 0; padding-top: 12px; }
        aside { position: static; max-height: none; overflow: visible; margin-bottom: 16px; }
        .menu { display: block; width: 100%; text-align: left; padding: 8px 12px; font-weight: 600; }
        .sidebar { display: none; padding: 4px 12px 12px; border: 1px solid var(--border); border-top: none; border-radius: 0 0 6px 6px; background: var(--panel); }
        aside.open .sidebar { display: block; }
      }
    </style>
  </template>
}
