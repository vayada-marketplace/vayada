import { describe, expect, it, vi } from "vitest";

import { startConciergeWorker } from "./worker.js";

describe("Concierge background worker (VAY-2552)", () => {
  it("runs one at a time, reports a failure in `done` too, and closing stops the run and waits", async () => {
    let finish!: (value: number) => void;
    let sawStop = false;
    const failed = vi.fn();
    const worker = startConciergeWorker({
      run: (stopped) =>
        new Promise<number>((resolve) => {
          finish = (value) => {
            sawStop = stopped();
            resolve(value);
          };
        }),
      intervalMs: 60_000,
      done() {
        throw new Error("logger broke");
      },
      failed,
    });

    const first = worker.runNow();
    expect(worker.runNow()).toBe(first);
    const closed = worker.close();
    finish(1);
    await closed;

    expect(sawStop).toBe(true);
    expect(failed).toHaveBeenCalledWith(expect.objectContaining({ message: "logger broke" }));
    await worker.runNow();
    expect(failed).toHaveBeenCalledTimes(1);
  });
});
