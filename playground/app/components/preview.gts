import Modifier from 'ember-modifier';
import { getOwner } from '@ember/owner';
import type Owner from '@ember/owner';
import type { ArgsFor } from 'ember-modifier';
import type { TOC } from '@ember/component/template-only';
import { registerDestructor } from '@ember/destroyable';
import { renderComponent } from '@ember/renderer';

interface RenderIntoSignature {
  Element: HTMLElement;
  Args: { Positional: [component: unknown, version: number]; Named: { onError: (message: string | null) => void } };
}

/** Renders a component compiled in the browser into this element. */
class RenderInto extends Modifier<RenderIntoSignature> {
  result: { destroy(): void } | null = null;
  token = 0;
  isDestroying = false;
  constructor(owner: Owner, args: ArgsFor<RenderIntoSignature>) {
    super(owner, args);
    registerDestructor(this, () => {
      this.isDestroying = true;
      this.result?.destroy();
    });
  }

  modify(element: HTMLElement, [component]: [unknown, number], { onError }: { onError: (m: string | null) => void }) {
    // Render outside the current render transaction, into a fresh container
    // that Glimmer's own DOM for this template doesn't know about.
    const token = ++this.token;
    queueMicrotask(() => {
      if (token !== this.token || this.isDestroying) return;
      this.result?.destroy();
      this.result = null;
      element.replaceChildren();
      if (!component) return;
      const into = document.createElement('div');
      element.append(into);
      try {
        this.result = renderComponent(component as object, { into, owner: getOwner(this)! });
        onError(null);
      } catch (e) {
        console.error(e);
        onError(e instanceof Error ? e.message : String(e));
      }
    });
  }
}

const Preview: TOC<{ Args: { component: unknown; version: number; onError: (message: string | null) => void } }> = <template>
  <div class="preview-surface" {{RenderInto @component @version onError=@onError}}></div>
</template>;

export default Preview;
