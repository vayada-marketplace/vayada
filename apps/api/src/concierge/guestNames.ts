import type pg from "pg";

import type { GuestProfile } from "./channel.js";
import type { ConciergeInbox } from "./inbox.js";
import type { ActiveConnection, ConciergeStore } from "./store.js";

/**
 * VAY-2714: staff find a guest's chat for a deletion request by the Instagram username. Before
 * they search, the open chats that still have no username (the read failed, or the guest wrote
 * only once) get it from Meta now, newest first. A search waits for this at most `budgetMs`, with
 * a few reads at once. A chat Meta gives no username for (account gone, no consent, a read that
 * fails) isn't asked again for `retryMs` in this task, so it doesn't keep older chats from a turn.
 */
export const GUEST_NAMES: Readonly<{
  readsPerSearch: number;
  atOnce: number;
  budgetMs: number;
  retryMs: number;
}> = {
  readsPerSearch: 20,
  atOnce: 4,
  budgetMs: 6_000,
  retryMs: 60 * 60 * 1000,
};

const UNNAMED = `
  SELECT c.id, c.property_id AS "propertyId", c.guest_external_id AS "guestId",
         c.inbox_thread_id AS "threadId", k.channel, k.external_account_id AS "accountId"
    FROM booking.concierge_conversations c
    JOIN booking.concierge_connections k ON k.id = c.connection_id AND k.status = 'active'
   WHERE c.anonymised_at IS NULL AND c.guest_username IS NULL
   ORDER BY c.last_guest_message_at DESC NULLS LAST, c.id
   LIMIT $1`;

type Unnamed = {
  id: string;
  propertyId: string;
  guestId: string;
  threadId: string | null;
  channel: ActiveConnection["channel"];
  accountId: string;
};

export type GuestNamerDeps = {
  pool: Pick<pg.Pool, "query">;
  store: Pick<ConciergeStore, "findActiveConnection" | "nameGuest">;
  inbox: Pick<ConciergeInbox, "nameGuest">;
  readProfile(connection: ActiveConnection, guestId: string): Promise<GuestProfile | null>;
  log?: { warn(fields: object, message: string): void };
  limits?: Partial<typeof GUEST_NAMES>;
  now?: () => number;
};

/** Returns a function that names what it can within the budget; it resolves to the chats named. */
export function createGuestNamer(deps: GuestNamerDeps): () => Promise<number> {
  const limits = { ...GUEST_NAMES, ...deps.limits };
  const now = deps.now ?? Date.now;
  const triedAt = new Map<string, number>();

  async function nameOne(chat: Unnamed): Promise<boolean> {
    try {
      const connection = await deps.store.findActiveConnection(chat.channel, chat.accountId);
      if (!connection) return false;
      const profile = await deps.readProfile(connection, chat.guestId);
      if (!profile?.username) return false;
      await deps.store.nameGuest(connection, chat.guestId, profile);
      if (chat.threadId)
        await deps.inbox.nameGuest(
          chat.propertyId,
          chat.threadId,
          profile.name || `@${profile.username}`,
        );
      return true;
    } catch (error) {
      // Only the kind: a database or Meta error can quote guest details.
      deps.log?.warn(
        { errorName: (error as Error).name, errorCode: (error as { code?: unknown }).code },
        "Concierge could not read a guest's username for a privacy search",
      );
      return false;
    }
  }

  return async () => {
    const started = now();
    for (const [id, at] of triedAt) if (started - at >= limits.retryMs) triedAt.delete(id);
    const { rows } = await deps.pool.query<Unnamed>(UNNAMED, [
      limits.readsPerSearch + triedAt.size,
    ]);
    const due = rows.filter((chat) => !triedAt.has(chat.id)).slice(0, limits.readsPerSearch);
    let named = 0;
    const work = (async () => {
      for (let i = 0; i < due.length && now() - started < limits.budgetMs; i += limits.atOnce) {
        const batch = due.slice(i, i + limits.atOnce);
        for (const chat of batch) triedAt.set(chat.id, now());
        const results = await Promise.all(batch.map(nameOne));
        named += results.filter(Boolean).length;
        batch.forEach((chat, k) => results[k] && triedAt.delete(chat.id));
      }
    })();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, limits.budgetMs);
      timer.unref?.();
    });
    await Promise.race([work, late]).finally(() => clearTimeout(timer));
    return named;
  };
}
