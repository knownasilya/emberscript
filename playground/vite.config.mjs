import { defineConfig } from 'vite';
import { extensions, classicEmberSupport, ember } from '@embroider/vite';
import { babel } from '@rollup/plugin-babel';
import { scopedCSS } from 'ember-scoped-css/vite';

// ember-scoped-css uses RegExp.escape, which Node gained in v24.
RegExp.escape ??= (s) => s.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');

export default defineConfig({
  plugins: [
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
