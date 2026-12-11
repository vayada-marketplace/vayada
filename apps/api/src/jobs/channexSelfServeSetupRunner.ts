/**
 * VAY-2656: moves every running self-serve Channex set-up (channexSelfServeSetup.ts) on the API
 * login, one hotel at a time, every 30 s. A failure of one hotel is logged and never blocks the
 * others; a tick never overlaps the one before it.
 */
export type ChannexSelfServeSetupRunnerPort = {
  running(limit?: number): Promise<string[]>;
  advance(propertyId: string): Promise<unknown>;
};

export function startChannexSelfServeSetupRunner(input: {
  setup: ChannexSelfServeSetupRunnerPort;
  warn: (fields: Record<string, unknown>, message: string) => void;
  intervalMs?: number;
}) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      for (const propertyId of await input.setup.running()) {
        try {
          await input.setup.advance(propertyId);
        } catch (error) {
          input.warn(
            { propertyId, error: error instanceof Error ? error.message.slice(0, 200) : "unknown" },
            "Channex self-serve set-up could not advance",
          );
        }
      }
    } catch (error) {
      input.warn(
        { error: error instanceof Error ? error.message.slice(0, 200) : "unknown" },
        "Channex self-serve set-ups could not be listed",
      );
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void tick(), input.intervalMs ?? 30_000);
  timer.unref?.();
  return {
    tick,
    close() {
      clearInterval(timer);
    },
  };
}
