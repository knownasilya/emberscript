// Compiled from ../../../examples/todos.gx by EmberScript. Do not edit.
import { create as __create, save as __save, destroy as __destroy, request as __request, when as __when, state as __state, value as __value, settle as __settle, anyPending as __anyPending, firstError as __firstError } from '@emberscript/runtime';
import { tracked, cached } from '@glimmer/tracking';
import { on } from '@ember/modifier';
import Component from '@glimmer/component';
import { service } from '@ember/service';
import type { AsyncState } from '@emberscript/runtime';
import type { Store } from '@warp-drive/core';

import { query } from '@warp-drive/utilities/json-api';

type Todo = { id: string; title: string; done: boolean }

interface TodosSignature {
  Args: {};
}

export default class Todos extends Component<TodosSignature> {
  @service declare store: Store;

  @tracked draft = '';

  @tracked showDone = true;

  @tracked __todos_v = 0;

  @cached get __todos_q() {
    return __when([], () => __request(this.store, this.__todos_v, query('todo', {})));
  }

  get __todos_s(): AsyncState {
    return __settle(this, "todos", this.__todos_v, __state(this.__todos_q, 'request'));
  }

  get todos(): Todo[] {
    return __value(this.__todos_s, 'request');
  }

  __refresh_todos = () => {
    this.__todos_v++;
  };

  @cached get visible() {
    return this.showDone ? this.todos : this.todos.filter((t) => !t.done);
  }

  @cached get remaining() {
    return this.todos.filter((t) => !t.done).length;
  }

  add = async () => {
      const title = this.draft.trim()
      if (!title) return
      this.draft = ''
      await __create(this.store, 'todo', { title, done: false })
      this.__refresh_todos()
    };

  toggle = async (todo: Todo) => {
      await __save(this.store, todo, { done: !todo.done })
    };

  remove = async (todo: Todo) => {
      await __destroy(this.store, todo)
      this.__refresh_todos()
    };

  __e1 = (e: Event) => { e.preventDefault(); this.add() };

  __e2 = (e: Event) => { this.draft = (e.target as HTMLInputElement).value };

  __e3 = () => { this.showDone = !this.showDone };

  __e4 = (todo: any) => todo.done ? 'done' : '';

  __e5 = (todo: any) => () => this.toggle(todo);

  __e6 = (todo: any) => () => this.remove(todo);

  get __pending7(): boolean {
    return __anyPending(this.__todos_s);
  }

  __e8 = () => this.__refresh_todos();

  get __error9(): Error | null {
    return __firstError(this.__todos_s);
  }

  <template>
    <section class="todos"><form {{on "submit" this.__e1}}><input placeholder="What needs doing?" value={{this.draft}} {{on "input" this.__e2}}><button type="submit">Add</button></form><label class="muted"><input type="checkbox" checked={{this.showDone}} {{on "change" this.__e3}}> Show finished </label>{{#if this.__error9}}{{#let this.__error9 as |e|}}<p class="error">{{e.message}}</p><button {{on "click" this.__e8}}>Retry</button>{{/let}}{{else}}{{#if this.__pending7}} <p class="muted">Loading todos…</p> {{else}}<ul>{{#each this.visible key="id" as |todo|}}<li class={{this.__e4 todo}}><input type="checkbox" checked={{todo.done}} {{on "change" (this.__e5 todo)}}><span>{{todo.title}}</span><button class="link" title="Delete" {{on "click" (this.__e6 todo)}}>✕</button></li>{{/each}}</ul><p class="muted">{{this.remaining}} left</p>{{/if}}{{/if}}</section>
  </template>
}
