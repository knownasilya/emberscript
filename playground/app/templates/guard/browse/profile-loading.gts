// Compiled from ../../../../../examples/guard/guard/browse/profile.gx by EmberScript. Do not edit.
import Component from '@glimmer/component';

import { findRecord, query } from '@warp-drive/utilities/json-api';

import { LinkTo } from '@ember/routing';

import type { Profile, Question, Suggestion } from 'playground/lib/guard-types';

export interface GuardBrowseProfileLoadingSignature {
  Args: {};
}

export default class GuardBrowseProfileLoading extends Component<GuardBrowseProfileLoadingSignature> {
  <template>
    <p>Loading profile…</p>
  </template>
}
