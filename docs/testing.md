# Testing in EmberScript (design)

Status: proposal. Not implemented. Two halves:

1. **Apps:** how tests for `.gx` components, routes and domain logic are
   written, so test-driven development is the easy path and tests read in
   the app's domain language.
2. **The framework:** how EmberScript itself is organised and tested, with
   the same two practices applied to the compiler and runtime.

---

# Part 1: Tests in apps

## Goals

- **The first test is cheap to write.** TDD only happens if writing the
  failing test is quicker than not writing it. So: no `this`, no
  `setupRenderingTest`, no `await settled()`, no hand-wired mocks.
- **Tests read like the domain.** Names, fixtures and helpers use the app's
  words ("a guardian approves an interest"), not the framework's.
- **Every async state is testable on purpose.** Loading, failure,
  optimistic updates, cancellation, debouncing and time are controlled by
  the test, not hoped for.
- **Domain logic is tested without Ember.** Rules live in pure modules and
  run in plain unit tests, fast enough to run on every save.
- **It compiles to what Ember already runs.** `ember-qunit` rendering
  tests, MSW for requests, `@ember/test-waiters` for settledness.

## Where tests live

Next to the code, in `*.test.gx`:

```
app/components/todo-list.gx
app/components/todo-list.test.gx
app/domain/courtship/interest.gx
app/domain/courtship/interest.test.gx
app/routes-gx/users/show.gx
app/routes-gx/users/show.test.gx
```

`gx test` runs them. `gx test --watch` re-runs the tests of whatever
changed, plus the tests of whatever imports it. The playground gets a
**Tests** tab that runs the tests in the editor, so red-green-refactor
works in the browser too.

## The shape of a test file

```gx
// todo-list.test.gx
import TodoList from './todo-list.gx'
import { aTodo } from '../domain/todos/fixtures.gx'

describe TodoList {
  test 'shows the todos it loads' {
    given GET '/todos' => [aTodo('Write docs'), aTodo('Ship it', { done: true })]

    render <TodoList />

    expect(screen.listitems()).toHaveTexts(['Write docs', 'Ship it'])
  }

  test 'adding a todo shows it at once, before the server answers' {
    given GET '/todos' => []
    const created = hold POST '/todos'

    render <TodoList />
    await type(screen.textbox('What needs doing?'), 'Write docs')
    await click(screen.button('Add'))

    expect(screen.listitem('Write docs')).toBeVisible()      // the guess
    created.reply(aTodo('Write docs'))
    expect(screen.listitem('Write docs')).toBeVisible()      // the real one
  }
}
```

### What's built in

**Structure:**
- `describe Name { … }` groups tests. `Name` is a component, route,
  module or plain string.
- `test 'name' { … }` is one test. Its body is imperative, like an action
  body: it can `await`, write sources and call I/O.
- `before { … }` and `after { … }` run around each test in the
  `describe`.

**Rendering, with the view syntax of `.gx`:**
- `render <Comp @arg={value} />` renders markup written exactly as in a
  `.gx` template: no `<template>` wrapper, no `this`.
- **Reactive inputs.** A test can declare sources and pass them in.
  Writing them re-renders, which is how a test changes an argument:

  ```gx
  test 'follows the argument' {
    source status := 'pending'
    render <StatusBadge @status={status} />
    status := 'accepted'
    expect(screen.text()).toContain('Accepted')
  }
  ```

**Finding things, accessibly:**
- `screen.button('Add')`, `screen.textbox('Email')`,
  `screen.checkbox('Done')`, `screen.listitem('Ship it')`,
  `screen.heading('Profile')`, `screen.byRole(role, name)`,
  `screen.byLabel(text)` and `screen.byText(text)`.
- They find elements by role and accessible name, as a screen reader would.
  No CSS selectors (they break with scoped CSS anyway), and no test-only
  attributes unless you add one.

**Doing things:**
- `click`, `type`, `select`, `check`, `uncheck`, `press('Enter')`,
  `hover`, `focus`, `submit`.
- **Every interaction waits for the app to settle**: actions, loads,
  debounces and effects, using the runtime's test waiters. A test never
  writes `await settled()`. When a test needs to look at a moment
  *during* async work, it holds the request instead (below).

**Asserting:**
- `expect(x)`, with matchers in the domain's terms rather than the DOM's:
  - `toBeVisible`, `toBeChecked`, `toBeDisabled`
  - `toHaveText`, `toHaveTexts`, `toHaveValue`, `toContain`
  - `toHaveFailed(message?)` for an element showing an error state
- **A failing assertion prints the accessible tree** of what *was* there,
  which is what you need when writing the test before the code.

