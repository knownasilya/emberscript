# State machines that own their data (design)

Status: proposal. Not implemented. Builds on the routes design
(`docs/routes.md`) and the existing `machine m = { … }` (XState config),
which stays as it is.

## The idea

A `.gx` machine is a set of states, and each state can load data. A
state's values exist only while the machine is in that state, or, safely,
in states that can only be reached after it. The checker knows the
machine's shape, so:

- **Reading data that can't exist yet is a compile error.** You can't
  show a payment form without its payment methods, or a receipt before
  paying.
- **Loading and cancellation follow the states.** Entering a state starts
  its requests. Leaving it aborts them.
- **Earlier data is readable at three levels:** guaranteed, possible, and
  "the state I came from", each with its own syntax.

Use it when the user moves through steps (checkout, onboarding,
invitation acceptance, multi-step forms, flows with retries). Pages that
just show data use `load`/`defer` in a route, or `await` in a component.

## A complete example

```gx
import { findRecord, query, createRecord } from '@warp-drive/utilities/json-api'

export default component Checkout() {
  machine checkout {
    state reviewing {
      load { cart: Cart = findRecord('cart', 'current') }
      on checkout -> choosing
      on applyCoupon -> applyingCoupon
    }

    state applyingCoupon {
      source code := ''
      on submit anytime -> validating(code)
      on cancel anytime -> reviewing
    }

    state validating(code: string) {
      load { coupon: Coupon = findRecord('coupon', code) }
      on accept -> choosing
      on error -> applyingCoupon
    }

    state choosing {
      load { methods: PaymentMethod[] = query('payment-method', {}) }
      lastError = previous is paying ? previous.failure : null
      on pay(card: Card) -> paying(card)
      on back anytime -> reviewing
    }

    state paying(card: Card) {
      load {
        receipt: Receipt = createRecord('payment', {
          card: card.id,
          cart: reviewing.cart.id,
          coupon: validating?.coupon.id,
        })
      }
      on done -> confirmed
      on error(failure: Error) -> choosing
    }

    state confirmed {
      total = reviewing.cart.total - (validating?.coupon.amount ?? 0)
      last4 = paying.card.last4
    }
  }

  <template>
    {#match checkout}
      {when reviewing}
        <CartView @cart={checkout.cart} />
        <button {on "click" () => checkout.send('applyCoupon')}>Add a coupon</button>
        <button {on "click" () => checkout.send('checkout')}>Check out</button>
      {when applyingCoupon}
        <input {bind checkout.code} />
        <button {on "click" () => checkout.send('submit')}>Apply</button>
      {when validating}
        <p>Checking {checkout.code}…</p>
      {when choosing}
        {#if checkout.lastError}<Alert>{checkout.lastError.message}. Try another card.</Alert>{/if}
        <PaymentForm @methods={checkout.methods} @onPay={(card: Card) => checkout.send('pay', card)} />
      {when paying}
        <p>Paying with •••• {checkout.card.last4}…</p>
      {when confirmed}
        <p>Paid {checkout.total} with •••• {checkout.last4}.</p>
    {/match}
  </template>
}
```

## Syntax

```gx
machine name {
  state stateName(param: Type, …) {
    load { value: Type = request, … }       // optional; same entry syntax as routes
    source s := …                            // optional; local to the state
    eq = …                                   // optional equations
    on event(arg: Type) [anytime] -> target(args…)
  }
  …
}
```

- **The first state is the initial one.** `initial stateName` at the top
  overrides that.
- **A state can take parameters**, passed by the transitions into it:
  `-> paying(card)`. Parameters are values of the state, like its loaded
  data.
- **`load { … }` has the same entry syntax as a route's `load`**: a request
  (builder or request info), or `await expr`, optional cache words after
  `=`, `catch` at the end. Lines read only lines above them, and
  independent requests are sent together.
- **Sources and equations inside a state belong to it.** They're created on
  entry and dropped on exit, so a form's draft resets when you leave the
  step.
- **`on event(args) -> target(args)` declares a transition.** Event
  arguments are typed. The target's parameters are passed by position. A
  transition can also go to `target with failure(e)` to keep an error for
  the next state (read through `previous`, below).
