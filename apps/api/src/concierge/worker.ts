/**
 * A Concierge background job (VAY-2549, VAY-2552) on tasks that run background workers: one run at
 * a time, every `intervalMs`. Closing tells the run to stop and waits for it.
 */
export function startConciergeWorker<T>(options: {
  /** `stopped` turns true when the worker closes; a run checks it between items. */
  run(stopped: () => boolean): Promise<T>;
  intervalMs: number;
  done(result: T): void;
  failed(error: unknown): void;
}): { runNow(): Promise<void>; close(): Promise<void> } {
  let activeRun: Promise<void> | undefined;
  let closing = false;
  const runNow = (): Promise<void> => {
    if (closing) return Promise.resolve();
    activeRun ??= options
      .run(() => closing)
      .then(options.done)
      .catch(options.failed)
      .finally(() => {
        activeRun = undefined;
      });
    return activeRun;
  };
  const timer = setInterval(() => {
    void runNow();
  }, options.intervalMs);
  timer.unref();
  return {
    runNow,
    async close() {
      closing = true;
      clearInterval(timer);
      await activeRun;
    },
  };
}
