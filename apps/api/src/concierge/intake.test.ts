import { readFileSync } from "node:fs";

import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";

import type { ChannelEvent, GuestProfile } from "./channel.js";
import type { EventOutcome } from "./core.js";
import type { InboxMessage } from "./inbox.js";
import { createConciergeIntake } from "./intake.js";
import { closeConciergeOnShutdown, stopConcierge } from "./runtime.js";
import type { ActiveConnection } from "./store.js";

// VAY-2540: from Meta's webhook into the Inbox and to Concierge.
const CONNECTION: ActiveConnection = {
  id: "11111111-1111-4111-8111-111111111111",
  propertyId: "22222222-2222-4222-8222-222222222222",
  channel: "instagram",
  externalAccountId: "17841400000000001",
  externalPageId: "100000000000001",
  tokenRevision: 1,
  token: { ciphertext: Buffer.alloc(32), keyArn: "arn:aws:kms:eu-west-1:269416271598:key/test" },
};
const AT = new Date("2026-12-04T10:00:00Z");
const base = {
  channel: "instagram" as const,
  externalAccountId: CONNECTION.externalAccountId,
  guestExternalId: "9000000000000001",
  occurredAt: AT,
};
const guest = (id: string, text: string | null = "Free in May?"): ChannelEvent => ({
  ...base,
  kind: "guest_message",
  messageId: id,
  text,
  hasAttachment: text === null,
});
const team = (id: string): ChannelEvent => ({
  ...base,
  kind: "team_reply",
  messageId: id,
  text: "Hi!",
});

function setup(
  handle: (event: ChannelEvent) => Promise<EventOutcome>,
  options: {
    echoDelayMs?: number;
    refuse?: (message: InboxMessage) => Error | null;
    /** One per read, the last one repeating. */
    profiles?: Array<GuestProfile | null>;
    nameRetryMs?: number;
    /** How long recording a message in the Inbox takes. */
    recordMs?: number;
  } = {},
) {
  const recorded: InboxMessage[] = [];
  const forgotten: unknown[] = [];
  const named: string[] = [];
  const profiles: Array<{ guest: string; profile: GuestProfile }> = [];
  const reads = [...(options.profiles ?? [{ name: "Ana", username: "ana.travels" }])];
  const log = { warn: vi.fn() };
  const handled = vi.fn(handle);
  const intake = createConciergeIntake({
    connections: {
      findActiveConnection: async (_channel, account) =>
        account === CONNECTION.externalAccountId ? CONNECTION : null,
      nameGuest: async (_connection, guest, profile) => void profiles.push({ guest, profile }),
      needsGuestName: async () => !profiles.some((named) => named.profile.username),
    },
    inbox: {
      record: async (message) => {
        const refused = options.refuse?.(message);
        if (refused) throw refused;
        if (options.recordMs) await new Promise((resolve) => setTimeout(resolve, options.recordMs));
        recorded.push(message);
        return { threadId: "thread-1", threadCreated: recorded.length === 1 };
      },
      nameGuest: async (_property, _thread, name) => void named.push(name),
      forget: async (message) => void forgotten.push(message),
    },
    handle: handled,
    guestProfile: async () => (reads.length > 1 ? reads.shift()! : reads[0]!),
    log,
    echoDelayMs: options.echoDelayMs ?? 0,
    nameRetryMs: options.nameRetryMs,
  });
  return { intake, recorded, forgotten, named, profiles, log, handled };
}

const replied = async (): Promise<EventOutcome> => ({ outcome: "replied", conversationId: "c" });
const settle = async (intake: { idle(): Promise<void> }) => {
  await new Promise((resolve) => setTimeout(resolve, 5));
  await intake.idle();
};

