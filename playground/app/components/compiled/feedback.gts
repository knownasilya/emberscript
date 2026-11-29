// Compiled from ../../../../examples/feedback.gx by EmberScript. Do not edit.
import { machine as __machine } from '@emberscript/runtime/xstate';
import { createMachine as __createMachine } from 'xstate';
import { cached } from '@glimmer/tracking';
import { on } from '@ember/modifier';
import { truthy } from '@emberscript/runtime';
import Component from '@glimmer/component';

import { createAsyncLogic, types } from 'xstate';

const sendFeedback = createAsyncLogic({
  run: async ({ input }: { input: { rating: number; comment: string } }) => {
    await new Promise((resolve) => setTimeout(resolve, 800))
    if (input.comment.toLowerCase().includes('fail')) throw new Error('The server said no (your comment mentions "fail").')
    return { id: Date.now() }
  },
});

export interface FeedbackSignature {
  Args: {};
}

export default class Feedback extends Component<FeedbackSignature> {
  feedback = __machine(this, __createMachine({
      schemas: {
        context: types<{ rating: number; comment: string; error: string | null }>(),
        events: { good: types<{}>(), bad: types<{}>(), edit: types<{ comment: string }>(), submit: types<{}>(), back: types<{}>() },
      },
      initial: 'prompt',
      context: { rating: 0, comment: '', error: null },
      states: {
        prompt: {
          on: {
            good: ({ context }) => ({ target: 'thanks', context: { ...context, rating: 5 } }),
            bad: ({ context }) => ({ target: 'form', context: { ...context, rating: 1 } }),
          },
        },
        form: {
          on: {
            edit: ({ context, event }) => ({ context: { ...context, comment: event.comment, error: null } }),
            submit: ({ context }) => {
              if (context.comment.trim().length < 5) return { context: { ...context, error: 'Tell us a little more (at least 5 characters).' } }
              return { target: 'submitting' }
            },
            back: { target: 'prompt' },
          },
        },
        submitting: {
          tags: ['busy'],
          invoke: {
            src: sendFeedback,
            input: ({ context }) => ({ rating: context.rating, comment: context.comment }),
            onDone: { target: 'thanks' },
            onError: ({ context, event }) => ({ target: 'form', context: { ...context, error: String((event.error as Error).message) } }),
          },
        },
        thanks: {
          after: { '3s': ({ context }) => ({ target: 'prompt', context: { ...context, comment: '', error: null } }) },
        },
      },
    }));

  @cached get busy() {
    return this.feedback.hasTag('busy');
  }

  @cached get stateName() {
    return JSON.stringify(this.feedback.value);
  }

  get __e1() {
    return !!(this.feedback.matches('prompt'));
  }

  __e2 = () => this.feedback.send('good');

  __e3 = () => this.feedback.send('bad');

  get __e4() {
    return !!(this.feedback.matches('thanks'));
  }

  __e5 = (e: Event) => this.feedback.send('edit', { comment: (e.target as HTMLTextAreaElement).value });

  __e6 = () => this.feedback.send('back');

  __e7 = () => this.feedback.send('submit');

  get __e8() {
    return this.busy ? 'Sending…' : 'Send';
  }

  <template>
    <div class="feedback">
      {{#if this.__e1}}
        <p>How was your experience?</p>
        <button {{on "click" this.__e2}}>👍 Good</button>
        <button {{on "click" this.__e3}}>👎 Not great</button>
      {{else if this.__e4}}
        <p class="thanks">Thanks for the feedback! (back to the start in 3s)</p>
      {{else}}
        <p>Sorry to hear that. What went wrong?</p>
        <textarea rows="3" value={{this.feedback.context.comment}} disabled={{this.busy}} {{on "input" this.__e5}}></textarea>
        {{#if (truthy this.feedback.context.error)}}
          <p class="error">{{this.feedback.context.error}}</p>
        {{/if}}
        <button disabled={{this.busy}} {{on "click" this.__e6}}>Back</button>
        <button disabled={{this.busy}} {{on "click" this.__e7}}>{{this.__e8}}</button>
      {{/if}}
      <p class="state">state: <code>{{this.stateName}}</code></p>
    </div>
    <style scoped>
      .feedback { max-width: 420px; }
      textarea { width: 100%; font: inherit; }
      .thanks { color: #2f7d4f; }
      .state { color: #77716a; font-size: 12px; margin-top: 14px; }
    </style>
  </template>
}
