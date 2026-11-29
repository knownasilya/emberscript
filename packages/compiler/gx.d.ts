// Fallback types for importing `.gx` files (with the Vite plugin) from
// TypeScript: used only for files with no generated types in `.gx-types/`
// (see `gx types` and the plugin's `types` option), which carry the real
// signature. Add `"@emberscript/compiler/types"` to `compilerOptions.types`.
declare module '*.gx' {
  import type { ComponentLike } from '@glint/template';

  const component: ComponentLike<any>;
  export default component;
}