describe("Concierge intake (VAY-2540)", () => {
  it("puts a guest's message in the Inbox before answering, and names the guest once", async () => {
    const { intake, recorded, named, profiles, handled } = setup(replied);

    await intake.accept([guest("m1"), guest("m2", null)]);
    // In the Inbox before Meta gets its answer; Concierge may still be busy.
    expect(recorded).toEqual([
      expect.objectContaining({
        messageId: "m1",
        sender: "guest",
        text: "Free in May?",
        attachment: false,
      }),
      expect.objectContaining({ messageId: "m2", sender: "guest", text: "", attachment: true }),
    ]);
    expect(recorded[0]).toMatchObject({
      propertyId: CONNECTION.propertyId,
      accountId: CONNECTION.externalAccountId,
      guestId: base.guestExternalId,
      sentAt: AT,
    });
    await settle(intake);
    expect(handled).toHaveBeenCalledTimes(2);
    expect(named).toEqual(["Ana"]);
    // The conversation keeps the username too: staff find a chat by it for a deletion request.
    expect(profiles).toEqual([
      { guest: base.guestExternalId, profile: { name: "Ana", username: "ana.travels" } },
    ]);
  });

  it("names the guest by @username without a name, and not at all without a profile", async () => {
    const onlyUsername = setup(replied, { profiles: [{ name: null, username: "ana.travels" }] });
    await onlyUsername.intake.accept([guest("m1")]);
    await settle(onlyUsername.intake);
    expect(onlyUsername.named).toEqual(["@ana.travels"]);
    expect(onlyUsername.profiles).toHaveLength(1);

    const none = setup(replied, { profiles: [null] });
    await none.intake.accept([guest("m1")]);
    await settle(none.intake);
    expect([none.named, none.profiles]).toEqual([[], []]);
  });

  it("reads the profile again on a later message until the username is stored", async () => {
    // The first read fails; the chat already has a thread by the second message.
    const { intake, named, profiles } = setup(replied, {
      profiles: [null, { name: "Ana", username: "ana.travels" }],
      nameRetryMs: 0,
    });
    await intake.accept([guest("m1")]);
    await settle(intake);
    expect(profiles).toEqual([]);

    await intake.accept([guest("m2")]);
    await settle(intake);
    await intake.accept([guest("m3")]); // named now: no further read
    await settle(intake);
    expect(named).toEqual(["Ana"]);
    expect(profiles).toEqual([
      { guest: base.guestExternalId, profile: { name: "Ana", username: "ana.travels" } },
    ]);
  });

  it("reads the name again at once after a deletion, but waits after a failed read (VAY-2714)", async () => {
    const { intake, profiles } = setup(replied);
    await intake.accept([guest("m1")]);
    await settle(intake);
    expect(profiles).toHaveLength(1);
    // A deletion request makes the conversation anonymous: the next message starts a new chat.
    profiles.length = 0;
    await intake.accept([guest("m2")]);
    await settle(intake);
    expect(profiles).toEqual([
      { guest: base.guestExternalId, profile: { name: "Ana", username: "ana.travels" } },
    ]);

    const failing = setup(replied, { profiles: [null, { name: "Ana", username: "ana.travels" }] });
    await failing.intake.accept([guest("m1")]);
    await settle(failing.intake);
    await failing.intake.accept([guest("m2")]); // within 10 minutes of the failed read
    await settle(failing.intake);
    expect(failing.profiles).toEqual([]);
  });

  it("answers one message at a time per chat", async () => {
    let running = 0;
    let most = 0;
    const { intake } = setup(async () => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 2));
      running -= 1;
      return replied();
    });

    await intake.accept([guest("m1"), guest("m2"), guest("m3")]);
    await settle(intake);
    expect(most).toBe(1);
  });

  it("records the team's Instagram-app reply only when it is not Concierge's own echo", async () => {
    const { intake, recorded } = setup(async (event) =>
      event.messageId === "own"
        ? { outcome: "silent", reason: "own_echo" }
        : { outcome: "team_took_over", conversationId: "c" },
    );

    await intake.accept([team("own"), team("t1")]);
    expect(recorded).toEqual([]);
    await settle(intake);
    expect(recorded).toEqual([
      expect.objectContaining({ messageId: "t1", sender: "team", text: "Hi!", attachment: false }),
    ]);
  });

  it("waits for an echo, but idle() handles waiting echoes at once", async () => {
    const { intake, recorded } = setup(
      async () => ({ outcome: "team_took_over", conversationId: "c" }),
      { echoDelayMs: 60_000 },
    );

    await intake.accept([team("t1")]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(recorded).toEqual([]);
    await intake.idle();
    expect(recorded).toEqual([expect.objectContaining({ messageId: "t1", sender: "team" })]);
  });

  it("removes an unsent message's text from the Inbox without asking Concierge", async () => {
    const { intake, forgotten, handled } = setup(replied);

    await intake.accept([{ ...base, kind: "message_unsent", messageId: "m1" }]);
    await settle(intake);
    expect(forgotten).toEqual([
      {
        propertyId: CONNECTION.propertyId,
        accountId: CONNECTION.externalAccountId,
        guestId: base.guestExternalId,
        sentAt: AT,
        messageId: "m1",
      },
    ]);
    expect(handled).not.toHaveBeenCalled();
  });

  it("skips a message the database refuses for good, and asks Meta again for anything else", async () => {
    const refusing = setup(replied, {
      refuse: (message) =>
        message.messageId === "bad"
          ? Object.assign(new Error("invalid byte sequence: guest text"), { code: "22021" })
          : null,
    });
    await refusing.intake.accept([guest("bad"), guest("m2")]);
    await settle(refusing.intake);
    expect(refusing.recorded.map((message) => message.messageId)).toEqual(["m2"]);
    expect(refusing.handled).toHaveBeenCalledTimes(1);
    expect(refusing.log.warn).toHaveBeenCalledWith(
      { errorName: "Error", errorCode: "22021" },
      "Concierge skipped a message the Inbox refused",
    );

    const down = setup(replied, {
      refuse: () => Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
    });
    await expect(down.intake.accept([guest("m1")])).rejects.toThrow("ECONNREFUSED");
    expect(down.handled).not.toHaveBeenCalled();
  });

  it("skips accounts no longer connected, and keeps going when Concierge fails", async () => {
    const { intake, recorded, handled, log } = setup(async () => {
      throw Object.assign(new Error("Failing row contains guest text"), { code: "23514" });
    });

    await intake.accept([{ ...guest("m1"), externalAccountId: "17841499999999999" }, guest("m2")]);
    await settle(intake);
    expect(recorded.map((message) => message.messageId)).toEqual(["m2"]);
    expect(handled).toHaveBeenCalledTimes(1);
    // Only the error's kind is logged, never its text.
    expect(log.warn).toHaveBeenCalledWith(
      { errorName: "Error", errorCode: "23514" },
      "Concierge could not handle an Instagram event",
    );
  });
});

