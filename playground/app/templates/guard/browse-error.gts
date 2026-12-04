// Compiled from ../../routes/guard/browse.gx by EmberScript. Do not edit.
import { cached } from '@glimmer/tracking';
import { gxPrefetch } from '@emberscript/runtime/routes';
import { LinkTo } from '@ember/routing';
import Component from '@glimmer/component';

import { query } from '@warp-drive/utilities/json-api';

import type FeaturesService from 'playground/services/features';

import type { Profile, Suggestion } from 'playground/lib/guard-types';

export interface GuardBrowseErrorSignature {
  Args: { model: Error & { status?: number } };
}

export default class GuardBrowseError extends Component<GuardBrowseErrorSignature> {
  @cached get e(): Error & { status?: number } {
    return this.args.model;
  }

  get __e1() {
    return !!(this.e.status === 404);
  }

  <template>
    {{#if this.__e1}}
      <p>{{this.e.message}}</p>
    {{else}}
      <p>Couldn't load candidates: {{this.e.message}}</p>
    {{/if}}
    <LinkTo @route="guard" {{gxPrefetch "guard" (hash) (hash)}}>Back to your children</LinkTo>
  </template>
}
