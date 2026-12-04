# Routes in EmberScript (design)

Status: proposal. Not implemented. Covers a single route: its URL inputs, the
data it loads, and its views. The route map (`Router.map`) is out of scope
for now and stays ordinary Ember.

## Goals

- **Data has one place.** Everything a route loads is in its `load` and
  `defer` blocks, at the top, in the order it can run.
- **What blocks the page is visible.** The page waits for `load`, and
  doesn't wait for `defer`. There are no per-line keywords to spot.
- **Parallel by default.** Requests that don't read each other are sent
  together. A request waits only for the values it reads.
- **WarpDrive's routing advice, built in.** Requests start when the
  transition starts, in the route, not when a component renders. They're
  cancelled when you leave. Cache policy is a word. Rendering uses request
  state, not awaited promises.
- **It compiles to plain Ember.** A route class with `queryParams`,
  `beforeModel`/`model`/`afterModel`, and a `.gts` template.

## A complete example

```gx
// app/routes-gx/users/show.gx
import { findRecord, query } from '@warp-drive/utilities/json-api'
import type { User, Team, Post, Event } from '../../models'

export default route UserShow url '/users/:user_id' (
  query { tab: 'posts' | 'activity' = 'posts', page: number = 1 },
) {
  service session: SessionService

  before {
    if (!session.isAuthenticated) redirect('login')
  }

  load {
    user: User = findRecord('user', params.user_id, { include: ['team'] })
    team: Team = findRecord('team', user.teamId)
    settings = await settingsService.forUser(params.user_id)
  }

  after {
    if (user.slug !== params.user_id) redirect('users.show', user.slug, { replace: true })
  }

  defer {
    posts: Post[] = query('post', { filter: { author: user.id }, page: query.page })
    followers: User[] = query('user', { filter: { follows: user.id } }) catch => []
    activity: Event[] = background query('event', { filter: { user: user.id } })
  }

  title = user.name
  source showAll := false

  action follow() drop affects followers {
    await create('follow', { user: user.id })
  }

  <template>
    <h1>{user.name}</h1>
    <p>{team.name}</p>
    {#match query.tab}
      {when 'posts'}
        {#await}
          {#each posts as |p|}<PostCard @post={p} />{/each}
          <Pager @page={query.page} @onChange={(n: number) => { query.page := n }} />
        {else loading}<PostSkeleton />
        {else error as |e|}<p>{e.message}</p>
        {/await}
      {when 'activity'}
        {#await}<ActivityList @events={activity} />{else loading}…{/await}
    {/match}
  </template>

  <template loading>
    <PageSkeleton />
  </template>

  <template error as |e|>
    {#if e.status === 404}<NotFound />{else}<ErrorPage @error={e} />{/if}
  </template>
}
```

## Structure

A route is declared with `route Name(…) { … }`. The parts come in this
order, and each is optional except the main `<template>`:

1. **Header:** `url '…'`, then optionally `(params { … }, query { … })`.
2. **`before { … }`:** a guard, run before anything loads.
3. **`load { … }`:** data the page waits for.
4. **`after { … }`:** a guard that can read `load` values.
5. **`defer { … }`:** data the page shows without waiting for.
6. **Members:** services, sources, equations (including `title`),
   actions, machines, effects, as in components.
7. **Templates:** `<template>`, then optionally `<template loading>` and
   `<template error as |e|>`.

The order is enforced (`ROUTE_ORDER`), so every route reads the same way.

## The URL: path, params and query

```gx
route PostShow url '/posts/:post_id(/:slug)' (query { tab: Tab = 'comments', page: number = 1 })
```

### The URL template is the source of params

- **`url '…'` is the route's path**, relative to its parent route.
  `:name` is a dynamic segment, and `(…)` marks an optional part.
- **Params are read from the template, with their types.**
  `'/posts/:post_id(/:slug)'` gives `params.post_id: string` and
  `params.slug?: string`. There's nothing to declare twice.
- **`params { … }` is only for narrowing or converting** a segment's type:

  ```gx
  route PostShow url '/posts/:post_id' (params { post_id: number })
  ```

  A declared param with no segment, or one the template marks optional
  but the declaration doesn't, is an error (`PARAM_MISMATCH`).
- **Read-only.** To change a segment you navigate (below).
- **The route map can be generated** from route files' `url`s and their
  folders (`users/show.gx` under `users.gx`). That's for the route map
  design, but nothing here stands in its way.

