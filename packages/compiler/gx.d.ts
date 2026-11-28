// Types for importing `.gx` files (with the Vite plugin) from TypeScript.
// Add `"@emberscript/compiler/types"` to `compilerOptions.types`, or import
// this file from a declarations file in your project.
declare module '*.gx' {
  import type { ComponentLike } from '@glint/template';

  const component: ComponentLike<any>;
  export default component;
}
