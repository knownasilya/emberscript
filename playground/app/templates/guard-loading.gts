// Compiled from ../../../examples/guard/guard.gx by EmberScript. Do not edit.
import Component from '@glimmer/component';

import { query } from '@warp-drive/utilities/json-api';

import { LinkTo } from '@ember/routing';

import MockPanel from 'playground/components/mock-panel';

import type { Profile } from 'playground/lib/guard-types';

export interface GuardLoadingSignature {
  Args: {};
}

export default class GuardLoading extends Component<GuardLoadingSignature> {
  <template>
    <p>Loading your dashboard…</p>
  </template>
}
