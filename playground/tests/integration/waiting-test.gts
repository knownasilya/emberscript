import { module, test } from 'qunit';
import { setupRenderingTest } from 'ember-qunit';
import { click, fillIn, render } from '@ember/test-helpers';
import Waiting from './waiting.gx';

// `await settled()` (and every test helper) has to wait for EmberScript's
// async work, or rendering tests are flaky.
module('Integration | EmberScript waits for settled()', function (hooks) {
  setupRenderingTest(hooks);

  test('loaded values', async function (assert) {
    await render(<template><Waiting /></template>);
    assert.dom('[data-test-greeting]').hasText('hello');
  });

  test('actions, including sleep and awaited promises', async function (assert) {
    await render(<template><Waiting /></template>);
    await click('button');
    assert.dom('[data-test-status]').hasText('done');
  });

  test('debounced values', async function (assert) {
    await render(<template><Waiting /></template>);
    await fillIn('input', 'abc');
    assert.dom('[data-test-shown]').hasText('abc');
  });
});
