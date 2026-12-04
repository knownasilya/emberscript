import { module, test } from 'qunit';
import { click, currentURL, triggerEvent, visit, waitUntil } from '@ember/test-helpers';
import { setupApplicationTest } from 'ember-qunit';
import { mock } from 'playground/lib/mock-api';
import type RouterService from '@ember/routing/router-service';

// The guard example (playground/app/routes/guard*.gx): `route` files with load/defer,
// parent(), notFound() and abort signals.
module('Acceptance | guard routes', function (hooks) {
  setupApplicationTest(hooks);

  hooks.beforeEach(function () {
    mock.reset();
    mock.latency = 5;
    mock.failAll = false;
  });

  test('a parent loads once; children read it with parent()', async function (assert) {
    await visit('/guard');
    assert.dom('main li').exists({ count: 2 });
    await click('main li:first-child a');
    assert.strictEqual(currentURL(), '/guard/browse/c1');
    assert.dom('main h2').hasText('Candidates for Miriam');
    assert.dom('main').includesText("You've suggested 1 so far");
    const profileLoads = mock.log.filter((e) => e.url.startsWith('/profiles?guardian'));
    assert.strictEqual(profileLoads.length, 1, 'the children were requested once');
  });

  test('suggesting a candidate', async function (assert) {
    await visit('/guard/browse/c1/profile/p3');
    assert.dom('main h3').hasText('Josiah, 24');
    assert.dom('main dt').hasText('Who has shaped your faith most?');
    await click('main button');
    assert.dom('main').includesText('Suggested to Miriam.');
  });

  test('a child who is not yours, or a missing candidate, is a 404', async function (assert) {
    await visit('/guard/browse/nobody');
    assert.dom('main').includesText('That profile is not under your care.');
    await visit('/guard/browse/c1/profile/zzz');
    assert.dom('main').includesText("That candidate doesn't exist.");
  });

  test('leaving before the data arrives aborts its requests', async function (assert) {
    await visit('/guard/browse/c1');
    mock.latency = 200;
    const router = this.owner.lookup('service:router') as RouterService;
    void router.transitionTo('guard.browse.profile', 'p2').catch(() => {});
    await new Promise((r) => setTimeout(r, 50));
    await visit('/guard/invites');
    const aborted = mock.log.filter((e) => e.status === 'aborted').map((e) => e.url);
    assert.ok(aborted.includes('/profiles/p2'), `aborted: ${aborted.join(', ')}`);
    assert.dom('main h2').hasText('Pending invites');
  });

  test('<Link> prefetches the route it points to', async function (assert) {
    await visit('/guard/browse/c1');
    const loads = () => mock.log.filter((e) => e.url === '/profiles/p3');
    assert.strictEqual(loads().length, 0);
    // Focus (or resting the pointer on it) sends the route's cacheable requests.
    const link = [...document.querySelectorAll('main li a')].find((a) => a.textContent === 'Josiah')!;
    await triggerEvent(link, 'focusin');
    await waitUntil(() => loads().some((e) => e.status === 'ok'));
    assert.ok(mock.log.some((e) => e.url.startsWith('/questions')), 'deferred requests are prefetched too');
    assert.notOk(mock.log.some((e) => e.url.startsWith('/suggestions?') && e.url.includes('candidate=p3')), '`fresh` requests wait for the visit');
    await click(link);
    assert.strictEqual(currentURL(), '/guard/browse/c1/profile/p3');
    assert.dom('main h3').hasText('Josiah, 24');
    assert.strictEqual(loads().length, 1, `the visit used the prefetched profile: ${JSON.stringify(mock.log.map((e) => [e.url, e.status]))}`);
  });
});
