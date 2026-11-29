// Compiled from ../../../../examples/routing/demo/posts.gx by EmberScript. Do not edit.
import { request as __request, requestState as __requestState } from '@emberscript/runtime/warp-drive';
import { when as __when, value as __value, settle as __settle, guessed as __guessed, urlFor as __urlFor, anyPending as __anyPending, firstError as __firstError } from '@emberscript/runtime';
import { tracked, cached } from '@glimmer/tracking';
import Component from '@glimmer/component';
import { service } from '@ember/service';
import type { AsyncState } from '@emberscript/runtime';
import type { Store } from '@warp-drive/core';
import type RouterService from '@ember/routing/router-service';

import { query } from '@warp-drive/utilities/json-api';

import { LinkTo } from '@ember/routing';

type Post = { id: string; title: string }

export interface PostsSignature {
  Args: {};
}

export default class Posts extends Component<PostsSignature> {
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

  __e1 = (post: (NonNullable<Posts['posts']> extends Iterable<infer U> ? U : any)) => __urlFor(this.router, 'demo.post', post.id);

  get __pending2(): boolean {
    return __anyPending(this.__posts_s);
  }

  get __error3(): Error | null {
    return __firstError(this.__posts_s);
  }

  <template>
    <h2>Posts</h2>
    {{#if this.__error3}}{{#let this.__error3 as |e|}}
      <p class="error">{{e.message}}</p>
    {{/let}}{{else}}
      {{#if this.__pending2}}
        <p>Loading posts…</p>
      {{else}}
        <ul class="posts">
          {{#each this.posts key="id" as |post|}}
            <li>
              <LinkTo @route="demo.post" @model={{post.id}}>{{post.title}}</LinkTo>
              <code>{{this.__e1 post}}</code>
            </li>
          {{/each}}
        </ul>
      {{/if}}
    {{/if}}
    <style scoped>
      .posts { padding-left: 18px; }
      .posts li { margin: 6px 0; }
      code { margin-left: 8px; color: #77716a; font-size: 12px; }
    </style>
  </template>
}
