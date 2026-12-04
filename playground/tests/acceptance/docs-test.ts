import { module, test } from 'qunit';
import { click, currentURL, visit } from '@ember/test-helpers';
import { setupApplicationTest } from 'ember-qunit';

// The docs site (playground/app/routes/docs*.gx): the repository's markdown,
// rendered by route files.
module('Acceptance | docs', function (hooks) {
  setupApplicationTest(hooks);

  test('/docs lists every section', async function (assert) {
    await visit('/docs');
    assert.dom('main h1').hasText('EmberScript docs');
    assert.dom('aside').includesText('Guides');
    assert.dom('aside').includesText('Reference');
    assert.dom('aside').includesText('Design notes');
    assert.dom('aside').includesText('Writing with AI agents');
  });

  test('a guide renders with headings, a table of contents and highlighted code', async function (assert) {
    await visit('/docs/guides/routes');
    assert.dom('.markdown h1').hasText('Routes');
    assert.dom('.markdown h2#where-route-files-live').exists();
    assert.dom('.toc a[href="#load-and-defer"]').exists();
    assert.dom('.markdown pre .syn-keyword').exists();
    // Links between the repository's markdown files stay on the site.
    await visit('/docs/guides/agents');
    assert.dom('.markdown a[href="/docs/reference/syntax"]').exists();
  });

  test('previous and next links move between guides', async function (assert) {
    await visit('/docs/guides/components');
    await click('nav[aria-label="Guides"] a.next');
    assert.strictEqual(currentURL(), '/docs/guides/state');
    assert.dom('.markdown h1').hasText('State');
  });

  test('an unknown page is a 404', async function (assert) {
    await visit('/docs/guides/no-such-guide');
    assert.dom('main h1').hasText('Page not found');
    assert.dom('main').includesText('There is no docs page here.');
  });

  test('the codes page is generated from the checker', async function (assert) {
    await visit('/docs/reference/codes');
    assert.dom('.markdown h1').hasText('Checker codes');
    assert.dom('.markdown h3#write_outside_action').exists();
    assert.dom('.markdown').includesText('LOAD_TYPE_REQUIRED');
  });

  test('design notes carry a banner', async function (assert) {
    await visit('/docs/design/routes');
    assert.dom('main').includesText('Design note.');
  });
});
