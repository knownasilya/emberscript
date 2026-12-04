# Loading data

```gx
user: User = await request(findRecord('user', @id))
posts: Post[] = await request(query('post', { author: user.id }))
stats = await loadStats(@id)           // any promise-returning function
avatar = await request(findRecord('image', user.avatarId)) catch (e) => null
```

- `request(r)` sends a WarpDrive request through the store. Use the builders from `@warp-drive/utilities/json-api` (or your own). The value is the response's `data`.
- Any other awaited call must return a promise. Its value is what the promise resolves to.
- The request is re-sent whenever its inputs change. In the example above, `posts` waits for `user` to load and re-runs when `user.id` changes.
- `refresh(user)` re-sends the request and bypasses the cache. While it is in flight, the old value stays on screen.
- `catch (e) => fallback` handles the failure where the value is loaded, so readers don't need an `errored` boundary.
- An `await` value always shows the result for its *current* inputs, so a slow old response can never overwrite a newer one.

**Debouncing.** `debounced(value, ms)` is `value`, updated only once it has stopped changing for `ms` milliseconds. Use it to stop a search from loading on every keystroke:

```gx
source query := ''
results = await trpc.search(debounced(query.trim(), 200)) catch => []
```

## Boundaries: `loading` and `errored`

A value from `await` is pending at first and may fail. Every place in the view that reads it, including through an equation, must be inside a `loading` boundary. It must also be inside an `errored` boundary, unless the `await` has a `catch`.

```gx
{#errored}
  {#loading}
    <h2>{user.name}</h2>
  {else}
    <p>Loading…</p>
  {/loading}
{else as |e|}
  <p class="error">{e.message}</p>
  <button {on "click" () => refresh(user)}>Retry</button>
{/errored}
```

The block renders its content when the data is ready. `{else}` is the fallback: shown while loading for `{#loading}`, and on failure for `{#errored}` (with the error as `|e|`, or `error` if you don't name it).

A boundary covers only the values read inside it. Nest boundaries to handle parts of the page independently.

`{#await}` is both at once, the usual case:

```gx
{#await}
  <h2>{user.name}</h2>
{else loading}
  <p>Loading…</p>
{else error as |e|}
  <p class="error">{e.message}</p>
{/await}
```

Both fallbacks are optional. Leave out `{else error}` and failures still have to be handled, by an outer `{#errored}` or a `catch` (the checker says so), rather than being silently swallowed.
