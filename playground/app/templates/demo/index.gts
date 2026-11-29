// Compiled from ../../../../examples/routing/demo/index.gx by EmberScript. Do not edit.
import { navigate as __navigate, when as __when, value as __value, settle as __settle, guessed as __guessed, action as __action, actionFailure as __actionFailure } from '@emberscript/runtime';
import { request as __request, requestState as __requestState } from '@emberscript/runtime/warp-drive';
import { tracked, cached } from '@glimmer/tracking';
import { on } from '@ember/modifier';
import Component from '@glimmer/component';
import { service } from '@ember/service';
import type { AsyncState, Transaction } from '@emberscript/runtime';
import type { Store } from '@warp-drive/core';
import type RouterService from '@ember/routing/router-service';

import { query } from '@warp-drive/utilities/json-api';

type Post = { id: string; title: string }

export interface HomeSignature {
  Args: {};
}

export default class Home extends Component<HomeSignature> {
  @service declare store: Store;

  @service('router') declare router: RouterService;

  @tracked __posts_v = 0;

  @cached get __posts_q() {
    return __when([], () => __request(this.store, this.__posts_v, query('post', {})));
  }

  get __posts_s(): AsyncState {
    return __settle(this, "posts", this.__posts_v, __requestState(this.__posts_q));
  }

  get posts(): Post[] {
    return __guessed(this, "posts", () => __value(this.__posts_s, 'request'));
  }

  __refresh_posts = () => {
    this.__posts_v++;
  };

  readLatest = __action(this, "readLatest", async (__t: Transaction) => {
      const latest = this.posts.at(-1)
      if (latest) await __t.step(__navigate(this.router, 'demo.post', latest.id))
    }, () => [this.__posts_q]);

  __e1 = () => this.readLatest();

  get __e2() {
    return !!(__actionFailure(this, "readLatest"));
  }

  get __e3() {
    return __actionFailure(this, "readLatest")?.message;
  }

  <template>
    <h2>Welcome</h2>
    <p>Each page here is a route template written in EmberScript.</p>

      
        <button {{on "click" this.__e1}}>Read the latest post</button>
        {{#if this.__e2}}<p class="error">{{this.__e3}}</p>{{/if}}
  </template>
}
