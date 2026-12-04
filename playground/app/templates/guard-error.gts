// Compiled from ../../../examples/guard/guard.gx by EmberScript. Do not edit.
import { cached } from '@glimmer/tracking';
import Component from '@glimmer/component';

import { query } from '@warp-drive/utilities/json-api';

import { LinkTo } from '@ember/routing';

import MockPanel from 'playground/components/mock-panel';

import type { Profile } from 'playground/lib/guard-types';

export interface GuardErrorSignature {
  Args: { model: Error & { status?: number } };
}

export default class GuardError extends Component<GuardErrorSignature> {
  @cached get e(): Error & { status?: number } {
    return this.args.model;
  }

  <template>
    <p>Couldn't load your dashboard: {{this.e.message}}</p>
  </template>
}
