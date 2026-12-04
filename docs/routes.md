# Routes in EmberScript (design)

Status: partly implemented (branch `claude/emberscript-routes`); see
[Implementation status](#implementation-status). Covers a single route: its
URL inputs, the data it loads, and its views. The route map is generated
from each route file's `url` (see [The route map](#the-route-map)), so a
URL is written in one place.

A worked example lives in `playground/app/routes/guard/`: four nested routes ported from
a real app's guardian dashboard, running in the playground at `/guard`.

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

## The route map

Route files live in `app/routes/**/*.gx`, next to the route classes they
generate. A route's name comes from its file's path, and its URL from its
`url`:

| File | Name | `url` |
| --- | --- | --- |
| `app/routes/guard.gx` | `guard` | (default: `'/guard'`) |
| `app/routes/guard/index.gx` | `guard.index` | (default: `'/'`) |
| `app/routes/guard/browse.gx` | `guard.browse` | `'/browse/:child_id'` |
| `app/routes/guard/browse/profile.gx` | `guard.browse.profile` | `'/profile/:profile_id'` |

- **A `url` is relative to the parent route**, and nesting comes from the
  folders. It's optional: an index route defaults to `'/'`, any other to
  `'/<file name>'`.
- **The compiler writes `app/router.generated.ts`** from every compiled
  route, whenever one changes. `app/router.ts` calls it, next to any
  routes that aren't `route` files:

  ```ts
  import emberscriptRoutes from './router.generated';

  Router.map(function () {
    this.route('about');            // a hand-written route
    emberscriptRoutes.call(this);   // every `route` file
  });
  ```

- **Conflicts are errors:** two sibling routes whose URLs match the same
  paths (`/:id` and `/:slug`), an index whose `url` isn't `'/'`, a `url`
  without a leading `/`, and a param that repeats an ancestor's name.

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

Every `route` file's params and query params end up in
`app/router.generated.ts`, as a table the runtime reads and as types
(`RouteParams`, `RouteQuery`), so navigation takes params **by name** and is
checked twice: by the compiler against the app's route files, and by Glint.

```gx
navigate('guard.browse.profile', { child_id: child.id, profile_id: p.id })
navigate('guard.invites', { query: { page: 2 }, replace: true })
href = urlFor('guard.browse', { child_id: child.id })
here = isActive('guard.browse')          // any child: params may be left out

<Link @route="guard.browse" @params={child_id: child.id}>Browse</Link>
<Link @route="guard.invites" @query={page: 2}>Next</Link>
```

- `<Link>` is a built-in: `<LinkTo>` with `@params` by name, `@query`, and
  prefetching (below). An imported or local `Link` takes precedence.
- A route without params takes the options right after its name:
  `navigate('guard.invites', { query: { page: 2 } })`.
- `@params={child_id: child.id}` is an object: an argument written as
  `key: value, …` is never an expression on its own, so it needs no
  extra braces.
- **Params shared with the current route can be left out.** In
  `guard/browse/index.gx`, a link to `guard.browse.profile` needs only
  `profile_id`; `child_id` comes from the URL, as with Ember's partial
  models. The compiler knows which params the file's route shares with the
  target.
- `ROUTE_NAME`: an unknown route, with a suggestion when one is close.
  Names that are nothing like a route file's may be routes written by hand
  (`application`, an addon's), so they aren't flagged.
- `ROUTE_ARGS`: a positional param, an unknown or missing param, an unknown
  query param. A param of the wrong type is a Glint error.
- Routes written by hand keep Ember's positional models.

### Prefetching

`<Link>` sends its route's requests when the pointer rests on it (80ms) or
it gets focus, so following it finds them in WarpDrive's cache. Each route
class has a `prefetch(raw)` that runs the same plan as `model()` with three
differences:

- only requests are sent: `await` entries and `fresh` requests (which
  would be re-sent on arrival anyway) are skipped, along with anything
  that reads them;
- guards don't run, and nothing is redirected or shown;
- it isn't tied to a transition: it never aborts the route's own plan, and
  gives up after 10 seconds.

The target's ancestors are prefetched too, unless they're already on
screen. Hovering the same link again within 30 seconds does nothing.
`@prefetch={false}` turns it off for one link.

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

Each line is `name: Type = [cache word] value [catch …]`. The type is
required (`LOAD_TYPE_REQUIRED`): responses aren't typed, and the type is
what the page and child routes' `parent(…)` see.

- **`value` is a request.** It's a WarpDrive request info, usually from a
  builder (`findRecord`, `query`, …), or an object literal. It's sent
  through the store; `request(…)` is implied. The name's value is the
  response's `data`.
- **`await expr` loads anything that returns a promise**, such as a service
  call. It gets the same blocking and ordering rules. Pass it `signal`
  (`await api.get(id, { signal })`): only the function you call can stop
  its own work, so an awaited call that can do I/O without `signal` is a
  warning (`AWAIT_WITHOUT_SIGNAL`).
- **Anything else is a value**, computed from `params`, `query`, parent
  routes and the lines above, with no I/O (`LOAD_VALUE_IO`) and no cache
  words (`LOAD_CACHE_ON_VALUE`):

  ```gx
  load {
    child: Profile = parent('guard').children.find((c) => c.id === params.child_id)
      ?? notFound('That profile is not under your care.')
  }
  ```

  `notFound(message)` fails the route with a 404, shown by
  `<template error as |e|>` (`e.status === 404`), the same as an invalid
  param.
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
- **Leaving cancels, by default.** Every request is sent with the route's
  abort signal, and `signal` is in scope for awaited calls. It's aborted:
  - when another transition starts before `load` has arrived (loading and
    error substates don't count),
  - when the route is left (`deactivate`),
  - when `model()` runs again (a param or query change),
  - when a `load` entry fails: the page won't show, so the rest stops.

  Moving into a child route doesn't abort the parent's `defer` entries:
  the parent is still on screen.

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

`gx compile` and the Vite plugin's `mirror` put a route's files where Ember
looks for them. `app/routes/guard/browse.gx`, mirrored to
`app/templates`, writes:

| File | What |
| --- | --- |
| `app/templates/guard/browse.gts` | The page: a component with `@model`, its `load` values as plain getters, `defer` values read through `{#await}` |
| `app/routes/guard/browse.ts` | The route class: URL validation, `before`/`after`, the loading plan, abort on leave |
| `app/controllers/guard/browse.ts` | Only with `query { … }`: the query params, typed, with defaults |
| `app/templates/guard/browse-loading.gts`, `-error.gts` | From `<template loading>` and `<template error as \|e\|>` |

Relative imports are rewritten for each file's folder. A file that wasn't
written by EmberScript (no "Compiled from" header) is never overwritten.

The route name comes from the template's path (`guard.browse`). It types
`parent(…)`: each route class adds its `load` and `defer` types to a
registry, so `parent('guard').children` is a `Profile[]` in any child.

The route class, trimmed:

```ts
export default class GuardBrowseRoute extends Route {
  @service declare store: Store;
  @service declare features: FeaturesService;

  async beforeModel(transition: Transition) {
    const raw = __rawInputs(this, transition);            // this route's params
    const params = __urlParams(raw, { child_id: { type: 'string', optional: false } }) as { child_id: string };
    const redirect = __redirect(this, transition);
    if (!this.features.discoveryEnabled) redirect('guard', { replace: true });
  }

  async model(raw: Record<string, unknown>, transition: Transition) {
    const params = __urlParams(raw, { … }) as { child_id: string };
    const plan = __plan(this, transition);                // the abort signal, held per route
    const parent = <N extends keyof RouteModels>(name: N): RouteModels[N] => this.modelFor(name) as RouteModels[N];
    const child = plan.entry<Profile>('child', 'load', [], async (_ctx) =>
      parent('guard').children.find((c) => c.id === params.child_id) ?? notFound('…'), { kind: 'value' });
    const candidates = plan.entry<Profile[]>('candidates', 'load', [], async (_ctx) =>
      query('profile', { kind: 'candidate' }), { kind: 'request' });
    const suggestions = plan.entry<Suggestion[]>('suggestions', 'defer', [child], async (_ctx, child: Profile) =>
      query('suggestion', { child: child.id }), { kind: 'request' });
    return plan.settle({ child, candidates }, { suggestions }, { __params: params, __query });
  }

  deactivate() {
    __abortPlan(this);
  }
}
```

`plan.entry` starts an entry once the entries it reads have arrived, adds
the signal and cache options to requests, and returns the response's
`data`. `plan.settle` waits for `load` and passes `defer` entries to the
page as promises, held by test waiters so `settled()` waits for them. It
lives in `@emberscript/runtime/routes`.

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
| `ROUTE_NAME` | `navigate`, `urlFor`, `isActive` or `<Link>` with a route that doesn't exist (with a suggestion) |
| `ROUTE_ARGS` | Positional, unknown or missing params, or unknown query params |
| `LINK_ARGS` | `<Link>` without `@route`, or an argument without a value |
| `PARENT_NOT_ANCESTOR` | `parent(name)` with a route that isn't an ancestor |
| `LOAD_TYPE_REQUIRED` | A `load` or `defer` entry without a type |
| `PARENT_NAME` | `parent(…)` without a string route name |
| `LOAD_REQUEST_IMPLIED` | `request(…)` written out in `load`/`defer` |
| `LOAD_VALUE_IO` | A value entry (no request, no `await`) does I/O |
| `LOAD_CACHE_ON_VALUE` | `fresh`/`background` on something that isn't a request |
| `AWAIT_WITHOUT_SIGNAL` (warning) | An awaited call that can do I/O isn't given `signal` |
| `LOCAL_SHADOWS_ELEMENT` | A block param named like an HTML element (`as \|p\|` hides `<p>`) |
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

## Implementation status

Implemented:
- `route Name url '…' (params { … }, query { … })`, with typed and
  validated params (404) and query params (default plus a warning)
- `before`, `load`, `after`, `defer`, members, `<template>`,
  `<template loading>`, `<template error as |e|>`
- request, `await` and value entries; cache words; `catch`; `notFound`
- parallel starts and ordering checks; abort signals by default
- `parent(name)`, typed through a registry, with the ancestor check
- the route class, controller and substate files, from `gx compile` and
  the Vite mirror
- the route map, `app/router.generated.ts`, from each file's `url`
- typed navigation (`ROUTE_NAME`, `ROUTE_ARGS`), `<Link>` and prefetching

Not yet:
- partial re-runs (a param or query change re-runs the whole `model()`),
  `refresh(name)`, `affects`
- `query.x := value` writes
- `LOAD_CHAIN`, `gx check --plan`, `ROUTE_AWAIT`, `REDIRECT_PLACE`
- optional URL segments, `(…)`
- route support in the playground's in-browser editor (it compiles to one
  module)

## Decisions

- **Route files live in `app/routes`**, and their name comes from the path.
- **`load` and `defer` entries need a type** (`LOAD_TYPE_REQUIRED`): it's
  what the page and children's `parent(…)` see.
- **`url` is optional**: `/` for an index route, `/<file name>` otherwise.
- **Query params are written only in handlers and links**
  (`query.page := n` in an action or event handler, `<Link @query>`,
  `navigate(…, { query })`), never in equations.
- **Navigation takes params by name**, is checked against the route files,
  and `<Link>` prefetches.

## Open questions

1. **Refreshing a parent route's data after an action.** An action in a
   child route that changes what the parent loaded (accepting an invite
   changes the parent's counts) needs a way to re-run the parent's entry.
   Undecided: `affects parent('guard').invites`, a `refresh` in the action,
   or WarpDrive cache invalidation alone.
2. **`<template loading>` versus a skeleton in `<template>`.** With
   `load` kept small, the main template's `{#await}` boundaries often make
   a route-level loading view unnecessary. It's included for parity with
   Ember's loading substates.
