/**
 * An in-memory JSON:API backend for the playground. It sits in the store's
 * handler chain in front of `Fetch`, so `request(findRecord('user', '1'))`
 * in a `.gx` file is answered from here, with adjustable latency and an
 * option to make requests fail.
 */
import { tracked } from '@glimmer/tracking';
import type { Context, Handler, NextFn } from '@warp-drive/core/request';

type Attrs = Record<string, unknown>;
interface Row {
  id: string;
  attributes: Attrs;
  relationships?: Record<string, { data: { type: string; id: string } | null }>;
}

export const SEED: Record<string, Row[]> = {
  user: [
    { id: '1', attributes: { name: 'Ada Lovelace', email: 'ada@example.com', role: 'admin' } },
    { id: '2', attributes: { name: 'Grace Hopper', email: 'grace@example.com', role: 'member' } },
    { id: '3', attributes: { name: 'Katherine Johnson', email: 'katherine@example.com', role: 'member' } },
  ],
  todo: [
    { id: '1', attributes: { title: 'Read the EmberScript README', done: true, owner: '1' } },
    { id: '2', attributes: { title: 'Try a loading boundary', done: false, owner: '1' } },
    { id: '3', attributes: { title: 'Break the checker on purpose', done: false, owner: '2' } },
  ],
  post: [
    { id: '1', attributes: { title: 'Notes on the Analytical Engine', body: 'It might act upon other things besides number.', author: '1' } },
    { id: '2', attributes: { title: 'The first bug', body: 'An actual moth, taped into the log book.', author: '2' } },
    { id: '3', attributes: { title: 'Nanoseconds', body: 'A foot of wire, give or take.', author: '2' } },
  ],
  // The guard example (playground/app/routes/guard*.gx): a guardian (user 1) browsing
  // candidates for the children under their care.
  profile: [
    { id: 'c1', attributes: { name: 'Miriam', age: 22, church: 'Grace Fellowship', kind: 'child', guardian: '1' } },
    { id: 'c2', attributes: { name: 'Samuel', age: 25, church: 'Grace Fellowship', kind: 'child', guardian: '1' } },
    { id: 'p1', attributes: { name: 'Daniel', age: 26, church: 'Hope Chapel', kind: 'candidate', guardian: '2', bio: 'Carpenter; teaches Sunday school.' } },
    { id: 'p2', attributes: { name: 'Hannah', age: 23, church: 'Trinity Reformed', kind: 'candidate', guardian: '3', bio: 'Nurse; sings in the choir.' } },
    { id: 'p3', attributes: { name: 'Josiah', age: 24, church: 'Hope Chapel', kind: 'candidate', guardian: '2', bio: 'Studying engineering.' } },
    { id: 'p4', attributes: { name: 'Ruth', age: 21, church: 'Cornerstone', kind: 'candidate', guardian: '3', bio: 'Teaches piano to children.' } },
  ],
  invite: [
    { id: '1', attributes: { email: 'aunt.martha@example.com', role: 'elder', invited_by: '1', accepted_at: null } },
    { id: '2', attributes: { email: 'pastor.john@example.com', role: 'pastor', invited_by: '1', accepted_at: '2026-10-02' } },
    { id: '3', attributes: { email: 'uncle.peter@example.com', role: 'elder', invited_by: '1', accepted_at: null } },
  ],
  suggestion: [{ id: '1', attributes: { child: 'c1', candidate: 'p1', guardian: '1' } }],
  question: [
    { id: '1', attributes: { profile: 'p1', prompt: 'What does a faithful week look like for you?', answer: 'Work, Wednesday study, and Sunday with family.' } },
    { id: '2', attributes: { profile: 'p1', prompt: 'Who has shaped your faith most?', answer: 'My grandfather.' } },
    { id: '3', attributes: { profile: 'p2', prompt: 'What does a faithful week look like for you?', answer: 'Shifts at the clinic and choir practice.' } },
    { id: '4', attributes: { profile: 'p3', prompt: 'Who has shaped your faith most?', answer: 'Our youth pastor.' } },
  ],
};

export interface LogEntry {
  id: number;
  op: string;
  method: string;
  url: string;
  status: 'pending' | 'ok' | 'error' | 'aborted';
  ms: number;
}

class MockControls {
  @tracked latency = 600;
  @tracked failNext = false;
  @tracked failAll = false;
  @tracked log: LogEntry[] = [];
  @tracked version = 0;
  db: Record<string, Row[]> = structuredClone(SEED);
  #nextLog = 1;

  reset() {
    this.db = structuredClone(SEED);
    this.log = [];
    this.version++;
  }

