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

export default route UserShow(
  params { user_id: string },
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

1. **Header:** `params { … }` and `query { … }`.
2. **`before { … }`:** a guard, run before anything loads.
3. **`load { … }`:** data the page waits for.
4. **`after { … }`:** a guard that can read `load` values.
5. **`defer { … }`:** data the page shows without waiting for.
6. **Members:** services, sources, equations (including `title`),
   actions, machines, effects, as in components.
7. **Templates:** `<template>`, then optionally `<template loading>` and
   `<template error as |e|>`.

The order is enforced (`ROUTE_ORDER`), so every route reads the same way.

## Header: URL inputs

```gx
route PostShow(params { post_id: string }, query { tab: Tab = 'comments', page: number = 1 })
```

### `params { … }`

- **The route's dynamic segments.** The names must match the segments in
  the route map. A segment that's declared but missing from the map is an
  error once the map is in scope; until then it's checked at runtime in
  development.
- **Types: `string`, a string-literal union, or `number`.** Values come
  from the URL as strings. `number` is parsed, and a value that isn't a
  number fails the transition with a 404-like error (`status: 404`).
  A union is checked the same way.
- **Read-only.** To change a segment you navigate: `navigate('posts.show', id)`.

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
| `QUERY_WRITE_PLACE` | `query.x := …` outside an action or handler |

All the component checks (boundaries, writes, I/O in derivations) apply to
routes unchanged.

## Live data

Streaming responses, Server-Sent Events and WebSockets are designed in
`docs/live.md`. In a route, a live value or `listen` usually goes in
`defer`. In `load`, it makes the page wait for its first value. Leaving
the route closes the connection.

## Open questions

1. **Child routes reading parent data.** In Ember this is `modelFor`. A
   proposal is `user = from('users.show').user` as a `load` entry: typed
   from the parent route's `load`, free (no request), and only allowed for
   ancestors. This needs the route map, so it waits for that design.
2. **Query parameter writes from the template.** As designed,
   `query.page := n` works in handlers anywhere in the route's template.
   The alternative is to allow it only through links and
   `navigate(…, { query })`, keeping every URL change visible as navigation.
3. **Prefetching.** Sending a route's `load` requests when a link to it is
   hovered or comes into view. WarpDrive's cache makes this cheap; it needs
   a link component that knows the target route's plan.
4. **Number params.** Parsing `number` segments and failing with a 404 is
   convenient. It also hides a real conversion, so it could be left out.
5. **`<template loading>` versus a skeleton in `<template>`.** With
   `load` kept small, the main template's `{#await}` boundaries often make
   a route-level loading view unnecessary. It's included for parity with
   Ember's loading substates.
