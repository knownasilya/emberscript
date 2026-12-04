import { defineConfig } from 'vite';
import { extensions, classicEmberSupport, ember } from '@embroider/vite';
import { babel } from '@rollup/plugin-babel';
import { scopedCSS } from 'ember-scoped-css/vite';
import { emberscript } from '@emberscript/compiler/vite';

// ember-scoped-css uses RegExp.escape, which Node gained in v24.
RegExp.escape ??= (s) => s.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');

export default defineConfig({
  plugins: [
    // Compiles imported .gx files, and mirrors the routing example's route
    // templates into app/templates.
    emberscript({
      mirror: [
        { from: '../examples/routing', to: 'app/templates' },
        // `route` files live in app/routes: each writes its page to
        // app/templates, its class next to it, and the route map.
        { from: 'app/routes', to: 'app/templates' },
        // The homepage, app/site/index.gx → app/templates/index.gts.
        { from: 'app/site', to: 'app/templates' },
      ],
    }),
    scopedCSS(),
    classicEmberSupport(),
    ember(),
    // extra plugins here
    babel({
      babelHelpers: 'runtime',
      extensions,
    }),
  ],
});
