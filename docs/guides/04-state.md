# State

Three kinds of value make up a component: sources you write, equations that are always true, and loaded data (the next guide).

## Sources

```gx
source count := 0
source draft: string := ''
```

A source is state you write. It compiles to a `@tracked` field. You write it with `:=`, and only inside actions, event handlers and effects:

```gx
<button {on "click" () => { count := count + 1 }}>+</button>
```

You write a source by giving it a whole new value, for example `items := [...items, item]` or `form := { ...form, name }`. Writing part of a source (`items[0] := …`) is refused, because only the source itself is tracked.

**Linked sources.** `source status = @status` (with `=` rather than `:=`) is a source that follows a value: it starts as `@status`, a write holds until `@status` changes, and then it follows `@status` again. Use it for local edits of something passed in, instead of copying arguments into state in a constructor:

```gx
source membership: Status | null = @profile?.membershipStatus ?? null
```

## Equations

```gx
double = count * 2
visible = showDone ? todos : todos.filter((t) => !t.done)
```

An equation is always true. It compiles to a `@cached` getter that recomputes when what it read changes. You cannot write to an equation. Equations cannot do I/O, and cannot depend on themselves, directly or through other equations.

## Cells and resources

These follow [ember-resources](https://github.com/NullVoxPopuli/ember-resources). A `source` at the top level of a file is a **cell**: one value shared by every component that reads it, in this module or any module that imports it. It follows the same rules as a component's sources: write it with `:=`, only in actions, handlers and effects, and write the whole value.

```gx
export source hour12 := false      // a cell; `import { hour12 } from './clock.gx'` shares it
```

A **resource** is a component without a template. It has sources, equations, effects and services like a component, and it computes a `value`. A component reads it with `use`:

```gx
export source hour12 := false

export resource Clock(@locale: string, @zone: string) {
  source now := new Date()
  effect () {
    const id = setInterval(() => { now := new Date() }, 1000)
    return () => clearInterval(id)
  }
  value = now.toLocaleTimeString(@locale, { hour12, timeZone: @zone })
}

component CityTime(@city: string, @zone: string) {
  time = use(Clock, { locale: 'en-GB', zone: @zone })
  <template><li>{@city} {time}</li></template>
}

export default component WorldClock() {
  <template>
    <label><input type="checkbox" {bind hour12} /> 12-hour</label>
    <ul>
      <CityTime @city="London" @zone="Europe/London" />
      <CityTime @city="New York" @zone="America/New_York" />
      <CityTime @city="Tokyo" @zone="Asia/Tokyo" />
    </ul>
  </template>
}
```

- **Lifetime.** The resource is created the first time the component reads it and destroyed with the component, so its effects' cleanups run then: remove a `CityTime` and its timer stops.
- **Arguments stay live.** `use` passes its arguments as a function, so `@zone` changing updates the resource without re-creating it.
- **Owner.** A resource has the component's owner, so `service` members and `request(…)` work inside it.
- **Checks.** A resource without a `value` is refused (`RESOURCE_VALUE`), as is one with a template (`RESOURCE_TEMPLATE`).

`resource` compiles to a class extending `Resource` from `@emberscript/runtime`, and `use(R, args)` to `use(this, key, R, () => args)`, which keeps one instance per component and call site. See [`examples/resources.gx`](../../examples/resources.gx).

## Effects

```gx
effect (running) {
  if (!running) return
  const id = setInterval(() => { now := new Date() }, 1000)
  return () => clearInterval(id)
}
```

An effect runs after rendering: once on first render, then whenever one of the listed values changes. If it returns a function, that function runs before the next run and when the component is destroyed. Reach for an effect last; most things are equations or actions.
