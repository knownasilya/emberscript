// Compiled from ../../../../examples/resources.gx by EmberScript. Do not edit.
import { cell as __cell, effect as __effect, Resource as __Resource, use as __use, truthy } from '@emberscript/runtime';
import { tracked, cached } from '@glimmer/tracking';
import Component from '@glimmer/component';
import { on } from '@ember/modifier';

export const hour12 = __cell(false);

export class Clock extends __Resource<{ locale: string; zone: string; every?: number }> {
  @tracked now = new Date();

  get __effect1() {
    return __effect(this, "__effect1", [this.args.every], () => {
      const id = setInterval(() => { this.now = new Date() }, this.args.every ?? 1000)
      return () => clearInterval(id)
    });
  }

  @cached get value() {
    return this.now.toLocaleTimeString(this.args.locale, { hour12: hour12.value, timeZone: this.args.zone });
  }

  __run() {
    this.__effect1;
    return this.value;
  }
}

interface CityTimeSignature {
  Args: { city: string; locale: string; zone: string };
}

class CityTime extends Component<CityTimeSignature> {
  @cached get time() {
    return __use(this, "use@940", Clock, () => ({ locale: this.args.locale, zone: this.args.zone }));
  }

  <template>
    <li><strong>{{@city}}</strong> <span class="mono">{{this.time}}</span></li>
  </template>
}

export interface WorldClockSignature {
  Args: {};
}

export default class WorldClock extends Component<WorldClockSignature> {
  @tracked showTokyo = true;

  __e1 = () => { hour12.value = !hour12.value };

  __e2 = () => { this.showTokyo = !this.showTokyo };

  get __e3() {
    return this.showTokyo ? 'Remove Tokyo (its timer stops)' : 'Add Tokyo';
  }

  <template>
    <div class="clock">
      <ul>
        <CityTime @city="London" @locale="en-GB" @zone="Europe/London" />
        <CityTime @city="New York" @locale="en-US" @zone="America/New_York" />
        {{#if (truthy this.showTokyo)}}
          <CityTime @city="Tokyo" @locale="ja-JP" @zone="Asia/Tokyo" />
        {{/if}}
      </ul>
      <label>
        <input type="checkbox" checked={{hour12.value}} {{on "change" this.__e1}}>
        12-hour clock (a shared cell: every clock reads it)
      </label>
      <button {{on "click" this.__e2}}>
        {{this.__e3}}
      </button>
    </div>
  </template>
}