### `query { … }`

- **The route's query parameters, with types and defaults.** These types are
  allowed:
  - `string`, `number` and `boolean`
  - a string-literal union
  - an array of any of those (serialised as repeated keys)
- **A parameter equal to its default isn't shown in the URL.**
- **`query.name := value` changes the URL.** It's allowed in actions and
  event handlers, as for sources. It adds a history entry; write
  `replace query.name := value` to replace the current entry instead. The
  value is checked against the declared type by TypeScript.
- **Only requests that read a parameter re-run when it changes.** That
  replaces Ember's `refreshModel`. A request that reads `query.page`
  re-runs when `page` changes; one that doesn't read it isn't re-requested.

### Validation: the URL is untrusted input

Anyone can type `/posts/abc` or `?page=banana`, so params and query are
**validated at runtime, not only typed**:

- **The compiler generates a validator from the declared types**, with
  defaults. The common cases need no schema library.
- **An invalid param fails the route with a 404** (`status: 404`, shown by
  `<template error>`). The URL names something that can't exist.
- **An invalid query value falls back to its default**, with a development
  warning. A mangled `?page=` shouldn't break the page.
- **For checks the type syntax can't express**, a parameter can take any
  [Standard Schema](https://standardschema.dev) validator (Zod, Valibot,
  ArkType, …):

  ```gx
  route Search url '/search' (query { q: string = '', filters: schema(FilterSchema) = {} })
  ```

  The value is typed from the schema's output.

### Typed navigation

The compiler knows every route: its name, its params' types and its
query's types. It generates a route registry (in `.gx-types`, for Glint),
so everything that navigates is checked:

```gx
navigate('users.show', { user_id: '42' }, { query: { tab: 'activity' } })
href = urlFor('posts.show', { post_id: 7 }, { query: { page: 2 } })
<LinkTo @route="users.show" @model={user.id} @query={{ tab: 'posts' }}>…</LinkTo>
```

- **An unknown route name, a missing param, a param of the wrong type or
  an unknown query parameter is a type error** (`ROUTE_NAME`,
  `ROUTE_ARGS`), not a runtime "route not found".
- **Params are passed by name** (`{ user_id }`), so a route with two
  segments can't get them swapped.
- **Renaming a route** updates every reference through the registry, with
  your editor's rename.

### Parent routes' data

A child route reads its parents' loaded values by route name:

```gx
// app/routes-gx/users/show/posts.gx
route UserPosts url '/posts' {
  load {
    posts: Post[] = query('post', { filter: { author: parent('users.show').user.id } })
  }
}
```

- **`parent(name)` is typed from the parent route's `load`.**
- **It's free:** no request. The parent's values are already loaded.
- **It's guaranteed:** a parent route is always entered before its
  children, even from a deep link, so its `load` values exist. This is
  the "always completed" rule of `docs/machines.md`.
- **Only ancestors can be read** (`PARENT_NOT_ANCESTOR`). A parent's
  `defer` values are readable too, with the same boundary rules as the
  parent's own.

## `load` and `defer`

```gx
load {
  user: User = findRecord('user', params.user_id)
  team: Team = fresh findRecord('team', user.teamId)
}
defer {
  posts: Post[] = query('post', { filter: { author: user.id } })
  activity: Event[] = background query('event', { filter: { user: user.id } })
}
```

### Entries

Each line is `name[: Type] = [cache word] value [catch …]`:

- **`value` is a request.** It's a WarpDrive request info, usually from a
  builder (`findRecord`, `query`, …), or an object literal. It's sent
  through the store; `request(…)` is implied. The name's value is the
  response's `data`.
- **`await expr` loads anything that returns a promise**, such as a service
  call. It gets the same blocking, ordering and cancellation rules.
- **Cache words go right after `=`:**
  - `fresh` always re-requests (`cacheOptions.reload`).
  - `background` shows the cached value at once and refreshes it in place
    (`cacheOptions.backgroundReload`).
  - No word means WarpDrive's own caching and de-duplication.
  - `fresh` and `background` together are refused (`CACHE_WORDS`).
- **`catch => fallback` or `catch (e) => fallback` goes at the end.** The
  value becomes the fallback if the request fails. In `load`, a caught
  failure doesn't fail the transition. In `defer`, it removes the need for
  an error branch where the value is read.

### What blocks

