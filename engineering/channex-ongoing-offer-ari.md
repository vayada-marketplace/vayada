# Ongoing Channex offer ARI

VAY-2108. Contract for keeping a published offer's Channex rate plan current after activation, and
for opening and closing its sales. Today the replacement pipeline sends one closed initial ARI per
rate plan and date, activates internally, and never sends `stop_sell: false` or later changes. This
contract adds ongoing delivery for hotels the target owns (the per-hotel ownership contract,
`engineering/channex-per-hotel-ownership.md`, VAY-2108 #3075).

## Desired versus last sent

The unit is a key plus a date: `(binding_generation, external_property_id, external_rate_plan_id,
service_date)`. A new binding generation never compares against the old binding's values.

- **Desired** (pricing, `readChannexOfferDesiredAri`): one Channex `values[]` entry per date in the
  window hotel-local today through `DEFAULT_FULL_ARI_DAYS_AHEAD`. It holds `rates` sorted by
  occupancy, `min_stay_arrival`, `min_stay_through`, `max_stay`, `closed_to_arrival`,
  `closed_to_departure` and `stop_sell`, plus `valueSha256` over the canonical sorted-key JSON of the
  whole entry (provider ids and date included). A single builder (`buildChannexOfferAriValue`)
  produces both initial and ongoing values. An unpriced night is restriction-only (`stop_sell: true`,
  no rates) and is never merged with priced nights.
- **Last sent:** the most recent _reconciled_ write for the full key, across both the initial ARI
  attempts (`request_body.values[0]`, hashed with the same builder) and the ongoing deliveries
  (`channex_offer_ari_delivery_dates`), ordered by when the write was made.
- A date is sent when the desired sha differs from the last-sent sha. Dates entering the horizon
  have no last-sent value and are sent.

## Sales state

`pms.channex_offer_targets.sales_state` is `closed` (the default, also right after activation) or
`open`. Desired `stop_sell` = the rules' stop-sell **or** `sales_state <> 'open'`, so there is no
other stop-sell path. The state changes only through the audited `target:channex:handover
open-sales|close-sales` commands, which run through the reviewed platform runner and touch the
database only. Opening re-sends every date once, because the initial values carry `stop_sell: true`.
An open state always has `sales_state_changed_at`. Moving `active_version` (a new version or binding)
resets the state to `closed` (trigger from 0521), so a new provider configuration never opens
without a new command. The one exception (0587, VAY-2675): a version that changes only the meals of the
same Channex rate, room and binding, made by a meals update for exactly that move, keeps the state as it
was (see "Meals changed in place" below).
The database does not stop the API login from writing the column; no API code does. On the delivery
tables 0520 leaves the API login only SELECT (a guarded revoke of the VAY-2054 default writes); the
platform's protected-table pattern for them ships first, so its product-DML preflight expects that.

## Delivery

The worker sends from a full `channex.sync_ari` job, after activation, for owned hotels only:

- It collapses consecutive dates whose value (without the date) is identical into `date_from` and
  `date_to` entries, with at most 100 entries per `POST /api/v1/restrictions`.
- Each POST is one `pms.channex_offer_ari_deliveries` row, with at most one unresolved per target.
  Its identity (version, binding, provider ids) is copied by trigger from the target's active
  version, never taken from the caller.
- The per-date values and shas are in `pms.channex_offer_ari_delivery_dates`, and the provider
  response is in `pms.channex_offer_ari_delivery_receipts`.
- Reconciliation runs before any new delivery and settles every unresolved delivery of the hotel:
  - an accepted receipt (200, no warnings, task ids) is verified by Channex task readback, where
    each task's payload must equal the posted body: `reconciled`, `completionBasis`
    `finished_task_fifo`. Only such deliveries count as "last sent";
  - a transport error, a non-200 answer or an unclear body closes the delivery as `reconciled` with
    `completionBasis` `unverified` (a 4xx answer other than 408/425/429: `provider_rejected`). Its
    dates never count as sent, so the next run sends them again, which is safe because ARI writes
    are idempotent. A transport error, a 5xx or a 408/425/429 also fails the worker turn (`provider_unavailable`),
    so the resend follows the job's backoff and attempt ceiling. A rejected body is not retried
    while the desired body is unchanged (`requestSha256`); the target is skipped and reported
    instead;
  - a delivery without any receipt whose job attempt has ended was never answered as far as the
    database knows and is `released` (the database refuses releasing a delivery that has a
    receipt). A POST that was in flight when the lease moved may still have reached Channex; the
    resend is idempotent, so that costs one duplicate write. The next run claims afresh.
  - A task that Channex reports as failed keeps its delivery unresolved and the target blocked
    until an operator settles it (follow-up: an audited settle command).
    A delivery never runs while that target's initial ARI or an earlier delivery is unresolved, and
    needs the current lease of a running full `channex.sync_ari` job on the connected binding. Right
    before the POST the claim is re-verified under fresh authority (same active version, binding,
    connected connection, no receipt); otherwise it is released unsent.
- Per-target outcomes of one run: a target whose configuration or binding changed is skipped and
  listed in the job result (`skippedOfferTargets`), which the worker records as a degraded ARI sync
  status (`offer_targets_skipped`) on the channel manager page. Activation (D5) reports such a
  target for the hotel; with the delivery switch on the run still delivers the other targets,
  without it the sync fails until the offer is reconfigured. Follow-up: activation (D5) does not
  activate a hotel's pending targets while a sibling target is changed; the run then reports the
  activation state under `targetId` `activation`. Only a full `channex.sync_ari` job
  delivers; a provisioning job ends at activation. Opening sales reaches Channex with the next
  scheduled full sync. A target whose offer left the
  publication is closed: every night of its rate plan gets `stop_sell: true` without touching
  `sales_state`, so a vanished offer never keeps selling.
- Rollout: the delivery path is behind `PMS_CHANNEX_OFFER_ARI_DELIVERY_ENABLED` (default off, needs
  a mutating ARI sync). The worker's privilege matrix lists the three delivery tables; while the
  switch is off, the boundary tolerates them ungranted and without row security, so the image ships
  before migration D3a (0521: worker policies through the target and the delivery, the sales reset
  trigger) and before the platform's delivery grant mode. With the switch on, the boundary requires
  both.

A publication bump on an active target whose provider configuration is unchanged keeps the target
current, and the next delivery pushes the difference.

A changed configuration never creates a replacement rate while the binding, the Channex property and
the Channex room stay the same (VAY-2694): the OTAs are mapped to the rate that is active, so a new
one would leave the old one on sale with its last prices. What the active rate gets instead
(decision 300, `channexOfferChange`):

| Change of the published offer                        | The active rate                                                                                         | Reported as                                       |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Meals                                                | `stop_sell: true` for every night, no prices                                                            | `offer_closed_meals_changed`                      |
| Currency                                             | the same                                                                                                | `offer_closed_currency_changed`                   |
| Fewer guests than the rate sells                     | the same                                                                                                | `offer_closed_fewer_guests`                       |
| Another way of selling, or an unreadable stored rate | the same                                                                                                | `offer_closed_setting_changed`                    |
| More guests                                          | prices, rules and closed nights for the guest counts it has                                             | `offer_more_guests_not_sold`                      |
| An offer Channex can't take (child prices)           | closed as above for currency, meals or fewer guests; otherwise skipped: it keeps the last values it got | as above, or `active_offer_configuration_changed` |

`sales_state` isn't touched. When the published offer matches the rate again, the next sync sends its
prices and opens it. Activation counts a bound live rate as settled whatever its offer looks like now,
so a rate the hotel adds next to a changed one still opens. A rate whose sales are closed (decision 282's close-sales)
gets the close on every night even where the table says skipped, so the rollback's wait for the
stop-sell ends. `PMS_CHANNEX_CHANGED_OFFER_CLOSE=false` (default true) skips every changed offer
instead, as in the last row, and still creates no new rate.

### Meals changed in place (VAY-2675)

With `PMS_CHANNEX_OFFER_AUTO_UPDATE` covering the hotel (`off` by default; `self_serve`: hotels that
connected themselves; `all`), a live rate whose meals alone changed gets them on the same rate, so the OTAs
keep their mapping (`channexOfferMealsUpdate.ts`, run by the create step):

1. The delivery step closes every night, as in the table above.
2. Once Channex has every night closed (task-verified, no send of the rate open, and no newer unverified
   send of any night), the step records a `meals_update` intent and reads the rate. It must still be the
   live one (selling mode, currency, old meals, guest counts). Right before sending it checks again that the
   prices still ask for these meals on a sold offer (else the try ends as `superseded`, nothing sent) and that
   every night is still closed. Then it sends `PUT /api/v1/rate_plans/{id}` with `{"rate_plan":
{"meal_type": ...}}` only; the provider port rebuilds that body from the meals and refuses anything else.
   At most one such PUT goes out per turn. If Channex already has the new meals and nothing else changed (a
   change that landed late), the version follows it without a PUT.
3. It reads the rate back: the new meals, and nothing else changed (a hash over every attribute but the
   meals and times). Then the intent's version, with the same external ids and the live setting with the
   new meals, becomes active. 0587 keeps `sales_state` as it was.
4. The next delivery sends every night's new price, and each night opens in the same entry. A rate whose
   sales were closed stays closed.

A failed try reports `offer_update_failed_<code>`: `switched_off` (the switch went off before it was sent),
`superseded` (the prices no longer ask for it, nothing sent), `rate_changed` (Channex had something else
before the change), `invalid_meals`, `refused` (a 4xx answer, nothing changed), `not_applied` (no change seen
after the send; an unanswered or 5xx-answered send is read again for two minutes first), `readback_mismatch`
(something besides the meals changed), `rate_unreadable` (a 4xx other than 408/425/429) or `rate_moved`. Each
failure keeps the meals Channex was last seen with (`seen`, null when it wasn't read). An answer that never
came is settled by a later read-back, never by sending again. One try per price save and live version
(`operation_key` `meals:<revision>:<version>`), so the next try comes with the next price save.

**Held closed.** While a meals change is open, the delivery closes the rate whatever the prices ask, so
changing the meals back can't open it on Channex's new meals. It reports `offer_meals_updating`, which the
hourly email leaves out like `initial_ari_uploading` (with the switch off: `offer_closed_meals_changed`). The
job comes back every minute while a change is open (without using up its tries), so a change waiting for a
late answer or for Channex to be readable again finishes without another edit. After a failed try that was
sent, or found the rate changed, and didn't see Channex with the live version's meals, the rate stays closed
with that reason. Only a later try of the same live version that saw Channex with the live meals lifts it; a
try that never read Channex (`superseded`, `switched_off`, an unread `rate_unreadable`) doesn't. Otherwise an
operator checks the rate in Channex and sets the offer up again (a new version). Turning the switch off ends
open changes that weren't sent yet and only reads back sent ones (never a PUT). After turning it on, a rate
closed for its meals is picked up by the hotel's next sync (any edit or booking, at the latest its next local
midnight). A conflict, a lost lease or a busy delivery in this step makes the job try again; it never fails the
job for good.

Every row is in the job result's `skippedOfferTargets`, so the channel manager page shows the sync as
partial. The hourly pricing check (`pricingPublicationFreshness.ts`) reads those hotels, and hotels
whose price sync failed for good (`status = 'failed'`, not retried), and emails
`PRICING_PUBLICATION_FRESHNESS_ALERT_EMAIL`: once when a hotel's problem starts and once when it's
fixed, at most once an hour per hotel (VAY-2720). The price list, offers and a failed sync count separately, so a
new kind of problem at a hotel already reported emails too. It leaves out our reserved test hotels and the staging
sandbox (`RESERVED_TEST_CHANNEX_IDS`, migration 0432): test hotel 65f6b2fc has a failed sync since
November on purpose. That read runs after the price lists with a 5 s statement timeout.

## Ownership

| Part                                                                         | Owner            |
| ---------------------------------------------------------------------------- | ---------------- |
| Schema (0520), delivery, reconciliation, open/close commands, claimed wiring | VAY-2108         |
| Desired values, shared builder, publication bumps                            | VAY-1543 pricing |
