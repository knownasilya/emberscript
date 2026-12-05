/**
 * What each diagnostic means and how to fix it, for `gx explain CODE`, the
 * JSON output of `gx check --json`, and anyone (or any agent) reading an error.
 */
export interface CodeInfo {
  title: string;
  /** Why this is refused: the bug it prevents. */
  why: string;
  /** A short example of code that triggers it. */
  bad?: string;
  /** The same code, fixed. */
  good?: string;
}

export const CODES: Record<string, CodeInfo> = {
  WRITE_TO_NON_SOURCE: {
    title: 'Only sources can be written',
    why: 'Equations, loaded data, machines and services are derived or owned elsewhere. Writing them would make the screen disagree with where the value comes from.',
    bad: 'total = price * qty\n…\n<button {on "click" () => { total := 0 }}>',
    good: 'source qty := 1\ntotal = price * qty\n…\n<button {on "click" () => { qty := 0 }}>',
  },
  WRITE_TO_ARG: {
    title: 'Arguments are read-only',
    why: "An argument belongs to the parent component. Changing it locally would be overwritten on the parent's next render.",
    bad: '<button {on "click" () => { @value := 1 }}>',
    good: 'component Stepper(@value: number, @onChange: (n: number) => void)\n<button {on "click" () => @onChange(@value + 1)}>\n// or keep a local copy that follows the argument:\nsource value = @value',
  },
  WRITE_OUTSIDE_ACTION: {
    title: 'Writes happen in actions and event handlers',
    why: 'A write during rendering (in an equation or the template) changes state that the render already read, which causes loops and stale screens.',
    bad: 'doubled = (count := count * 2)',
    good: 'action double() { count := count * 2 }',
  },
  ASSIGNMENT_OPERATOR: {
    title: 'Sources are written with :=',
    why: '`=`, `+=` and `++` are reserved for local variables, so a write to shared state is always visible as `:=`.',
    bad: 'count += 1',
    good: 'count := count + 1',
  },
  MEMBER_WRITE: {
    title: 'Write the whole source, not part of it',
    why: 'Only the source itself is tracked. Changing a property or array item inside it would not update the screen.',
    bad: 'todos[0].done := true',
    good: 'todos := todos.map((t, i) => (i === 0 ? { ...t, done: true } : t))',
  },
  IO_IN_DERIVATION: {
    title: 'I/O happens in actions, handlers and effects',
    why: 'Equations and templates run whenever their inputs change, possibly many times. I/O there (requests, service calls, timers, sending events) would repeat unpredictably.',
    bad: 'user = trpc.getUser(@id)',
    good: 'user = await trpc.getUser(@id)      // a loaded value, re-requested when @id changes\naction save() { await trpc.save(user) }',
  },
  AWAIT_IN_EXPRESSION: {
    title: '`await` is the whole right-hand side',
    why: 'An awaited value has loading and error states that the template must handle. Hiding the await inside a larger expression would hide those states.',
    bad: 'name = (await trpc.getUser(@id)).name',
    good: 'user = await trpc.getUser(@id)\nname = user.name',
  },
  ASYNC_OUTSIDE_LOADING_BOUNDARY: {
    title: 'Loading data needs an {#await} block',
    why: 'On first render the value is not there yet. Reading it unguarded shows `undefined` or crashes.',
    bad: '<h2>{user.name}</h2>',
    good: '{#await}\n  <h2>{user.name}</h2>\n{else loading}\n  <p>Loading…</p>\n{else error as |e|}\n  <p>{e.message}</p>\n{/await}',
  },
  UNHANDLED_FAILURE: {
    title: 'Data that can fail needs an {else error} or a catch',
    why: 'Requests fail. Without a place to show the failure the page silently stays empty.',
    bad: '{#await}<h2>{user.name}</h2>{else loading}<p>Loading…</p>{/await}',
    good: '{#await}\n  <h2>{user.name}</h2>\n{else loading}\n  <p>Loading…</p>\n{else error as |e|}\n  <p>{e.message}</p>\n{/await}\n// or: user = await trpc.getUser(@id) catch => null',
  },
  CYCLE: {
    title: 'An equation depends on itself',
    why: 'A value defined in terms of itself has no answer.',
    bad: 'a = b + 1\nb = a + 1',
  },
  UNKNOWN_NAME: { title: 'Unknown name', why: 'The name is not a binding, import, block variable or known global. Usually a typo or a missing import.' },
  UNKNOWN_ARG: {
    title: 'Unknown argument',
    why: 'Arguments are declared in the component header, which also gives them types.',
    good: 'component Card(@title: string, @size?: "sm" | "lg")',
  },
  UNKNOWN_COMPONENT: { title: 'Unknown component', why: 'Components are defined in the file with `component Name` or imported.' },
  EVENT_ATTRIBUTE: {
    title: 'Use {on "event" …} for events',
    why: 'Ember attaches listeners with the `on` modifier; `onClick=` would set an HTML attribute instead.',
    bad: '<button onClick={() => save()}>',
    good: '<button {on "click" () => save()}>',
  },
  ARG_ON_ELEMENT: { title: '@arguments go on components', why: 'HTML elements take attributes, not arguments.' },
  GUESS_OUTSIDE_ACTION: { title: '`guess` belongs in an action', why: 'A guess is undone if its action fails, so it needs an action to belong to.' },
  GUESS_TARGET: { title: '`guess` writes a source, loaded data or a record field', why: 'Only those have a value to show early and restore on failure.' },
  REFRESH_TARGET: { title: '`refresh(x)` takes a loaded value', why: 'Only `x = await …` values have a request to re-send.' },
  RESERVED_NAME: { title: 'Reserved name', why: 'The generated component class uses these names (`args`, `store`, `router`, names starting with `__`).' },
  STYLE_PLACEMENT: { title: 'Scoped styles go at the top level of the template', why: 'ember-scoped-css only scopes top-level `<style>` elements.' },
  ACTION_POLICY: { title: 'Unknown concurrency policy', why: 'Actions take `drop`, `restartable`, `enqueue` or `keepLatest`.' },
  SIGNAL_OUTSIDE_ACTION: { title: '`signal` is only available in actions', why: 'It is the AbortSignal of the running action, which is cancelled with it.' },
  HAS_BLOCK_IN_CODE: { title: '`hasBlock` works in the template', why: 'Whether a block was passed is a template-level fact: use `{#if hasBlock("name")}`.' },
  RAW_DECORATOR: { title: 'Decorators in `class { }` need a build step', why: 'The in-browser runtime target cannot run decorators; the .gts output can.' },
  RESOURCE_VALUE: {
    title: 'A resource needs a `value`',
    why: '`use(Resource, …)` returns the resource\'s `value`. Without one there is nothing to use.',
    good: 'resource Clock(@locale: string) {\n  source now := new Date()\n  value = now.toLocaleTimeString(@locale)\n}',
  },
  RESOURCE_TEMPLATE: { title: 'A resource has no template', why: 'A resource computes a value with a lifetime; rendering belongs in a component that `use`s it.' },
  USE_ARGS: { title: '`use(Resource, { …args })`', why: '`use` takes the resource and, optionally, one object of its arguments.' },
  BIND_CONFLICT: { title: '`{bind x}` sets the value itself', why: 'A separate `value` (or `checked`) attribute would fight the binding over what the element shows.', bad: '<input value={name} {bind name} />', good: '<input {bind name} />' },
  BIND_RADIO: { title: 'A bound radio button needs a value', why: 'The radio is checked when the source equals its `value`, and selecting it writes that value.', good: '<input type="radio" value="yearly" {bind billing} />' },
  MATCH_SYNTAX: {
    title: '`{#match}` syntax',
    why: '`{#match x}` holds `{when value}` cases (several values: `{when "a", "b"}`) and optionally a final `{else}`. Without `{else}`, TypeScript checks that every value of the type has a case.',
    good: '{#match status}\n  {when "pending"}<p>Waiting</p>\n  {when "accepted", "rejected"}<p>Done</p>\n{/match}',
  },
  AFFECTS_TARGET: { title: '`affects x` takes a loaded value', why: '`affects` re-requests values bound with `x = await …` when the action succeeds; other values have nothing to re-request.' },
  AFFECTS_SYNTAX: { title: '`affects` syntax', why: 'List loaded values after the parameters: `action save() drop affects users, teams { … }`.' },
  NON_EMPTY_ARGS: { title: '`nonEmpty(x)` takes one value', why: '`nonEmpty(x)` is false for what JavaScript treats as false and for an empty array, as Glimmer\'s `{{#if}}` does.' },
  ARG_DEFAULT_SELF: { title: "An argument's default can't read the argument", why: 'The default is what the argument is when it is missing, so it has to come from somewhere else: another argument, a member, or a constant.' },
  // Warnings: likely bugs.
  ARG_COPY: {
    title: 'A source copies an argument once',
    why: '`source x := @y` takes @y when the component is created and never again, so the component shows stale data when the parent passes a new value. This is a common Ember bug.',
    bad: 'source status := @status',
    good: 'source status = @status   // follows @status; local writes hold until it changes',
  },
  UNHANDLED_ACTION_FAILURE: {
    title: "An action's failure is never shown",
    why: 'The action awaits something that can fail, but has no `catch` and nothing reads `failure(action)`, so a failure is only logged to the console and the user sees nothing.',
    bad: 'action save() { await trpc.save(form) }',
    good: 'action save() { await trpc.save(form) } catch (e) { toast.error(e.message) }\n// or show it: {#if failure(save)}<p>{failure(save).message}</p>{/if}',
  },
  SUBMIT_WITHOUT_POLICY: {
    title: 'A form can be submitted twice',
    why: 'A double click or Enter pressed twice runs the submit action twice. `drop` ignores submits while one is running.',
    bad: 'action save(form: FormData) { … }',
    good: 'action save(form: FormData) drop { … }',
  },
  EFFECT_WRITES_DEP: {
    title: 'An effect writes a value it reacts to',
    why: 'The write re-runs the effect, which writes again: a loop.',
    bad: 'effect (count) { count := count + 1 }',
  },
  RAW_GLIMMER: {
    title: 'Raw Glimmer (strict mode)',
    why: '`{{…}}` is passed to Glimmer as written; the checker only resolves names in it. Prefer .gx syntax where it exists.',
  },
  RAW_CLASS: {
    title: 'Raw class members (strict mode)',
    why: '`class { … }` is passed through as written; the checker does not look inside. Prefer sources, equations and actions where they fit.',
  },
  LOAD_ORDER: {
    title: 'A load entry reads only the entries above it',
    why: 'Entries are written in the order they can start. Reading one below would hide a dependency, so the plan could not tell what waits for what.',
    bad: 'load {\n  team = findRecord(\'team\', user.teamId)\n  user: User = findRecord(\'user\', params.user_id)\n}',
    good: 'load {\n  user: User = findRecord(\'user\', params.user_id)\n  team = findRecord(\'team\', user.teamId)   // waits for user\n}',
  },
  LOAD_READS_DEFER: {
    title: '`load` can\'t wait for `defer`',
    why: '`load` holds the page until it arrives; `defer` fills in after the page shows. A load entry reading a deferred one would make the page wait for it anyway.',
    bad: 'load { summary = findRecord(\'summary\', stats.id) }\ndefer { stats = findRecord(\'stats\', params.id) }',
    good: 'load {\n  stats = findRecord(\'stats\', params.id)\n  summary = findRecord(\'summary\', stats.id)\n}',
  },
  LOAD_REQUEST_IMPLIED: {
    title: 'In `load` and `defer`, the request is implied',
    why: 'Every entry without `await` is sent to the store with the abort signal and cache options added. Writing `request(…)` would hide that.',
    bad: "load { user = request(findRecord('user', params.id)) }",
    good: "load { user = findRecord('user', params.id) }",
  },
  AWAIT_WITHOUT_SIGNAL: {
    title: 'Pass `signal` to awaited calls',
    why: 'Leaving the route (or changing its params) aborts its loading. Requests get the signal automatically; for any other async call only the function itself can stop its work, so it needs the signal.',
    bad: 'defer { stats = await fetch(`/stats/${params.id}`) }',
    good: 'defer { stats = await fetch(`/stats/${params.id}`, { signal }) }',
  },
  PARAM_MISMATCH: {
    title: 'Params come from the URL',
    why: '`params { … }` narrows the types of `:segments` in the URL; a name that isn\'t a segment would never be set.',
    bad: "route Show url '/users/:id' (params { user_id: string })",
    good: "route Show url '/users/:user_id' (params { user_id: string })",
  },
  GUARD_WRITE: {
    title: 'Guards decide where to go',
    why: '`before` and `after` run on every transition into the route, including ones that are then abandoned. A write there would leave state behind for a page that never showed.',
    bad: 'before { visits := visits + 1 }',
    good: "before { if (!session.isAuthenticated) redirect('login') }",
  },
  LOCAL_SHADOWS_ELEMENT: {
    title: 'A block param hides an HTML element',
    why: 'Inside `as |p|`, Glimmer reads `<p>` as an invocation of `p`, not a paragraph.',
    bad: '{#each posts as |p|}<p>{p.title}</p>{/each}',
    good: '{#each posts as |post|}<p>{post.title}</p>{/each}',
  },
  LOAD_VALUE_IO: {
    title: 'An entry without a request is computed from what\'s loaded',
    why: 'An entry that doesn\'t start with a request builder is a plain value (from params, parent routes, or entries above). I/O there would get no abort signal and no cache options.',
    bad: "load { user = trpc.getUser(params.id) }",
    good: "load { user = await trpc.getUser(params.id, { signal }) }\n// or a value: child = parent('guard').children.find((c) => c.id === params.child_id)",
  },
  LOAD_CACHE_ON_VALUE: {
    title: '`fresh` and `background` are for requests',
    why: 'They set the store\'s cache options. A computed value or an awaited call has no cache to refresh.',
    bad: "load { child = fresh parent('guard').child }",
    good: "load { child = parent('guard').child }",
  },
  PARENT_NOT_ANCESTOR: {
    title: '`parent(name)` reads an ancestor route',
    why: 'Ancestors are always entered before their children, so their `load` values exist. Any other route\'s data may never have loaded.',
    bad: "// in guard.invites\nload { child = parent('guard.browse').child }",
    good: "// in guard.browse.profile\nload { child = parent('guard.browse').child }",
  },
  PARENT_NAME: {
    title: '`parent(…)` takes a route name',
    why: 'The name is checked against the route\'s ancestors and gives `parent(…)` its type, so it must be written out.',
    bad: 'load { x = parent(name).x }',
    good: "load { x = parent('users.show').x }",
  },
  LOAD_TYPE_REQUIRED: {
    title: 'Load and defer entries have types',
    why: 'A request\'s response isn\'t typed, so without an annotation the value is `any`, in the page and in every child route that reads it with `parent(…)`.',
    bad: "load { user = findRecord('user', params.user_id) }",
    good: "load { user: User = findRecord('user', params.user_id) }",
  },
  BLOCK_REMOVED: {
    title: '`{#loading}` and `{#errored}` are written `{#await}`',
    why: 'They did the same as `{#await}` with one fallback. One block, with each fallback named (`{else loading}`, `{else error as |e|}`), is one thing to learn and read. `gx fix` rewrites them.',
    bad: '{#errored}{#loading}<p>{user.name}</p>{else}<p>Loading…</p>{/loading}{else as |e|}<p>{e.message}</p>{/errored}',
    good: '{#await}<p>{user.name}</p>{else loading}<p>Loading…</p>{else error as |e|}<p>{e.message}</p>{/await}',
  },
  ROUTE_NAME: {
    title: 'Navigation names a route that exists',
    why: 'A route name is a string, so a typo only shows up when someone clicks the link. Names are checked against the app\'s `route` files.',
    bad: "<Link @route=\"guard.brwose\">Browse</Link>",
    good: "<Link @route=\"guard.browse\" @params={child_id: child.id}>Browse</Link>",
  },
  ROUTE_ARGS: {
    title: 'Routes take their params by name',
    why: 'Positional models break silently when a route gains a param or they\'re passed in the wrong order. By name, each one is checked against the route\'s URL, its parents\' included, and query params against its `query { … }`.',
    bad: "navigate('guard.browse.profile', child.id, profile.id)",
    good: "navigate('guard.browse.profile', { child_id: child.id, profile_id: profile.id })",
  },
  LINK_ARGS: {
    title: '`<Link>` takes `@route`, `@params`, `@query` and `@prefetch`',
    why: '`<Link>` is `<LinkTo>` with params by name and prefetching: it needs the route to link to.',
    bad: '<Link>Home</Link>',
    good: '<Link @route="index">Home</Link>',
  },
};

export function explain(code: string): string | null {
  const info = CODES[code];
  if (!info) return null;
  const lines = [`${code}: ${info.title}`, '', info.why];
  if (info.bad) lines.push('', 'Refused:', ...info.bad.split('\n').map((l) => `  ${l}`));
  if (info.good) lines.push('', 'Instead:', ...info.good.split('\n').map((l) => `  ${l}`));
  return lines.join('\n');
}
