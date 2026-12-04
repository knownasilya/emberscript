// Compiled from ../../../routes/guard/browse/profile.gx by EmberScript. Do not edit.
import { create as __create } from '@emberscript/runtime/warp-drive';
import { cached, tracked } from '@glimmer/tracking';
import { when as __when, promiseState as __promiseState, value as __value, settle as __settle, guessed as __guessed, action as __action, truthy, actionPending as __actionPending, actionFailure as __actionFailure, anyPending as __anyPending, firstError as __firstError } from '@emberscript/runtime';
import { on } from '@ember/modifier';
import { gxPrefetch } from '@emberscript/runtime/routes';
import { LinkTo } from '@ember/routing';
import Component from '@glimmer/component';
import { service } from '@ember/service';
import type { AsyncState, Transaction } from '@emberscript/runtime';
import type { Store } from '@warp-drive/core';

import { findRecord, query } from '@warp-drive/utilities/json-api';

import type { Profile, Question, Suggestion } from 'playground/lib/guard-types';

export interface GuardBrowseProfileModel {
  child: Profile;
  candidate: Profile;
  suggested: Suggestion[];
  questions: Promise<Question[]>;
  __params: { profile_id: string };
  __query: {  };
}

export interface GuardBrowseProfileSignature {
  Args: { model: GuardBrowseProfileModel };
}

export default class GuardBrowseProfile extends Component<GuardBrowseProfileSignature> {
  @service declare store: Store;

  @cached get params(): GuardBrowseProfileModel['__params'] {
    return this.args.model.__params;
  }

  @cached get query(): GuardBrowseProfileModel['__query'] {
    return this.args.model.__query;
  }

  @cached get child(): GuardBrowseProfileModel['child'] {
    return this.args.model.child;
  }

  @cached get candidate(): GuardBrowseProfileModel['candidate'] {
    return this.args.model.candidate;
  }

  @cached get suggested(): GuardBrowseProfileModel['suggested'] {
    return this.args.model.suggested;
  }

  @tracked __questions_v = 0;

  @cached get __questions_q() {
    return __when([], () => (this.__questions_v, (this.args.model.questions)));
  }

  get __questions_s(): AsyncState {
    return __settle(this, "questions", this.__questions_v, __promiseState(this.__questions_q));
  }

  get questions(): Awaited<GuardBrowseProfileModel['questions']> {
    return __guessed(this, "questions", () => __value(this.__questions_s, 'promise'));
  }

  __refresh_questions = () => {
    this.__questions_v++;
  };

  @tracked justSuggested: boolean = false;

  suggest = __action(this, "suggest", async (__t: Transaction) => {
      await __t.step(__create(this.store, 'suggestion', { child: this.child.id, candidate: this.candidate.id, guardian: '1' }))
      this.justSuggested = true
    }, undefined, undefined, "drop");

  get __e1() {
    return !!(this.suggested.length || this.justSuggested);
  }

  get __e2() {
    return __actionPending(this, "suggest");
  }

  __e3 = () => this.suggest();

  get __e4() {
    return __actionPending(this, "suggest") ? 'Suggesting…' : `Suggest to ${this.child.name}`;
  }

  get __e5() {
    return !!(__actionFailure(this, "suggest"));
  }

  get __e6() {
    return __actionFailure(this, "suggest")?.message;
  }

  get __pending7(): boolean {
    return __anyPending(this.__questions_s);
  }

  get __error8(): Error | null {
    return __firstError(this.__questions_s);
  }

  <template>
    <article>
      <h3>{{this.candidate.name}}, {{this.candidate.age}}</h3>
      <p>{{this.candidate.church}}</p>
      {{#if (truthy this.candidate.bio)}}<p>{{this.candidate.bio}}</p>{{/if}}
      {{#if this.__e1}}
        <p class="done">Suggested to {{this.child.name}}.</p>
      {{else}}
        <button disabled={{this.__e2}} {{on "click" this.__e3}}>
          {{this.__e4}}
        </button>
        {{#if this.__e5}}<p class="error">{{this.__e6}}</p>{{/if}}
      {{/if}}
      <h4>In their words</h4>
      {{#if this.__error8}}{{#let this.__error8 as |e|}}
        <p class="error">Couldn't load answers: {{e.message}}</p>
      {{/let}}{{else}}{{#if this.__pending7}}
        <p>Loading answers…</p>
      {{else}}
        {{#each this.questions as |q|}}
          <dl><dt>{{q.prompt}}</dt><dd>{{q.answer}}</dd></dl>
        {{else}}
          <p>No answers yet.</p>
        {{/each}}
      {{/if}}{{/if}}
      <LinkTo @route="guard.browse.index" {{gxPrefetch "guard.browse.index" (hash) (hash)}}>← All candidates</LinkTo>
    </article>
    <style scoped>
      .done { color: #2f7d4f; }
      .error { color: #b3261e; }
      dt { font-weight: 600; }
    </style>
  </template>
}
