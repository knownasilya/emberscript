// Compiled from ../../../examples/routing/demo.gx by EmberScript. Do not edit.
import { isActive as __isActive } from '@emberscript/runtime';
import { cached } from '@glimmer/tracking';
import Component from '@glimmer/component';
import { service } from '@ember/service';
import type RouterService from '@ember/routing/router-service';

import { LinkTo } from '@ember/routing';

export interface DemoSignature {
  Args: {};
}

export default class Demo extends Component<DemoSignature> {
  @service('router') declare router: RouterService;

  @cached get where() {
    return __isActive(this.router, 'demo.post') ? 'Reading a post' : __isActive(this.router, 'demo.posts') ? 'Browsing posts' : 'Home';
  }

  <template>
    <div class="blog">
      <header>
        <strong>The EmberScript blog</strong>
        <nav>
          <LinkTo @route="demo.index">Home</LinkTo>
          <LinkTo @route="demo.posts">Posts</LinkTo>
        </nav>
        <span class="where">{{this.where}}</span>
      </header>
      <main>
        {{outlet}}
      </main>
    </div>
    <style scoped>
      .blog { max-width: 720px; margin: 0 auto; padding: 24px; font-family: system-ui, sans-serif; }
      header { display: flex; align-items: baseline; gap: 18px; border-bottom: 1px solid #e6e1da; padding-bottom: 10px; }
      nav { display: flex; gap: 12px; }
      .where { margin-left: auto; color: #77716a; font-size: 13px; }
      main { padding-top: 12px; }
    </style>
  </template>
}
