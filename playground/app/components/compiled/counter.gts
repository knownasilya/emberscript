// Compiled from ../../../../examples/counter.gx by EmberScript. Do not edit.
import { tracked, cached } from '@glimmer/tracking';
import { on } from '@ember/modifier';
import Component from '@glimmer/component';

export interface CounterSignature {
  Args: {};
}

export default class Counter extends Component<CounterSignature> {
  @tracked count: number = 0;

  @cached get double() {
    return this.count * 2;
  }

  @cached get parity() {
    return this.count % 2 === 0 ? 'even' : 'odd';
  }

  __e1 = () => { this.count = this.count - 1 };

  __e2 = () => { this.count = this.count + 1 };

  get __e3() {
    return !!(this.count > 5);
  }

  <template>
    <div class="counter">
      <button {{on "click" this.__e1}}>-</button>
      <output>{{this.count}}</output>
      <button {{on "click" this.__e2}}>+</button>
      <p>Double is {{this.double}}, and {{this.count}} is {{this.parity}}.</p>
      {{#if this.__e3}}
        <p class="warning">That's a lot of clicking.</p>
      {{/if}}
    </div>
  </template>
}
