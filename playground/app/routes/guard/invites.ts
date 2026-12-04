// Compiled from invites.gx by EmberScript. Do not edit.
import Route from '@ember/routing/route';
import { service } from '@ember/service';
import type Transition from '@ember/routing/transition';
import type RouterService from '@ember/routing/router-service';
import type { Store } from '@warp-drive/core';
import { plan as __plan, abortPlan as __abortPlan, urlParams as __urlParams, urlQuery as __urlQuery, redirect as __redirect, notFound as __notFound, rawInputs as __rawInputs, prefetchPlan as __prefetchPlan, type Plan as __Plan } from '@emberscript/runtime/routes';
import type { RouteModels as __RouteModels } from '@emberscript/runtime/routes';
import { query } from '@warp-drive/utilities/json-api';
import type { Invite } from 'playground/lib/guard-types';

export const url = "/invites";
export const paramNames = [];
export const queryNames = [];
export type Params = {  };
export type Query = {  };

export default class GuardInvitesRoute extends Route {
  @service declare store: Store;
  @service('router') declare router: RouterService;

  async model(raw: Record<string, unknown>, transition: Transition) {
    return this.#run(raw, __plan(this, transition));
  }

  /** Sends this route's cacheable requests ahead of a visit (`<Link>` on hover). */
  async prefetch(raw: Record<string, unknown>): Promise<void> {
    await this.#run(raw, __prefetchPlan(this)).catch(() => {});
  }

  async #run(raw: Record<string, unknown>, plan: __Plan) {
    const params = __urlParams(raw, {  }) as {  };
    const __query = __urlQuery(raw, {  }) as {  };
    const parent = <N extends keyof __RouteModels>(name: N): __RouteModels[N] => this.modelFor(name) as __RouteModels[N];
    const notFound = __notFound;
    void parent; void notFound;
    const invites = plan.entry<Invite[]>("invites", "load", [], async (_ctx) => query('invite', { invited_by: '1' }), { kind: "request", cache: "fresh" });
    return plan.settle({ invites }, {  }, { __params: params, __query });
  }

  deactivate() {
    __abortPlan(this);
  }
}

declare module '@emberscript/runtime/routes' {
  interface RouteModels {
    "guard.invites": { invites: Invite[] };
  }
}
