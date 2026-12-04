// Compiled from ../../../../examples/guard/guard/browse.gx by EmberScript. Do not edit.
import Component from '@glimmer/component';

import { query } from '@warp-drive/utilities/json-api';

import { LinkTo } from '@ember/routing';

import type FeaturesService from 'playground/services/features';

import type { Profile, Suggestion } from 'playground/lib/guard-types';

export interface GuardBrowseLoadingSignature {
  Args: {};
}

export default class GuardBrowseLoading extends Component<GuardBrowseLoadingSignature> {
  <template>
    <p>Loading candidates…</p>
  </template>
}
