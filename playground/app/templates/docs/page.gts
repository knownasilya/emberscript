// Compiled from ../../routes/docs/page.gx by EmberScript. Do not edit.
import { cached } from '@glimmer/tracking';
import { truthy } from '@emberscript/runtime';
import { gxLinkModels, gxPrefetch } from '@emberscript/runtime/routes';
import { LinkTo } from '@ember/routing';
import Component from '@glimmer/component';

import { findPage, neighbors } from 'playground/lib/docs';

import { REPO } from 'playground/lib/docs';

import Markdown from 'playground/components/markdown';

import type { DocPage } from 'playground/lib/docs';

export interface DocsPageModel {
  page: DocPage;
  __params: { section: string; slug: string };
  __query: {  };
}

export interface DocsPageSignature {
  Args: { model: DocsPageModel };
}

export default class DocsPage extends Component<DocsPageSignature> {
  @cached get params(): DocsPageModel['__params'] {
    return this.args.model.__params;
  }

  @cached get query(): DocsPageModel['__query'] {
    return this.args.model.__query;
  }

  @cached get page(): DocsPageModel['page'] {
    return this.args.model.page;
  }

  @cached get around() {
    return neighbors(this.page);
  }

  @cached get editUrl() {
    return this.page.path ? `${REPO}/blob/main/${this.page.path}` : null;
  }

  get __e1() {
    return !!(this.page.section === 'design');
  }

  get __e2() {
    return !!(this.page.section === 'guides');
  }

  <template>
    {{#if this.__e1}}
      <p class="design-note">
        <strong>Design note.</strong> This is a proposal or working note, not a guide: parts of it may
        not be built yet, or may have changed since.
      </p>
    {{/if}}
    <Markdown @page={{this.page}} />
    <footer class="page-foot">
      {{#if this.__e2}}
        <nav class="pager" aria-label="Guides">
          {{#let this.around.prev as |prevPage|}}
            {{#if (truthy prevPage)}}
              <LinkTo @route="docs.page" @models={{gxLinkModels "docs.page" prevPage.params}} {{gxPrefetch "docs.page" prevPage.params (hash)}} class="prev">
                <small>Previous</small>{{prevPage.title}}
              </LinkTo>
            {{/if}}
          {{/let}}
          {{#let this.around.next as |nextPage|}}
            {{#if (truthy nextPage)}}
              <LinkTo @route="docs.page" @models={{gxLinkModels "docs.page" nextPage.params}} {{gxPrefetch "docs.page" nextPage.params (hash)}} class="next">
                <small>Next</small>{{nextPage.title}}
              </LinkTo>
            {{/if}}
          {{/let}}
        </nav>
      {{/if}}
      {{#if (truthy this.editUrl)}}
        <a class="edit" href={{this.editUrl}}>View this page on GitHub</a>
      {{/if}}
    </footer>
    <style scoped>
      .design-note { margin: 0 0 24px; padding: 10px 14px; border: 1px solid var(--warn); border-radius: 8px; color: var(--fg); background: var(--panel); font-size: 14.5px; }
      .page-foot { margin-top: 48px; padding-top: 20px; border-top: 1px solid var(--border); }
      .pager { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 20px; }
      .pager :global(a) { display: flex; flex-direction: column; padding: 12px 16px; border: 1px solid var(--border); border-radius: 10px; color: var(--fg); text-decoration: none; font-weight: 600; }
      .pager :global(a:hover) { border-color: var(--accent); color: var(--accent); }
      .pager :global(a small) { font-weight: 400; color: var(--muted); font-size: 12.5px; }
      .pager :global(a.next) { grid-column: 2; text-align: right; }
      .edit { font-size: 13.5px; color: var(--muted); }
    </style>
  </template>
}
