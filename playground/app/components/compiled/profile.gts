// Compiled from ../../../../examples/profile.gx by EmberScript. Do not edit.
import { tracked, cached } from '@glimmer/tracking';
import { request as __request, requestState as __requestState } from '@emberscript/runtime/warp-drive';
import { when as __when, value as __value, settle as __settle, guessed as __guessed, anyPending as __anyPending, firstError as __firstError } from '@emberscript/runtime';
import { on } from '@ember/modifier';
import Component from '@glimmer/component';
import { service } from '@ember/service';
import type { AsyncState } from '@emberscript/runtime';
import type { Store } from '@warp-drive/core';

import { findRecord, query } from '@warp-drive/utilities/json-api';

type User = { id: string; name: string; email: string; role: string }

type Post = { id: string; title: string; body: string }

export interface ProfileSignature {
  Args: {};
}

export default class Profile extends Component<ProfileSignature> {
  @service declare store: Store;

  @tracked userId: string = '1';

  @tracked __user_v = 0;

  @cached get __user_q() {
    return __when([], () => __request(this.store, this.__user_v, findRecord('user', this.userId)));
  }

  get __user_s(): AsyncState {
    return __settle(this, "user", this.__user_v, __requestState(this.__user_q));
  }

  get user(): User {
    return __guessed(this, "user", () => __value(this.__user_s, 'request'));
  }

  __refresh_user = () => {
    this.__user_v++;
  };

  @tracked __posts_v = 0;

  @cached get __posts_q() {
    return __when([this.__user_s], () => __request(this.store, this.__posts_v, query('post', { author: this.user.id })));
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

  @cached get postCount() {
    return this.posts.length;
  }

  get __e1() {
    return ['1', '2', '3', '4'];
  }

  __e2 = (id: (NonNullable<Profile['__e1']> extends Iterable<infer U> ? U : any)) => id === this.userId ? 'active' : '';

  __e3 = (id: (NonNullable<Profile['__e1']> extends Iterable<infer U> ? U : any)) => () => { this.userId = id };

  __e4 = () => this.__refresh_posts();

  get __pending5(): boolean {
    return __anyPending(this.__user_s, this.__posts_s);
  }

  __e6 = () => this.__refresh_user();

  get __error7(): Error | null {
    return __firstError(this.__user_s, this.__posts_s);
  }

  <template>
    <main class="profile">
      <nav class="tabs">
        {{#each this.__e1 as |id|}}
          <button class={{this.__e2 id}} {{on "click" (this.__e3 id)}}>User {{id}}</button>
        {{/each}}
      </nav>
      {{#if this.__error7}}{{#let this.__error7 as |e|}}
        <p class="error">{{e.message}}</p>
        <button {{on "click" this.__e6}}>Try again</button>
      {{/let}}{{else}}
        {{#if this.__pending5}}
          <p class="muted">Loading user {{this.userId}}…</p>
        {{else}}
          <h2>{{this.user.name}}</h2>
          <p class="muted">{{this.user.email}} · {{this.user.role}}</p>
          <h3>Posts ({{this.postCount}})</h3>
          {{#each this.posts key="id" as |post|}}
            <article>
              <h4>{{post.title}}</h4>
              <p>{{post.body}}</p>
            </article>
          {{else}}
            <p class="muted">No posts yet.</p>
          {{/each}}
          <button {{on "click" this.__e4}}>Reload posts</button>
        {{/if}}
      {{/if}}
    </main>
  </template>
}
