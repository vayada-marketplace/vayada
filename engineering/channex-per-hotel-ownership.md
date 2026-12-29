# Channex ownership per hotel

VAY-2108. Contract for running Channex in the target one hotel at a time, while legacy keeps
running Channex for every other hotel (VAY-1362 phased waves, runbook #3042).

## The gate

The target owns a hotel's Channex property only when **all** of these hold:

- an active `pms.channel_binding_claims` row for the property;
- a `pms.channel_connections` row that is `connected` on the **same** external id (booking writes
  and feed pulls require `connected`; a `degraded` connection keeps its receipts but is not pulled);
- outside staging Channex, neither id is one of the staging/test ids reserved by migration 0432
  (`CHANNEX_RESERVED_TEST_IDS`).

Every Channex path that writes or pulls for a hotel checks the gate. Webhook routing only
attributes events, so it follows the active claim alone: a claimed hotel whose connection is
briefly degraded or disconnected keeps its receipts, and the jobs re-check the connection. The claimed scope (rollout
below) adds a production next-api env allowlist on top, so a hotel also has to be named there.
The global capability modes stay as kill switches; they never select hotels.

**Ownership from claims (VAY-2654).** `PMS_CHANNEX_OWNERSHIP` decides how next-api reads the owned hotels:

- `list`, the default, means exactly `PMS_CHANNEX_OWNED_PROPERTY_IDS`.
- `claims` means that list plus every hotel with an active `handover` or `self_serve` claim whose
  connection on the same external id is `connected` or `degraded` and whose ids aren't reserved.
  next-api reads them from the database at start and every minute, and logs each hotel that joins
  or leaves (`apps/api/src/channexOwnedHotels.ts`). `enable` claims, from Booking Admin's Airbnb
  import, never count.

Under `claims`, an `attach` alone makes a hotel owned within a minute: its ARI syncs, feed pulls and
offer provisioning start. So finish the booking copy before full ARI exactly as below. Before
switching to `claims`, run `CHANNEX_OWNED_HOTELS_SQL` read-only in production and confirm it returns
only the hotels meant to be owned.

| Path                                                                     | Where                                                                                 |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Webhook routing (booking, message, alert, alteration), active claim only | `platform/providerWebhooks.ts` `resolveChannexPropertyId`                             |
| Booking persistence (webhook hint and pulled revisions)                  | `jobs/channexBookings.ts` `persist`                                                   |
| Management plans (sync_bookings, ARI, provisioning)                      | `integrations/channexManagementPlans.ts` `activeExternalPropertyId` (already refuses) |

Known exceptions, outside the gate until a later slice: review ingestion resolves a property by
its external id alone (`jobs/channexReviews.ts`), and message persistence checks only the
connection (`jobs/channexMessages.ts`). Neither creates bookings, inventory or ARI. Under the
claimed scope, the messaging capability stays `observe_only`; Booking.com and Airbnb messages
come into the PMS Inbox per hotel instead (VAY-2605): `PMS_CHANNEX_MESSAGE_PROPERTY_IDS` (owned
hotels whose message webhooks are imported) and `PMS_CHANNEX_MESSAGE_REPLY_PROPERTY_IDS` (of
those, the hotels whose staff reply through Channex). Bookings and alterations keep
`CHANNEX_WEBHOOK_INTAKE_MODE=observe_only`.

Trigger 0128 creates an **active** `migration` claim whenever a connection with a `vay1351-*`
`migrationRunId` gets an external id while it has no claim. So imported cohort hotels arrive
handover-pending: no claim row, connection `disconnected`, external id `NULL`, the legacy id in
`connection_metadata.legacyExternalPropertyId`. Nothing but the handover executor may set their
external id.

## Handover (H.2) and revoke

An audited executor, run through a reviewed platform runner mode with Flamur's go:

- `target:channex:handover activate`, in one transaction: cohort membership and the legacy-disable readback (F.7)
  are recorded; the legacy id is unique, not reserved and not claimed elsewhere; then the claim
  is inserted as active with `claim_source = 'handover'` (or a released handover claim is
  reactivated) **before** the connection gets the external id and turns `connected`. Inserting
  the claim first is what keeps trigger 0128 from writing its own claim.
- `target:channex:handover attach` is the takeover for a hotel that was **not** imported: a fresh
  target property (normal onboarding) takes over the Channex property the old system ran. It
  takes the Channex id, the legacy-disable readback and a reviewed manifest (the Channex room
  type per target room type, the Channex rate plans to adopt under each, the capabilities). In
  one transaction it inserts the `handover` claim, connects the connection (inserting one when
  the hotel never pressed "Enable connection"), writes the room-type mappings, one
  `pms.rate_plans` row (`CH-<id prefix>`) plus its mapping per adopted Channex rate plan, and
  queues the booking copy below. It refuses when another target property holds the Channex id
  in any claim state, when the property already has an external id, and when an active room
  type is neither mapped nor named as deliberately unmapped. The adopted rate plans are what
  booking intake needs: every OTA booking references the rate plans the old system created in
  Channex. The rate-owner registry (0314) allows one owner per Channex rate plan, a legacy
  mapping or an offer target, so the adopted plans stay legacy mappings for booking intake
  only (decided 2026-10-27). Our published offers create **new** Channex rate plans under the
  same rooms; on switch day the Booking.com and Airbnb rate mapping inside Channex moves from
  the old plans to the new ones before full ARI goes out. The old Channex rate plans stay:
  never delete them, bookings made under them keep arriving through the adopted mappings.
  Booking intake also resolves the offer-owned plans (VAY-2108 W2c). When no active legacy
  mapping matches a stay's Channex room and rate plan, and the 0314 registry names an offer
  target as the plan's owner, the stay lands on the target's room type if the booking's Channex
  room maps to that room type (active mapping, active and not closed room type) and the plan is
  the target's active version on the connection's current binding. A modification of a stay that
  already landed on that target also accepts the target's earlier versions and bindings, so OTA
  changes to accepted bookings keep arriving after an offer moves to a new Channex plan. The
  stay's rate plan stays empty (`pms.rate_plans` holds legacy plans only); the assignment keeps
  `channexOffer` (target, version, offer, Channex plan). The reservation page names the offer
  while the stay keeps that room type and plan and the offer is still published. Everything else
  still refuses with `operational_mapping_unavailable`: an unknown plan, a plan of a disabled
  legacy mapping (the registry keeps it legacy-owned), a new booking on a superseded version's
  plan, a target without an active version, a version from an earlier binding, a retired or
  closed room type, or a Channex room that maps to another room type. So remap the OTAs only to
  published, active offer plans, and remap them again when an offer gets a new Channex plan.
- `target:channex:handover revoke` is the inverse of both, also in one transaction: the connection goes back to `disconnected`
  with a `NULL` external id, mappings are disabled, then the claim becomes `released`. A second
  `attach` reuses the retained rows. Every command writes an audit row; re-running an applied
  plan reports `replayed=true`.
- Never the `disable` command: it deletes the Channex property. Never `enable` either.

### The booking copy on switch day

Legacy acknowledged every revision of the hotel, so the feed shows none of its existing
bookings. The attach apply queues one `channex.resync-bookings` job for the binding. The
claimed feed-pull loop runs it on the API login: it lists the hotel's bookings with a
departure from yesterday (UTC) on, fetches each booking's latest revision and queues it exactly
like a pulled revision; the booking worker persists it through the same room and rate mapping
and the same inventory lock. The ingest job's own acknowledgement answers 404 for those
revisions and counts as done. A failed booking spends one of the job's three attempts (five
minutes apart); Channex rate limiting or a worker shutdown gives the attempt back; a binding
that changed since the attach, or a hotel with more than 2,000 upcoming bookings, fails the
job at once and needs its own plan. A crashed run gets its next attempt after two hours. Only
the production worker takes the job (the payload carries no host until the claim stamps it).
The list starts two UTC days back, so stays that departed yesterday in any hotel timezone are
copied too and show as past stays. A run that exceeds its eight-minute budget pauses with the
ids it queued and the next run continues from there. Full ARI must
wait until the resync job succeeded (`job_metadata.bookings` = `promoted`), or the rooms look
free. Direct bookings from the old booking engine are
re-entered as manual bookings in the new PMS (they block the units the same way).

