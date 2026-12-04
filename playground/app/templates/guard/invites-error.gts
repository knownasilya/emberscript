// Compiled from ../../../../examples/guard/guard/invites.gx by EmberScript. Do not edit.
import { cached } from '@glimmer/tracking';
import Component from '@glimmer/component';

import { query } from '@warp-drive/utilities/json-api';

import type { Invite } from 'playground/lib/guard-types';

export interface GuardInvitesErrorSignature {
  Args: { model: Error & { status?: number } };
}

export default class GuardInvitesError extends Component<GuardInvitesErrorSignature> {
  @cached get e(): Error & { status?: number } {
    return this.args.model;
  }

  <template>
    <p>Couldn't load invites: {{this.e.message}}</p>
  </template>
}
