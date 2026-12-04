// Compiled from ../../../../examples/guard/guard/invites.gx by EmberScript. Do not edit.
import { cached } from '@glimmer/tracking';
import { truthy } from '@emberscript/runtime';
import Component from '@glimmer/component';

import { query } from '@warp-drive/utilities/json-api';

import type { Invite } from 'playground/lib/guard-types';

export interface GuardInvitesModel {
  invites: Invite[];
  __params: {  };
  __query: {  };
}

export interface GuardInvitesSignature {
  Args: { model: GuardInvitesModel };
}

export default class GuardInvites extends Component<GuardInvitesSignature> {
  @cached get params(): GuardInvitesModel['__params'] {
    return this.args.model.__params;
  }

  @cached get query(): GuardInvitesModel['__query'] {
    return this.args.model.__query;
  }

  @cached get invites(): GuardInvitesModel['invites'] {
    return this.args.model.invites;
  }

  @cached get pending() {
    return this.invites.filter((i) => !i.accepted_at);
  }

  <template>
    <h2>Pending invites</h2>
    {{#if (truthy this.pending.length)}}
      <ul>
        {{#each this.pending as |invite|}}<li>{{invite.email}} <span class="role">({{invite.role}})</span></li>{{/each}}
      </ul>
    {{else}}
      <p>Everyone you invited has joined.</p>
    {{/if}}
    <style scoped>.role { color: #77716a; }</style>
  </template>
}
