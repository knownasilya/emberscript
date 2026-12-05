# Introduction

In Ember you already work with signals. `@tracked` fields are sources, getters (`@cached` or not) are derivations, and actions write sources. WarpDrive adds requests, whose state (pending, fulfilled or rejected) is reactive too. These rules mostly live in convention and code review:

- **Write only sources.** Writing to a getter, an argument or a cached request is a bug.
- **Derive, don't sync.** A derived value should be an expression that is always true, not a field you keep up to date.
- **No side effects while rendering.** Loading and saving happen in actions, or in requests the template reads.
- **Handle async in the template.** Anything that reads loading data has to account for both the pending and the failed state.

EmberScript makes these rules part of the language. **Sources** are written with `:=`, only in actions and event handlers. **Equations** (`x = …`) are always true, and the compiler refuses to write them. **Async data** is declared with `x = await request(…)`. The checker then follows every read of `x`, including reads through equations that depend on it, and requires each to sit inside an `{#await}` block that handles loading and failure (or the failure to be handled by a `catch`).

The output is plain Ember, with no new runtime model. A source becomes a `@tracked` field, an equation becomes a `@cached` getter, an `await` becomes a WarpDrive request with `getRequestState`, and the view becomes a `<template>`. You can read the output, commit it, and mix compiled components with hand-written ones.

## Design principles

New syntax is judged by these, in order:

- **Say what, not how.** Prefer a declaration the compiler turns into the right Ember code (`load { user = findRecord(…) }`) over a pattern people have to remember (a `model()` hook with `Promise.all`, an `AbortController` and a `try`/`catch`).
- **Make the mistake impossible, or a named error.** Safe defaults (every route request carries an abort signal) beat a lint rule; a lint rule beats a convention.
- **Every error says how to fix it.** Each diagnostic has a code, a reason and a fixed example (`gx explain CODE`), so an agent can correct its own output without guessing.
- **The output is ordinary Ember.** Readable, typed by Glint, and mixable with hand-written code.
