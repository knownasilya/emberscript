// Compiled from ../../../../../examples/guard/guard/browse/index.gx by EmberScript. Do not edit.
import { cached } from '@glimmer/tracking';
import Component from '@glimmer/component';

import { LinkTo } from '@ember/routing';

import type { Profile } from 'playground/lib/guard-types';

export interface GuardBrowseIndexModel {
  candidates: Profile[];
  __params: {  };
  __query: {  };
}

export interface GuardBrowseIndexSignature {
  Args: { model: GuardBrowseIndexModel };
}

export default class GuardBrowseIndex extends Component<GuardBrowseIndexSignature> {
  @cached get params(): GuardBrowseIndexModel['__params'] {
    return this.args.model.__params;
  }

  @cached get query(): GuardBrowseIndexModel['__query'] {
    return this.args.model.__query;
  }

  @cached get candidates(): GuardBrowseIndexModel['candidates'] {
    return this.args.model.candidates;
  }

  <template>
    <ul class="candidates">
      {{#each this.candidates as |candidate|}}
        <li>
          <LinkTo @route="guard.browse.profile" @model={{candidate.id}}>{{candidate.name}}</LinkTo>, {{candidate.age}} · {{candidate.church}}
        </li>
      {{/each}}
    </ul>
  </template>
}
