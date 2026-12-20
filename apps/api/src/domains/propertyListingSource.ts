// VAY-2729 (AI onboarding from an Airbnb link, VAY-2721; decision 8 of 2026-12-18): the Airbnb
// listing a new hotel is set up from, kept so the same listing can't set up a second hotel from any
// account (migration 0590). One row per property; an Undo clears the listing (NULL), and the
// revision counts every change.
import { narrowingAllowsChange, type AuthorityNarrowing } from "@vayada/backend-auth";
import type pg from "pg";

/** Airbnb's listing number from a listing's address: https://www.airbnb.<tld>/rooms/<id>. */
export function airbnbListingIdFromUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port) {
    return null;
  }
  // airbnb.com, airbnb.de, airbnb.co.uk, de.airbnb.ch, m.airbnb.com ...: Airbnb's own hosts only.
  if (!/^([a-z]{1,3}\.)?airbnb\.(com|[a-z]{2}|com?\.[a-z]{2})$/.test(parsed.hostname)) return null;
  const match = /^\/rooms\/(?:plus\/)?([1-9][0-9]{0,24})\/?$/.exec(parsed.pathname);
  return match ? match[1]! : null;
}

/** The listing's address as vayada shows it back. */
export const airbnbListingUrl = (listingId: string) => `https://www.airbnb.com/rooms/${listingId}`;

export type ListingSourceScope = Readonly<{
  organizationId: string;
  propertyId: string;
  actorUserId: string;
  /** An AI request's limits (VAY-2522): a change is refused unless they allow it. */
  authorityNarrowing?: AuthorityNarrowing | null;
}>;

export type ListingSourceState = Readonly<{
  /** 0 while no listing was ever recorded. */
  revision: number;
  listing: Readonly<{ provider: "airbnb"; listingId: string; url: string }> | null;
}>;

export type ListingSourceChange = Readonly<{
  expectedRevision: number;
  /** The listing to record, or null to clear it (Undo). */
  listingId: string | null;
}>;

export type ListingSourceResult =
  | Readonly<{
      ok: true;
      revision: number;
      replayed: boolean;
      listingId: string | null;
      /** The listing before (Undo puts it back). */
      previousListingId: string | null;
    }>
  | Readonly<{
      ok: false;
      code: "property_not_found" | "revision_conflict" | "listing_already_used";
    }>;

/** VAY-2723: who ticked "this is my own listing" on the AI connect page, and when (the first tick). */
export type OwnListingConfirmation = Readonly<{ confirmedByUserId: string; confirmedAt: string }>;

export type PropertyListingSourceRepository = {
  read(scope: ListingSourceScope): Promise<ListingSourceState | null>;
  change(scope: ListingSourceScope, change: ListingSourceChange): Promise<ListingSourceResult>;
  /** Records the tick once; a second one keeps the first. Null: not this actor's property. */
  confirmOwnListing(scope: ListingSourceScope): Promise<OwnListingConfirmation | null>;
};

const PERMISSION = "hotel_catalog.setup.manage";

/**
 * The property, when the actor may set it up on this account: the owner or operator link and the
 * setup permission, as hotelCatalogStep1Repository's lockAuthorizedProperty. A change also needs
 * the AI request's limits to allow changing the property (authoritySites.ts
 * property_listing_source_scope).
 */
async function authorizedProperty(
  client: pg.PoolClient,
  scope: ListingSourceScope,
  forChange: boolean,
): Promise<boolean> {
  if (forChange && !narrowingAllowsChange(scope.authorityNarrowing ?? null, scope.propertyId)) {
    return false;
  }
  const result = await client.query(
    `SELECT property.id
     FROM hotel_catalog.properties property
     JOIN identity.organizations organization
       ON organization.id = $1::uuid
      AND organization.kind = 'hotel_group'
      AND organization.status = 'active'
     JOIN identity.organization_resource_links resource
       ON resource.organization_id = organization.id
      AND resource.product = 'hotel_catalog'
      AND resource.resource_type = 'property'
      AND resource.resource_id = property.id::text
      AND resource.relationship IN ('owner', 'operator')
      AND resource.status = 'active'
     JOIN identity.users actor
       ON actor.id = $3::uuid
      AND actor.status = 'active'
     JOIN identity.organization_memberships membership
       ON membership.organization_id = organization.id
      AND membership.user_id = actor.id
      AND membership.status = 'active'
     JOIN identity.role_permission_grants permission_grant
       ON permission_grant.organization_kind = 'hotel_group'
      AND permission_grant.role_key = membership.role_key
      AND permission_grant.permission_key = $4
     WHERE property.id = $2::uuid
     ${
       forChange
         ? `FOR UPDATE OF property
     FOR SHARE OF organization, resource, actor, membership
     FOR KEY SHARE OF permission_grant`
         : ""
     }`,
    [scope.organizationId, scope.propertyId, scope.actorUserId, PERMISSION],
  );
  return result.rowCount === 1;
}

