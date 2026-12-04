// Compiled from ../site/index.gx by EmberScript. Do not edit.
import { cached } from '@glimmer/tracking';
import { truthy } from '@emberscript/runtime';
import Component from '@glimmer/component';

import { LinkTo } from '@ember/routing';

import { compile } from '@emberscript/compiler';

import Counter from 'playground/components/compiled/counter';

import counterSource from '../../../examples/counter.gx?raw';

const REPO = 'https://github.com/knownasilya/emberscript';

interface Mistake {
  title: string
  code: string
  expect: string
}

const MISTAKES: Mistake[] = [
  {
    title: 'Writing state while rendering',
    code: "source count := 1\ndoubled = (count := count * 2)\n<template>{doubled}</template>",
    expect: 'WRITE_OUTSIDE_ACTION',
  },
  {
    title: 'Reading data before it has loaded',
    code: "user = await fetch(`/users/1`).then((r) => r.json())\n<template><h2>{user.name}</h2></template>",
    expect: 'ASYNC_OUTSIDE_LOADING_BOUNDARY',
  },
  {
    title: 'Copying an argument once',
    code: "source status := @status\n<template>{status}</template>",
    expect: 'ARG_COPY',
  },
  {
    title: 'A form that submits twice',
    code: "action save(form: FormData) {\n  await fetch('/save', { method: 'POST', body: form })\n} catch {}\n<template><form {on \"submit\" save}></form></template>",
    expect: 'SUBMIT_WITHOUT_POLICY',
  },
];

function check(m: Mistake) {
  const body = m.code.split('\n').map((l) => '  ' + l).join('\n')
  const result = compile(`export default component Example(@status: string) {\n${body}\n}\n`)
  const found = result.diagnostics.find((d) => d.code === m.expect) ?? result.diagnostics[0]
  const message = found ? found.message : 'no problems'
  // `code` in a message becomes <code>: odd-numbered parts.
  const parts = message.split('`').map((text, i) => ({ text, code: i % 2 === 1 }))
  return { ...m, parts, severity: found ? found.severity : 'ok' }
}

interface Feature {
  title: string
  text: string
  code: string
}

const FEATURES: Feature[] = [
  {
    title: 'Sources and equations',
    text: 'State is a source, written with :=. Everything derived from it is an equation, recomputed only when what it reads changes.',
    code: "source qty := 1\ntotal = price * qty",
  },
  {
    title: 'Loading data',
    text: 'await is a value with loading and error states. The checker makes sure the view handles both.',
    code: "user = await request(findRecord('user', @id))\n\n{#await}\n  <h2>{user.name}</h2>\n{else loading}\n  <p>Loading…</p>\n{/await}",
  },
  {
    title: 'Actions that behave',
    text: 'Concurrency is one word. Optimistic updates are guess, undone if the action fails. affects re-requests what changed.',
    code: "action save() drop affects todos {\n  guess todos := [...todos, draft]\n  await create('todo', draft)\n}",
  },
  {
    title: 'Forms without boilerplate',
    text: '{bind x} keeps a field and a source in sync, for text, checkboxes, radios, numbers and selects.',
    code: "<input {bind name} />\n<select {bind plan}>…</select>",
  },
  {
    title: 'Every state, checked',
    text: '{#match} renders one branch per value of a union, and TypeScript reports a missing one.',
    code: "{#match status}\n  {when 'sending'}<p>Sending…</p>\n  {when 'sent'}<p>Done</p>\n{/match}",
  },
  {
    title: 'State machines and resources',
    text: 'XState machines and ember-resources-style resources are part of the language, with their lifetimes tied to the component.',
    code: "machine flow = { … }\ntime = use(Clock, { zone: @zone })",
  },
];

const SETUP = "// vite.config.mjs\nimport { emberscript } from '@emberscript/compiler/vite'\n\nplugins: [emberscript(), classicEmberSupport(), ember(), babel({ … })]";

