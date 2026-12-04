// Compiled from ../../routes/docs/page.gx by EmberScript. Do not edit.
import { cached } from '@glimmer/tracking';
import { gxPrefetch } from '@emberscript/runtime/routes';
import { LinkTo } from '@ember/routing';
import Component from '@glimmer/component';

import { findPage, neighbors } from 'playground/lib/docs';

import { REPO } from 'playground/lib/docs';

import Markdown from 'playground/components/markdown';

import type { DocPage } from 'playground/lib/docs';

export interface DocsPageErrorSignature {
  Args: { model: Error & { status?: number } };
}

export default class DocsPageError extends Component<DocsPageErrorSignature> {
  @cached get e(): Error & { status?: number } {
    return this.args.model;
  }

  get __e1() {
    return !!(this.e.status === 404);
  }

  <template>
    <div class="missing">
      {{#if this.__e1}}
        <h1>Page not found</h1>
        <p>{{this.e.message}} It may have moved: the <LinkTo @route="docs.index" {{gxPrefetch "docs.index" (hash) (hash)}}>docs overview</LinkTo> lists every page.</p>
      {{else}}
        <h1>Something went wrong</h1>
        <p>{{this.e.message}}</p>
      {{/if}}
    </div>
    <style scoped>
      h1 { font-size: 30px; margin: 0 0 12px; }
    </style>
  </template>
}
