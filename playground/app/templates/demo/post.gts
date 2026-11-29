// Compiled from ../../../../examples/routing/demo/post.gx by EmberScript. Do not edit.
import { navigate as __navigate, when as __when, value as __value, settle as __settle, guessed as __guessed, action as __action, actionFailure as __actionFailure, anyPending as __anyPending, firstError as __firstError } from '@emberscript/runtime';
import { request as __request, requestState as __requestState } from '@emberscript/runtime/warp-drive';
import { tracked, cached } from '@glimmer/tracking';
import { on } from '@ember/modifier';
import Component from '@glimmer/component';
import { service } from '@ember/service';
import type { AsyncState, Transaction } from '@emberscript/runtime';
import type { Store } from '@warp-drive/core';
import type RouterService from '@ember/routing/router-service';

import { findRecord, query } from '@warp-drive/utilities/json-api';

import { LinkTo } from '@ember/routing';

type Post = { id: string; title: string; body: string; author: string }

type User = { id: string; name: string }

export interface PostPageSignature {
  Args: { model: { post_id: string } };
}

export default class PostPage extends Component<PostPageSignature> {
  @service declare store: Store;

  @service('router') declare router: RouterService;

  @tracked __post_v = 0;

  @cached get __post_q() {
    return __when([], () => __request(this.store, this.__post_v, findRecord('post', this.args.model.post_id)));
  }

  get __post_s(): AsyncState {
    return __settle(this, "post", this.__post_v, __requestState(this.__post_q));
  }

  get post(): Post {
    return __guessed(this, "post", () => __value(this.__post_s, 'request'));
  }

  __refresh_post = () => {
    this.__post_v++;
  };

  @tracked __author_v = 0;

  @cached get __author_q() {
    return __when([this.__post_s], () => __request(this.store, this.__author_v, findRecord('user', this.post.author)));
  }

  get __author_s(): AsyncState {
    return __settle(this, "author", this.__author_v, __requestState(this.__author_q));
  }

  get author(): User {
    return __guessed(this, "author", () => __value(this.__author_s, 'request'));
  }

  __refresh_author = () => {
    this.__author_v++;
  };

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

  @cached get position() {
    return this.posts.findIndex((p) => p.id === this.post.id);
  }

  @cached get next() {
    return this.posts[(this.position + 1) % this.posts.length] ?? this.post;
  }

  readNext = __action(this, "readNext", async (__t: Transaction) => {
      await __t.step(__navigate(this.router, 'demo.post', this.next.id))
    }, () => [this.__posts_q, this.__post_q]);

  get __e1() {
    return this.position + 1;
  }

  __e2 = () => this.readNext();

  get __e3() {
    return !!(__actionFailure(this, "readNext"));
  }

  get __e4() {
    return __actionFailure(this, "readNext")?.message;
  }

  get __pending5(): boolean {
    return __anyPending(this.__post_s, this.__author_s, this.__posts_s);
  }

  get __error6(): Error | null {
    return __firstError(this.__post_s, this.__author_s, this.__posts_s);
  }

  <template>
    {{#if this.__error6}}{{#let this.__error6 as |e|}}
      <p class="error">{{e.message}}</p>
      <LinkTo @route="demo.posts">Back to the list</LinkTo>
    {{/let}}{{else}}
      {{#if this.__pending5}}
        <p>Loading post {{@model.post_id}}…</p>
      {{else}}
        <article>
          <h2>{{this.post.title}}</h2>
          <p class="byline">by {{this.author.name}} · post {{this.__e1}} of {{this.posts.length}}</p>
          <p>{{this.post.body}}</p>
        </article>
        <footer>
          <LinkTo @route="demo.posts">← All posts</LinkTo>
          <button {{on "click" this.__e2}}>Next: {{this.next.title}} →</button>
        </footer>
        {{#if this.__e3}}<p class="error">{{this.__e4}}</p>{{/if}}
      {{/if}}
    {{/if}}
    <style scoped>
      .byline { color: #77716a; font-size: 13px; }
      footer { display: flex; justify-content: space-between; align-items: center; margin-top: 20px; }
    </style>
  </template>
}