## Requests: `given` and `hold`

Requests are mocked at the network level with MSW, so the code under test
is exactly what runs in production: WarpDrive, its cache and its request
handlers.

- **`given METHOD 'path' => body`** answers every matching request with
  `body`. For JSON:API resources, plain objects are wrapped into documents,
  so `aTodo('Write docs')` is enough. `=> fail(404, 'Not found')` makes it
  fail.
- **`hold METHOD 'path'`** catches the next matching request and keeps it
  pending until the test says otherwise. This is how loading states,
  optimistic updates and cancellation are tested deliberately:

  ```gx
  test 'a failed save is undone' {
    given GET '/todos' => [aTodo('Write docs')]
    const save = hold PATCH '/todos/1'

    render <TodoList />
    await check(screen.checkbox('Write docs'))
    expect(screen.checkbox('Write docs')).toBeChecked()       // guessed

    save.fail(500)
    expect(screen.checkbox('Write docs')).not.toBeChecked()   // rolled back
    expect(screen.byText("Couldn't save")).toBeVisible()
  }
  ```

  A held request has:
  - `reply(body)` and `fail(status, message?)` to answer it
  - `wasAborted` (did the app cancel it?)
  - `body` and `params` (what the app sent)
- **Unexpected requests fail the test**, naming the request, so a test
  never silently depends on the real network.
- **`requests('POST', '/todos')`** lists the matching requests sent so far,
  for asserting what the app sent and how often (one save, not two, after
  a double click).

## Live connections

`hold SOCKET url`, `hold SSE url` and `hold METHOD path as stream` give
tests control of WebSockets, Server-Sent Events and streaming responses:
open, push, drop, close, write and end. See `docs/live.md`.

## Time: `clock`

`sleep`, `debounced`, actions with `restartable` delays, effects with
intervals and resources with timers all use the runtime's clock. Tests
control it:

```gx
test 'searches once the typing stops' {
  given GET '/churches' => [aChurch('Grace')]
  render <ChurchSearch />

  await type(screen.searchbox(), 'gra')
  expect(requests('GET', '/churches')).toHaveLength(0)
  await clock.advance(250)
  expect(requests('GET', '/churches')).toHaveLength(1)
}
```

The clock is frozen at the start of each test (`clock.now` is fixed), so
time-dependent rendering is deterministic.

## Testing logic without rendering

Most of a component's behaviour is in its sources, equations and actions.
`mount(Comp, { args })` creates the component without rendering it and
returns a typed handle to read and drive it:

```gx
test 'parity follows the count' {
  const counter = mount(Counter)
  expect(counter.parity).toBe('even')
  await counter.increment()
  expect(counter.parity).toBe('odd')
}

test 'save cannot run twice at once' {
  const save = hold POST '/notes'
  const form = mount(NoteForm, { args: { userId: '1' } })
  form.save(new FormData())
  form.save(new FormData())
  expect(form.pending('save')).toBe(true)
  save.reply({})
  expect(requests('POST', '/notes')).toHaveLength(1)   // drop
}
```

The handle exposes sources, equations, loaded values and actions by name,
plus `pending(name)` and `failure(name)`. Writing a source from a test
works only through the handle's actions, so tests respect the same
"writes happen in actions" rule.

## Routes

```gx
// users/show.test.gx
describe UserShow {
  test 'the page waits for the user, then fills in posts' {
    given GET '/users/1' => aUser('Ada')
    const posts = hold GET '/posts'

    await visit('/users/1')
    expect(screen.heading('Ada')).toBeVisible()
    expect(screen.byText('Loading posts')).toBeVisible()

    posts.reply([aPost('Hello')])
    expect(screen.listitem('Hello')).toBeVisible()
  }

  test 'loads in parallel what it can' {
    expect(plan(UserShow)).toEqual({
      load: { user: 'at start', team: 'after user' },
      defer: { posts: 'after user', followers: 'after user' },
    })
  }

  test 'leaving aborts what is still loading' {
    given GET '/users/1' => aUser('Ada')
    const posts = hold GET '/posts'
    await visit('/users/1')
    await visit('/')
    expect(posts.wasAborted).toBe(true)
  }
}
```

- `visit(url)` waits for the transition and for `load`, not for `defer`.
- `plan(Route)` returns the route's loading plan (the same one
  `gx check --plan` prints), so the parallelism of a route is a tested
  property, not an accident.

## Domain-driven design in apps

### Domain modules

Business rules live in **domain modules**: `.gx` (or `.ts`) files under
`app/domain/<context>/`, holding types, `fn`s and constants. The checker
treats `app/domain/` as pure:

