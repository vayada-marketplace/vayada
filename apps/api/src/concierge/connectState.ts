import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { z } from "zod";

/**
 * The `state` that goes through Facebook's login and comes back with the code (VAY-2539). It is
 * signed, lasts 10 minutes and names the hotel and the person who started, so a code that comes
 * back can only finish the connect that the same person started for the same hotel.
 */
const LIFETIME_MS = 10 * 60 * 1000;
const payload = z.strictObject({
  hotelId: z.string().min(1).max(128),
  propertyId: z.uuid(),
  userId: z.string().min(1).max(128),
  nonce: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
  expiresAt: z.int().positive(),
});
export type ConnectState = z.infer<typeof payload>;

export function createConnectStateSigner(appSecret: string, now: () => number = Date.now) {
  // A key of its own, derived from the app secret, so the state can't be confused with Meta's own
  // signatures (which use the app secret itself).
  const key = createHmac("sha256", appSecret).update("vayada-concierge-connect-state-v1").digest();
  const mac = (data: string) => createHmac("sha256", key).update(data).digest();

  return {
    sign(input: Pick<ConnectState, "hotelId" | "propertyId" | "userId">): string {
      const data = Buffer.from(
        JSON.stringify({
          ...input,
          nonce: randomBytes(16).toString("base64url"),
          expiresAt: now() + LIFETIME_MS,
        } satisfies ConnectState),
      ).toString("base64url");
      return `${data}.${mac(data).toString("base64url")}`;
    },

    /** The state's contents when it is ours, unexpired and unchanged; otherwise null. */
    verify(state: string): ConnectState | null {
      const [data, signature, extra] = state.split(".");
      if (!data || !signature || extra !== undefined) return null;
      const expected = mac(data);
      const given = Buffer.from(signature, "base64url");
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
      let parsed: ReturnType<typeof payload.safeParse>;
      try {
        parsed = payload.safeParse(JSON.parse(Buffer.from(data, "base64url").toString("utf8")));
      } catch {
        return null;
      }
      if (!parsed.success || parsed.data.expiresAt <= now()) return null;
      return parsed.data;
    },
  };
}
