Routes stay ordinary Ember: `Router.map`, plus a route class when you need a `model()` hook. A route's template can be a `.gx` component. Compile it to where Ember looks for templates, and it receives the route's model as `@model`:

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

| Built-in | Does | Where |
| --- | --- | --- |
| `<LinkTo @route=… @model=…>` | Ember's link component; import it from `@ember/routing` | the template |
| `urlFor(route, ...models)` | the URL for a route (reactive) | anywhere |
| `isActive(route, ...models)` | whether a route is active (reactive, so it updates as you navigate) | anywhere |
| `navigate(route, ...models)` | a route transition | actions and handlers (it's I/O) |
| `{outlet}` | where a parent route's template renders its child | the template |

They compile to the `router` service (`@service('router')`), and their names follow the router helpers in RFC 391. An action that reads loaded data waits for that data before it runs, so `navigate('posts.show', posts[0].id)` in a click handler works even if the click comes first.

[`examples/routing/`](../../examples/routing) is a small routed blog: a layout with `{outlet}`, a list, and a post page that follows `@model` between posts. The playground runs it at `/demo`.