- **No imports of Ember, components, services, the store or the router**
  (`DOMAIN_IMPORT`).
- **No I/O** (`fetch`, timers, `localStorage`): the existing
  `IO_IN_DERIVATION` rule, applied to the whole module.
- **Only `fn`, `const`, `type` and `interface`** at the top level.

So domain rules are testable in plain unit tests, with no rendering and no
mocks:

```gx
// app/domain/courtship/interest.gx
export type InterestStatus = 'none' | 'pending' | 'approved' | 'declined'

export fn canMarkInterest(viewer: Candidate, target: Candidate, status: InterestStatus): boolean =>
  viewer.id !== target.id && viewer.gender !== target.gender && status !== 'pending'

// app/domain/courtship/interest.test.gx
describe 'Marking interest' {
  test 'is not allowed while a pick is waiting on the guardian' {
    expect(canMarkInterest(aCandidate(), aCandidate({ gender: 'f' }), 'pending')).toBe(false)
  }
}
```

### Bounded contexts

Each folder under `app/domain/` is a bounded context (`courtship/`,
`churches/`, `accounts/`). It has a public surface, `index.gx`, and the
checker refuses imports that reach past it from another context
(`CONTEXT_BOUNDARY`). Components may import any context's `index.gx`.

### Fixtures in the domain's language

Fixtures are domain modules too (`fixtures.gx` next to the types they
build), so tests say `aCandidate({ church: aChurch('Grace') })`, not
`{ id: '1', type: 'candidate', attributes: { … } }`. `given` turns them into
JSON:API documents when a request needs one.

### Scenarios

For behaviour that spans components, routes and the domain, `scenario`
is a `test` with given/when/then steps, whose names appear in the output:

```gx
scenario 'a guardian approves an interest' {
  given 'a candidate marked interest in someone' {
    given GET '/interests' => [anInterest({ status: 'pending' })]
  }
  when 'the guardian approves it' {
    await visit('/guardian/interests')
    await click(screen.button('Approve'))
  }
  then 'a connection request goes out' {
    expect(requests('POST', '/connection-requests')).toHaveLength(1)
  }
}
```

A failure reports the step it failed in, in the domain's words.

## The TDD loop

- **`gx new component TodoItem`** writes `todo-item.gx` and
  `todo-item.test.gx` with one failing test (`test 'renders' { render
  <TodoItem /> expect(…) }`), so the first thing you run is red.
- **`gx test --watch`** runs only what the change affects, so the loop
  stays fast.
- **A test that refers to something that doesn't exist yet**, such as an
  argument or an action, fails with the checker's error at the line that
  needs it ("`TodoItem` has no argument `@todo`"), not with a vague runtime
  error. The next step is in the message.
- **`expect.todo('…')`** marks a behaviour to write next. It's listed in
  the output, and fails CI if left in.

## Compiled output

A `.test.gx` file compiles to an `ember-qunit` test module:
- `describe` becomes `module`, with `setupRenderingTest` added when a test
  renders.
- `render <…>` becomes `render(<template>…</template>)`, with the test's
  sources in scope.
- `given` and `hold` become MSW handlers, installed per test and reset
  afterwards.
- `clock` installs fake timers that the runtime's `sleep`, `debounced` and
  test waiters use.
- Every interaction is followed by `await settled()`.

## Checker codes for tests

| Code | Meaning |
| --- | --- |
| `UNEXPECTED_REQUEST` (runtime) | A request no `given` or `hold` matches |
| `HELD_REQUEST_LEFT` (runtime) | A test ended with a held request never answered |
| `TEST_SELECTOR` | `screen.query('.class')`: find by role or label instead |
| `DOMAIN_IMPORT` | A domain module imports Ember, a component, a service, the store or the router |
| `CONTEXT_BOUNDARY` | An import reaches past another context's `index.gx` |
| `TODO_LEFT` (CI) | `expect.todo` in a test on CI |

---

# Part 2: The framework

The same practices applied to EmberScript itself: every behaviour starts as
a failing test, and the code is organised around the language's own
concepts.

## The ubiquitous language

The words used in the docs, the diagnostics, the code and the tests:

| Term | Meaning |
| --- | --- |
| **Source** | State, written with `:=` |
| **Equation** | A derived value, recomputed when what it reads changes |
| **Loaded value** | `x = await …`, with loading and error states |
| **Boundary** | `{#await}`, `{#loading}`, `{#errored}`: where those states are handled |
| **Action** | Code that writes, awaits and calls I/O; a transaction |
| **Guess** | An optimistic write, undone if its action fails |
| **Effect** | Code run after render when listed values change |
| **Resource** | A value with a lifetime, owned by what uses it |
| **Cell** | A module-level source |
| **Plan** | A route's loading order |
| **Diagnostic** | A coded message: refused (error) or likely a bug (warning) |

