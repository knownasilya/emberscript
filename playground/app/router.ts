import EmberRouter from '@embroider/router';
import config from 'playground/config/environment';
import emberscriptRoutes from './router.generated';

export default class Router extends EmberRouter {
  location = config.locationType;
  rootURL = config.rootURL;
}

Router.map(function () {
  // `/` is the homepage (app/site/index.gx); the editor is at /playground.
  this.route('playground');
  this.route('compiled');
  // Route templates written in EmberScript: examples/routing/*.gx → app/templates/demo*.gts
  this.route('demo', function () {
    this.route('posts');
    this.route('post', { path: '/posts/:post_id' });
  });
  // `route` files (examples/guard/**/*.gx): their URLs, from router.generated.ts.
  emberscriptRoutes.call(this);
  // Add route declarations here
});
