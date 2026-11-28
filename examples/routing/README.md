# Routing example

Route templates written in EmberScript. The files mirror Ember's `app/templates`
layout, and `gx compile examples/routing --out app/templates` puts each one where
Ember looks for it:

| File | Route | URL |
| --- | --- | --- |
| `demo.gx` | `demo` (the layout, with `{outlet}`) | `/demo` |
| `demo/index.gx` | `demo.index` | `/demo` |
| `demo/posts.gx` | `demo.posts` | `/demo/posts` |
| `demo/post.gx` | `demo.post` | `/demo/posts/:post_id` |

The routes themselves are ordinary Ember: `Router.map` in
[`playground/app/router.ts`](../../playground/app/router.ts), and a one-line
`model()` hook in [`playground/app/routes/demo/post.ts`](../../playground/app/routes/demo/post.ts).
A route template is a component: it gets the route's model as `@model`, and loads
its own data with `await request(…)`.

The playground runs this at `/demo`. Its Vite config mirrors these files into
`app/templates` with the EmberScript plugin
(`emberscript({ mirror: [{ from: '../examples/routing', to: 'app/templates' }] })`),
so editing a `.gx` file here updates the running app.