A concept that isn't in this table doesn't get its own name in code or
messages until it's added here.

## Bounded contexts in the codebase

Today most of the compiler is `parse.ts`, `expr.ts` and `compile.ts` (1807
lines), with checking and code generation mixed in one class. The proposal
splits the code by concept, each part with its own tests:

| Context | Responsibility | Today |
| --- | --- | --- |
| **Syntax** | Text to an AST; positions and parse errors | `scan.ts`, `parse.ts` |
| **Semantics** | Names, bindings, reads and writes, the rules, async roots, plans | spread across `expr.ts` and `compile.ts` |
| **Lowering** | AST and semantic facts to `.gts` or runtime JavaScript; source maps | `compile.ts`, `strip.ts`, `css.ts`, `sourcemap.ts` |
| **Runtime** | Reactivity primitives: actions, transactions, effects, resources, waiters | `runtime/src/index.ts` |
| **Integrations** | WarpDrive, XState, the router | `runtime/src/warp-drive.ts`, `xstate.ts`, router built-ins |
| **Tooling** | CLI, Vite plugin, `fix`, `fmt`, `from-gts`, types | `cli.ts`, `vite.ts`, `fix.ts`, `fmt.ts`, `from-gts.ts`, `types.ts` |

The rules between them:

- **Syntax knows nothing about meaning.**
- **Semantics produces facts** (bindings, reads, writes, roots, plans) and
  diagnostics, and generates no code.
- **Lowering never reports a rule violation.** It only turns facts into
  output.
- **Tooling only uses the public API** of the others.

The point of the split: a new rule is a change in **Semantics** with a
**Semantics** test, and a new target is a change in **Lowering**, without
touching each other.

## The framework's test pyramid

From fastest and most numerous to slowest and fewest:

1. **Syntax tests**: input text, then the expected AST shape or parse error
   at a position. They run in microseconds.
2. **Rule tests, generated from the diagnostics registry.** Every code in
   `codes.ts` gets a `bad` example that must produce exactly that code, and
   a `good` example that must produce none. Today 16 of the 40 codes have a
   `bad` example and none are checked. The proposal makes both examples
   required, and a test generated from the registry, so documentation and
   behaviour can't drift apart.
3. **Lowering tests**: semantic facts in, output out. Golden files for the
   `.gts` and runtime targets, reviewed as diffs. Plus a Glint check over
   every golden `.gts`, so generated code is always type-correct.
4. **Runtime tests**: actions, transactions, policies, effects, resources
   and waiters, tested directly with the test clock, in a real browser
   (Vitest browser mode or `ember-qunit`), since they depend on Glimmer's
   tracking.
5. **Behaviour tests for the examples**: the examples' own `.test.gx`
   files. The examples are the specification of what the language does,
   and their tests are the acceptance tests.
6. **A conformance suite against a real app**: convert, compile, Glint,
   build and run the tests of a real Ember app (as done with
   covenantcourtship's 94 components). It runs in CI against a pinned copy,
   and catches the failures the smaller tests miss.

## TDD for the framework

- **A language change starts as an example and a failing test.** A new
  feature starts as a change to an example `.gx` file plus its `.test.gx`,
  then the syntax and rule tests it needs. Implementation comes last.
- **A bug starts as a failing test at the lowest level that shows it.** A
  parse bug gets a syntax test, a wrong diagnostic gets a rule test, and
  broken output gets a golden test. A behaviour bug gets a runtime or
  example test.
- **A new diagnostic code needs its registry entry first**, with `title`,
  `why`, `bad` and `good`. The generated rule test then fails until the
  checker produces the code.
- **Every fix to `from-gts` adds the smallest `.gts` input that showed the
  problem** to its fixtures.

## Open questions

1. **Inline tests.** `test` blocks inside a component file (stripped from
   production builds) would put the test right under the code, as Rust and
   Vitest's in-source testing do. The cost is longer component files.
2. **QUnit or Vitest.** Decided: QUnit (`ember-qunit`), which is what
   Ember apps run today. Vitest's browser mode can be revisited once it has
   an Ember integration.
3. **How strict domain purity should be.** Enforcing it only under
   `app/domain/` is opt-in by folder. The alternative is a `domain` keyword
   on a module, so purity follows the module wherever it lives.
4. **Snapshot tests.** Deliberately left out of the app API (they make TDD
   harder: you can't write a snapshot first). They stay in the framework,
   for golden output only.
