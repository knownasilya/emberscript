// Compiled from ../../../../examples/guard/guard/invites.gx by EmberScript. Do not edit.
import Component from '@glimmer/component';

import { query } from '@warp-drive/utilities/json-api';

import type { Invite } from 'playground/lib/guard-types';

export interface GuardInvitesLoadingSignature {
  Args: {};
}

export default class GuardInvitesLoading extends Component<GuardInvitesLoadingSignature> {
  <template>
    <p>Loading invites…</p>
  </template>
}