## Booking intake

Legacy pulls the booking-revision feed for every active connection every 5 minutes and
acknowledges every revision it sees. An acknowledgement removes the revision from the shared
feed. So the target starts pulling a hotel only after legacy's local disable for that hotel,
which is why the executor requires the F.7 readback. Wave 1 is pull-only: a scheduled pull
every 5 minutes for each gated hotel, on the API runtime login. The property-scoped booking
webhook (runbook P17) comes later. Before it does, `CHANNEX_WEBHOOK_INTAKE_MODE` stays
`observe_only`: in `mutating` mode, a claimed hotel whose connection is down would get booking
and message jobs that retry and then dead-letter.

**After a pull outage, re-run the booking copy.** The feed does not keep an unacknowledged
revision for good. Channex documents only that it is served for 30 minutes, followed by an email
warning, and states no retention. In W3's S1 re-test (2026-10-28) staging revision 0c5db7c0
was still pending acknowledgement but had left the feed within about 16 hours. So when the
hotel's pulls have not run, or failed, for more than 30 minutes, queue a new
`channex.resync-bookings` job for its current binding. Use the attach job's payload, with a new
suffix on the job key (the attach key is taken). It copies every booking departing from yesterday
on; revisions already imported replay harmlessly. No runner action exists for this yet; it is a
production write, so Flamur's go. "Retry import" is not affected: it reads the alert's revision
by id when the feed no longer lists it.