describe("Concierge on shutdown (VAY-2691)", () => {
  const slowly = (ms: number) => async (): Promise<EventOutcome> => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    return replied();
  };

  it("answers what it took, then refuses new deliveries so Meta sends them again", async () => {
    const { intake, handled } = setup(slowly(20));
    await intake.accept([guest("m1")]);
    await intake.close();
    expect(handled).toHaveBeenCalledTimes(1);
    await expect(handled.mock.results[0]!.value).resolves.toEqual(await replied());
    await expect(intake.accept([guest("m2")])).rejects.toMatchObject({ name: "Closing" });
    expect(handled).toHaveBeenCalledTimes(1);
  });

  it("waits for a delivery still being taken, its answer and its echo", async () => {
    const { intake, handled, recorded } = setup(
      async (event) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return event.kind === "team_reply"
          ? { outcome: "team_took_over", conversationId: "c" }
          : replied();
      },
      { recordMs: 20, echoDelayMs: 60_000 },
    );
    const taking = intake.accept([guest("m1"), team("t1")]);
    await intake.close();
    await taking;
    expect(recorded.map((message) => message.messageId)).toEqual(["m1", "t1"]);
    expect(handled.mock.calls.map(([event]) => event.messageId)).toEqual(["m1", "t1"]);
  });

  it("finishes before the database connections close, as the server shuts down", async () => {
    let open = true;
    const answered: string[] = [];
    const { intake } = setup(async (event) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (!open) throw new Error("Cannot use a pool after calling end on the pool");
      answered.push(event.messageId);
      return replied();
    });
    const app = Fastify();
    closeConciergeOnShutdown(app, { stop: () => intake.close(), close: async () => {} });
    // As in server.ts: the pools' hook comes later and so runs first among the onClose hooks.
    app.addHook("onClose", async () => {
      open = false;
    });
    await app.ready();

    await intake.accept([guest("m1")]);
    await app.close();
    expect(answered).toEqual(["m1"]);
    expect(open).toBe(false);
  });

  it("stops the workers before the intake, so a reminder's echo isn't read as the team's", async () => {
    const steps: string[] = [];
    const worker = (name: string, ms: number) => ({
      close: async () => {
        await new Promise((resolve) => setTimeout(resolve, ms));
        steps.push(name);
      },
    });
    await stopConcierge([worker("reminders", 15), null, worker("confirmations", 5)], {
      close: async () => void steps.push("intake"),
    });
    expect(steps).toEqual(["confirmations", "reminders", "intake"]);
  });

  it("goes on with the shutdown when Concierge doesn't stop in time", async () => {
    const app = Fastify();
    const warn = vi.spyOn(app.log, "warn");
    const close = vi.fn(async () => {});
    let stopped = false;
    closeConciergeOnShutdown(
      app,
      { stop: () => new Promise(() => void (stopped = true)), close: async () => {} },
      20,
    );
    app.addHook("onClose", close);
    await app.ready();
    await app.close();
    expect(stopped).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      { limitMs: 20 },
      "Concierge did not stop in time; the shutdown goes on",
    );
  });

  it("is wired into the API's shutdown, and not closed after the pools", () => {
    const server = readFileSync(new URL("../server.ts", import.meta.url), "utf8");
    expect(server).toContain(
      "if (conciergeRuntime) closeConciergeOnShutdown(app, conciergeRuntime);",
    );
    expect(server).not.toMatch(/conciergeRuntime\??\.(close|stop)\(/);
  });
});
