# Runtime

`@emberscript/runtime` holds the helpers that compiled `.gx` code imports. Install it as a dependency of the app:

```bash
npm install @emberscript/runtime
```

You rarely import it yourself: in a `.gx` file, `pending`, `failure`, `sleep`, `urlFor`, `notFound` and the rest are built in, and the compiler adds the imports. What app code may import is marked below; everything else is for compiled output and may change between versions.

Integrations live in their own entry points, so their libraries are needed only when you use them.

## `@emberscript/runtime`

Needs only Ember.

| Export | For | What |
| --- | --- | --- |
| `nonEmpty(x)` | apps | Glimmer's truthiness (an empty array is false), as a type guard |
| `sleep(ms)` | apps | A promise that resolves after `ms` |
| `Resource` | apps, rarely | The base class of `resource` |
| `Cancelled` | apps, rarely | The error a cancelled action rejects with |
| `Policy` | types | `'drop' \| 'restartable' \| 'enqueue' \| 'keepLatest'` |
| `action`, `Transaction`, `actionPending`, `actionFailure` | compiled output | actions, their policies, `guess` and `pending`/`failure` |
| `cell`, `linked`, `debounced`, `effect`, `guessed`, `use` | compiled output | top-level sources, `source x = @y`, `debounced`, `effect`, guesses, resources |
| `promiseState`, `settle`, `value`, `when`, `anyPending`, `firstError`, `hold`, `isBlocked`, `cached`, `truthy` | compiled output | loading data and boundaries |
| `routerFor`, `urlFor`, `isActive`, `navigate`, `serviceFor` | compiled output | the router built-ins and services |
| `submit`, `setValue` | compiled output | `{on "submit" …}` and `{bind x}` on a `<select>` |

## `@emberscript/runtime/warp-drive`

Needs a WarpDrive store registered as `service:store`. The playground's [`store.ts`](../../playground/app/services/store.ts) shows a minimal one.

| Export | What |
| --- | --- |
| `storeFor`, `request`, `requestState` | `x = await request(…)` and route `load` requests |
| `save`, `create`, `destroy` | the `save(record, changes)`, `create(type, attrs)` and `destroy(record)` built-ins |
| `guessField` | `guess record.field := v` |

All of them are for compiled output.

## `@emberscript/runtime/xstate`

Needs `xstate` (v6).

| Export | What |
| --- | --- |
| `Machine`, `machine` | `machine m = { … }`: an XState actor whose snapshot is tracked, with `m.value`, `m.context`, `m.matches(…)`, `m.hasTag(…)` and `m.send(…)` |

## `@emberscript/runtime/routes`

For `route` files.

| Export | For | What |
| --- | --- | --- |
| `RouteModels` | apps | The registry of every route's loaded values, by route name. Each compiled route adds itself; `parent(name)` reads it. Augment it for a hand-written route whose children use `parent(…)` |
| `notFound(message?)` | apps | Throws a 404 for the route (in a `.gx` route it's built in) |
| `Plan`, `EntryOptions` | types | A route's loading plan and an entry's options (`kind`, `cache`, `fallback`) |
| `plan`, `abortPlan`, `rawInputs`, `urlParams`, `urlQuery`, `redirect` | compiled output | loading, cancellation, URL checks and guards |

```ts
// A hand-written route registering its model for children's parent('admin')
declare module '@emberscript/runtime/routes' {
  interface RouteModels {
    admin: { user: User };
  }
}
```
