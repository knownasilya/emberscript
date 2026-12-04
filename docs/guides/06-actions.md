# Actions

```gx
action add() {
  const title = draft.trim()
  if (!title) return
  draft := ''
  await create('todo', { title, done: false })
  refresh(todos)
}
```

**`affects`.** An action that changes server data usually needs a list re-requested afterwards. `affects` says which, and they are refreshed when the action succeeds (before its guesses are released, so a guessed list stays up until the new one arrives):

```gx
action add() drop affects todos {
  guess todos := [...todos, { id: 'new', title: draft, done: false }]
  await create('todo', { title: draft, done: false })
}
```

An action may write sources, await, and call I/O. It compiles to an async function field wrapped by the runtime's `action()`, which runs it as a transaction (see [optimistic updates](#optimistic-updates-guess)) and tracks its state.

An action starts on the next microtask, so calling one while Ember renders (from a modifier, say) can't write state the render already read. Called with an event, it starts at once instead, so `event.preventDefault()` in its body still works. Its `catch` block sees the action's parameters as well as the error. Arrow functions in the view (`{on "click" () => …}`) can also write and do I/O, but can't `guess`.

Mutations through the store:

| Call | Does |
| --- | --- |
| `request(r)` | Sends any WarpDrive request |
| `create(type, attributes)` | Creates a record and saves it |
| `save(record, changes)` | Sends a PATCH with `changes`; the record updates when the response arrives |
| `destroy(record)` | Deletes the record |
| `refresh(x)` | Re-sends the request behind `x = await …` |

Records from requests are read-only. Write them with `save`, not `:=`.

**Handling failure.** `catch` after the body handles the action's failure. The action's guesses are still undone and `failure(action)` still reports the error, but it isn't rethrown or logged:

```gx
action save() {
  await trpc.updateUserProfile({ … })
  toast.show({ title: 'Saved' })
} catch (e) {
  toast.show({ title: "We couldn't save that", description: e.message, variant: 'destructive' })
}
```

**Forms.** When an action is a form's submit handler, `<form {on "submit" save}>`, it receives the form's `FormData` and the browser's own submit is prevented: `action save(form: FormData) { … form.get('note') … }`.

**Concurrency.** By default, every call starts a new run. A policy after the parameters controls overlapping runs, with the same policies as ember-concurrency:

| Policy | While a run is in progress, a new call… | Use for |
| --- | --- | --- |
| `drop` | is ignored | submit buttons (no double saves) |
| `restartable` | cancels the run in progress and starts over | search as you type |
| `enqueue` | waits its turn | ordered writes |
| `keepLatest` | runs once more, with the latest arguments, after the current run | autosave |

```gx
action search(text: string) restartable {
  query := text
  await sleep(250)                                  // a new keystroke cancels this run here
  results := await trpc.search(text, { signal })    // …or aborts this request
}
```

Every `await` in an action is a cancellation point. A cancelled run (restarted, or its component destroyed) stops at its next `await`, aborts the WarpDrive request it was waiting on, undoes its guesses, and isn't reported as a failure. `signal` is the run's `AbortSignal`, for `fetch` and similar APIs, and `sleep(ms)` waits. Running actions are cancelled when their component is destroyed.

## Optimistic updates: `guess`

`guess` shows a change straight away, before the server answers. Every guess belongs to the run of the action that made it:

```gx
action toggle(todo: Todo) {
  guess todo.done := !todo.done          // patch the record in the cache now
  await save(todo, { done: todo.done })
}

action add() {
  guess draft := ''                       // clear the input now
  guess todos := [...todos, { id: `new-${Date.now()}`, title: draft, done: false }]
  await create('todo', { title: draft, done: false })
  refresh(todos)
}
```

| Guess on | Shows immediately by | When the action succeeds | When it fails |
| --- | --- | --- | --- |
| a source (`guess draft := ''`) | writing it | the value stays | the old value is put back |
| loaded data (`guess todos := […]`) | overlaying the binding's value | the overlay stays until any refresh the action started has landed, then the real data shows | the overlay is dropped |
| a record field (`guess todo.done := v`) | patching the record in WarpDrive's cache, which updates every reader | the server's response takes over | the field is patched back |

Guesses are undone newest first. `guess` only works directly in an action body. A guess on loaded data lasts only as long as the action, so the action should `refresh` the data (or the change should arrive some other way) or the guess will disappear when it ends.

Two built-ins expose an action's state to the view and to equations:

```gx
<button disabled={pending(add)}>{pending(add) ? 'Adding…' : 'Add'}</button>
{#if failure(toggle)}<p class="error">Couldn't save: {failure(toggle)?.message}</p>{/if}
```

`pending(a)` is true while `a` is running. `failure(a)` is the error from `a`'s last run, or `null`, and resets when `a` runs again. A failed action is also logged, and the promise it returns rejects, so an action that awaits it can catch the failure.
