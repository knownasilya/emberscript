// Compiled from ../../routes/docs/page.gx by EmberScript. Do not edit.
import Component from '@glimmer/component';

import { LinkTo } from '@ember/routing';

import { findPage, neighbors } from 'playground/lib/docs';

import { REPO } from 'playground/lib/docs';

import Markdown from 'playground/components/markdown';

import type { DocPage } from 'playground/lib/docs';

export interface DocsPageLoadingSignature {
  Args: {};
}

export default class DocsPageLoading extends Component<DocsPageLoadingSignature> {
  <template>
    <p>Loading…</p>
  </template>
}
