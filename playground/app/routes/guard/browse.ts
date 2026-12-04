// Compiled from browse.gx by EmberScript. Do not edit.
import Route from '@ember/routing/route';
import { service } from '@ember/service';
import type Transition from '@ember/routing/transition';
import type RouterService from '@ember/routing/router-service';
import type { Store } from '@warp-drive/core';
import { plan as __plan, abortPlan as __abortPlan, urlParams as __urlParams, urlQuery as __urlQuery, redirect as __redirect, notFound as __notFound, rawInputs as __rawInputs, prefetchPlan as __prefetchPlan, type Plan as __Plan } from '@emberscript/runtime/routes';
import type { RouteModels as __RouteModels } from '@emberscript/runtime/routes';
import { query } from '@warp-drive/utilities/json-api';
import type FeaturesService from 'playground/services/features';
import type { Profile, Suggestion } from 'playground/lib/guard-types';

export const url = "/browse/:child_id";
export const paramNames = ["child_id"];
export const queryNames = [];
export type Params = { child_id: string };
export type Query = {  };

export default class GuardBrowseRoute extends Route {
  @service declare store: Store;
  @service('router') declare router: RouterService;
  @service declare features: FeaturesService;

  async beforeModel(transition: Transition) {
    const raw = __rawInputs(this, transition);
    const params = __urlParams(raw, { child_id: { type: "string", optional: false } }) as { child_id: string };
    const __query = __urlQuery(raw, {  }) as {  };
    const redirect = __redirect(this, transition);
    const notFound = __notFound;
    void params; void __query; void redirect; void notFound;
    {
    if (!this.features.discoveryEnabled) redirect('guard', { replace: true })
  }
  }

  async model(raw: Record<string, unknown>, transition: Transition) {
    return this.#run(raw, __plan(this, transition));
  }

  /** Sends this route's cacheable requests ahead of a visit (`<Link>` on hover). */
  async prefetch(raw: Record<string, unknown>): Promise<void> {
    await this.#run(raw, __prefetchPlan(this)).catch(() => {});
  }

  async #run(raw: Record<string, unknown>, plan: __Plan) {
    const params = __urlParams(raw, { child_id: { type: "string", optional: false } }) as { child_id: string };
    const __query = __urlQuery(raw, {  }) as {  };
    const parent = <N extends keyof __RouteModels>(name: N): __RouteModels[N] => this.modelFor(name) as __RouteModels[N];
    const notFound = __notFound;
    void parent; void notFound;
    const child = plan.entry<Profile>("child", "load", [], async (_ctx) => parent('guard').children.find((c) => c.id === params.child_id) ?? notFound('That profile is not under your care.'), { kind: "value" });
    const candidates = plan.entry<Profile[]>("candidates", "load", [], async (_ctx) => query('profile', { kind: 'candidate' }), { kind: "request" });
    const suggestions = plan.entry<Suggestion[]>("suggestions", "defer", [child], async (_ctx, child: Profile) => query('suggestion', { child: child.id }), { kind: "request" });
    return plan.settle({ child, candidates }, { suggestions }, { __params: params, __query });
  }

  deactivate() {
    __abortPlan(this);
  }
}

declare module '@emberscript/runtime/routes' {
  interface RouteModels {
    "guard.browse": { child: Profile; candidates: Profile[]; suggestions: Promise<Suggestion[]> };
  }
}
