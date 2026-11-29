import type { RunStatus, RunStepRow } from './data.ts';

/** Spec §7: run results that could not be saved for a network reason, sent when back online. */
export type OutboxEntry =
  | { kind: 'steps'; runId: string; rows: RunStepRow[] }
  | { kind: 'run'; runId: string; patch: { status: RunStatus; error: string | null; duration_ms: number } };

export interface Store { getItem(key: string): string | null; setItem(key: string, value: string): void }

export const isNetworkError = (e: unknown): boolean =>
  (typeof navigator !== 'undefined' && navigator.onLine === false) ||
  /Failed to fetch|NetworkError|fetch failed|Load failed/i.test(e instanceof Error ? e.message : String(e));

/** An expired or invalid session after a long offline spell: keep the entry and retry after the next sign-in refresh. */
export const isAuthError = (e: unknown): boolean => {
  const status = (e as { status?: unknown } | null)?.status;
  return status === 401 || /\bJWT expired\b|\binvalid JWT\b|\bJWSError\b|\bPGRST30[13]\b|not authenticated/i.test(e instanceof Error ? e.message : String((e as { message?: unknown } | null)?.message ?? e));
};

export function createOutbox(store: Store, key = 'e2e-outbox') {
  const read = (): OutboxEntry[] => {
    try {
      const v: unknown = JSON.parse(store.getItem(key) ?? '[]');
      return Array.isArray(v) ? (v.filter(Boolean) as OutboxEntry[]) : [];
    } catch {
      return [];
    }
  };
  const write = (entries: OutboxEntry[]) => store.setItem(key, JSON.stringify(entries));
  let flushing: Promise<{ sent: number; dropped: number }> | null = null;

  return {
    push: (e: OutboxEntry) => write([...read(), e]),
    size: () => read().length,
    /** Sends in order. Stops at a network error; drops an entry the server refuses (e.g. it was saved after all). */
    flush(send: (e: OutboxEntry) => Promise<void>) {
      flushing ??= (async () => {
        let sent = 0;
        let dropped = 0;
        try {
          for (let next = read()[0]; next; next = read()[0]) {
            try {
              await send(next);
              sent++;
            } catch (e) {
              if (isNetworkError(e) || isAuthError(e)) break;
              dropped++;
            }
            write(read().slice(1));
          }
        } finally {
          flushing = null;
        }
        return { sent, dropped };
      })();
      return flushing;
    },
  };
}
export type Outbox = ReturnType<typeof createOutbox>;

let shared: Outbox | undefined;
// ponytail: one outbox per computer, not per user; a different user signing in before it drains gets its entries refused and dropped.
export const appOutbox = (): Outbox => (shared ??= createOutbox(localStorage));
