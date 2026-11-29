// Compiled from ../../../../examples/todos.gx by EmberScript. Do not edit.
import { actionFailure as __actionFailure, when as __when, value as __value, settle as __settle, guessed as __guessed, action as __action, actionPending as __actionPending, truthy, anyPending as __anyPending, firstError as __firstError } from '@emberscript/runtime';
import { create as __create, guessField as __guessField, save as __save, destroy as __destroy, request as __request, requestState as __requestState } from '@emberscript/runtime/warp-drive';
import { tracked, cached } from '@glimmer/tracking';
import { on } from '@ember/modifier';
import Component from '@glimmer/component';
import { service } from '@ember/service';
import type { AsyncState, Transaction } from '@emberscript/runtime';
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
    return __settle(this, "todos", this.__todos_v, __requestState(this.__todos_q));
  }

  get todos(): Todo[] {
    return __guessed(this, "todos", () => __value(this.__todos_s, 'request'));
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

  @cached get saveError() {
    return __actionFailure(this, "add") ?? __actionFailure(this, "toggle") ?? __actionFailure(this, "remove");
  }

  add = __action(this, "add", async (__t: Transaction) => {
    __t.onCommit(() => { this.__refresh_todos(); });
      const title = this.draft.trim()
      if (!title) return
      __t.source(this, "draft", '')
      // Shown until the new list arrives from the server.
      __t.binding(this, "todos", () => this.__todos_q, [...this.todos, { id: `new-${Date.now()}`, title, done: false }])
      await __t.step(__create(this.store, 'todo', { title, done: false }))
    }, () => [this.__todos_q]);

  toggle = __action(this, "toggle", async (__t: Transaction, todo: Todo) => {
      __guessField(__t, this.store, todo, "done", !todo.done)
      await __t.step(__save(this.store, todo, { done: todo.done }))
    });

  remove = __action(this, "remove", async (__t: Transaction, todo: Todo) => {
    __t.onCommit(() => { this.__refresh_todos(); });
      __t.binding(this, "todos", () => this.__todos_q, this.todos.filter((t) => t.id !== todo.id))
      await __t.step(__destroy(this.store, todo))
    }, () => [this.__todos_q]);

  __e1 = (e: Event) => { e.preventDefault(); this.add() };

  __e2 = (__e: Event) => { this.draft = (__e.target as HTMLInputElement).value };

  get __e3() {
    return __actionPending(this, "add");
  }

  get __e4() {
    return __actionPending(this, "add") ? 'Adding…' : 'Add';
  }

  __e5 = (__e: Event) => { this.showDone = (__e.target as HTMLInputElement).checked };

  __e6 = (todo: (NonNullable<Todos['visible']> extends Iterable<infer U> ? U : any)) => todo.done ? 'done' : '';

  __e7 = (todo: (NonNullable<Todos['visible']> extends Iterable<infer U> ? U : any)) => todo.id.startsWith('new-');

  __e8 = (todo: (NonNullable<Todos['visible']> extends Iterable<infer U> ? U : any)) => () => this.toggle(todo);

  __e9 = (todo: (NonNullable<Todos['visible']> extends Iterable<infer U> ? U : any)) => todo.id.startsWith('new-');

  __e10 = (todo: (NonNullable<Todos['visible']> extends Iterable<infer U> ? U : any)) => () => this.remove(todo);

  get __pending11(): boolean {
    return __anyPending(this.__todos_s);
  }

  __e12 = () => this.__refresh_todos();

  get __error13(): Error | null {
    return __firstError(this.__todos_s);
  }

  <template>
    <section class="todos">
      <form {{on "submit" this.__e1}}>
        <input placeholder="What needs doing?" value={{this.draft}} {{on "input" this.__e2}}>
        <button type="submit" disabled={{this.__e3}}>{{this.__e4}}</button>
      </form>
      <label class="muted">
        <input type="checkbox" checked={{this.showDone}} {{on "change" this.__e5}}>
        Show finished
      </label>
      {{#if (truthy this.saveError)}}
        <p class="error">Couldn't save, so the change was undone. {{this.saveError.message}}</p>
      {{/if}}
      {{#if this.__error13}}{{#let this.__error13 as |e|}}
        <p class="error">{{e.message}}</p>
        <button {{on "click" this.__e12}}>Retry</button>
      {{/let}}{{else}}{{#if this.__pending11}}
        <p class="muted">Loading todos…</p>
      {{else}}
        <ul>
          {{#each this.visible key="id" as |todo|}}
            <li class="todo {{this.__e6 todo}}">
              <input type="checkbox" checked={{todo.done}} disabled={{this.__e7 todo}} {{on "change" (this.__e8 todo)}}>
              <span>{{todo.title}}</span>
              <button class="link" title="Delete" disabled={{this.__e9 todo}} {{on "click" (this.__e10 todo)}}>✕</button>
            </li>
          {{else}}
            <li class="muted">Nothing to do.</li>
          {{/each}}
        </ul>
        <p class="muted">{{this.remaining}} left</p>
      {{/if}}{{/if}}
    </section>
  </template>
}
