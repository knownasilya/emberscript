import Route from '@ember/routing/route';

// The post template (examples/routing/demo/post.gx) loads its own data from
// the params, so the model is just the params.
export default class DemoPostRoute extends Route {
  model(params: { post_id: string }) {
    return params;
  }
}
