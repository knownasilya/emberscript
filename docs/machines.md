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
- **Loading follows the states, with the same words as routes.** A state's
  `load` is what it needs before you arrive. Its `defer` is what fills in
  after. Leaving a state aborts its requests.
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
      on submit -> validating(code)
      on cancel -> reviewing
    }

    state validating(code: string) {
      load { coupon: Coupon = findRecord('coupon', code) }
      then -> choosing                       // a valid coupon: move on
    }

    state choosing {
      load { methods: PaymentMethod[] = query('payment-method', {}) }
      defer { saved: Card[] = query('card', { filter: { owner: 'me' } }) }
      on pay(card: Card) -> paying(card)
      on back -> reviewing
    }

    state paying(card: Card) {
      load {
        receipt: Receipt = createRecord('payment', {
          card: card.id,
          cart: reviewing.cart.id,
          coupon: validating?.coupon.id,
        })
      }
      then -> confirmed
    }

    state confirmed {
      total = reviewing.cart.total - (validating?.coupon.amount ?? 0)
      last4 = paying.card.last4
    }
  }

  <template>
    {#await}
      {#match checkout}
        {when reviewing}
          <CartView @cart={checkout.cart} />
          <button {on "click" () => checkout.send('applyCoupon')}>Add a coupon</button>
          <Button @loading={checkout.entering === 'choosing'} {on "click" () => checkout.send('checkout')}>Check out</Button>
        {when applyingCoupon}
          {#if checkout.failure}<Alert>{checkout.failure.error.message}</Alert>{/if}
          <input {bind checkout.code} />
          <Button @loading={checkout.entering === 'validating'} {on "click" () => checkout.send('submit')}>Apply</Button>
        {when validating}
          {!-- Never shown: `then` moves on as soon as the coupon arrives. --}
        {when choosing}
          {#if checkout.failure}<Alert>{checkout.failure.error.message}. Try another card.</Alert>{/if}
          <PaymentForm @methods={checkout.methods} @busy={checkout.entering === 'paying'}
            @onPay={(card: Card) => checkout.send('pay', card)} />
          {#await}<SavedCards @cards={checkout.saved} />{else loading}{/await}
        {when paying}
        {when confirmed}
          <p>Paid {checkout.total} with •••• {checkout.last4}.</p>
      {/match}
    {else loading}
      <p>Loading your cart…</p>
    {else error as |e|}
      <p>{e.message}</p>
    {/await}
  </template>
}
```

What happens when the user pays:
1. The user clicks Pay in `choosing`.
2. The machine starts entering `paying`, and the payment is created. Meanwhile the screen stays on `choosing`, with the form busy (`entering === 'paying'`).
3. The payment succeeds. `paying` is entered and its `then` moves straight on to `confirmed`.
4. If the payment fails, the machine never leaves `choosing`, and `checkout.failure` holds the error, so the form shows it.

## Syntax

```gx
machine name {
  state stateName(param: Type, …) {
    load { value: Type = request, … }       // optional: needed before you arrive
    defer { value: Type = request, … }      // optional: fills in after you arrive
    source s := …                            // optional; local to the state
    eq = …                                   // optional equations
    on event(arg: Type) -> target(args…)
    then -> target(args…)                    // optional: move on as soon as you arrive
  }
  …
}
```

- **The first state is the initial one.** `initial stateName` at the top
  overrides that.
- **A state can take parameters**, passed by the transitions into it:
  `-> paying(card)`. Parameters are values of the state, like its loaded
  data.
- **`load { … }` and `defer { … }` have the same entry syntax and rules as
  a route's** (`docs/routes.md`): a request (builder or request info), or
  `await expr`, optional cache words after `=`, `catch` at the end. Lines
  read only lines above them, `defer` can read `load` but not the other way
  round, and independent requests are sent together.
- **Sources and equations inside a state belong to it.** They're created on
  arrival and dropped on exit, so a form's draft resets when you leave the
  step.
- **`on event(args) -> target(args)` declares a transition.** Event
  arguments are typed. The target's parameters are passed by position.
- **`then -> target(args)`** is taken as soon as the state is arrived at.
  It's for states that exist to do one thing and move on: a mutation (`paying`
  creates a payment, then goes to `confirmed`), a lookup, or a decision
  (`then -> isNew ? welcome : dashboard`). A state can have `then` and `on`
  transitions both; `then` wins once arrival completes.
- **`machine.send('event', …args)`** sends an event. The arguments are
  checked against the transition's declared types.
- **States can nest** (`state paying { state authorising { … } state
  capturing { … } }`). Values of a parent state are available in all its
  children. Parallel states are out of scope for the first version.

## Entering a state: `load` and `defer`

`load` and `defer` mean the same as in a route: **you arrive at a state
once its `load` has loaded, and its `defer` fills in after.**

### `load`: arriving waits for it

- **Entering a state starts its `load`.** While it runs, the machine is
  still in the state it was in, and the screen keeps showing that state,
  as a route keeps the previous page up during a transition.
- **`machine.entering`** is the state being entered, or `null`. It's typed
  as the states the current one has transitions to, so the current view
  can show progress: `@loading={checkout.entering === 'paying'}`.
- **When `load` completes, you've arrived.** The state's values exist from
  the first moment you're in it, so inside `{when state}` its `load` values
  need no boundary.
- **Events during an entry are handled by the state you're still in.** A
  transition taken then cancels the entry and aborts its requests, like
  clicking a second link mid-navigation. "Back" while the payment methods
  load simply stays in, or returns to, `reviewing`. Nothing waits on a
  state's data to be allowed to leave it.
- **A state with no `load` is arrived at immediately.**

### `defer`: arriving doesn't wait for it

- **A state's `defer` requests are sent as you enter**, together with its
  `load` requests where they don't depend on them, and **fill in after
  you've arrived**.
- **In the template, a deferred value needs `{#await}`**, as in routes.

### When an entry fails

- **If a state's `load` fails, you don't arrive.** The machine stays in the
  state it was in, and **`machine.failure`** is `{ state, error }`: the
  state that couldn't be entered, and why. It's cleared by the next
  transition.
- **The current state shows it**, as `checkout.failure` above. It can also
  react: `on failed(paying) -> …` declares where to go instead.
- **A deferred value that fails** shows its error where it's read, through
  `{#await}`'s `{else error}`, as in routes. It doesn't affect where the
  machine is.

### The first state

Before the initial state's `load` completes there's no state to show, so
the machine itself is like a loaded value: **its `{#match}` must be inside
`{#await}`** (`MACHINE_OUTSIDE_AWAIT`). `{else loading}` shows while the
first state loads, and `{else error}` shows if it fails. The rule applies
even when the first state has no `load` today, so adding one later doesn't
break the template.

### Lifetime

- **Leaving a state aborts its in-flight requests**, through the request
  actors' abort signal. A deferred request that a later state reads is the
  exception: it keeps running, so its value can still arrive (below).
- **Re-entering a state loads again.** WarpDrive's cache usually answers at
  once, and cache words (`background`, `fresh`) behave as in routes.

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

The checker computes this from the transition graph. Because you only
arrive at a state once its `load` has loaded, "the state happened" and
"its `load` values exist" are the same thing.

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
`{#match}`. When narrowed, that state's values and parameters are
available:

```gx
state choosing {
  note = previous is validating ? `Coupon ${previous.code} applied` : null
}
```

```gx
{#match checkout.previous}
  {when validating}<p>Coupon {checkout.previous.coupon.code} applied.</p>
  {when reviewing}
{/match}
```

- **On the first state, `previous` is `null`.**
- **Matching a state with no transition into the current one** is an
  error (`PREVIOUS_CASE`).
- **`previous` is a state you arrived at**, so its `load` values are
  present. (An entry that failed or was cancelled isn't a visit: it's
  `machine.failure`, or nothing.)

### Deferred values of earlier states

A state's `defer` values may not have arrived before you left it. So from
any later state they're **read with `?.`**, typed `T | undefined`, even
when the state always happened: `choosing?.saved`. Plain access is an error
(`STATE_DEFER_PLAIN`).

A deferred request that a later state reads **keeps running after you
leave** its state, so its value can still arrive and update the reader.
Deferred requests nothing reads later are aborted on exit.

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
- **`machine.state`** is the current state's name. `machine.entering` is
  the state being entered, or `null`. `machine.failure` is the last failed
  entry, or `null`. `machine.can('event')` says whether the current state
  takes that event.
- **The `{#match}` goes inside `{#await}`**, for the first state (above).
- **A state's `defer` values need `{#await}`** inside its `{when}`.

## Testing

From `docs/testing.md`, plus:

```gx
test 'a failed payment stays on choosing, with the reason' {
  given GET '/carts/current' => aCart({ total: 40 })
  given GET '/payment-methods' => [aCard('4242')]
  given GET '/cards' => []
  const pay = hold POST '/payments'

  const flow = mount(Checkout)
  await flow.checkout.send('checkout')
  await flow.checkout.send('pay', aCard('4242'))
  expect(flow.checkout.state).toBe('choosing')
  expect(flow.checkout.entering).toBe('paying')

  pay.fail(402, 'Card declined')
  expect(flow.checkout.state).toBe('choosing')
  expect(flow.checkout.entering).toBe(null)
  expect(flow.checkout.failure?.error.message).toBe('Card declined')
}

test 'a successful payment moves on to confirmed' {
  given GET '/carts/current' => aCart({ total: 40 })
  given GET '/payment-methods' => [aCard('4242')]
  given GET '/cards' => []
  given POST '/payments' => aReceipt()

  const flow = mount(Checkout)
  await flow.checkout.send('checkout')
  await flow.checkout.send('pay', aCard('4242'))
  expect(flow.checkout.state).toBe('confirmed')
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
- **Entering a state with `load`** goes through a generated `entering`
  sub-state of the state being left: it invokes the target's request
  actors, and on completion moves to the target. The source state's events
  stay active during it, and taking one exits the `entering` sub-state,
  which aborts the requests. `machine.state` reports the source state
  until arrival.
- **`defer`** becomes request actors invoked on arrival (sent on entry, so
  they run in parallel with `load`). Those read by later states are owned
  by the machine rather than the state, so leaving doesn't stop them.
- **`then`** becomes an eventless (`always`) transition on the target.
- **A failed entry** returns from the `entering` sub-state to the source
  state, setting `failure` in the context.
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
| `STATE_DEFER_PLAIN` | An earlier state's `defer` value read without `?.` |
| `MACHINE_OUTSIDE_AWAIT` | A machine's `{#match}` not inside `{#await}` |
| `THEN_AND_EVENT_SAME` (warning) | A state whose `then` makes its `on` transitions unreachable |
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

## A route with a flow

`docs/routes.md` has a complete example of a route whose page is a machine
("A route with a flow"): the route's `load`/`defer` load the order, and the
machine's states load each step's data.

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
3. **Arriving at once for slow steps.** Some steps would rather show
   themselves immediately with a skeleton. Today that's done by moving the
   step's data to `defer`. A per-transition override (`-> choosing eager`)
   may be worth it if `defer` turns out to be awkward for this.
4. **Keeping values across the whole flow.** If a value is read only by
   `previous`, it's kept for one transition. If it's read by a dominated
   state, it's kept until the machine leaves the part of the graph that
   can read it. Releasing it earlier is an optimisation for later.
5. **Validation.** Decided: prototype the reachability analysis (always,
   maybe, previous) on this checkout and on a flow from a real app before
   building the runtime.

## Decisions

- **Machines compile to XState** (v6), and build on its actors: a state's
  `load`/`defer` entries are invoked actors, aborted (by signal) when the
  state is left, and child machines are spawned actors.