- **`machine.send('event', …args)`** sends an event. The arguments are
  checked against the transition's declared types.
- **States can nest** (`state paying { state authorising { … } state
  capturing { … } }`). Values of a parent state are available in all its
  children. Parallel states are out of scope for the first version.

## Loading and lifetime

- **Entering a state starts its `load`**, with the same parallelism rules
  as routes.
- **Leaving a state aborts its in-flight requests**, through the actor's
  abort signal.
- **Re-entering a state loads again.** WarpDrive's cache usually answers at
  once, and cache words (`background`, `fresh`) behave as in routes.
- **A `load` that fails** sends the state's `error` event (with the error
  as its argument) if it declares one. Otherwise the machine goes to a
  generated `failed` state, matched in the template as
  `{when failed as |e|}`.

## Transitions wait for a state's data

**A visit to a state counts only once its `load` completed.** Otherwise
"this state happened" wouldn't mean "its data exists". So:

- **A state's transitions wait for its `load` by default.** `pay` can't
  fire before `methods` has loaded: sending it earlier is ignored, with a
  development warning. That's what the UI should do anyway, since a form
  needs its options before it can be submitted.
- **`anytime` marks transitions that must work mid-load**, like back or
  cancel: `on back anytime -> reviewing`. Leaving through one aborts the
  state's requests, and the visit doesn't count as completed.
- **A state with no `load` is complete on entry.**

## Reading earlier states' data

Inside a machine, the current state reads its own values unqualified.
Other states' values are read as `stateName.value`. Which form is allowed
depends on whether that state is guaranteed to have completed before the
current one.

### 1. Always completed: plain access

If every path from the initial state to the current one passes through a
**completed** visit of state `D`, then `D` dominates the current state,
and its values read plainly:

```gx
state confirmed {
  total = reviewing.cart.total     // every path to confirmed completes reviewing first
}
```

The checker computes this from the transition graph. A path that leaves
`D` through an `anytime` transition doesn't count as completing `D`.

### 2. Might have completed: `?.`

If only some paths complete `D` first, its values must be read with `?.`
and are typed `T | undefined`:

```gx
state confirmed {
  discount = validating?.coupon.amount ?? 0
}
```

- **Plain access is an error** (`STATE_MAYBE_VISITED`), and the message
  names a path that skips the state: "`confirmed` can be reached without
  `validating`: reviewing → choosing → paying → confirmed."
- **`?.` on a state that always completes** is a warning
  (`STATE_ALWAYS_VISITED`).
- **A state that can't come before this one** (only reachable after it,
  or unreachable) is an error (`STATE_NEVER_VISITED`).

### 3. The state you came from: `previous`

`previous` is the state the machine just left. Its type is the set of
states with a transition into the current one, narrowed with `is` or
`{#match}`. When narrowed, that state's values, parameters and kept
failure are available:

```gx
state choosing {
  lastError = previous is paying ? previous.failure : null
}
```

```gx
{#match checkout.previous}
  {when paying}<Alert>Payment failed: {checkout.previous.failure.message}</Alert>
  {when reviewing}
{/match}
```

- **On the first state, `previous` is `null`.**
- **Matching a state with no transition into the current one** is an
  error (`PREVIOUS_CASE`).
- **`previous` holds the state as it was when left**, even if that visit
  didn't complete (it was left through `anytime`). Its loaded values are
  then typed as possibly missing.

### Revisits and loops

When a state is visited more than once, its values are those of the
**most recent completed visit**. After `paying` fails back to `choosing`
and the user pays again, `paying.card` is the second card.

## What earlier values are, over time

- **Records stay live.** A record loaded in an earlier state is the
  record in WarpDrive's cache. If it changes (an `affects`, a refresh, a
  background update), every reader sees the change. "Earlier" is about
  when it was loaded, not a frozen copy.
- **Lists and other request results** are what that visit's request
  returned. Re-entering the state requests them again.
- **Parameters and state-local sources** keep their values from the
  completed visit.
- **Only values read later are kept.** The compiler knows which earlier
  values are referenced (here `reviewing.cart`, `validating.coupon` and
  `paying.card`). It keeps those once their state is left and drops
  everything else, so a long flow doesn't hold every response.

