// Compiled from ../../../../examples/forms.gx by EmberScript. Do not edit.
import { sleep as __sleep, action as __action, setValue } from '@emberscript/runtime';
import { tracked, cached } from '@glimmer/tracking';
import { on } from '@ember/modifier';
import Component from '@glimmer/component';
import type { Transaction } from '@emberscript/runtime';

type Status = 'draft' | 'sending' | 'sent' | 'failed';

type Plan = 'free' | 'team' | 'enterprise';

export interface SignupFormSignature {
  Args: {};
}

export default class SignupForm extends Component<SignupFormSignature> {
  @tracked name = '';

  @tracked seats = 3;

  @tracked plan: Plan = 'team';

  @tracked billing = 'monthly';

  @tracked notes = '';

  @tracked agree = false;

  @tracked status: Status = 'draft';

  @cached get price() {
    return this.plan === 'free' ? 0 : (this.plan === 'team' ? 8 : 20) * this.seats * (this.billing === 'yearly' ? 10 : 1);
  }

  @cached get canSend() {
    return this.name.trim() !== '' && this.agree && this.status !== 'sending';
  }

  send = __action(this, "send", async (__t: Transaction) => {
      this.status = 'sending'
      await __t.step(__sleep(600))
      if (this.name.toLowerCase() === 'fail') throw new Error('Refused')
      this.status = 'sent'
    }, undefined, async () => {
      this.status = 'failed'
    }, "drop");

  __e1 = (e: Event) => { e.preventDefault(); this.send() };

  __e2 = (__e: Event) => { this.name = (__e.target as HTMLInputElement).value };

  __e3 = (__e: Event) => { this.seats = (__e.target as HTMLInputElement).valueAsNumber };

  __e4 = (__e: Event) => { this.plan = (__e.target as HTMLSelectElement).value as any };

  get __e5() {
    return this.billing === "monthly";
  }

  __e6 = () => { this.billing = "monthly" };

  get __e7() {
    return this.billing === "yearly";
  }

  __e8 = () => { this.billing = "yearly" };

  __e9 = (__e: Event) => { this.notes = (__e.target as HTMLTextAreaElement).value };

  __e10 = (__e: Event) => { this.agree = (__e.target as HTMLInputElement).checked };

  get __e11() {
    return !this.canSend;
  }

  get __e12() {
    return !!((this.status) === ('draft'));
  }

  get __e13() {
    return !!((this.status) === ('sending'));
  }

  get __e14() {
    return !!((this.status) === ('sent'));
  }

  get __e15() {
    return !!((this.status) === ('failed'));
  }

  // {#match} without {else}: a missing case fails to type-check here.
  __match16 = (): void => {
    const __v = this.status;
    if (__v === ('draft') || __v === ('sending') || __v === ('sent') || __v === ('failed')) return;
    const __missingCase: never = __v;
    void __missingCase;
  };

  <template>
    <form class="signup" {{on "submit" this.__e1}}>
      <label>Name <input name="name" value={{this.name}} {{on "input" this.__e2}}></label>
      <label>Seats <input type="number" min="1" value={{this.seats}} {{on "input" this.__e3}}></label>
      <label>
        Plan
        <select {{setValue this.plan}} {{on "change" this.__e4}}>
          <option value="free">Free</option>
          <option value="team">Team</option>
          <option value="enterprise">Enterprise</option>
        </select>
      </label>
      <fieldset>
        <label><input type="radio" name="billing" value="monthly" checked={{this.__e5}} {{on "change" this.__e6}}> Monthly</label>
        <label><input type="radio" name="billing" value="yearly" checked={{this.__e7}} {{on "change" this.__e8}}> Yearly (2 months free)</label>
      </fieldset>
      <label>Notes <textarea value={{this.notes}} {{on "input" this.__e9}}></textarea></label>
      <label><input type="checkbox" checked={{this.agree}} {{on "change" this.__e10}}> I agree to the terms</label>

      <p class="price">{{this.plan}} · {{this.seats}} seats · {{this.billing}}: ${{this.price}}</p>
      <button type="submit" disabled={{this.__e11}}>Sign up</button>

      
      {{#if this.__e12}}<p class="muted">Fill in the form.</p>
        {{else if this.__e13}}<p class="muted">Sending…</p>
        {{else if this.__e14}}<p class="ok">Welcome aboard, {{this.name}}!</p>
        {{else if this.__e15}}<p class="error">That didn't work. Try another name.</p>
      {{/if}}
    </form>
  </template>
}
