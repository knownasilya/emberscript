// Compiled from ../../../../examples/clock.gx by EmberScript. Do not edit.
import { tracked, cached } from '@glimmer/tracking';
import { effect as __effect } from '@emberscript/runtime';
import { on } from '@ember/modifier';
import Component from '@glimmer/component';

export interface ClockSignature {
  Args: {};
}

export default class Clock extends Component<ClockSignature> {
  @tracked now = new Date();

  @tracked running = true;

  @cached get time() {
    return this.now.toLocaleTimeString();
  }

  get __effect1() {
    return __effect(this, "__effect1", [this.running], () => {
      if (!this.running) return
      const id = setInterval(() => { this.now = new Date() }, 1000)
      return () => clearInterval(id)
    });
  }

  __e2 = () => { this.running = !this.running };

  get __e3() {
    return this.running ? 'Pause' : 'Resume';
  }

  <template>
    <div class="clock">
        <p class="big">{{this.time}}</p>
        <button {{on "click" this.__e2}}>{{this.__e3}}</button>
      </div>
    {{this.__effect1}}
  </template>
}