## In the template

- **`{#match machine}{when state}…{/match}`** narrows to a state. Inside
  `{when state}`:
  - that state's values are readable as `machine.value`
  - values of states that dominate it are readable plainly, and possible
    ones through `?.`, as in the machine
- **Without `{else}`, every state must have a `{when}`.** That's checked
  as for `{#match}` on a union, so a new state the template forgets is a
  type error.
- **Reading a state's value outside a `{when}` for it** (or for a state it
  dominates) is an error (`STATE_VALUE_OUTSIDE`).
- **`machine.state`** is the current state's name. `machine.can('event')`
  says whether an event would be taken now, which is false while the
  current state's `load` is running, unless the transition is `anytime`.

## Testing

From `docs/testing.md`, plus:

```gx
test 'a failed payment returns to choosing, with the reason' {
  given GET '/carts/current' => aCart({ total: 40 })
  given GET '/payment-methods' => [aCard('4242')]
  const pay = hold POST '/payments'

  const flow = mount(Checkout)
  await flow.checkout.send('checkout')
  await flow.checkout.send('pay', aCard('4242'))
  expect(flow.checkout.state).toBe('paying')

  pay.fail(402, 'Card declined')
  expect(flow.checkout.state).toBe('choosing')
  expect(flow.checkout.lastError?.message).toBe('Card declined')
}

test 'which earlier data each state can read' {
  expect(reach(Checkout, 'checkout')).toEqual({
    confirmed: { always: ['reviewing', 'choosing', 'paying'], maybe: ['applyingCoupon', 'validating'] },
  })
}
```

`reach(Component, machine)` returns the checker's view of the graph, so
the guarantees a flow relies on are tested properties.

## What it compiles to

An XState v6 machine, plus generated accessors:

- **Each state** becomes an XState state, with the same nesting.
- **`load`** becomes invoked request actors, which XState stops (and so
  aborts) when the state is exited. Its result is written to the
  generated context on completion.
- **Transitions that wait for `load`** get a guard that checks the state's
  load has completed. `anytime` transitions don't.
- **State parameters, state-local sources and loaded values** live in a
  generated context keyed by state. Values read later are copied into a
  `kept` record when their state completes, and the rest are dropped on
  exit.
- **`previous`** is set on every transition from the state being left.
- **`machine.value`** reads in the template compile to accessors that read
  the current state's slot or the kept record. The checker has already
  proved which one exists.

The runtime is the existing `@emberscript/runtime/xstate`, plus the
request actor and the kept-values bookkeeping.

## Diagnostics

| Code | Meaning |
| --- | --- |
| `STATE_MAYBE_VISITED` | An earlier state's value read without `?.` when some path skips that state; names the path |
| `STATE_NEVER_VISITED` | A value read from a state that can't come before this one |
| `STATE_ALWAYS_VISITED` (warning) | `?.` on a state every path completes |
| `STATE_VALUE_OUTSIDE` | A state's value read in the template outside a `{when}` for it |
| `PREVIOUS_CASE` | `{when x}` on `previous` where `x` has no transition into this state |
| `STATE_UNREACHABLE` | A state no transition leads to |
| `STATE_DEAD_END` (warning) | A non-final state with no transitions out |
| `EVENT_ARGS` | `send(…)` with arguments that don't match the transition |
| `TRANSITION_TARGET` | A transition to an unknown state, or with the wrong parameters |
| `STATE_NOT_LINKABLE` | A URL state reads, plainly, a value that only exists if you came through an earlier state |
| `URL_PARAM_LOST` (warning) | A state parameter that isn't in the state's URL, so it doesn't survive a refresh or a link |

## Live data

A state can own live values and `listen` handlers (`docs/live.md`): they
connect on entry and close on exit. A live value read from an earlier
state keeps its last value and no longer updates.

## URLs as states

A URL is a serialised state: the path says which state you're in, and its
params and query are that state's parameters. The back button is a
transition to the previous state, and a deep link enters a state directly.
So a state can have a URL:

