/**
 * lib/afterReply.ts: work a request starts and does not wait for, such as emails. It must be safe to lose: a server can
 * stop at any time, so whatever is started here has to be picked up by a job as well.
 */
const running = new Set<Promise<void>>();

/** Lets `work` go on after the reply. On Vercel the function is asked to stay awake for it (what `waitUntil` of @vercel/functions does). */
export function afterReply(what: string, work: Promise<unknown>): void {
  const kept: Promise<void> = work.then(() => {}, (err: any) => console.error(`[after reply] ${what} failed:`, err?.message)).finally(() => running.delete(kept));
  running.add(kept);
  (globalThis as any)[Symbol.for("@vercel/request-context")]?.get?.()?.waitUntil?.(kept);
}

/** Waits for everything that was started so far: for the tests. */
export const afterReplyDone = async (): Promise<void> => { while (running.size) await Promise.all(running); };
