# Routes

A `route` file is one route of your app in one place: its URL, the data it loads, the guards that decide whether to enter it, and its views. The compiler turns it into the files Ember expects, and every request it makes is cancelled when the user leaves first.

```gx
import { findRecord, query } from '@warp-drive/utilities/json-api'
import type { Post, User } from 'my-app/types'

export default route PostShow url '/posts/:post_id' {
  load {                                              // the page waits for these
    post: Post = findRecord('post', params.post_id)
    author: User = findRecord('user', post.author)    // starts once `post` arrives
  }
  defer {                                             // these fill in after
    related: Post[] = query('post', { author: post.author })
  }

  <template>
    <h1>{post.title}</h1>
    <p>by {author.name}</p>
    {#await}
      {#each related as |other|}<p>{other.title}</p>{/each}
    {else loading}
      <p>Loading more posts…</p>
    {else error as |e|}
      <p>Couldn't load more posts: {e.message}</p>
    {/await}
  </template>
  <template loading><p>Loading…</p></template>
  <template error as |e|>
    {#if e.status === 404}<p>No such post.</p>{else}<p>{e.message}</p>{/if}
  </template>
}
```

## Where route files live

Route files live in `app/routes/**/*.gx`, next to the route classes they generate. Add the folder to the Vite plugin's `mirror`, or compile it with `gx compile app/routes --out app/templates`:

```js
emberscript({ mirror: [{ from: 'app/routes', to: 'app/templates' }] })
```

Each file writes:

| File | What |
| --- | --- |
| `app/templates/posts/show.gts` | The page: a component given `@model`, with `load` values as plain values and `defer` values read through `{#await}` |
| `app/routes/posts/show.ts` | The route class: URL checks, guards, the loading plan, cancellation |
| `app/controllers/posts/show.ts` | Only with `query { … }`: the query params, typed, with defaults |
| `app/templates/posts/show-loading.gts`, `show-error.gts` | From `<template loading>` and `<template error as \|e\|>` |
| `app/router.generated.ts` | The route map, from every route file's `url` |

Every generated file starts with a "Compiled from … by EmberScript. Do not edit." header. A file without that header is never overwritten or removed, so hand-written routes can sit beside route files.

## Names and URLs

A route's name is its path: `app/routes/guard/browse.gx` is the route `guard.browse`. Its URL is its `url`, relative to the parent route:

| File | Name | URL |
| --- | --- | --- |
| `app/routes/guard.gx` | `guard` | no `url`, so `'/guard'` |
| `app/routes/guard/index.gx` | `guard.index` | no `url`, so `'/'` |
| `app/routes/guard/browse.gx` | `guard.browse` | `url '/browse/:child_id'` |
| `app/routes/guard/browse/profile.gx` | `guard.browse.profile` | `url '/profile/:profile_id'` |

`url` is optional: an index route defaults to `'/'`, any other route to `'/<file name>'`. The URL is written only here: the compiler writes `app/router.generated.ts` from every route file, and `app/router.ts` calls it beside any hand-written routes:

```ts
import emberscriptRoutes from './router.generated';

Router.map(function () {
  this.route('about');            // a hand-written route
  emberscriptRoutes.call(this);   // every route file
});
```

The route map refuses two sibling routes whose URLs match the same paths (`/:id` and `/:slug`), an index route whose `url` isn't `'/'`, and a param that repeats an ancestor's name.

## Params and query params

Params come from the URL: `url '/posts/:post_id'` gives `params.post_id`, a `string`. To narrow a param's type or declare query params, add a header after the URL:

```gx
import { query } from '@warp-drive/utilities/json-api'
import type { Post } from 'my-app/types'

export default route PostList url '/posts' (query { tab: 'recent' | 'popular' = 'recent', page: number = 1 }) {
  load {
    posts: Post[] = query('post', { sort: query.tab, page: query.page })
  }

  <template>
    {#each posts as |post|}<p>{post.title}</p>{/each}
  </template>
}
```

- **The URL is untrusted input.** A param that doesn't fit its type fails the route with a 404. A query value that doesn't fit falls back to its default, with a warning in development.
- **`query.page` is the URL's query; `query(…)` is still WarpDrive's builder.**
- **A request that reads `query.page` is re-sent when it changes.** Query params that nothing loads from don't reload the route.
- **Change a query param from a handler or a link**, never from `load` or a guard.

## `load` and `defer`

Each line is `name: Type = value`. The type is required (`LOAD_TYPE_REQUIRED`): responses aren't typed, and the type is what the page and child routes see.

- **`load` entries hold the page.** The previous page stays on screen until they've all arrived. If one fails, the route fails: `<template error>` shows, or Ember's error substate.
- **`defer` entries fill in after.** The page shows as soon as `load` is done; read deferred values inside `{#await}`.
- **A line can read only the lines above it** (`LOAD_ORDER`), and `load` can't read `defer` (`LOAD_READS_DEFER`). The order on the page is an order that can run.
- **Lines that don't read each other start together**, even across blocks. A line that reads another starts when that one arrives. There's no `Promise.all` to write.

