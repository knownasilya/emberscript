import Component from '@glimmer/component';
import { on } from '@ember/modifier';
import { concat, fn } from '@ember/helper';
import { mock } from 'playground/lib/mock-api';

const pick = (e: Event) => Number((e.target as HTMLInputElement).value);

export default class MockPanel extends Component {
  mock = mock;

  setLatency = (e: Event) => {
    mock.latency = pick(e);
  };
  toggle = (key: 'failNext' | 'failAll') => {
    mock[key] = !mock[key];
  };
  reset = () => mock.reset();

  <template>
    <section class="mock" aria-label="Mock API">
      <header>
        <h2>Mock API</h2>
        <span class="muted">answers <code>store.request()</code> in place of a server</span>
      </header>
      <div class="mock-controls">
        <label>
          Latency
          <input type="range" min="0" max="3000" step="100" value={{this.mock.latency}} {{on "input" this.setLatency}} />
          <output>{{this.mock.latency}} ms</output>
        </label>
        <label><input type="checkbox" checked={{this.mock.failNext}} {{on "change" (fn this.toggle "failNext")}} /> Fail the next request</label>
        <label><input type="checkbox" checked={{this.mock.failAll}} {{on "change" (fn this.toggle "failAll")}} /> Fail every request</label>
        <button type="button" class="link" {{on "click" this.reset}}>Reset data</button>
      </div>
      <ol class="mock-log">
        {{#each this.mock.log key="id" as |entry|}}
          <li class="log-{{entry.status}}">
            <span class="op">{{entry.op}}</span>
            <code>{{entry.method}} {{entry.url}}</code>
            <span class="ms">{{if entry.ms (concat entry.ms " ms") "…"}}{{if (eq entry.status "aborted") " · aborted"}}</span>
          </li>
        {{else}}
          <li class="muted">No requests yet.</li>
        {{/each}}
      </ol>
    </section>
  </template>
}
