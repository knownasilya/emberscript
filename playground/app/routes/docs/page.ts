// Compiled from page.gx by EmberScript. Do not edit.
import Route from '@ember/routing/route';
import { service } from '@ember/service';
import type Transition from '@ember/routing/transition';
import type RouterService from '@ember/routing/router-service';
import type { Store } from '@warp-drive/core';
import { plan as __plan, abortPlan as __abortPlan, urlParams as __urlParams, urlQuery as __urlQuery, redirect as __redirect, notFound as __notFound, rawInputs as __rawInputs } from '@emberscript/runtime/routes';
import type { RouteModels as __RouteModels } from '@emberscript/runtime/routes';
import { findPage } from 'playground/lib/docs';
import type { DocPage } from 'playground/lib/docs';

export const url = "/:section/:slug";

export default class DocsPageRoute extends Route {
  @service declare store: Store;
  @service('router') declare router: RouterService;

  async model(raw: Record<string, unknown>, transition: Transition) {
    const params = __urlParams(raw, { section: { type: "string", optional: false }, slug: { type: "string", optional: false } }) as { section: string; slug: string };
    const __query = __urlQuery(raw, {  }) as {  };
    const plan = __plan(this, transition);
    const parent = <N extends keyof __RouteModels>(name: N): __RouteModels[N] => this.modelFor(name) as __RouteModels[N];
    const notFound = __notFound;
    void parent; void notFound;
    const page = plan.entry<DocPage>("page", "load", [], async (_ctx) => findPage(params.section, params.slug) ?? notFound('There is no docs page here.'), { kind: "value" });
    return plan.settle({ page }, {  }, { __params: params, __query });
  }

  deactivate() {
    __abortPlan(this);
  }
}

declare module '@emberscript/runtime/routes' {
  interface RouteModels {
    "docs.page": { page: DocPage };
  }
}