type Row = { revision: number; listingId: string | null };

async function current(client: pg.PoolClient, propertyId: string): Promise<Row | null> {
  const result = await client.query<Row>(
    `SELECT revision, listing_id AS "listingId"
     FROM hotel_catalog.property_listing_sources WHERE property_id = $1::uuid`,
    [propertyId],
  );
  return result.rows[0] ?? null;
}

const stateOf = (row: Row | null): ListingSourceState => ({
  revision: row?.revision ?? 0,
  listing: row?.listingId
    ? { provider: "airbnb", listingId: row.listingId, url: airbnbListingUrl(row.listingId) }
    : null,
});

export function createPgPropertyListingSourceRepository(
  pool: pg.Pool,
): PropertyListingSourceRepository {
  async function inTransaction<T>(work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const value = await work(client);
      await client.query("COMMIT");
      return value;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  return {
    read: (scope) =>
      inTransaction(async (client) =>
        (await authorizedProperty(client, scope, false))
          ? stateOf(await current(client, scope.propertyId))
          : null,
      ),

    change: (scope, change) =>
      inTransaction(async (client): Promise<ListingSourceResult> => {
        if (!(await authorizedProperty(client, scope, true))) {
          return { ok: false, code: "property_not_found" };
        }
        const before = await current(client, scope.propertyId);
        const revision = before?.revision ?? 0;
        if (revision !== change.expectedRevision) {
          // A retry of the change that made this revision gets it back.
          return revision === change.expectedRevision + 1 && before?.listingId === change.listingId
            ? {
                ok: true,
                revision,
                replayed: true,
                listingId: change.listingId,
                previousListingId: null,
              }
            : { ok: false, code: "revision_conflict" };
        }
        if (change.listingId !== null) {
          // Another property's listing (any account): one listing, one hotel. Under the unique
          // constraint, too; this read only names it.
          const taken = await client.query(
            `SELECT 1 FROM hotel_catalog.property_listing_sources
             WHERE provider = 'airbnb' AND listing_id = $1 AND property_id <> $2::uuid`,
            [change.listingId, scope.propertyId],
          );
          if (taken.rowCount) return { ok: false, code: "listing_already_used" };
        }
        try {
          await client.query("SAVEPOINT listing_source");
          await client.query(
            `INSERT INTO hotel_catalog.property_listing_sources
               (property_id, provider, listing_id, revision, updated_by_user_id, updated_at)
             VALUES ($1::uuid, 'airbnb', $2, $3, $4::uuid, now())
             ON CONFLICT (property_id) DO UPDATE
               SET listing_id = EXCLUDED.listing_id, revision = EXCLUDED.revision,
                   updated_by_user_id = EXCLUDED.updated_by_user_id, updated_at = now()`,
            [scope.propertyId, change.listingId, revision + 1, scope.actorUserId],
          );
        } catch (error) {
          // Another account recorded the same listing at the same moment.
          if ((error as { code?: string }).code === "23505") {
            await client.query("ROLLBACK TO SAVEPOINT listing_source");
            return { ok: false, code: "listing_already_used" };
          }
          throw error;
        }
        return {
          ok: true,
          revision: revision + 1,
          replayed: false,
          listingId: change.listingId,
          previousListingId: before?.listingId ?? null,
        };
      }),

    confirmOwnListing: (scope) =>
      inTransaction(async (client): Promise<OwnListingConfirmation | null> => {
        if (!(await authorizedProperty(client, scope, true))) return null;
        await client.query(
          `INSERT INTO hotel_catalog.property_own_listing_confirmations
             (property_id, confirmed_by_user_id, confirmed_at)
           VALUES ($1::uuid, $2::uuid, now())
           ON CONFLICT (property_id) DO NOTHING`,
          [scope.propertyId, scope.actorUserId],
        );
        const row = await client.query<{ confirmedByUserId: string; confirmedAt: Date }>(
          `SELECT confirmed_by_user_id AS "confirmedByUserId", confirmed_at AS "confirmedAt"
           FROM hotel_catalog.property_own_listing_confirmations WHERE property_id = $1::uuid`,
          [scope.propertyId],
        );
        const confirmation = row.rows[0]!;
        return {
          confirmedByUserId: confirmation.confirmedByUserId,
          confirmedAt: confirmation.confirmedAt.toISOString(),
        };
      }),
  };
}
