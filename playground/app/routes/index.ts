import Route from '@ember/routing/route';

// The playground used to live at `/`, and its share links (`/#code=…`,
// `/#example=…`) keep working: they now open /playground.
export default class IndexRoute extends Route {
  beforeModel() {
    if (typeof window !== 'undefined' && /^#(code|example)=/.test(window.location.hash)) {
      window.location.replace(`/playground${window.location.hash}`);
    }
  }
}
