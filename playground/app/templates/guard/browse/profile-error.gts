// Compiled from ../../../../../examples/guard/guard/browse/profile.gx by EmberScript. Do not edit.
import { cached } from '@glimmer/tracking';
import Component from '@glimmer/component';

import { findRecord, query } from '@warp-drive/utilities/json-api';

import { LinkTo } from '@ember/routing';

import type { Profile, Question, Suggestion } from 'playground/lib/guard-types';

export interface GuardBrowseProfileErrorSignature {
  Args: { model: Error & { status?: number } };
}

export default class GuardBrowseProfileError extends Component<GuardBrowseProfileErrorSignature> {
  @cached get e(): Error & { status?: number } {
    return this.args.model;
  }

  get __e1() {
    return this.e.status === 404 ? "That candidate doesn't exist." : `Couldn't load the profile: ${this.e.message}`;
  }

  <template>
    <p>{{this.__e1}}</p>
    <LinkTo @route="guard.browse.index">← All candidates</LinkTo>
  </template>
}
