```ts
import { compile, formatDiagnostic } from '@emberscript/compiler';

const { ok, code, diagnostics } = compile(source, { target: 'gts' });
for (const d of diagnostics) console.error(formatDiagnostic(d, source, 'app.gx'));
```

There are two targets:

- **`gts`** (the default) emits an idiomatic `.gts` module for an Ember build.
- **`runtime`** emits plain JavaScript whose templates are compiled in the browser with `@ember/template-compiler/runtime`. Its imports are rewritten to `__require(…)` calls and its exports are assigned to `__exports`. The playground runs the `runtime` target.
