import { describe, expect, it } from 'vitest';
import { compile } from '../src/index.js';
import { fromGts } from '../src/from-gts.js';

const GTS = `import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { service } from '@ember/service';
import { fn } from '@ember/helper';
import type Owner from '@ember/owner';
import type TrpcService from '../services/trpc';

interface ItemArgs {
  userId: string;
  status?: 'none' | 'pending';
}

interface ItemSignature {
  Args: ItemArgs;
}

export default class Item extends Component<ItemSignature> {
  @service declare trpc: TrpcService;
  @tracked isSaving = false;
  @tracked status: 'none' | 'pending' = 'none';
  @tracked items: string[] = [];

  constructor(owner: Owner, args: ItemArgs) {
    super(owner, args);
    if (args.status) {
      this.status = args.status;
    }
  }

  get count(): number {
    return this.items.length;
  }

  @action
  async save(event?: Event) {
    event?.preventDefault();
    this.isSaving = true;
    try {
      const items = await this.trpc.load(this.args.userId);
      this.items = items;
      this.status = 'pending';
    } catch (error) {
      console.error(error);
    } finally {
      this.isSaving = false;
    }
  }

  @action
  remove(item: string) {
    this.items = this.items.filter((i) => i !== item);
  }

  <template>
    {{#if (eq this.status "pending")}}
      <p>{{this.count}} items for {{@userId}}</p>
    {{else if this.isSaving}}
      <p>Saving</p>
    {{/if}}
    <form {{on "submit" this.save}}>
      {{#each this.items as |item|}}
        <button type="button" {{on "click" (fn this.remove item)}}>{{item}}</button>
      {{/each}}
      <button type="submit" disabled={{this.isSaving}}>Save</button>
    </form>
  </template>
}
`;

describe('gx from-gts', () => {
  const r = fromGts(GTS, 'item.gts');
  it('produces a component that compiles without errors', () => {
    expect(compile(r.source).diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  });
  it('converts the class', () => {
    expect(r.source).toContain('export default component Item(@userId: string, @status?: \'none\' | \'pending\') {');
    expect(r.source).toContain('service trpc: TrpcService');
    expect(r.source).toContain('source items: string[] := []');
    expect(r.source).toContain('count: number = items.length');
    expect(r.source).toContain('items := items.filter((i) => i !== item)');
  });
  it('turns a constructor copy into a linked source', () => {
    expect(r.source).toContain("source status: 'none' | 'pending' = @status ? @status : 'none'");
    expect(r.source).not.toContain('constructor');
  });
  it('turns a loading flag into pending(action) and its try/catch into the action\'s catch', () => {
    expect(r.source).not.toContain('isSaving');
    expect(r.source).toContain('disabled={pending(save)}');
    expect(r.source).toMatch(/action save\(event\?: Event\) \{[\s\S]*\} catch \(error\) \{\n\s+console\.error\(error\);/);
  });
  it('renames a local that would shadow a source', () => {
    expect(r.source).toContain('const itemsValue = await trpc.load(@userId);');
    expect(r.source).toContain('items := itemsValue;');
  });
  it('converts the template', () => {
    expect(r.source).toContain("{#if status === 'pending'}");
    expect(r.source).toContain('{else if pending(save)}');
    expect(r.source).toContain('<p>{count} items for {@userId}</p>');
    expect(r.source).toContain('{#each items as |item|}');
    expect(r.source).toContain('{on "click" () => remove(item)}');
    // The submit handler still gets the event, as the method expects.
    expect(r.source).toContain('{on "submit" (event: Event) => save(event)}');
  });
  it('drops imports .gx provides and the signature interface', () => {
    expect(r.source).not.toMatch(/@glimmer|@ember\/object|@ember\/service|@ember\/helper/);
    expect(r.source).not.toContain('interface ItemSignature');
  });
  it('converts template-only components', () => {
    const t = fromGts(`import type { TOC } from '@ember/component/template-only';\ninterface S { Args: { title: string } }\n<template><h1>{{@title}}</h1>{{yield}}</template> satisfies TOC<S>;\n`, 'heading.gts');
    expect(t.source).toContain('export default component Heading(@title: string) {');
    expect(t.source).toContain('<h1>{@title}</h1>{yield}');
    expect(compile(t.source).diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  });
  it("keeps Glimmer's meaning of {{#if}} for arrays (an empty one is false)", () => {
    const t = fromGts(`import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
type Tags = string[];
interface Person { name: string; photos: string[] | null; spouse?: Person }
interface Sig { Args: { people?: Person[]; title: string; tags: Tags; data: unknown } }
export default class List extends Component<Sig> {
  @tracked items: string[] = [];
  @tracked open = false;
  get names() { return this.items.map((i) => i.toUpperCase()); }
  <template>
    {{#if this.items}}items{{/if}}
    {{#unless this.names}}none{{/unless}}
    {{#if @people}}people{{/if}}
    {{#if @tags}}tags{{/if}}
    {{#if (and this.open @title)}}open{{/if}}
    {{#if @data}}data{{/if}}
    {{#each this.items as |item|}}{{#if item.length}}x{{/if}}{{/each}}
    {{if this.items "some" "none"}}
    {{#each @people as |p i|}}{{#if p.photos}}photos{{/if}}{{#if p.spouse.name}}married{{/if}}{{#if i}},{{/if}}{{/each}}
  </template>
}
`, 'list.gts');
    expect(t.source).toContain('{#if items.length}items{/if}');
    expect(t.source).toContain('{#unless names.length}none{/unless}');
    expect(t.source).toContain('{#if @people?.length}people{/if}');
    expect(t.source).toContain('{#if @tags.length}tags{/if}');
    expect(t.source).toContain('{#if open && @title}open{/if}');
    expect(t.source).toContain('{#if nonEmpty(@data)}data{/if}');
    expect(t.source).toContain('{#if item.length}x{/if}');
    expect(t.source).toContain("{items.length ? 'some' : 'none'}");
    // Loop variables and their properties are typed from the declarations.
    expect(t.source).toContain('{#if p.photos?.length}photos{/if}');
    expect(t.source).toContain('{#if p.spouse?.name}married{/if}');
    expect(t.source).toContain('{#if i},{/if}');
    expect(compile(t.source).diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  });
  it('turns argument fallbacks into declared defaults', () => {
    const t = fromGts(`import Component from '@glimmer/component';
interface Sig { Args: { size?: 'sm' | 'md'; label: string; tone?: string } }
export default class Pill extends Component<Sig> {
  get cls() { return \`pill-\${this.args.size ?? 'md'}\`; }
  get big() { return (this.args.size ?? 'md') === 'md'; }
  get tone() { return this.args.tone ?? 'plain'; }
  <template><span class={{this.cls}}>{{@label}} {{@tone}}</span></template>
}
`, 'pill.gts');
    expect(t.source).toContain("component Pill(@size: 'sm' | 'md' = 'md', @label: string, @tone?: string)");
    expect(t.source).toContain('cls = `pill-${@size}`');
    expect(t.source).toContain("big = (@size) === 'md'");
    // @tone is also read bare in the template, so it keeps its fallback.
    expect(t.source).toContain("this.args.tone ?? 'plain'".replace('this.args.', '@'));
    expect(compile(t.source).diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  });
});
