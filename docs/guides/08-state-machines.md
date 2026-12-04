# State machines

For behaviour with more than a couple of states, model it as an [XState v6](https://github.com/statelyai/xstate/tree/next/docs) machine. A `machine` member takes a machine config (an object literal) or existing machine/actor logic:

```gx
import { createAsyncLogic, types } from 'xstate'

const sendLogic = createAsyncLogic({
  run: async ({ input }: { input: { comment: string } }) => {
    await new Promise((resolve) => setTimeout(resolve, 800))
    return { id: Date.now() }
  },
})

export default component Feedback() {
  machine feedback = {
    schemas: { events: { edit: types<{ comment: string }>(), submit: types<{}>() } },
    initial: 'form',
    context: { comment: '', error: null as string | null },
    states: {
      form: {
        on: {
          edit: ({ context, event }) => ({ context: { ...context, comment: event.comment } }),
          submit: ({ context }) => {
            if (!context.comment.trim()) return { context: { ...context, error: 'Say something!' } }
            return { target: 'sending' }
          },
        },
      },
      sending: { tags: ['busy'], invoke: { src: sendLogic, onDone: { target: 'thanks' }, onError: { target: 'form' } } },
      thanks: { after: { '3s': { target: 'form' } } },
    },
  }

  busy = feedback.hasTag('busy')

  <template>
    {#if feedback.matches('thanks')}
      <p>Thanks!</p>
    {else}
      <textarea value={feedback.context.comment} {on "input" (e: Event) => feedback.send('edit', { comment: (e.target as HTMLTextAreaElement).value })}></textarea>
      <button disabled={busy} {on "click" () => feedback.send('submit')}>Send</button>
    {/if}
  </template>
}
```

How a `machine` member behaves:

- **One actor per component instance.** It starts when the component is created and stops when the component is destroyed.
- **Reactive reads.** `feedback.value`, `.context`, `.status`, `.matches(…)`, `.hasTag(…)` and `.can(…)` are tracked, so the template and equations update on every transition. `.snapshot` and `.actor` give the full XState objects.
- **Sending events.** `feedback.send('edit', { comment })` is shorthand for `send({ type: 'edit', comment })`. Sending changes state, so like any write it's only allowed in actions and handlers (`IO_IN_DERIVATION` otherwise). The machine itself can't be assigned (`WRITE_TO_NON_SOURCE`).
- **XState v6 style.** Transitions are functions that return `{ target, context }`, guards are plain `if`s, and effects are queued with `enq`. `xstate` imports count as pure, so you can define logic like `createAsyncLogic(…)` at the top level.

The compiled code imports `@emberscript/runtime/xstate`, a separate entry point, so `xstate` (`npm install xstate@beta`) is only needed when you use `machine`. See [`examples/feedback.gx`](../../examples/feedback.gx), which is also in the playground.
