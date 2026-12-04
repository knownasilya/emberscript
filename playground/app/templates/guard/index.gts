// Compiled from ../../../../examples/guard/guard/index.gx by EmberScript. Do not edit.
import { cached } from '@glimmer/tracking';
import Component from '@glimmer/component';

import { LinkTo } from '@ember/routing';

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

  <template>
    <h2>Children</h2>
    <ul>
      {{#each this.children as |child|}}
        <li>
          <strong>{{child.name}}</strong>, {{child.age}} · {{child.church}}
          <LinkTo @route="guard.browse" @model={{child.id}}>Browse candidates</LinkTo>
        </li>
      {{/each}}
    </ul>
    <p><LinkTo @route="guard.browse" @model="nobody">A child who isn't yours</LinkTo> shows the 404 page.</p>
  </template>
}
