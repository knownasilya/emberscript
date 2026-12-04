// The docs site's pages: the repository's markdown (docs/guides, docs/reference,
// the design notes in docs/, and AGENTS.md), bundled at build time, plus the
// checker codes page, generated from the compiler's CODES.
import { CODES } from '@emberscript/compiler';

export type Section = 'guides' | 'reference' | 'design';

export interface DocPage {
  section: Section;
  slug: string;
  title: string;
  /** The first paragraph, as plain text, for the overview. */
  summary: string;
  /** Where it lives in the repository (null for generated pages). */
  path: string | null;
  markdown: string;
}

export interface DocSection {
  id: Section;
  title: string;
  pages: DocPage[];
}

export const REPO = 'https://github.com/knownasilya/emberscript';

type Files = Record<string, string>;
// Vite needs the options written out in each call.
const guideFiles = import.meta.glob('../../../docs/guides/*.md', { eager: true, query: '?raw', import: 'default' }) as Files;
const referenceFiles = import.meta.glob('../../../docs/reference/*.md', { eager: true, query: '?raw', import: 'default' }) as Files;
const designFiles = import.meta.glob('../../../docs/*.md', { eager: true, query: '?raw', import: 'default' }) as Files;
const agentsFiles = import.meta.glob('../../../AGENTS.md', { eager: true, query: '?raw', import: 'default' }) as Files;

/** `../../../docs/guides/03-components.md` → `docs/guides/03-components.md` */
const repoPath = (key: string) => key.replace(/^(\.\.\/)+/, '');
/** `docs/guides/03-components.md` → `components` */
const slugOf = (path: string) =>
  path
    .split('/')
    .pop()!
    .replace(/\.md$/, '')
    .replace(/^\d+-/, '')
    .toLowerCase();

function titleOf(markdown: string, fallback: string): string {
  const m = /^#\s+(.+)$/m.exec(markdown);
  return m ? plain(m[1]!) : fallback;
}

/** Markdown inline syntax → text. */
function plain(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*_]/g, '')
    .trim();
}

