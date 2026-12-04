| `.gx` | `.gts` |
| --- | --- |
| `source x := 0` | `@tracked x = 0;` |
| `x = a + b` | `@cached get x() { return this.a + this.b; }` |
| `x = await request(r)` | `@service store`. A `@cached` getter returns `store.request(r)`, and `getRequestState` (via `@emberscript/runtime`) exposes its state; `get x()` returns the `data` |
| `refresh(x)` | Bumps a `@tracked` version, which re-sends the request with `cacheOptions.reload` |
| `action f() {}` | `f = __action(this, "f", async (__t) => {});` |
| `guess x := v` / `guess r.f := v` | `__t.source(…)` / `__t.binding(…)` / `__t.field(…)` on the action's transaction |
| `pending(f)` / `failure(f)` | tracked action state from `@emberscript/runtime` |
| `machine m = { … }` | `m = __machine(this, createMachine({ … }))`: an XState actor with tracked snapshots |
| `<style>` | `<style scoped>` (ember-scoped-css) |
| `x := v` | `this.x = v` |
| `@a` | `this.args.a` in code, `@a` in the template |
| `loading` / `errored` | `{{#if}}` over getters combining the request states read inside the boundary |
| complex template expressions | Generated getters (`__e1`), or helpers taking the block's locals (`(this.__e2 todo)`) |

For example, [`examples/counter.gx`](../../examples/counter.gx) compiles to:

```gts
import { tracked, cached } from '@glimmer/tracking';
import { on } from '@ember/modifier';
import Component from '@glimmer/component';

interface CounterSignature {
  Args: {};
}

export default class Counter extends Component<CounterSignature> {
  @tracked count: number = 0;

  @cached get double() {
    return this.count * 2;
  }

  @cached get parity() {
    return this.count % 2 === 0 ? 'even' : 'odd';
  }

  __e1 = () => { this.count = this.count - 1 };

  __e2 = () => { this.count = this.count + 1 };

  get __e3() {
    return !!(this.count > 5);
  }

  <template>
    <div class="counter">
      <button {{on "click" this.__e1}}>-</button>
      <output>{{this.count}}</output>
      <button {{on "click" this.__e2}}>+</button>
      <p>Double is {{this.double}}, and {{this.count}} is {{this.parity}}.</p>
      {{#if this.__e3}}
        <p class="warning">That's a lot of clicking.</p>
      {{/if}}
    </div>
  </template>
}

```

See [docs/design.md](../design.md) for the mapping in more detail, including how async values chain.