### When intake refuses a booking

The OTA has already confirmed the booking, so a refusal must never be silent (VAY-2108 W1d):

- Every dead-lettered ingest job writes a `booking_not_imported` alert in the same transaction
  (PMS → Channel manager → Channel alerts), with the OTA, its reservation code, the stay, the
  Channex room and rate ids and the reason. The worker logs each one with the property id and
  reason. "Retry import" re-ingests the revision once the cause is fixed. An applied later
  revision of the same booking, or its cancellation, closes the alert.
- A refused revision is **not** acknowledged, so Channex keeps it pending and emails a warning. Both feed readers
  (the scheduled pull and the webhook-hint load) page through the whole feed, at most 20 pages of
  100 per run; a longer feed is logged with the hotel. Refused revisions never hide newer ones.
- A booking on `closed` or `linked_stop_sell` nights is saved (VAY-1981 refused it): its rooms get
  `inventoryWarning` in the assignment payload, and the hotel gets a `booking_on_closed_night`
  alert to check it can host the guest ("Mark checked" closes it; so does a later revision that
  moves the stay or cancels it). The switch-day booking copy uses the same path. The
  property-scoped Airbnb alteration runtime (off in production) still refuses closed nights.
- Still refused, now with the alert: more rooms than physically exist, nights beyond the open
  calendar (no inventory day yet), unmapped rooms or rates, and a stay change on a room the host
  chose by hand (VAY-2385).

## Rollout

1. Gate and executor ship inert. Production next-api keeps booking sync, ARI and provisioning
   `observe_only`.
2. Booking path: next-api `CHANNEX_ADMIN_MANUAL_BOOKING_SYNC_MODE=target-owned` and
   `PMS_CHANNEX_BOOKING_SYNC_MODE=mutating`. `CHANNEX_WEBHOOK_INTAKE_MODE` stays `observe_only`.
   This setting exists only on next-api. The legacy variable of the same name freezes legacy
   polling for every hotel and is never set during a wave.
