// Compiled from ../../../../examples/ember-features.gx by EmberScript. Do not edit.
import Component from '@glimmer/component';
import { tracked as __tracked } from '@glimmer/tracking';
import { action as __action } from '@emberscript/runtime';
import { on } from '@ember/modifier';
import type { Transaction } from '@emberscript/runtime';

import { tracked } from '@glimmer/tracking';

import { modifier } from 'ember-modifier';

const autofocus = modifier((element: HTMLElement) => {
  element.focus()
});

const capture = modifier((element: HTMLElement, [callback]: [(el: HTMLElement) => void]) => {
  callback(element)
});

function shout(text: string): string {
  return text.toUpperCase();
}

interface ListSignature<T> {
  Args: { items: T[] };
  Blocks: { header: []; default: [ReturnType<List<T>['__e1']>, number]; empty: [] };
}

class List<T> extends Component<ListSignature<T>> {
  __e1 = (item: (NonNullable<ListSignature<T>['Args']['items']> extends Iterable<infer U> ? U : any)) => item as T;

  <template>
    <section class="list">
      {{#if (has-block "header")}}<header>{{yield to="header"}}</header>{{/if}}
      <ul>
        {{#each @items as |item index|}}
          <li>{{yield (this.__e1 item) index}}</li>
        {{else}}
          <li>{{yield to="empty"}}</li>
        {{/each}}
      </ul>
    </section>
  </template>
}

interface FieldSignature {
  Args: { label: string };
  Blocks: { default: [] };
}

class Field extends Component<FieldSignature> {
  <template>
    <label class="field">{{@label}} {{yield}}</label>
  </template>
}

interface FormSignature {
  Args: {};
  Blocks: { default: [Form['__e1']] };
}

class Form extends Component<FormSignature> {
  get __e1() {
    return { Field };
  }

  <template>
    <form class="form">{{yield this.__e1}}</form>
  </template>
}

interface ShowcaseSignature {
  Args: {};
}

export default class Showcase extends Component<ShowcaseSignature> {
  @__tracked counts = { apples: 3, pears: 5 };

  @__tracked target: HTMLElement | null = null;

  setTarget = __action(this, "setTarget", async (__t: Transaction, element: HTMLElement) => {
      this.target = element
    });

  @tracked clicks = 0
  bump = () => {
    this.clicks++
  }

  get __e1() {
    return ['ada', 'grace'];
  }

  __e2 = (i: any) => i + 1;

  __e3 = (name: any) => shout(name);

  get __e4() {
    return this.counts.apples + this.counts.pears;
  }

  <template>
    <div class="showcase">
      <List @items={{this.__e1}}>
        <:header>People</:header>
        <:default as |name i|>{{this.__e2 i}}. {{this.__e3 name}}</:default>
        <:empty>Nobody yet</:empty>
      </List>

      {{#each-in this.counts as |fruit n|}}
        <p>{{fruit}}: {{n}}</p>
      {{/each-in}}
      {{#let this.__e4 as |total|}}
        <p>Total fruit: {{total}}</p>
      {{/let}}

      <Form as |f|>
        <f.Field @label="Name"><input {{autofocus}}></f.Field>
      </Form>

      <button {{on "click" this.bump}}>Clicked {{this.clicks}} times</button>
      <p>{{if this.clicks "clicked" "not clicked yet"}}</p>

      <div {{capture this.setTarget}}></div>
      {{#if this.target}}
        {{#in-element this.target}}<span class="portaled">Rendered elsewhere</span>{{/in-element}}
      {{/if}}
    </div>
  </template>
}
