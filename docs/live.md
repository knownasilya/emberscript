# Live data: streaming responses, Server-Sent Events and WebSockets (design)

Status: proposal. Not implemented. Extends the loading model of
`docs/routes.md` and `docs/machines.md` to data that keeps arriving.

## Three kinds of live data

| Kind | Shape | Ends? | Client sends? | Example |
| --- | --- | --- | --- | --- |
| **Streaming response** | one request, answer in pieces | yes | no | an LLM reply, NDJSON search results, a large export |
| **Server-Sent Events** | events pushed by the server | no (until closed) | no | notifications, prices, build logs, "this record changed" |
| **WebSocket** | messages both ways | no (until closed) | yes | chat, collaborative editing, presence |

`.gx` already has one kind of loaded value: `x = await …`, a single
answer. This design adds two words in the same position after `=`, so a
line says how its value arrives:

```gx
user = await request(findRecord('user', @id))             // one answer
answer = stream request(chat({ prompt }))                  // one answer, arriving in pieces
price: Quote = live events(`/quotes/${@symbol}`)           // ongoing events, latest wins
```

The `stream` word was dropped from routes' blocks (they're `load` and
`defer`) because it has this meaning.

## Goals

- **Same rules as the rest of the language.**
  - A live value is read like any value.
  - Its first value needs a boundary.
  - Sending is I/O, so it's allowed only in actions and handlers.
- **Connections have owners.** A connection opens when its owner (a
  component, route, machine state or module) needs it, and closes when the
  owner is destroyed or the state is left. There's no manual `close()` to
  forget.
- **Inputs change, connections follow.** A connection whose URL reads
  `@roomId` reconnects when `@roomId` changes, just as an `await`
  re-requests.
- **Records stay consistent.** Pushed data that describes records goes into
  WarpDrive's cache, so every reader of a record updates, not only the
  component holding the socket.
- **Failure is normal.** Reconnecting with backoff, catching up after a
  reconnect, and going offline are defaults, not code each app writes.

## Streaming responses: `stream`

```gx
answer = stream request(chat({ prompt: question }))
results: Result[] = stream request(search(query), { as: 'ndjson' })
```

- **The value grows as pieces arrive.** By default the pieces are text
  (`answer` is a string so far). With `as: 'ndjson'` each line is a JSON
  item and the value is the array so far. `as: 'json-seq'` and custom
  decoders are possible later.
- **`done(answer)`** is true once the response has ended. `failure(answer)`
  holds an error if the stream broke mid-way, keeping what arrived until
  then.
- **The boundary:** `{#await}` covers the time before the *first* piece.
  After that the content renders and updates as pieces arrive, and
  `{#if !done(answer)}` can show a typing indicator.
- **It goes through the store.** It's sent with `store.request`, so WarpDrive
  request handlers (auth, base URL, mocking) apply, and it reads the body
  stream from the request's future.
- **Re-asking cancels.** If the inputs change (`question`), the running
  stream is aborted and a new one starts. Leaving the owner aborts it.
- **Not cached** by default: a stream is a one-off answer. `fresh` is
  implied, and `background` is refused.

```gx
component Ask() {
  source question := ''
  source asked: string | null := null
  answer = stream request(chat({ prompt: asked! }))

  <template>
    <form {on "submit" (e: Event) => { e.preventDefault(); asked := question }}>
      <input {bind question} />
    </form>
    {#if asked}
      {#await}
        <p class="answer">{answer}{#if !done(answer)}<span class="cursor" />{/if}</p>
      {else loading}<p>Thinking…</p>
      {else error as |e|}<p>{e.message}</p>
      {/await}
    {/if}
  </template>
}
```

(Starting a request only once `asked` is set needs a way to say "not yet":
see open question 1.)

## Server-Sent Events: `live events(…)`

```gx
price: Quote = live events(`/quotes/${@symbol}`)
log: string[] = live events(`/builds/${@id}/log`, { initial: [], fold: (lines, e) => [...lines, e.data] })
notifications = live events('/me/notifications', { event: 'notification', into: 'store' })
```

- **The value is the latest event's data by default.** With
  `{ initial, fold }` it accumulates instead: `fold(previous, event)` returns
  the next value, as a reducer would.
- **`event: 'name'`** listens to one named event type. Without it, every
  message is used.