3. Per hotel: legacy disable and readback, then `attach` (or `activate` for an imported row),
   then the booking copy and the first pull within minutes. Then the offers create their rate
   plans, the OTA rate mapping in Channex moves to them, and only then full ARI.
   - **Before attach, check the hotel's calendar**, so its OTA bookings land without warnings:
     the operating calendar is year-round, or its seasons match what the OTAs sell; calendar
     auto-open is On (rolling 12 months); no mapped room type is retired; room types share a
     linked inventory group only if the OTAs sell them the same way; and a read-only count shows
     0 `closed` and 0 `linked_stop_sell` inventory days for every mapped room type over the open
     calendar, including the nights of the bookings the copy brings in. Every one of those nights
     must have an inventory day, past nights of guests already in house included, or the copy
     refuses that booking (with the alert).
   - **Before full ARI, make sure Booking.com and Airbnb cannot sell beyond our open calendar.**
     Legacy's last push may reach further than our 12 months: read the hotel's furthest open
     night in Channex, and if it lies past our last inventory day, close those nights in Channex
     (a Channex write, so Flamur's go). A booking there is refused, with the alert.
4. ARI and published offers (D7): `PMS_CHANNEX_ARI_SYNC_MODE` and `PMS_CHANNEX_PROVISIONING_MODE`
   turn `mutating` together under the claimed scope, on top of booking sync. The worker then runs
   under the claimed DB scope (0519: new RLS helper, the pinned scope functions untouched, digests
   re-pinned) after the platform's claimed grant and preflight. It claims `sync_ari` and
   `provision` jobs only for the owned hotels that pass the gate, plus unbound `enable` jobs.
   Provisioning (D7b, VAY-2656) creates the missing Channex room types of a hotel that connected
   itself (a `self_serve` claim, self-serve set-up only): rooms without any mapping row, looked up
   by exact provider title first. It is dark until `PMS_CHANNEX_SELF_SERVE=true`: the worker then
   claims plain provisioning jobs, and the plan runs only for a `self_serve` claim. A taken-over
   hotel (handover) never gets room types this way; its rooms come from the reviewed manifest.
   The worker records each mapping through the 0580 insert policy (self-serve hotel, connected
   binding, active room, insert only: 0408's lock-only policy still forbids edits) with the
   INSERT grant from the platform's self-serve grant mode. Order: an image that accepts the
   post-0580 policies, then 0580, then the grant, then `PMS_CHANNEX_SELF_SERVE=true`. The
   preflight refuses the grant without the policy (`claimed_grant_before_policy`) and, with the
   switch on, the policy without the grant (`grant_missing`). Rollback: switch off, then revoke
   the grant. A room whose only mapping is disabled or stale fails the job
   (`CHANNEX_MAPPING_REPAIR_REQUIRED`) instead of passing silently, because the worker cannot
   refresh it. Rate plans come only from published offers, which the
   owned hotels provision through the published-offer route. The
   ARI schedule enqueues a full sync for each owned, claimed hotel whenever its pricing, rooms,
   mappings, inventory or closures change, or the local date moves. Then the initial offer ARI
   with `stop_sell=true`, activation, and ongoing delivery
   (`engineering/channex-ongoing-offer-ari.md`) once `PMS_CHANNEX_OFFER_ARI_DELIVERY_ENABLED` is on.
5. Self-serve ready check (VAY-2656, screen 1): `GET .../channel-manager/self-serve`, only with
   `PMS_CHANNEX_SELF_SERVE=true` (404 otherwise; a runtime without the PMS calendar readers fails at
   startup), for everyone who reads the Channel manager page. Only hotels on
   `PMS_CHANNEX_SELF_SERVE_PROPERTY_IDS` (the pilot list) are checked; others read
   `available: false`. With `PMS_CHANNEX_SELF_SERVE_ALL_OWNERS=true` instead (VAY-2652; the API
   refuses to start with a list next to it, so the platform change sets one and empties the other)
   every hotel takes part except the listed owned hotels, the reserved test identities and any
   hotel with a Channex claim the set-up didn't make (a handover, a staff enable), a Channex
   connection or an import from the old system; those keep the normal page and never run the ready
   check. The same check guards Start, Retry and every channel action, Pause included, and the
   runners skip the never list. Airbnb stays closed for every hotel (`airbnb_not_available_yet`).
   Rollback: switch self-serve off, close sales, wait for the stop-sell, revoke, revoke the grant.
   Don't go back to a pilot list while any hotel outside it has a `self_serve` claim: off the list
   its owner can't pause and a running pause stops moving. It checks what the set-up depends on, read the same way: sellable room types
   (the provisioning query); a real, current published price for each (not the first run's
   placeholder, no moved source, no published room that is no longer active, and a readable
   freshness report: offer creation refuses the others as `owner_unavailable`); inventory ready for
   the hotel's today plus 365 nights (the full sync's launch-readiness call) with auto-open rolling;
   the location's time zone and the pricing currency (a room type's own currency always equals it;
   room types made in the PMS have none). The set-up must create the Channex property in the
   pricing currency (part 2b-2; today's enable plan takes a room type's currency, else EUR). It refuses a hotel with
   any Channex claim or id, an imported hotel, a hotel that isn't active, and the reserved test
   identities: those stay with the handover. Only the account owner (`finance.billing.manage` on
   the owner link) gets `canStart`.
