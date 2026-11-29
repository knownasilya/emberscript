// Renders the examples as compiled ahead of time by `gx compile` (the `.gts`
// target), as a check that the build-time output works in a real Ember app.
// `npm run compile-examples` regenerates app/components/compiled/.
import Counter from 'playground/components/compiled/counter';
import Components from 'playground/components/compiled/components';
import Profile from 'playground/components/compiled/profile';
import Todos from 'playground/components/compiled/todos';
import Clock from 'playground/components/compiled/clock';
import WorldClock from 'playground/components/compiled/resources';
import SignupForm from 'playground/components/compiled/forms';
import Feedback from 'playground/components/compiled/feedback';
import EmberFeatures from 'playground/components/compiled/ember-features';
import PluginDemo from 'playground/components/plugin-demo.gx';

<template>
  <div class="compiled-page preview-surface">
    <h1>Compiled ahead of time</h1>
    <p class="muted">These components were compiled from <code>examples/*.gx</code> to <code>.gts</code> by <code>gx compile</code> and built by Vite like any other component.</p>
    <section data-example="counter"><h2>Counter</h2><Counter /></section>
    <section data-example="components"><h2>Components</h2><Components /></section>
    <section data-example="profile"><h2>Profile</h2><Profile /></section>
    <section data-example="todos"><h2>Todos</h2><Todos /></section>
    <section data-example="clock"><h2>Clock</h2><Clock /></section>
    <section data-example="resources"><h2>Cells and resources</h2><WorldClock /></section>
    <section data-example="forms"><h2>Forms</h2><SignupForm /></section>
    <section data-example="feedback"><h2>Feedback (XState)</h2><Feedback /></section>
    <section data-example="ember-features"><h2>Ember features</h2><EmberFeatures /></section>
    <section data-example="plugin"><h2>Imported as .gx through the Vite plugin</h2><PluginDemo @greeting="Hello from a .gx file." /></section>
  </div>
</template>
