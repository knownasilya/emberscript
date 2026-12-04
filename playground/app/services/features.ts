import Service from '@ember/service';
import { tracked } from '@glimmer/tracking';

/** Feature flags for the guard example: browsing can be switched off. */
export default class FeaturesService extends Service {
  @tracked discoveryEnabled = true;
}

declare module '@ember/service' {
  interface Registry {
    features: FeaturesService;
  }
}