```gx
machine shop {
  state products url '/products' {
    load { list: Product[] = query('product', {}) }
    on open(id: string) -> product(id)
  }

  state product url '/products/:id' {
    load { item: Product = findRecord('product', params.id) }
    on buy -> checkout
  }

  state checkout url '/checkout' {
    load { cart: Cart = findRecord('cart', 'current') }
    on pay(card: Card) -> paying(card)
  }

  state paying(card: Card) {                 // no URL: you can't link into the middle of a payment
    load { receipt: Receipt = createRecord('payment', { card: card.id, cart: checkout.cart.id }) }
    on done -> confirmed(receipt.id)
  }

  state confirmed url '/orders/:receiptId' {
    load { receipt: Receipt = findRecord('payment', params.receiptId) }
  }
}
```

- **A URL state's params come from its template**, typed and validated as
  in `docs/routes.md` (`/products/:id` gives `params.id: string`; invalid
  params are a 404, invalid query values fall back to their defaults).
- **Entering a URL state updates the address bar.** The browser's back
  button returns to the previous URL state, re-running its `load` (usually
  from cache).
- **States without a URL** are steps you can only reach by acting.
  Refreshing on one returns to the nearest URL state before it.
- **Nested states with URLs are nested routes:** a child's URL is relative
  to its parent's, and a child can read its parent's values plainly.
- **A state that remembers its last child** (a tab that keeps its own
  stack, as in mobile navigation) is an XState history state:
  `state tabs history { … }`.

### Linkable states

A URL is a starting point: someone can arrive there by link without
going through the states before it. So **a state can have a URL only if
everything it reads can be rebuilt from that URL**:

- Its own params and query: always fine.
- Values of states that are always entered before it **even from a link**,
  that is, its parent states: fine.
- Values of earlier states it would only have by coming through them,
  read plainly: an error (`STATE_NOT_LINKABLE`), naming the value and the
  state it comes from:

  > `/orders/:receiptId` can be opened directly, but `confirmed` reads
  > `paying.card`, which only exists if you came through `paying`.

  The fix is to load what the state needs from its URL (as `confirmed`
  does, from `receiptId`), or to read the earlier value with `?.` and
  handle `undefined`.

This is the "always / might have completed" analysis above, with every URL
state added as a possible entry point.

### Typed navigation

Machine URL states join the route registry of `docs/routes.md`, so
`navigate('shop.product', { id })`, `urlFor(…)` and `<LinkTo>` are
type-checked against them. `shop.send('open', id)` and following a link to
`/products/42` end in the same state; the first is a transition, the
second an entry.

### What it compiles to

Each URL state compiles to an Ember route: its URL pattern goes into the
route map, its `load` into `model()` through the same plan as routes, and
its template is rendered for that route. States without URLs live between
routes, in the machine. URLs, links, transitions and Ember's tooling stay
Ember's own. Replacing the router could come later, if the model holds up.

## How it relates to the rest

- **Routes:** a route is a state with a URL (above). `route Name url '…'`
  is shorthand for a single URL state, so both share the reachability
  checks, validation, typed navigation and the loading plan.
- **Existing `machine m = { … }`:** stays as the XState-config escape
  hatch. A request actor for it (`invoke: request(…)`, aborted when its
  state is exited) is a separate, small runtime addition.

## Open questions

1. **Parallel states.** Two independent regions (say, a form and an
   upload) would make "always completed" a question about both regions.
   That's left out of the first version.
2. **Exposing the machine outside the component.** Passing `checkout` to
   child components would mean typing a machine and its states as values.
   The first version keeps machines inside the component that declares
   them.
3. **Sending before `load` completes.** Ignoring the event with a
   development warning is the safest default. The alternative is queueing
   it until the load completes, which is friendlier for impatient users and
   harder to reason about.
4. **Keeping values across the whole flow.** If a value is read only by
   `previous`, it's kept for one transition. If it's read by a dominated
   state, it's kept until the machine leaves the part of the graph that
   can read it. Releasing it earlier is an optimisation for later.
5. **Validation.** Prototype the reachability analysis (always, maybe,
   previous) on this checkout and on a flow from a real app before
   building the runtime.