- **`into: 'store'`** treats each event as a JSON:API document and puts it
  into WarpDrive's cache. Readers of those records update wherever they
  are. The value is then the latest document's data.
- **Reconnecting is the browser's job, done properly.** `EventSource`
  reconnects on its own. The runtime adds:
  - sending `Last-Event-ID`, so the server can replay what was missed
  - a status for the UI
  - closing the connection when its owner goes away
- **States:** `status(price)` is `'connecting' | 'open' | 'reconnecting' |
  'closed'`. `{#await}` covers the time before the first event, and
  `{else error}` covers a connection that can't be made at all.

## WebSockets: `socket`

A WebSocket is a connection you also send on, so it's a binding of its
own, with live values read from it:

```gx
component Room(@roomId: string) {
  socket chat = `wss://chat.example.com/rooms/${@roomId}`

  messages: Message[] = live chat.messages({ type: 'message', initial: [], fold: (list, m) => [...list, m.message] })
  typing: string[] = live chat.messages({ type: 'typing' })
  source draft := ''

  action send() drop {
    chat.send({ type: 'message', text: draft })
    draft := ''
  }

  <template>
    {#if status(chat) === 'reconnecting'}<p class="muted">Reconnecting…</p>{/if}
    {#await}
      {#each messages as |m|}<MessageRow @message={m} />{/each}
    {else loading}<p>Joining…</p>
    {/await}
    <form {on "submit" send}><input name="text" {bind draft} /></form>
  </template>
}
```

- **`socket name = url`** declares the connection. It's opened when
  something reads one of its live values or sends on it. It reconnects with
  backoff when dropped, and it's closed when the owner is destroyed. A URL
  that reads `@roomId` reconnects to the new room when it changes.
- **`live name.messages({ type?, initial?, fold?, into? })`** is a live
  value over incoming messages, filtered by a `type` field when given.
  `into: 'store'` works as for events.
- **`name.send(message)`** is I/O, so it's allowed in actions and handlers
  only. While disconnected, sends are queued and flushed on reconnect.
  `{ queue: false }` on the socket makes them fail instead.
- **`status(name)`** works as for events.
- **Typed messages.** `socket chat: Socket<Incoming, Outgoing> = …` types
  what's received and sent, and `type` filters narrow `Incoming`.
- **Protocols.** JSON messages by default. A `codec` option covers
  anything else (binary, a subprotocol such as Phoenix channels or
  ActionCable).

## Reacting to events: `listen`

Sometimes an event should *do* something rather than be shown, like
refreshing a list or a toast. That's `listen`, a handler with the same
lifetime rules as a live value:

```gx
listen events('/todos/changes') (e: TodoChange) {
  if (e.kind === 'deleted') guess todos := todos.filter((t) => t.id !== e.id)
  else refresh(todos)
}

listen chat.messages({ type: 'kicked' }) {
  navigate('rooms')
}
```

- **The body is imperative, like an action**: it can write sources,
  `refresh` loaded values, `navigate` and call services. It runs once per
  event.
- **It replaces the common `effect` that opens a connection** and closes
  it in a cleanup. That's the main way to reduce how often `effect` is
  needed.

## Ownership and sharing

- **In a component**, the component owns its connections.
- **In a route**, a live value or `listen` belongs in `defer` (the page
  doesn't wait for it), or in `load` when the page needs a first value:
  `load { snapshot: Board = live events('/board', { into: 'store' }) }`
  waits for the first event. Leaving the route closes the connection.
- **In a machine state**, the state owns it: entering opens it, leaving
  closes it. A live value from an earlier state follows the "kept" rules of
  `docs/machines.md`: its last value is kept and no longer updates, since
  its connection is closed.
- **At module level** (`export socket presence = …`,
  `export live online = …`), one connection is shared by every component
  that reads it. It opens with the first reader and closes when the last
  one is destroyed. That's how a whole app shares one socket.

## Catching up after a reconnect

A connection that drops misses events. The defaults:

- **SSE:** `Last-Event-ID` is sent on reconnect, so a server that keeps
  event ids replays what was missed.
- **WebSocket:** a socket can declare `onReconnect: refresh(todos,
  notifications)`. On reconnect, those loaded values are re-requested, so
  the screen catches up from the source of truth rather than trusting the
  stream to be complete.
- **Going offline and coming back** is treated as a reconnect. Connections
  pause while the page is hidden for a long time (configurable) and resume
  on return.

## The checker

- **The first value needs a boundary**, as for `await`
  (`ASYNC_OUTSIDE_LOADING_BOUNDARY`). After the first value, reads are
  plain.
- **`send` is I/O** (`IO_IN_DERIVATION` outside actions and handlers).
- **A live value can't be written** (`WRITE_TO_NON_SOURCE`). Optimistic
  changes use `guess` in actions, as for loaded values.
- **`fold` must be pure** (it's checked like an equation), so replaying a
  stream gives the same value.
- **`stream` with a cache word other than `fresh`** is refused
  (`STREAM_CACHE`).
- **A live value read by `load` in a route** waits for its first value
  only. The checker warns if `load` reads a value with no first value from
  the server (`LIVE_IN_LOAD`, for instance a socket that only pushes on
  change).

## Testing

From `docs/testing.md`, with live sources controlled like held requests.
MSW intercepts WebSockets and streaming responses, so the code under test
uses its real connections:

```gx
test 'new messages appear, and reconnecting is shown' {
  const room = hold SOCKET 'wss://chat.example.com/rooms/1'
  render <Room @roomId="1" />

  room.open()
  room.push({ type: 'message', message: aMessage('Hello') })
  expect(screen.listitem('Hello')).toBeVisible()

  room.drop()
  expect(screen.byText('Reconnecting…')).toBeVisible()
  room.open()
  expect(room.sent).toEqual([])
}

test 'the answer streams in' {
  const reply = hold POST '/chat' as stream
  render <Ask />
  await type(screen.textbox(), 'Hi')
  await press('Enter')
  reply.write('Hel')
  expect(screen.byText('Hel')).toBeVisible()
  reply.write('lo')
  reply.end()
  expect(screen.byText('Hello')).toBeVisible()
}
```

A held connection has:
- **Driving it:** `open()`, `push(data)` (or `emit(event, data)` for SSE),
  `drop()` (an unexpected disconnect) and `close()`.
- **Checking it:** `sent` (what the app sent) and `isOpen`.

A held stream has `write(chunk)`, `end()` and `fail(error)`.

## What it compiles to

The runtime gets three primitives, in `@emberscript/runtime/live`:

- **`streamState(store, request)`** sends through the store, reads the
  response body stream, decodes it, and keeps a tracked value with
  `done`/`failure`. It aborts on owner destruction or when the inputs
  change.
- **`liveEvents(owner, url, options)`** wraps `EventSource` with
  `Last-Event-ID`, status, the fold and putting events into the store. It's
  a destroyable child of its owner.
- **`liveSocket(owner, url, options)`** wraps `WebSocket` with backoff,
  the send queue, `onReconnect`, typed message filters, and reference
  counting for module-level sharing.

Each is a resource in the sense of `docs/design.md`: owned, destroyable,
and re-created when its inputs change. They hold test waiters only while
connecting and while a held test request is pending, so an open connection
doesn't make `settled()` wait forever.

## Diagnostics

| Code | Meaning |
| --- | --- |
| `STREAM_CACHE` | A cache word other than `fresh` on `stream` |
| `LIVE_FOLD_IO` | A `fold` that does I/O or writes |
| `SOCKET_SEND_PLACE` | `send` outside an action, handler or `listen` |
| `LIVE_IN_LOAD` (warning) | `load` waits on a live value that may never send a first value |
| `LISTEN_IN_DERIVATION` | `listen` inside an equation or template expression |

## Open questions

These are deferred until live data is built; the design above stands.

1. **Not yet.** A stream (or any request) that shouldn't start until
   something is set, like `asked` above. Options: `answer = when asked
   stream request(…)` with the value `undefined` until then, or starting
   requests only from actions for this case.
2. **Ordering and duplicates.** WebSocket messages can be duplicated
   around reconnects. A per-socket `dedupe: (m) => m.id` option is
   simple. Exactly-once delivery is the server's job.
3. **Back-pressure for streams into lists.** A fast NDJSON stream of
   thousands of items should render in batches. The runtime could batch
   per animation frame by default.
4. **Shared worker connections.** One connection for all open tabs (via
   a SharedWorker or BroadcastChannel) saves server load. It's out of
   scope for the first version.
5. **GraphQL subscriptions and other protocols.** These fit as a `codec`
   on `socket`, or as their own `live` source. They need a real use case
   first.
