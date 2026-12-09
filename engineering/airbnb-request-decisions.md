# Airbnb request decisions

VAY-384 / VAY-1551. TypeScript implementation contract, 2026-09-08.

## Ownership and sequence

PMS owns the Channex connection and provider decisions. Reuse canonical Booking
pending records and Reservations → Pending for reservation requests. Reuse the
booking-change display for alterations. Do not add a parallel request center or
invoke direct-booking payment capture/refunds for either Airbnb workflow.

Implementation stack:

1. This contract and the scoped provider decision adapter, with mocked transport
   tests. No runtime registration, subscription changes or outbound activation.
2. Provider-backed fixtures proving request identity, deadline and confirmation
   linkage; canonical intake/read model, notifications and reconciliation jobs.
3. Protected staff decision commands, availability checks and existing PMS UI.
4. Deployed and provider smoke evidence using an authorized test connection.

The first slice is independently testable. It does not deliver the staff feature.
VAY-1551 may reuse the transport but must preserve alteration-specific behavior.

## Provider contract

Read `GET /api/v1/live_feed/{id}`. Resolve the same event with
`POST /api/v1/live_feed/{id}/resolve`, wrapping the decision in `resolution`:

| Kind        | Accept                | Decline                                           |
| ----------- | --------------------- | ------------------------------------------------- |
| Reservation | `{"accept":true}`     | `{"accept":false,"reason":"dates_not_available"}` |
| Alteration  | `{"accept":"accept"}` | `{"accept":"decline"}`                            |

Every read must match the persisted provider event ID, provider property ID and
event kind. These values come from a server-owned connection/request binding,
never an unchecked browser argument. API credentials go only to the configured
official Channex origin; redirects are rejected. Provider bodies/errors are not
logged or surfaced to staff. Reads expose only normalized decision state.

Re-read before sending. An already resolved event is returned unchanged by
Channex, including when the requested decision conflicts with the existing one.
Return the actual provider outcome; HTTP success alone is not decision success.
After an ambiguous POST, read once to reconcile. If still unresolved/unreadable,
report `decision_outcome_unknown`; never automatically repeat that POST.

The adapter is not a durable command coordinator. Before calling it, the worker
must acquire the existing property/request command lock, persist one immutable
intent and actor/audit identity, verify the current connection binding, and check
availability/deadline. Only one caller per provider request may send. A retry
must reconcile a previous ambiguous send before considering further action.
Keep workers fenced and feature activation off until these requirements exist.

## Lifecycle

`accepted_reservation` acknowledges the host decision, not booking confirmation.
Only a pulled authoritative confirmed booking revision confirms the same pending
record. Acceptance may await payment remediation past the original host deadline.
Do not expire that accepted request using the original host-response timer.

For alterations, keep the booking unchanged until a pulled modified revision
arrives. A decline/withdrawal does not generate a separate webhook; re-read
pending requests with bounded polling and preserve the original booking.
Do not invent a 24-hour alteration deadline. Use the existing generic `booking`
subscription instead of redundant booking subtype subscriptions.

The current direct-booking contract reserves inventory for pending requests;
VAY-384 explicitly excludes Airbnb pending records from confirmed occupancy and
local availability consumption. The provider-specific intake must preserve that
exception without changing direct-booking behavior. Airbnb may retain calendar
blocks after expiry/decline; do not reopen provider dates automatically.

## Required provider evidence before intake/activation

The public reservation webhook example has `bms`, `resolved` and a webhook
timestamp; the live-feed example abbreviates `bms`. Neither establishes the
exact host deadline field or stable identity linking a request to the later
confirmed revision. A webhook receipt time is not the request creation time.
Guest name/dates are not an acceptable identity. Obtain sanitized reservation,
accepted/declined and confirmed-revision fixtures from the same request, plus
alteration/withdrawal examples, before implementing those mappings.

Channex's Airbnb test guide requires connecting a live listing. The shared
synthetic staging property does not authorize doing that or creating real
reservations/payments. An authorized provider test connection or provider-issued
fixtures are required; do not fabricate production payload contracts from mocks.

Validation for subsequent slices includes property authorization denial cases,
exact replay, conflicting clicks, unknown POST outcomes, out-of-order revisions,
request-to-booking linkage, pending inventory/payment exclusions, availability
checks excluding the altered booking's own allocation, and PMS browser tests.

## References

- [Channex Airbnb API](https://docs.channex.io/api-v.1-documentation/airbnb-api)
- [Webhook collection](https://docs.channex.io/api-v.1-documentation/webhook-collection)
- [Airbnb test accounts](https://docs.channex.io/guides/test-accounts-for-airbnb)
- `engineering/booking-acceptance-mode-contract.md`
- `engineering/channex-webhook-event-strategy.md`

Documentation checked 2026-09-08. Mocked tests are not real-provider acceptance.

Read-only shared staging checks on 2026-09-08 returned HTTP 200: the scoped
channel list contained one OpenChannel connection, and property-filtered live
feeds contained zero reservation requests and zero alteration requests. No
provider decisions or fixture mutations were performed. These reads establish
credential access and the missing fixture, not Airbnb request behavior.

## PMS staff access and staged activation (VAY-1551)

PMS reads and decisions use
`/api/pms/properties/:propertyId/reservations/:bookingId/change-request`
(with `/:changeRequestId/accept` or `/decline` for decisions). Reads require
`pms.reservation.read`; decisions require `pms.reservation.update`. Every call
checks current membership property assignments, the canonical PMS resource link,
and the active `property-management` entitlement. Read-only users receive no
provider actions. Existing Booking Engine routes retain their own policy.

An AI app may ask to accept or decline a guest's request (VAY-2532,
`booking_change_accept@1` and `booking_change_decline@1`). Only vayada's change
executor runs one, after a person's Yes on the card. The decision must be that
card's running change, for this request, hotel account, property and person;
any other AI request gets 403 `delegation_refused`. On that path the decision
also needs `pms.reservation.read` (the card shows the booking). It answers only
requests from vayada's booking page: a provider request gets 409
`channel_change_request` before any provider call. A decline reason is checked as
text to the guest inside the decision's transaction (422 with the refusal's code).
A person's decision is unchanged.

For activation, first deploy the staff-route fix and repeat owner/front-desk,
read-only and cross-property verification. Then select a connected Airbnb hotel
and its canonical property UUID; the shared synthetic hotel has no Airbnb
request fixture and is not proof of provider readiness.

The runtime requires `AIRBNB_ALTERATIONS_ENABLED=true` and an explicit
`AIRBNB_ALTERATION_PROPERTY_IDS` allowlist, enabled background/Channex workers,
`PMS_CHANNEX_BOOKING_SYNC_MODE=mutating`,
`CHANNEX_ADMIN_MANUAL_BOOKING_SYNC_MODE=target-owned`, authenticated
`CHANNEX_WEBHOOK_INTAKE_MODE=mutating`, provider credentials, target PMS and auth.
Those booking-sync/webhook settings affect shared processing beyond the Airbnb
allowlist: do not treat the allowlist as authorization to change global booking
ownership. Apply them only through the platform's reviewed rollout configuration
with property/provider mapping and current mutation ownership verified.

On rollback, disable the Airbnb runtime before broadening or removing scope;
retain durable requests and reconcile sent/unknown decisions before re-enabling.
Pending tracked modified revisions are held without ACK while their property is
disabled. Never replay an ambiguous decision as a fresh accept/decline.
Real Airbnb E2E remains waived for this task; simulated responses and deployed
read checks must be reported separately from successful live provider decisions.