function summaryOf(markdown: string): string {
  const body = markdown.replace(/^#\s+.+$/m, '');
  for (const block of body.split(/\n\s*\n/)) {
    const t = block.trim();
    if (!t || /^(#|```|\||>|-|\*|\d+\.|<)/.test(t)) continue;
    return plain(t.replace(/\s+/g, ' '));
  }
  return '';
}

function page(section: Section, key: string, markdown: string, overrides: Partial<DocPage> = {}): DocPage {
  const path = repoPath(key);
  const slug = slugOf(path);
  return { section, slug, title: titleOf(markdown, slug), summary: summaryOf(markdown), path, markdown, ...overrides };
}

const sorted = (files: Files) => Object.keys(files).sort();
/** Files starting with `_` are drafts. */
const published = (key: string) => !key.split('/').pop()!.startsWith('_');

const REFERENCE_ORDER = ['syntax', 'cli', 'compiler-api', 'runtime', 'compiled-output', 'codes'];
const DESIGN_ORDER = ['design', 'routes', 'machines', 'live', 'testing'];
const byOrder = (order: string[]) => (a: DocPage, b: DocPage) => {
  const i = (p: DocPage) => (order.includes(p.slug) ? order.indexOf(p.slug) : order.length);
  return i(a) - i(b) || a.slug.localeCompare(b.slug);
};

// ---------------------------------------------------------------------------
// The checker codes page

/** Which group a code goes in, by its name. */
const GROUPS: [string, RegExp][] = [
  ['Writing state', /^(WRITE_|ASSIGNMENT_|MEMBER_WRITE|GUESS_|ARG_COPY|EFFECT_WRITES)/],
  ['Loading data', /^(ASYNC_|AWAIT_|UNHANDLED_FAILURE|IO_IN|REFRESH_|CYCLE)/],
  ['Actions', /^(ACTION_|UNHANDLED_ACTION|SUBMIT_|SIGNAL_|AFFECTS_)/],
  ['Routes', /^(LOAD_|PARENT_|PARAM_|GUARD_)/],
  ['Names and arguments', /^(UNKNOWN_|RESERVED_|ARG_|LOCAL_SHADOWS)/],
  ['Templates', /^(EVENT_|STYLE_|BIND_|MATCH_|HAS_BLOCK|NON_EMPTY)/],
  ['Resources', /^(RESOURCE_|USE_)/],
  ['Escape hatches', /^RAW_/],
];

function codesMarkdown(): string {
  const groups = new Map<string, string[]>();
  for (const code of Object.keys(CODES).sort()) {
    const group = GROUPS.find(([, re]) => re.test(code))?.[0] ?? 'Other';
    groups.set(group, [...(groups.get(group) ?? []), code]);
  }
  const order = [...GROUPS.map(([g]) => g), 'Other'];
  const out = [
    '# Checker codes',
    '',
    `Every problem the checker reports has a code. Each entry says why the rule exists, with code it refuses and the same code fixed. \`gx explain CODE\` prints the same text, and \`gx check --json\` includes it. There are ${Object.keys(CODES).length} codes.`,
    '',
  ];
  for (const group of order) {
    const codes = groups.get(group);
    if (!codes) continue;
    out.push(`## ${group}`, '');
    for (const code of codes) {
      const info = CODES[code]!;
      out.push(`### ${code}`, '', `**${info.title}.** ${info.why}`, '');
      if (info.bad) out.push('Refused:', '', '```gx', info.bad.trimEnd(), '```', '');
      if (info.good) out.push('Fixed:', '', '```gx', info.good.trimEnd(), '```', '');
    }
  }
  return out.join('\n');
}

// ---------------------------------------------------------------------------

const guides = [
  ...sorted(guideFiles)
    .filter(published)
    .map((k) => page('guides', k, guideFiles[k]!)),
  ...Object.keys(agentsFiles).map((k) => page('guides', k, agentsFiles[k]!, { slug: 'agents', title: 'Writing with AI agents' })),
];

const codesSource = codesMarkdown();
const reference = [
  ...sorted(referenceFiles)
    .filter(published)
    .map((k) => page('reference', k, referenceFiles[k]!)),
  { section: 'reference', slug: 'codes', title: 'Checker codes', summary: summaryOf(codesSource), path: null, markdown: codesSource } satisfies DocPage,
].sort(byOrder(REFERENCE_ORDER));

const design = sorted(designFiles)
  .filter(published)
  .map((k) => page('design', k, designFiles[k]!))
  .sort(byOrder(DESIGN_ORDER));

export const SECTIONS: DocSection[] = [
  { id: 'guides', title: 'Guides', pages: guides },
  { id: 'reference', title: 'Reference', pages: reference },
  { id: 'design', title: 'Design notes', pages: design },
];

export const PAGES: DocPage[] = SECTIONS.flatMap((s) => s.pages);

export function findPage(section: string, slug: string): DocPage | undefined {
  return PAGES.find((p) => p.section === section && p.slug === slug);
}

export interface PageLink {
  title: string;
  /** The `docs.page` route's params. */
  params: { section: string; slug: string };
}

const link = (p: DocPage | undefined): PageLink | null => (p ? { title: p.title, params: { section: p.section, slug: p.slug } } : null);

/** The pages before and after, within its section. */
export function neighbors(page: DocPage): { prev: PageLink | null; next: PageLink | null } {
  const pages = SECTIONS.find((s) => s.id === page.section)!.pages;
  const i = pages.indexOf(page);
  return { prev: link(pages[i - 1]), next: link(pages[i + 1]) };
}

/** The site URL for a repository markdown file, or null if it isn't a page. */
export function urlForPath(path: string): string | null {
  const p = PAGES.find((page) => page.path === path);
  if (p) return `/docs/${p.section}/${p.slug}`;
  if (path === 'docs/reference/codes.md') return '/docs/reference/codes';
  if (['docs', 'docs/guides', 'docs/reference'].includes(path)) return '/docs';
  return null;
}