- **The page waits for every `load` entry.** The previous page stays on
  screen until `load` completes. A failure in `load` (not caught) fails the
  transition: `<template error>` renders if the route has one, otherwise
  the error goes to Ember's error substate.
- **The page doesn't wait for `defer` entries.** It renders as soon as
  `load` completes, and each deferred value fills in when it arrives.

### Order and parallelism

- **A line can read only lines above it**, in its own block, in `load`
  from `defer`, and `params`/`query` from anywhere (`LOAD_ORDER`). So the
  order on the page is always an order that can run, and there are no
  cycles.
- **`load` can't read `defer`** (`LOAD_READS_DEFER`). That would make the
  page wait for something meant to fill in later, and the block order
  makes it impossible to write anyway.
- **Requests that don't read each other are sent together**, as soon as the
  transition starts. That holds across blocks: a deferred request that
  needs nothing from `load` is sent at the start too.
- **A line that reads another starts when that one arrives.** If that one
  fails, this one fails with it: in `load`, the transition fails; in
  `defer`, the error shows where the dependent value is read.
- **A long `load` chain is a warning** (`LOAD_CHAIN`, more than two
  requests in sequence). Each link is a round trip before the page shows.
  The fix is to include related data in one request, or move the tail of
  the chain to `defer`.

`gx check --plan` prints the order for each route:

```
UserShow
  load (page waits)
    ├─ user        at start
    ├─ settings    at start
    └─ team        after user
  defer (fills in)
    ├─ posts       after user
    ├─ followers   after user
    └─ activity    after user, cached first
```

### Re-running

- **On a param or query change** (`/users/1` → `/users/2`, or `?page=2`),
  only the entries that read what changed are re-requested, plus the
  entries that read those.
  - A `load` entry that re-runs keeps the current page on screen until it
    arrives.
  - A `defer` entry that re-runs goes back to loading, except
    `background` ones, which keep their value while refreshing.
- **`refresh(name)` and `affects name`** in actions re-request one entry
  and what depends on it. `refresh()` with no argument re-runs the whole
  route, as Ember's `route.refresh()` does.
- **Leaving cancels.** Every request is sent with the transition's abort
  signal. Leaving the route, or starting another transition, aborts what's
  in flight, so a late response can't land on the wrong page.

## Guards: `before` and `after`

```gx
before {
  if (!session.isAuthenticated) redirect('login')
}
after {
  if (user.slug !== params.user_id) redirect('users.show', user.slug, { replace: true })
}
```

- **`before`** runs first and compiles to `beforeModel`. It can read
  `params`, `query`, services and component-level constants, but no loaded
  values. It may `await` (to check a session, say).
- **`after`** runs once `load` completes and compiles to `afterModel`. It
  can also read `load` values.
- **`redirect(route, ...models, options?)`** ends the transition and starts
  another. It's only allowed in `before` and `after` (`REDIRECT_PLACE`).
  `options` are `{ query, replace }`.
- **Guards can't write sources or query parameters.** They decide where to
  go, nothing else.

## Using the values

- **`load` values are plain values everywhere.** In the template,
  equations, actions and `defer` lines they need no boundary and no
  checks. They're guaranteed loaded.
- **`defer` values work like `x = await …` values in components:**
  - In the template, a read must be inside `{#await}` (or
    `{#loading}`/`{#errored}`).
  - An equation that reads one is deferred too.
  - An action that reads one waits for it before its body runs.
- **`title = …`** sets the page title. It may read `load` values (no
  boundary needed) or deferred ones (then the title updates when they
  arrive).
- **Writing loaded values isn't allowed** (`WRITE_TO_NON_SOURCE`).
  Optimistic changes use `guess` in actions, as in components.

## Templates

- **`<template>`**: the page.
- **`<template loading>`** (optional): shown while `load` runs on the first
  entry to the route, after Ember's usual short delay. It compiles to the
  route's loading substate. It can read `params` and `query`, and nothing
  loaded.
- **`<template error as |e|>`** (optional): shown when `load` fails. It
  compiles to the route's error substate. `e` is the error, with `status`
  for HTTP failures.
- **`{outlet}`** in `<template>` renders child routes.

## Components versus routes

| | Component | Route |
| --- | --- | --- |
| Loading data | `x = await …` anywhere in the body | only in `load` and `defer` |
| Cache words | `x = background await …` | `x = background query(…)` |
| Blocking | not available | `load` |
| URL inputs | arguments | `params` and `query` |
| Redirects | `navigate(…)` in actions | `redirect(…)` in guards |