6. Self-serve set-up (VAY-2656, screen 2): the owner's `POST .../self-serve/start` (pilot hotel,
   ready check green) writes the hotel's `pms.channex_self_serve_setups` row (0581) and queues the
   enable command in one transaction. A runner on the API login (every 30 s, background workers
   only) moves each running set-up through its steps: `create_property` (the enable job creates
   the Channex property in the pricing currency, its `enable` claim and the connected
   connection) → `convert_claim` (the API makes that claim `self_serve`, the only source change
   0582's guard allows, audited; without the guard the step stops with `claim_guard_missing`;
   then it refreshes ownership and queues the plain provisioning command) → `create_room_types`
   (the worker's D7b provisioning; every sellable room type mapped) → `create_rates` (the full
   syncs create one Channex rate per published offer of each mapped room; the step waits until
   each is active on the current binding) → `open_sales` (the hotel's active rates on the current
   binding, self-serve claim only; no channel exists, so nothing sells) → `send` (every night of
   the full sync's window confirmed for every mapped room by its read-back, past Channex's
   cut-off, and a reconciled rate delivery since sales opened for every date) → `ready`. A failed
   command, a dead-lettered full sync or an overdue step stops the set-up with a code
   (`GET .../self-serve/setup` shows it); the owner's `POST .../self-serve/setup/retry` runs that
   step again, queueing a failed command once more. Nothing is undone on its own. Order: the image
   with 0581 and the post-0582 catalog digest, then 0582 one release later, then the grant and
   `PMS_CHANNEX_SELF_SERVE=true` with the pilot list. Rollback of a self-serve hotel (VAY-2656), in this order: the switch off
   (no new set-ups); `pnpm target:channex:handover close-sales` for the hotel, then wait until the
   full sync has delivered the stop-sell (the hotel is still owned, so it does); then
   `target:channex:handover revoke`. Revoke refuses a self-serve hotel with open sales (`sales_open`):
   it would only close them in the database, since the revoke drops the hotel from the owned hotels
   at once. It releases the self_serve claim like a handover one (disconnects the connection, disables
   its mappings) without a handover marker, stops the hotel's set-up as `revoked` at the step it
   reached, a finished one too (0583; Retry refuses it), and audits
   `pms.channex.self_serve.revoked`. Then revoke the worker's self-serve grant. Enable, migration,
   adoption and repair claims stay refused. The Channex property stays; starting over afterwards needs
   reviewed SQL (Start, enable and attach all refuse the released claim).
7. Batched sends of a self-serve hotel (VAY-2679): its free rooms go to Channex in batches (up to 100
   date ranges per POST, VAY-2565) because its active claim is `self_serve`; nobody maintains a list.
   A new rate's first closed prices go in batches too: one `channex_offer_ari_attempts` row per POST,
   its nights as date ranges in `request_body`, every night read back on its own. Evidence
   (`schemaVersion` 2) names the nights it does not prove: `unconfirmed` ones go out again, `passed`
   ones (gone before the read) never do. A night Channex doesn't take three times in one sync job
   stops that job with `initial_night_refused <date>`; the rate stays closed, and the next sync or
   Retry tries again with a fresh count; a batch Channex never answers usably counts its releases per
   job the same way. Rollback: an older image can't read a batch row. For a rate that isn't active
   yet it stops there (an open batch as `ari_attempt_unavailable`, a settled one as
   `ari_reconciliation_required`), so a hotel in the middle of a set-up waits with its rate closed
   until roll-forward. Rates that are already active are safe; the old code at most sends some closed
   nights again.
   `PMS_CHANNEX_SELF_SERVE_BATCH=false` goes back to one night per POST without a release; an open
   batch is settled first. It doesn't depend on `PMS_CHANNEX_SELF_SERVE`: with that off, connected
   hotels keep syncing in batches. While it is on, the worker refuses to start without the batch
   grants, so before revoking them set it to `false` and empty the hotel list. Taken-over hotels
   follow only `PMS_CHANNEX_AVAILABILITY_BATCH_PROPERTY_IDS`.
8. What is live goes before a new rate (VAY-2684, VAY-2685): a full sync sends the hotel's free rooms,
   then the changed prices and stop-sells of its live rates, before it creates a rate or sends a new
   rate's closed nights, and again before the next closed night when something changed meanwhile. So
   neither a long first upload nor a stuck night holds them back. A rate still opens only after a
   fresh free-room pass and with every closed night proven. Channex takes 10 price requests a minute
   per hotel: closed nights stop at 8, so a live price always finds room.
   `PMS_CHANNEX_FREE_ROOMS_FIRST`: `self_serve` (default) for hotels that connected themselves, `all`
   for the hotels on `PMS_CHANNEX_OWNED_PROPERTY_IDS` too, `off` for none (the old order).

Kill switches: modes back to `observe_only` stop every hotel; `revoke` stops one.