const TOOLS = [
  { name: 'gx check', text: 'Errors with a code and a fix; --json for editors and agents.' },
  { name: 'gx fix', text: 'Applies the fixes that have one right answer.' },
  { name: 'gx fmt', text: 'Formats .gx files, and leaves alone any it would change.' },
  { name: 'gx from-gts', text: 'Converts existing Glimmer components.' },
  { name: 'Glint', text: 'Imports of .gx files are typed from their real signatures.' },
  { name: 'Source maps', text: 'Stack traces and breakpoints land on .gx lines.' },
];

export interface HomeSignature {
  Args: {};
}

export default class Home extends Component<HomeSignature> {
  @cached get checks() {
    return MISTAKES.map(check);
  }

  <template>
    <div class="home">
      <header class="top">
        <span class="logo">EmberScript</span>
        <nav>
          <LinkTo @route="docs">Docs</LinkTo>
          <LinkTo @route="playground">Playground</LinkTo>
          <LinkTo @route="compiled">Examples</LinkTo>
          <a href={{REPO}}>GitHub</a>
        </nav>
      </header>

      <section class="hero">
        <h1>Ember components, <em>without the reactivity bugs.</em></h1>
        <p class="lede">
          EmberScript is a small language for Ember components. It compiles to the
          .gts you would write by hand, and its checker refuses the mistakes that
          usually ship: writes during render, data read before it has loaded,
          arguments that go stale, forms that submit twice.
        </p>
        <div class="ctas">
          <LinkTo @route="playground" class="button primary">Try it in the browser</LinkTo>
          <a class="button" href="{{REPO}}#readme">Read the docs</a>
        </div>
      </section>

      <section class="demo">
        <div class="pane">
          <div class="pane-label">counter.gx</div>
          <pre class="source">{{counterSource}}</pre>
        </div>
        <div class="pane live preview-surface">
          <div class="pane-label">Running, compiled to Ember</div>
          <Counter />
        </div>
      </section>