`await` elsewhere in a route is refused (`ROUTE_AWAIT`), pointing at
`load`/`defer`.

## What it compiles to

`users/show.gx` produces two files.

The route class, `app/routes/users/show.ts`:

```ts
export default class UserShowRoute extends Route {
  @service declare store: Store;
  @service declare session: SessionService;
  queryParams = { tab: { refreshModel: false }, page: { refreshModel: false } };

  beforeModel(transition: Transition) {
    if (!this.session.isAuthenticated) return this.router.transitionTo('login');
  }

  async model(params: Params, transition: Transition) {
    const plan = startPlan(this, params, transition);   // signal, re-run bookkeeping
    const user = plan.load('user', () => findRecord('user', params.user_id, { include: ['team'] }));
    const settings = plan.load('settings', () => this.settingsService.forUser(params.user_id));
    const team = plan.load('team', [user], (u) => findRecord('team', u.teamId));
    const posts = plan.defer('posts', [user, 'query.page'], (u, page) => query('post', { … }));
    // … every request is registered and sent before any await
    return plan.settle();    // awaits the load entries; defer entries stay requests
  }

  afterModel(model: Model, transition: Transition) { … }
}
```

The template, `app/templates/users/show.gts`, is an ordinary `.gx`-compiled
component. It receives `@model`, reads `load` values directly and `defer`
values through request state. Query-parameter writes go through a small
runtime helper that updates the controller's query parameters.

`startPlan` (in `@emberscript/runtime/warp-drive`) holds what's specific to
routes:
- the abort signal tied to the transition
- the dependency graph that decides what to send when
- re-running only the entries whose inputs changed
- the test waiters

## Checker codes

| Code | Meaning |
| --- | --- |
| `ROUTE_ORDER` | Blocks out of order (`before`, `load`, `after`, `defer`, members, templates) |
| `LOAD_ORDER` | A line reads a line below it |
| `LOAD_READS_DEFER` | A `load` line reads a `defer` value |
| `LOAD_CHAIN` (warning) | More than two `load` requests in sequence |
| `CACHE_WORDS` | `fresh` and `background` together, or a cache word on something that isn't loaded |
| `ROUTE_AWAIT` | `await` outside `load`/`defer` in a route |
| `REDIRECT_PLACE` | `redirect(…)` outside `before`/`after` |
| `GUARD_WRITE` | A guard writes a source or query parameter |
| `PARAM_TYPE`, `QUERY_TYPE` | A type the URL can't carry |
| `PARAM_MISMATCH` | A declared param that isn't in the URL template, or disagrees with it about being optional |
| `ROUTE_NAME`, `ROUTE_ARGS` | `navigate`, `urlFor` or `<LinkTo>` with an unknown route, missing or mistyped params, or unknown query parameters |
| `PARENT_NOT_ANCESTOR` | `parent(name)` with a route that isn't an ancestor |
| `QUERY_WRITE_PLACE` | `query.x := …` outside an action or handler |

All the component checks (boundaries, writes, I/O in derivations) apply to
routes unchanged.

## A route with a flow

A route loads what the URL names; a machine in it walks the user through
steps, each with its own data. Here the route loads an order, and the
machine is a return flow over it:

```gx
// app/routes-gx/orders/return.gx  →  /orders/:order_id/return
export default route OrderReturn url '/orders/:order_id/return' {
  load {
    order: Order = findRecord('order', params.order_id, { include: ['items'] })
  }
  defer {
    policy: ReturnPolicy = findRecord('return-policy', order.policyId)
  }

  machine flow {
    state choosing {
      source picked: string[] := []
      on next -> reasons(picked)
    }
    state reasons(itemIds: string[]) {
      load { options: ReturnReason[] = query('return-reason', { filter: { items: itemIds } }) }
      source reason: string | null := null
      on next -> refund
      on back -> choosing
    }
    state refund {
      load { methods: RefundMethod[] = query('refund-method', { filter: { order: order.id } }) }
      defer { estimate: Money = findRecord('refund-estimate', `${order.id}:${reasons.itemIds.join(',')}`) }
      on submit(method: RefundMethod) -> submitting(method)
      on back -> reasons(reasons.itemIds)
    }
    state submitting(method: RefundMethod) {
      load {
        created: Return = createRecord('return', { order: order.id, items: reasons.itemIds, reason: reasons.reason, method: method.id })
      }
      then -> done(created)
    }
    state done(created: Return) { }
  }

  title = `Return items from order ${order.number}`

  <template>
    <h1>Return items</h1>
    <p>Order {order.number} · {order.items.length} items</p>
    {#await}
      {#match flow}
        {when choosing}
          <ItemPicker @items={order.items} @selected={flow.picked} @onChange={(ids: string[]) => { flow.picked := ids }} />
          {#await}<PolicyNote @policy={policy} />{else loading}{/await}
          <Button @disabled={flow.picked.length === 0} @loading={flow.entering === 'reasons'} {on "click" () => flow.send('next')}>Next</Button>
        {when reasons}
          <ReasonPicker @options={flow.options} @selected={flow.reason} @onChange={(r: string) => { flow.reason := r }} />
          <Button {on "click" () => flow.send('back')}>Back</Button>
          <Button @disabled={!flow.reason} @loading={flow.entering === 'refund'} {on "click" () => flow.send('next')}>Next</Button>
        {when refund}
          {#if flow.failure}<Alert>{flow.failure.error.message}</Alert>{/if}
          {#await}<p>You'll get back about {flow.estimate.formatted}.</p>{else loading}<p>Estimating…</p>{/await}
          <RefundPicker @methods={flow.methods} @busy={flow.entering === 'submitting'} @onPick={(m: RefundMethod) => flow.send('submit', m)} />
        {when submitting}
        {when done}
          <p>Return {flow.created.number} is booked. Print your label below.</p>
      {/match}
    {else loading}<p>Loading…</p>
    {/await}
  </template>

  <template error as |e|>
    {#if e.status === 404}<p>We couldn't find that order.</p>{else}<p>{e.message}</p>{/if}
  </template>
}
```

| Moment | Route | Machine | Screen |
| --- | --- | --- | --- |
| Open the URL | `order` requested; `policy` once `order` arrives | not started | previous page |
| `order` arrives | arrived | starts in `choosing` (no `load`) | the item picker; the policy note fills in |
| Next | | entering `reasons`; `options` requested | the picker, Next spinning |
| `options` arrive | | in `reasons` | the reasons |
| Next | | entering `refund`; `methods` and `estimate` requested | the reasons, Next spinning |
| `methods` arrive | | in `refund` | the refund methods; "Estimating…" until `estimate` lands |
| Pick a method | | entering `submitting`; the return is created | the refund view, busy |
| Created | | `submitting` arrived, `then` → `done` | the confirmation |
| Create fails | | stays in `refund`, `failure` set | the refund view, with the error |

- **Route `load` values are plain in every state**: the route is entered
  before the machine starts.
- **Route `defer` values** need `{#await}` wherever they're read.
- **A state's `load` decides when you arrive at that step**, and its
  `defer` fills in after.
- **Earlier steps' values follow the dominance rules**: `refund` reads
  `reasons.itemIds` plainly, since `reasons` always comes first.
- **Leaving the route destroys the machine**, aborting any step's
  in-flight requests.
- **No step has a URL**, so a refresh returns to `choosing`. Giving a step
  a URL makes it subject to the linkability check (`docs/machines.md`).

## Routes as machine states

A route is a machine state with a URL (see "URLs as states" in
`docs/machines.md`). `route Name url '…' { … }` is shorthand for a
single such state, so routes and machines share the `load`/`defer`
rules, the reachability checks and the loading plan.

## Live data

Streaming responses, Server-Sent Events and WebSockets are designed in
`docs/live.md`. In a route, a live value or `listen` usually goes in
`defer`. In `load`, it makes the page wait for its first value. Leaving
the route closes the connection.

## Open questions

1. **Query parameter writes from the template.** As designed,
   `query.page := n` works in handlers anywhere in the route's template.
   The alternative is to allow it only through links and
   `navigate(…, { query })`, keeping every URL change visible as navigation.
2. **Prefetching.** Sending a route's `load` requests when a link to it is
   hovered or comes into view. WarpDrive's cache makes this cheap; it needs
   a link component that knows the target route's plan.
3. **`<template loading>` versus a skeleton in `<template>`.** With
   `load` kept small, the main template's `{#await}` boundaries often make
   a route-level loading view unnecessary. It's included for parity with
   Ember's loading substates.
