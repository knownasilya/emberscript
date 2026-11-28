// Compiled from ../../../../examples/components.gx by EmberScript. Do not edit.
import Component from '@glimmer/component';
import { on } from '@ember/modifier';
import { tracked, cached } from '@glimmer/tracking';

interface CardSignature {
  Args: { title: string };
  Blocks: { default: [] };
}

class Card extends Component<CardSignature> {
  <template>
    <div class="card">
      <h3>{{@title}}</h3>
      {{yield}}
    </div>
    <style scoped>
      .card { border: 1px solid #d9d3cb; border-radius: 10px; padding: 14px 18px; max-width: 360px; }
      h3 { margin-top: 0; color: #e04e39; }
    </style>
  </template>
}

interface StepperSignature {
  Args: { value: number; onChange: (n: number) => void };
}

class Stepper extends Component<StepperSignature> {
  __e1 = () => this.args.onChange(this.args.value - 1);

  __e2 = () => this.args.onChange(this.args.value + 1);

  <template>
    <span class="stepper">
      <button {{on "click" this.__e1}}>−</button>
      <b>{{@value}}</b>
      <button {{on "click" this.__e2}}>+</button>
    </span>
  </template>
}

function describe(area: number): string {
  return area > 20 ? 'roomy' : area > 8 ? 'cozy' : 'snug';
}

interface AppSignature {
  Args: {};
}

export default class App extends Component<AppSignature> {
  @tracked width = 3;

  @tracked height = 4;

  @cached get area() {
    return this.width * this.height;
  }

  __e1 = (n: number) => { this.width = n };

  __e2 = (n: number) => { this.height = n };

  get __e3() {
    return describe(this.area);
  }

  <template>
    <Card @title="Rectangle">
      <p>Width <Stepper @value={{this.width}} @onChange={{this.__e1}} /></p>
      <p>Height <Stepper @value={{this.height}} @onChange={{this.__e2}} /></p>
      <p>Area: {{this.area}} ({{this.__e3}})</p>
    </Card>
  </template>
}