  addLog(entry: Omit<LogEntry, 'id'>): LogEntry {
    const e = { ...entry, id: this.#nextLog++ };
    this.log = [e, ...this.log].slice(0, 30);
    return e;
  }

  updateLog(e: LogEntry, patch: Partial<LogEntry>) {
    this.log = this.log.map((x) => (x.id === e.id ? { ...x, ...patch } : x));
  }
}

export const mock = new MockControls();

function resource(type: string, row: Row) {
  return { type, id: row.id, attributes: { ...row.attributes }, ...(row.relationships ? { relationships: row.relationships } : {}) };
}

function sleep(ms: number, signal?: AbortSignal | null) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('aborted', 'AbortError'));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new DOMException('aborted', 'AbortError'));
    });
  });
}

class MockError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

function table(type: string): Row[] {
  const rows = mock.db[type];
  if (!rows) throw new MockError(`Mock API: there is no \`${type}\` collection (try user, todo, post, profile, invite, suggestion or question)`, 404);
  return rows;
}

function parseBody(body: unknown): { attributes?: Attrs } {
  if (typeof body !== 'string') return {};
  try {
    return (JSON.parse(body) as { data?: { attributes?: Attrs } }).data ?? {};
  } catch {
    return {};
  }
}

function matches(row: Row, params: URLSearchParams): boolean {
  for (const [key, value] of params) {
    if (key === 'sort' || key === 'include' || key.startsWith('page')) continue;
    const field = /^filter\[(\w+)\]$/.exec(key)?.[1] ?? key;
    const actual = field === 'id' ? row.id : row.attributes[field];
    if (String(actual) !== value) return false;
  }
  return true;
}

function respond(req: Record<string, any>): unknown {
  const op: string = req.op ?? '';
  const ident = req.records?.[0] as { type: string; id?: string; lid?: string } | undefined;
  const url = new URL(req.url ?? '/', 'http://mock.local');
  switch (op) {
    case 'findRecord': {
      const row = table(ident!.type).find((r) => r.id === ident!.id);
      if (!row) throw new MockError(`Mock API: ${ident!.type} ${ident!.id} not found`, 404);
      return { data: resource(ident!.type, row) };
    }
    case 'query':
    case 'findAll': {
      const type = ident?.type ?? url.pathname.split('/').filter(Boolean).pop()!.replace(/s$/, '');
      let rows = table(type).filter((r) => matches(r, url.searchParams));
      const sort = url.searchParams.get('sort');
      if (sort) {
        const desc = sort.startsWith('-');
        const field = desc ? sort.slice(1) : sort;
        rows = [...rows].sort((a, b) => String(a.attributes[field]).localeCompare(String(b.attributes[field])) * (desc ? -1 : 1));
      }
      return { data: rows.map((r) => resource(type, r)) };
    }
    case 'createRecord': {
      const rows = table(ident!.type);
      const { attributes = {} } = parseBody(req.body);
      const id = String(Math.max(0, ...rows.map((r) => Number(r.id) || 0)) + 1);
      const row = { id, attributes };
      rows.push(row);
      return { data: { ...resource(ident!.type, row), lid: ident!.lid } };
    }
    case 'updateRecord': {
      const row = table(ident!.type).find((r) => r.id === ident!.id);
      if (!row) throw new MockError(`Mock API: ${ident!.type} ${ident!.id} not found`, 404);
      const { attributes = {} } = parseBody(req.body);
      Object.assign(row.attributes, attributes);
      return { data: resource(ident!.type, row) };
    }
    case 'deleteRecord': {
      const rows = table(ident!.type);
      const i = rows.findIndex((r) => r.id === ident!.id);
      if (i !== -1) rows.splice(i, 1);
      return { data: null };
    }
    default:
      throw new MockError(`Mock API: unsupported request \`${op || req.method} ${req.url}\``, 400);
  }
}

export const MockHandler: Handler = {
  async request<T>(context: Context, _next: NextFn<T>): Promise<T> {
    const req = context.request as Record<string, any>;
    // Requests start while a component renders; let that render finish before
    // touching tracked state (the request log).
    await Promise.resolve();
    const entry = mock.addLog({ op: req.op ?? '?', method: req.method ?? 'GET', url: req.url ?? '', status: 'pending', ms: 0 });
    const started = performance.now();
    try {
      await sleep(mock.latency, req.signal);
      if (mock.failAll || mock.failNext) {
        mock.failNext = false;
        throw new MockError('Mock API: the server returned 500 (simulated failure)', 500);
      }
      const content = respond(req);
      // Like a real fetch: WarpDrive's cache policy reads the response's
      // date, and treats a request without a response as expired.
      context.setResponse(new Response(null, { status: 200, headers: { date: new Date().toUTCString() } }));
      mock.version++;
      mock.updateLog(entry, { status: 'ok', ms: Math.round(performance.now() - started) });
      return content as T;
    } catch (e) {
      const aborted = (e as { name?: string })?.name === 'AbortError';
      mock.updateLog(entry, { status: aborted ? 'aborted' : 'error', ms: Math.round(performance.now() - started) });
      throw e;
    }
  },
};
