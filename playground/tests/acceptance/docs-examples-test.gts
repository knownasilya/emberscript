import { module, test } from 'qunit';
import { render, settled } from '@ember/test-helpers';
import { setupRenderingTest } from 'ember-qunit';
import { renderComponent } from '@ember/renderer';
import { PAGES } from 'playground/lib/docs';
import { runsInPlayground } from 'playground/lib/share';
import { runGx } from 'playground/lib/run-gx';
import { mock } from 'playground/lib/mock-api';

// Every example in the docs with an "Open in playground" link must run
// there: compile for the browser, pick a component, and render without
// throwing.
const examples = PAGES.flatMap((page) =>
  [...page.markdown.matchAll(/^```(gx[^\n]*)\n([\s\S]*?)^```/gm)]
    .filter((m) => runsInPlayground(m[2]!, page, m[1]))
    .map((m, i) => ({ name: `${page.section}/${page.slug} #${i + 1}`, code: m[2]! })),
);

module('Acceptance | docs examples run in the playground', function (hooks) {
  setupRenderingTest(hooks);

  hooks.beforeEach(function () {
    mock.reset();
    mock.latency = 0;
    mock.failAll = false;
  });

  test('there are examples to run', function (assert) {
    assert.ok(examples.length >= 4, `${examples.length} examples`);
  });

  for (const ex of examples) {
    test(ex.name, async function (assert) {
      const r = runGx(ex.code);
      const problems = r.diagnostics.filter((d) => d.severity === 'error').map((d) => `${d.code} ${d.message}`);
      assert.deepEqual(problems, [], 'compiles for the browser');
      assert.strictEqual(r.error, null, 'has a component to render');
      if (!r.component) return;
      await render(<template><div id="example"></div></template>);
      const errors: string[] = [];
      const onError = (e: ErrorEvent | PromiseRejectionEvent) => errors.push(String('reason' in e ? e.reason : e.error ?? e.message));
      window.addEventListener('error', onError);
      window.addEventListener('unhandledrejection', onError);
      let result: { destroy(): void } | null = null;
      try {
        result = renderComponent(r.component as object, { into: document.querySelector('#example')!, owner: this.owner });
        await settled();
      } catch (e) {
        errors.push(e instanceof Error ? e.message : String(e));
      } finally {
        window.removeEventListener('error', onError);
        window.removeEventListener('unhandledrejection', onError);
        result?.destroy();
      }
      assert.deepEqual(errors, [], 'renders without an error');
    });
  }
});