      <section class="band">
        <h2>The checker</h2>
        <p class="section-lede">
          These are run through the compiler in your browser right now. Every
          message has a code, and <code>gx explain CODE</code> says why it exists.
        </p>
        <div class="checks">
          {{#each this.checks as |c|}}
            <article class="check">
              <h3>{{c.title}}</h3>
              <pre>{{c.code}}</pre>
              <p class="verdict {{c.severity}}"><strong>{{c.expect}}</strong> {{#each c.parts as |p|}}{{#if (truthy p.code)}}<code>{{p.text}}</code>{{else}}{{p.text}}{{/if}}{{/each}}</p>
            </article>
          {{/each}}
        </div>
      </section>

      <section class="band">
        <h2>What you write</h2>
        <div class="features">
          {{#each FEATURES as |f|}}
            <article class="feature">
              <h3>{{f.title}}</h3>
              <p>{{f.text}}</p>
              <pre>{{f.code}}</pre>
            </article>
          {{/each}}
        </div>
      </section>

      <section class="setup band">
        <div>
          <h2>In your app</h2>
          <p class="section-lede">
            Add the Vite plugin and import .gx files like any component. The output
            is ordinary Ember: @tracked, @cached, Glimmer templates and WarpDrive.
          </p>
          <pre>{{SETUP}}</pre>
        </div>
        <ul class="tools">
          {{#each TOOLS as |t|}}
            <li><code>{{t.name}}</code> {{t.text}}</li>
          {{/each}}
        </ul>
      </section>

      <footer>
        <span>EmberScript · MIT</span>
        <a href={{REPO}}>GitHub</a>
        <LinkTo @route="docs">Docs</LinkTo>
        <LinkTo @route="playground">Playground</LinkTo>
        <LinkTo @route="demo">Routing demo</LinkTo>
      </footer>
    </div>
    <style scoped>
      .home { max-width: 1040px; margin: 0 auto; padding: 0 24px 48px; font-family: var(--sans); color: var(--fg); }
      .top { display: flex; align-items: center; justify-content: space-between; padding: 18px 0; }
      .logo { font-weight: 700; letter-spacing: -0.01em; }
      .top nav { display: flex; gap: 20px; font-size: 14px; }
      /* <LinkTo> renders its own <a>, which scoped styles don't reach: :global. */
      .home :global(a) { color: var(--fg); text-decoration: none; }
      .home :global(a:hover) { color: var(--accent); }
      .hero { padding: 56px 0 40px; max-width: 760px; }
      h1 { font-size: clamp(32px, 5vw, 52px); line-height: 1.08; letter-spacing: -0.025em; margin: 0 0 20px; }
      h1 em { font-style: normal; color: var(--accent); }
      .lede { font-size: 18px; line-height: 1.6; color: var(--muted); margin: 0 0 28px; }
      .ctas { display: flex; gap: 12px; flex-wrap: wrap; }
      .button { display: inline-block; padding: 10px 18px; border-radius: 8px; border: 1px solid var(--border); font-weight: 600; font-size: 15px; }
      .ctas :global(a.primary), .ctas :global(a.primary:hover) { background: var(--accent); border-color: var(--accent); color: #fff; }
      .ctas :global(a.primary:hover) { filter: brightness(1.05); }
      section { padding: 40px 0; }
      .band { border-top: 1px solid var(--border); }
      h2 { font-size: 26px; letter-spacing: -0.015em; margin: 0 0 8px; }
      h3 { font-size: 16px; margin: 0 0 8px; }
      .section-lede { color: var(--muted); max-width: 680px; line-height: 1.6; margin: 0 0 24px; }
      pre { margin: 0; padding: 14px 16px; background: var(--editor-bg); border: 1px solid var(--border); border-radius: 8px; font: 13px/1.55 var(--mono); white-space: pre-wrap; overflow-wrap: anywhere; }
      code { font: 13px var(--mono); }
      .demo { display: grid; grid-template-columns: 3fr 2fr; gap: 16px; padding-top: 0; align-items: start; }
      .pane { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
      .pane-label { font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); }
      .live { padding: 20px; border: 1px solid var(--border); border-radius: 8px; background: var(--panel); }
      .live .pane-label { margin: -6px 0 8px; }
      .checks { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
      .check { border: 1px solid var(--border); border-radius: 10px; padding: 16px; background: var(--panel); display: flex; flex-direction: column; gap: 10px; min-width: 0; }
      .verdict { margin: 0; font-size: 14px; line-height: 1.5; }
      .verdict code { font-size: 12.5px; }
      .verdict strong { font: 600 12px var(--mono); padding: 1px 6px; border-radius: 4px; margin-right: 6px; }
      .verdict.error strong { background: var(--error-soft); color: var(--error); }
      .verdict.warning strong { border: 1px solid var(--warn); color: var(--warn); }
      .features { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
      .feature { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
      .feature p { margin: 0 0 6px; color: var(--muted); line-height: 1.55; font-size: 14px; }
      .setup { display: grid; grid-template-columns: 3fr 2fr; gap: 32px; align-items: start; }
      .tools { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 12px; font-size: 14px; color: var(--muted); line-height: 1.5; }
      .tools code { display: block; color: var(--fg); font-weight: 600; margin-bottom: 2px; }
      footer { display: flex; gap: 20px; flex-wrap: wrap; padding-top: 24px; border-top: 1px solid var(--border); font-size: 13px; color: var(--muted); }
      footer span { margin-right: auto; }
      @media (max-width: 860px) {
        .demo, .setup, .checks { grid-template-columns: minmax(0, 1fr); }
        .features { grid-template-columns: minmax(0, 1fr); }
        .hero { padding: 32px 0 24px; }
      }
    </style>
  </template>
}
