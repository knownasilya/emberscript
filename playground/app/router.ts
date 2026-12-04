import EmberRouter from '@embroider/router';
import config from 'playground/config/environment';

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
  // `route` files: examples/guard/**/*.gx → app/routes, app/templates.
  this.route('guard', function () {
    this.route('invites');
    this.route('browse', { path: '/browse/:child_id' }, function () {
      this.route('profile', { path: '/profile/:profile_id' });
    });
  });
  // Add route declarations here
});
