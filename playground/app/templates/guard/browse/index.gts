// Compiled from ../../../routes/guard/browse/index.gx by EmberScript. Do not edit.
import { cached } from '@glimmer/tracking';
import { gxLinkModels, gxPrefetch } from '@emberscript/runtime/routes';
import { LinkTo } from '@ember/routing';
import Component from '@glimmer/component';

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

  __e1 = (candidate: (NonNullable<GuardBrowseIndex['candidates']> extends Iterable<infer U> ? U : any)) => ({profile_id: candidate.id});

  <template>
    <ul class="candidates">
      {{#each this.candidates as |candidate|}}
        <li>
          <LinkTo @route="guard.browse.profile" @models={{gxLinkModels "guard.browse.profile" (this.__e1 candidate)}} {{gxPrefetch "guard.browse.profile" (this.__e1 candidate) (hash)}}>{{candidate.name}}</LinkTo>, {{candidate.age}} · {{candidate.church}}
        </li>
      {{/each}}
    </ul>
  </template>
}
