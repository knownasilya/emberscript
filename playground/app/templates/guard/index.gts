// Compiled from ../../routes/guard/index.gx by EmberScript. Do not edit.
import { cached } from '@glimmer/tracking';
import { gxLinkModels, gxPrefetch } from '@emberscript/runtime/routes';
import { LinkTo } from '@ember/routing';
import Component from '@glimmer/component';

import type { Profile } from 'playground/lib/guard-types';

export interface GuardIndexModel {
  children: Profile[];
  __params: {  };
  __query: {  };
}

export interface GuardIndexSignature {
  Args: { model: GuardIndexModel };
}

export default class GuardIndex extends Component<GuardIndexSignature> {
  @cached get params(): GuardIndexModel['__params'] {
    return this.args.model.__params;
  }

  @cached get query(): GuardIndexModel['__query'] {
    return this.args.model.__query;
  }

  @cached get children(): GuardIndexModel['children'] {
    return this.args.model.children;
  }

  __e1 = (child: (NonNullable<GuardIndex['children']> extends Iterable<infer U> ? U : any)) => ({child_id: child.id});

  get __e2() {
    return {child_id: 'nobody'};
  }

  <template>
    <h2>Children</h2>
    <ul>
      {{#each this.children as |child|}}
        <li>
          <strong>{{child.name}}</strong>, {{child.age}} · {{child.church}}
          <LinkTo @route="guard.browse" @models={{gxLinkModels "guard.browse" (this.__e1 child)}} {{gxPrefetch "guard.browse" (this.__e1 child) (hash)}}>Browse candidates</LinkTo>
        </li>
      {{/each}}
    </ul>
    <p><LinkTo @route="guard.browse" @models={{gxLinkModels "guard.browse" this.__e2}} {{gxPrefetch "guard.browse" this.__e2 (hash)}}>A child who isn't yours</LinkTo> shows the 404 page.</p>
  </template>
}
