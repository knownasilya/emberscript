/**
 * Compiles a `.gx` source twice: to `.gts` (shown to the user) and to the
 * `runtime` target (plain JavaScript whose templates are compiled in the
 * browser), then evaluates the latter against a fixed module map.
 */
import { compile, type Diagnostic } from '@emberscript/compiler';
import Component from '@glimmer/component';
import * as tracking from '@glimmer/tracking';
import * as modifier from '@ember/modifier';
import * as helper from '@ember/helper';
import * as templateRuntime from '@ember/template-compiler/runtime';
import * as emberscriptRuntime from '@emberscript/runtime';
import * as emberscriptXState from '@emberscript/runtime/xstate';
import * as emberscriptWarpDrive from '@emberscript/runtime/warp-drive';
import * as xstate from 'xstate';
import * as jsonApi from '@warp-drive/utilities/json-api';
import * as reactive from '@warp-drive/core/reactive';
import { PLAYGROUND_MODULES } from 'playground/lib/share';

const MODULES: Record<string, unknown> = {
  '@glimmer/component': { default: Component },
  '@glimmer/tracking': tracking,
  '@ember/modifier': modifier,
  '@ember/helper': helper,
  '@ember/template-compiler/runtime': templateRuntime,
  '@emberscript/runtime': emberscriptRuntime,
  '@emberscript/runtime/xstate': emberscriptXState,
  '@emberscript/runtime/warp-drive': emberscriptWarpDrive,
  xstate,
  '@warp-drive/utilities/json-api': jsonApi,
  '@warp-drive/core/reactive': reactive,
};

export const AVAILABLE_MODULES = PLAYGROUND_MODULES;

export interface RunResult {
  diagnostics: Diagnostic[];
  gts: string;
  js: string;
  component: unknown;
  error: string | null;
}

const isComponent = (v: unknown): boolean => typeof v === 'function' && v.prototype instanceof Component;

export function runGx(source: string): RunResult {
  const gts = compile(source, { target: 'gts', filename: 'playground.gx' });
  const result: RunResult = { diagnostics: gts.diagnostics, gts: gts.code, js: '', component: null, error: null };
  if (!gts.ok) return result;
  const rt = compile(source, { target: 'runtime', filename: 'playground.gx' });
  result.js = rt.code;
  if (!rt.ok) {
    result.diagnostics = rt.diagnostics;
    return result;
  }
  const exports: Record<string, unknown> = {};
  const require = (name: string) => {
    if (name in MODULES) return MODULES[name];
    throw new Error(`The playground can't import \`${name}\`. Available modules: ${AVAILABLE_MODULES.join(', ')}`);
  };
  // The components the file declares, exported or not: a guide's snippet
  // often exports a resource and leaves the component that uses it local.
  const names = [...source.matchAll(/^\s*(?:export\s+(?:default\s+)?)?component\s+([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]);
  const collect = names.length ? `\n__exports.__components = [${names.map((n) => `typeof ${n} === 'undefined' ? null : ${n}`).join(', ')}];` : '';
  try {
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    new Function('__require', '__exports', rt.code + collect)(require, exports);
  } catch (e) {
    result.error = e instanceof Error ? e.message : String(e);
    return result;
  }
  // Render the default export if it's a component, else the last component
  // in the file. A resource or a source isn't something to render.
  const declared = ((exports.__components as unknown[] | undefined) ?? []).filter(isComponent);
  delete exports.__components;
  result.component = (isComponent(exports.default) ? exports.default : declared.at(-1)) ?? null;
  if (!result.component) result.error = 'Nothing to render: add a component, e.g. `export default component App() { … }`';
  return result;
}
