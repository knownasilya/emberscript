// Compiled from ../../../../examples/guard/guard/browse.gx by EmberScript. Do not edit.
import { cached, tracked } from '@glimmer/tracking';
import { when as __when, promiseState as __promiseState, value as __value, settle as __settle, guessed as __guessed, anyPending as __anyPending, firstError as __firstError } from '@emberscript/runtime';
import { service } from '@ember/service';
import Component from '@glimmer/component';
import type { AsyncState } from '@emberscript/runtime';

import { query } from '@warp-drive/utilities/json-api';

import { LinkTo } from '@ember/routing';

import type FeaturesService from 'playground/services/features';

import type { Profile, Suggestion } from 'playground/lib/guard-types';

export interface GuardBrowseModel {
  child: Profile;
  candidates: Profile[];
  suggestions: Promise<Suggestion[]>;
  __params: { child_id: string };
  __query: {  };
}

export interface GuardBrowseSignature {
  Args: { model: GuardBrowseModel };
}

export default class GuardBrowse extends Component<GuardBrowseSignature> {
  @cached get params(): GuardBrowseModel['__params'] {
    return this.args.model.__params;
  }

  @cached get query(): GuardBrowseModel['__query'] {
    return this.args.model.__query;
  }

  @cached get child(): GuardBrowseModel['child'] {
    return this.args.model.child;
  }

  @cached get candidates(): GuardBrowseModel['candidates'] {
    return this.args.model.candidates;
  }

  @tracked __suggestions_v = 0;

  @cached get __suggestions_q() {
    return __when([], () => (this.__suggestions_v, (this.args.model.suggestions)));
  }

  get __suggestions_s(): AsyncState {
    return __settle(this, "suggestions", this.__suggestions_v, __promiseState(this.__suggestions_q));
  }

  get suggestions(): Awaited<GuardBrowseModel['suggestions']> {
    return __guessed(this, "suggestions", () => __value(this.__suggestions_s, 'promise'));
  }

  __refresh_suggestions = () => {
    this.__suggestions_v++;
  };

  @service declare features: FeaturesService;

  get __pending1(): boolean {
    return __anyPending(this.__suggestions_s);
  }

  get __error2(): Error | null {
    return __firstError(this.__suggestions_s);
  }

  <template>
    <h2>Candidates for {{this.child.name}}</h2>
    <p class="hint">
      {{#if this.__error2}}{{#let this.__error2 as |e|}}
        Couldn't load your suggestions ({{e.message}}).
      {{/let}}{{else}}{{#if this.__pending1}}
        Checking your suggestions…
      {{else}}
        You've suggested {{this.suggestions.length}} so far.
      {{/if}}{{/if}}
    </p>
    {{outlet}}
    <style scoped>.hint { color: #77716a; font-size: 13px; }</style>
  </template>
}
