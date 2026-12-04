// Compiled from ../../../../../examples/guard/guard/browse/profile.gx by EmberScript. Do not edit.
import Route from '@ember/routing/route';
import { service } from '@ember/service';
import type Transition from '@ember/routing/transition';
import type RouterService from '@ember/routing/router-service';
import type { Store } from '@warp-drive/core';
import { plan as __plan, abortPlan as __abortPlan, urlParams as __urlParams, urlQuery as __urlQuery, redirect as __redirect, notFound as __notFound, rawInputs as __rawInputs } from '@emberscript/runtime/routes';
import type { RouteModels as __RouteModels } from '@emberscript/runtime/routes';
import { findRecord, query } from '@warp-drive/utilities/json-api';
import type { Profile, Question, Suggestion } from 'playground/lib/guard-types';

export const url = "/profile/:profile_id";

export default class GuardBrowseProfileRoute extends Route {
  @service declare store: Store;
  @service('router') declare router: RouterService;

  async model(raw: Record<string, unknown>, transition: Transition) {
    const params = __urlParams(raw, { profile_id: { type: "string", optional: false } }) as { profile_id: string };
    const __query = __urlQuery(raw, {  }) as {  };
    const plan = __plan(this, transition);
    const parent = <N extends keyof __RouteModels>(name: N): __RouteModels[N] => this.modelFor(name) as __RouteModels[N];
    const notFound = __notFound;
    void parent; void notFound;
    const child = plan.entry<Profile>("child", "load", [], async (_ctx) => parent('guard.browse').child, { kind: "value" });
    const candidate = plan.entry<Profile>("candidate", "load", [], async (_ctx) => findRecord('profile', params.profile_id), { kind: "request" });
    const suggested = plan.entry<Suggestion[]>("suggested", "load", [child], async (_ctx, child: Profile) => query('suggestion', { child: child.id, candidate: params.profile_id }), { kind: "request", cache: "fresh" });
    const questions = plan.entry<Question[]>("questions", "defer", [], async (_ctx) => query('question', { profile: params.profile_id }), { kind: "request" });
    return plan.settle({ child, candidate, suggested }, { questions }, { __params: params, __query });
  }

  deactivate() {
    __abortPlan(this);
  }
}

declare module '@emberscript/runtime/routes' {
  interface RouteModels {
    "guard.browse.profile": { child: Profile; candidate: Profile; suggested: Suggestion[]; questions: Promise<Question[]> };
  }
}
