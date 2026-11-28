# EmberScript playground

An Ember + Vite app for trying `.gx` code in the browser:

- **Editor:** CodeMirror, with the checker's problems shown inline.
- **Preview:** the code compiled to the `runtime` target and rendered with `renderComponent`.
- **`.gts` / Runtime JS:** the two compiler outputs.
- **Mock API:** a WarpDrive request handler with an in-memory JSON:API database ([`app/lib/mock-api.ts`](app/lib/mock-api.ts)). You can set its latency and make requests fail.

`/compiled` renders the examples compiled ahead of time by `gx compile` (`app/components/compiled/`, regenerated with `npm run compile-examples` from the repository root).

From the repository root:

```bash
npm install
```

```bash
npm run build
```

```bash
npm start
```
