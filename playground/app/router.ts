import EmberRouter from '@embroider/router';
import config from 'playground/config/environment';

export default class Router extends EmberRouter {
  location = config.locationType;
  rootURL = config.rootURL;
}

Router.map(function () {
  this.route('compiled');
  // Route templates written in EmberScript: examples/routing/*.gx → app/templates/demo*.gts
  this.route('demo', function () {
    this.route('posts');
    this.route('post', { path: '/posts/:post_id' });
  });
  // Add route declarations here
});