There are three kinds of entry:

| Entry | Example | What it is |
| --- | --- | --- |
| A request | `post: Post = findRecord('post', params.post_id)` | A call to a request builder. It's sent through the store (don't write `request(…)`: `LOAD_REQUEST_IMPLIED`), and the value is the response's data |
| An awaited call | `stats: Stats = await api.stats(params.id, { signal })` | Any other async call. Pass it `signal` (`AWAIT_WITHOUT_SIGNAL`) |
| A value | `child: Profile = parent('guard').children.find(…) ?? notFound()` | Computed from params, parent routes and the lines above, with no I/O (`LOAD_VALUE_IO`) |

A request can take a cache word after the `=`, and an entry can end with a fallback:

```gx
load {
  user: User = fresh findRecord('user', params.user_id)       // always re-request
  team: Team = background findRecord('team', user.teamId)     // show the cached copy, refresh it in place
  stats: Stats | null = await api.stats(user.id, { signal }) catch (e) => null
}
```

Cache words are for requests only (`LOAD_CACHE_ON_VALUE`). A caught failure doesn't fail the route; in `defer`, it removes the need for an error branch where the value is read.

## Parent routes' data

A route reads its ancestors' loaded values with `parent(name)`. It costs nothing (no request) and is always there: ancestors are entered before their children, so their `load` values exist.

```gx
load {
  children: Profile[] = parent('guard').children
}
```

- **`parent(…)` is typed.** Every route file registers its entries' types in the `RouteModels` registry, so `parent('guard').children` is a `Profile[]`.
- **Only ancestors** (`PARENT_NOT_ANCESTOR`), named with a string literal (`PARENT_NAME`).

## Not found

`notFound(message)` fails the route with a 404, the same as an invalid param. The error template sees `e.status === 404`:

```gx
load {
  child: Profile = parent('guard').children.find((c) => c.id === params.child_id)
    ?? notFound('That profile is not under your care.')
}
```

## Guards

`before { … }` runs before anything loads; `after { … }` runs once `load` has arrived and can read its values. Both decide where to go with `redirect`, and neither can change state (`GUARD_WRITE`):

```gx
before {
  if (!features.discoveryEnabled) redirect('guard', { replace: true })
}
```

`redirect(route, ...models, { replace?, query? })` ends this transition and starts another. Guards can read `params`, `query` and the route's services.

A route's parts come in a fixed order: `before`, `load`, `after`, `defer`, members, templates.

## Cancellation

Every request carries the route's abort signal, and `signal` is in scope for awaited calls. It's aborted:

- when another transition starts before `load` has arrived (Ember's loading and error substates don't count),
- when the route is left,
- when the route's model is re-requested (a param or query change),
- when a `load` entry fails: the page won't show, so the rest stops.

Moving into a child route doesn't cancel the parent's `defer` entries, since the parent is still on screen. You never write an `AbortController`.

## Views

- **`<template>`** is the page. It reads `load` values directly, `defer` values inside `{#await}`, and `params`/`query` by name. Members (sources, equations, actions, services) work as in a component.
- **`<template loading>`** shows while `load` is in progress: Ember's loading substate.
- **`<template error as |e|>`** shows when the route fails: its error substate. `e.status` is `404` for a bad param or `notFound`.
- **`{outlet}`** is where child routes render.

## A worked example

The playground's `/guard` section is four nested routes ported from a real app's guardian dashboard ([`playground/app/routes/guard.gx`](../../playground/app/routes/guard.gx) and [`guard/`](../../playground/app/routes/guard)):

