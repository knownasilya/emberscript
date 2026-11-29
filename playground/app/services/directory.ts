import Service from '@ember/service';
import { mock } from 'playground/lib/mock-api';

export interface Church {
  id: string;
  name: string;
  city: string;
}

const CHURCHES: Church[] = [
  { id: '1', name: 'Grace Fellowship', city: 'Lancaster' },
  { id: '2', name: 'Grace Reformed', city: 'Harrisburg' },
  { id: '3', name: 'Covenant Presbyterian', city: 'Lancaster' },
  { id: '4', name: 'Redeemer Baptist', city: 'York' },
  { id: '5', name: 'Christ Church', city: 'Reading' },
];

/**
 * A stand-in for a real API service (like a tRPC client), for the playground's
 * service and concurrency examples. Uses the mock API's latency and failure
 * switches, logs each call, and honours an AbortSignal.
 */
export default class DirectoryService extends Service {
  notes: string[] = [];

  async search(query: string, signal?: AbortSignal): Promise<Church[]> {
    return this.#call(`search ${JSON.stringify(query)}`, signal, () => {
      const q = query.trim().toLowerCase();
      return CHURCHES.filter((c) => !q || c.name.toLowerCase().includes(q) || c.city.toLowerCase().includes(q));
    });
  }

  async saveNote(note: string, signal?: AbortSignal): Promise<number> {
    return this.#call(`saveNote ${JSON.stringify(note)}`, signal, () => {
      this.notes.push(note);
      return this.notes.length;
    });
  }

  async #call<T>(label: string, signal: AbortSignal | undefined, run: () => T): Promise<T> {
    // Calls can start while a component renders; log after that render.
    await Promise.resolve();
    const entry = mock.addLog({ op: 'directory', method: 'CALL', url: label, status: 'pending', ms: 0 });
    const started = performance.now();
    const done = (status: 'ok' | 'error') => mock.updateLog(entry, { status, ms: Math.round(performance.now() - started) });
    try {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, mock.latency);
        signal?.addEventListener('abort', () => {
          clearTimeout(t);
          reject(new DOMException('aborted', 'AbortError'));
        });
      });
      if (mock.failAll || mock.failNext) {
        mock.failNext = false;
        throw new Error('The directory service failed (simulated)');
      }
      const result = run();
      done('ok');
      return result;
    } catch (e) {
      done('error');
      throw e;
    }
  }
}
