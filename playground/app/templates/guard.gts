// Compiled from ../routes/guard.gx by EmberScript. Do not edit.
import { cached } from '@glimmer/tracking';
import { gxPrefetch } from '@emberscript/runtime/routes';
import { LinkTo } from '@ember/routing';
import Component from '@glimmer/component';

import { query } from '@warp-drive/utilities/json-api';

import MockPanel from 'playground/components/mock-panel';

import type { Profile } from 'playground/lib/guard-types';

export interface GuardModel {
  children: Profile[];
  __params: {  };
  __query: {  };
}

export interface GuardSignature {
  Args: { model: GuardModel };
}

export default class Guard extends Component<GuardSignature> {
  @cached get params(): GuardModel['__params'] {
    return this.args.model.__params;
  }

  @cached get query(): GuardModel['__query'] {
    return this.args.model.__query;
  }

  @cached get children(): GuardModel['children'] {
    return this.args.model.children;
  }

  <template>
    <div class="guard">
      <header>
        <strong>Guardian</strong>
        <nav>
          <LinkTo @route="guard.index" {{gxPrefetch "guard.index" (hash) (hash)}}>Children</LinkTo>
          <LinkTo @route="guard.invites" {{gxPrefetch "guard.invites" (hash) (hash)}}>Invites</LinkTo>
        </nav>
        <span class="count">{{this.children.length}} under your care</span>
      </header>
      <main>{{outlet}}</main>
      <MockPanel />
    </div>
    <style scoped>
      .guard { max-width: 760px; margin: 0 auto; padding: 24px; font-family: system-ui, sans-serif; }
      header { display: flex; align-items: baseline; gap: 18px; border-bottom: 1px solid #e6e1da; padding-bottom: 10px; }
      nav { display: flex; gap: 12px; }
      .count { margin-left: auto; color: #77716a; font-size: 13px; }
      main { padding: 12px 0 24px; }
    </style>
  </template>
}