- `guard.gx` loads the guardian's children once, for every page below it.
- `guard/invites.gx` lists invites.
- `guard/browse.gx` has a `before` guard behind a feature flag, takes its child from the parent (with a 404 for a child who isn't yours), and defers the suggestions.
- `guard/browse/profile.gx` shows one candidate, defers their answers, and has a "suggest" action.

Each file replaced a hand-written route class that re-requested data, returned error objects as models, ran `Promise.all` by hand and couldn't cancel. Here's the profile page:

```gx
import { findRecord, query } from '@warp-drive/utilities/json-api'
import { LinkTo } from '@ember/routing'
import type { Profile, Question, Suggestion } from 'playground/lib/guard-types'

export default route GuardBrowseProfile url '/profile/:profile_id' {
  load {
    child: Profile = parent('guard.browse').child
    candidate: Profile = findRecord('profile', params.profile_id)
    suggested: Suggestion[] = fresh query('suggestion', { child: child.id, candidate: params.profile_id })
  }
  defer {
    questions: Question[] = query('question', { profile: params.profile_id })
  }
  source justSuggested: boolean := false

  action suggest() drop {
    await create('suggestion', { child: child.id, candidate: candidate.id, guardian: '1' })
    justSuggested := true
  }

  <template>
    <h3>{candidate.name}, {candidate.age}</h3>
    {#if suggested.length || justSuggested}
      <p>Suggested to {child.name}.</p>
    {else}
      <button disabled={pending(suggest)} {on "click" () => suggest()}>Suggest to {child.name}</button>
      {#if failure(suggest)}<p>{failure(suggest)?.message}</p>{/if}
    {/if}
    {#await}
      {#each questions as |q|}<dl><dt>{q.prompt}</dt><dd>{q.answer}</dd></dl>{/each}
    {else loading}
      <p>Loading answers…</p>
    {else error as |e|}
      <p>Couldn't load answers: {e.message}</p>
    {/await}
    <LinkTo @route="guard.browse.index">All candidates</LinkTo>
  </template>
  <template loading><p>Loading profile…</p></template>
  <template error as |e|>
    <p>{e.status === 404 ? "That candidate doesn't exist." : e.message}</p>
  </template>
}
```

## Navigating

| Built-in | Does | Where |
| --- | --- | --- |
| `<Link @route=… @params=… @query=…>` | a link to a route, prefetching it on hover and focus | the template |
| `urlFor(route, params?, { query }?)` | the URL for a route (reactive) | anywhere |
| `isActive(route, params?)` | whether a route is active (reactive); params may be left out | anywhere |
| `navigate(route, params?, { query, replace }?)` | a route transition | actions and handlers (it's I/O) |

Params are passed **by name**, never in order:

```gx
<Link @route="guard.browse" @params={child_id: child.id}>Browse candidates</Link>
<Link @route="guard.invites" @query={page: 2}>Next page</Link>

action open(p: Profile) {
  navigate('guard.browse.profile', { child_id: child.id, profile_id: p.id })
}
```

A route without params takes the options right after its name:
`navigate('guard.invites', { query: { page: 2 }, replace: true })`.
`@params={child_id: child.id}` is an object: an argument written as
`key: value, …` needs no extra braces.

**What's checked.** Every `route` file's params and query params are in
`app/router.generated.ts`, so:

- a route name that doesn't exist is `ROUTE_NAME`, with a suggestion when
  one is close (`guard.brwose` → `guard.browse`);
- a positional, unknown or missing param, or an unknown query param, is
  `ROUTE_ARGS`;
- a param of the wrong type is a Glint error.

Routes written by hand (`application`, an addon's) aren't in the table:
they keep Ember's positional models, and names unlike any route file's
aren't flagged.

**Params from the current URL.** A link may leave out the params its
route shares with the target. In `guard/browse/index.gx`, a link to a
candidate needs only `profile_id`; `child_id` comes from the URL:

```gx
<Link @route="guard.browse.profile" @params={profile_id: candidate.id}>{candidate.name}</Link>
```

**Prefetching.** When the pointer rests on a `<Link>` or it gets focus, the
target route's requests are sent, along with those of any ancestors that
aren't on screen yet. Following the link then finds them in WarpDrive's
cache. Prefetching runs the route's plan without its guards and skips
`await` entries and `fresh` requests (a `fresh` request is sent again on
arrival anyway). It never cancels the current page's loading. Turn it off
for one link with `@prefetch={false}`.

They compile to the `router` service, and their names follow the router helpers in RFC 391. An action that reads loaded data waits for that data before it runs, so `navigate('posts.show', { post_id: posts[0].id })` in a click handler works even if the click comes first.

## Route templates without a route file

A route doesn't have to be a `route` file. With an ordinary Ember route (an entry in `Router.map`, plus a route class when you need a `model()` hook), the route's template can still be a `.gx` component. Compile it to where Ember looks for templates, and it receives the route's model as `@model`:

```bash
npx gx compile app/templates-gx --out app/templates   # posts/show.gx → app/templates/posts/show.gts
# or let the Vite plugin keep them in sync: emberscript({ mirror: [{ from: 'app/templates-gx', to: 'app/templates' }] })
```

```gx
import { findRecord } from '@warp-drive/utilities/json-api'
import { LinkTo } from '@ember/routing'

// app/templates/posts/show.gx — the route's model() returns its params
export default component PostPage(@model: { post_id: string }) {
  post: Post = await request(findRecord('post', @model.post_id))   // re-requested when the URL changes

  action edit() {
    await navigate('posts.edit', post.id)
  }

  <template>
    {#errored}
      {#loading}
        <h2>{post.title}</h2>
        <LinkTo @route="posts">All posts</LinkTo>
        <a href={urlFor('posts.show', post.id)}>Permalink</a>
        <button {on "click" () => edit()}>Edit</button>
      {else}
        <p>Loading…</p>
      {/loading}
    {else as |e|}
      <p>{e.message}</p>
    {/errored}
  </template>
}
```

[`examples/routing/`](../../examples/routing) is a small routed blog built this way: a layout with `{outlet}`, a list, and a post page that follows `@model` between posts. The playground runs it at `/demo`.
