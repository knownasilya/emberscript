// Compiled from ../../routes/docs/index.gx by EmberScript. Do not edit.
import { cached } from '@glimmer/tracking';
import { gxLinkModels, gxPrefetch } from '@emberscript/runtime/routes';
import { LinkTo } from '@ember/routing';
import Component from '@glimmer/component';

import { SECTIONS } from 'playground/lib/docs';

export interface DocsIndexModel {
  __params: {  };
  __query: {  };
}

export interface DocsIndexSignature {
  Args: { model: DocsIndexModel };
}

export default class DocsIndex extends Component<DocsIndexSignature> {
  @cached get params(): DocsIndexModel['__params'] {
    return this.args.model.__params;
  }

  @cached get query(): DocsIndexModel['__query'] {
    return this.args.model.__query;
  }

  __e1 = (group: (NonNullable<typeof SECTIONS> extends Iterable<infer U> ? U : any)) => !!(group.id === 'design');

  __e2 = (page: (NonNullable<NonNullable<(NonNullable<typeof SECTIONS> extends Iterable<infer U> ? U : any)>['pages']> extends Iterable<infer U> ? U : any)) => ({section: page.section, slug: page.slug});

  <template>
    <div class="overview">
      <h1>EmberScript docs</h1>
      <p class="lede">
        The guides teach the language a piece at a time; the reference has every piece of syntax,
        command and API on one page each. Every complete example opens in the playground.
      </p>
      {{#each SECTIONS as |group|}}
        <section>
          <h2>{{group.title}}</h2>
          {{#if (this.__e1 group)}}
            <p class="note">Proposals and working notes: how the language came to be, and where it might go. They can be ahead of, or behind, what's built.</p>
          {{/if}}
          <ul class="cards">
            {{#each group.pages as |page|}}
              <li>
                <LinkTo @route="docs.page" @models={{gxLinkModels "docs.page" (this.__e2 page)}} {{gxPrefetch "docs.page" (this.__e2 page) (hash)}}>
                  <strong>{{page.title}}</strong>
                  <span>{{page.summary}}</span>
                </LinkTo>
              </li>
            {{/each}}
          </ul>
        </section>
      {{/each}}
    </div>
    <style scoped>
      h1 { font-size: clamp(28px, 4vw, 38px); letter-spacing: -0.02em; margin: 0 0 12px; }
      .lede { color: var(--muted); font-size: 17px; line-height: 1.6; max-width: 680px; margin: 0 0 12px; }
      h2 { font-size: 20px; margin: 36px 0 12px; }
      .note { color: var(--muted); margin: -4px 0 14px; }
      .cards { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 12px; }
      .cards :global(a) { display: flex; flex-direction: column; gap: 6px; height: 100%; padding: 14px 16px; border: 1px solid var(--border); border-radius: 10px; background: var(--panel); color: var(--fg); text-decoration: none; }
      .cards :global(a:hover) { border-color: var(--accent); }
      .cards :global(a span) { color: var(--muted); font-size: 13.5px; line-height: 1.5; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
    </style>
  </template>
}
