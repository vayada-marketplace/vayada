# Self-serve channel manager: API contract for the six screens

VAY-2652 (parts 2–5). A hotel connects Booking.com and Airbnb itself, through Channex, in the PMS Channel manager. The types live in `packages/domain-pms-channex/src/selfServe.ts` (`@vayada/domain-pms-channex`). The API and pms-web both import them, so this page lists only the routes, who may call them, and the rules.

All routes are under `/api/pms/properties/:propertyId/channel-manager/self-serve`.

## Who may call what

- **Reads (GET):** `pms.channel_manager.read`, for the owner, operators and front desk. Staff see every step read-only.
- **Actions (POST and PUT):** the account owner only, the same as Start.
- **While self-serve is off:** every route answers `404 self_serve_unavailable`.
  - Until parts 3 and 4 are live, the channel routes answer 404 `self_serve_unavailable`, and so does each step until it's built. The screens treat any 404 as "not available" and keep today's page.
- **During the pilot:** only pilot hotels may act. Others get `409 not_in_pilot`, and the ready check reads `available: false`.
- **Common codes:** every route can answer `400 invalid_property` / `invalid_body`, and `503 channex_unavailable` (Channex couldn't be reached and nothing changed). The other 409 codes are listed per route in the types.

## Screens 1–2 (part 2, live)

| Route               | Answers                                         |
| ------------------- | ----------------------------------------------- |
| `GET /`             | `SelfServeReadyCheckResponse`                   |
| `POST /start`       | 202 `{ setup }`, or 409 `SelfServeStartRefusal` |
| `GET /setup`        | `SelfServeSetupResponse`                        |
| `POST /setup/retry` | 202 `{ setup }`, or 409 `SelfServeRetryRefusal` |

## Screens 3–6 (parts 3 and 4)

`:ota` is `booking_com` or `airbnb`. One channel goes through these steps at a time; the other can be at any step.

| Screen | Route                                                             | Answers                                                                                                                               |
| ------ | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 3, 6   | `GET /channels`                                                   | `SelfServeChannelsResponse`: both channels, always                                                                                    |
| 3      | `POST /channels/booking_com/check` `{ hotelId }`                  | `SelfServeBookingComCheckResponse`, or 409 `SelfServeConnectRefusal`. It only reads and changes nothing.                              |
| 3      | `POST /channels/booking_com/connect` `{ hotelId }`                | 202 `SelfServeChannelResponse`, or 409 `SelfServeConnectRefusal`. It checks again, then creates the channel in Channex, switched off. |
| 3      | `POST /channels/airbnb/sign-in`                                   | `SelfServeAirbnbSignInResponse`: the link works for 2 hours                                                                           |
| 3      | `POST /channels/airbnb/sign-in/:attemptId/complete`               | 202 `SelfServeChannelResponse`, or 409 `SelfServeAirbnbSignInRefusal`, or 404 `sign_in_not_found`                                     |
| 4      | `GET /channels/:ota/matching`                                     | `SelfServeMatching`                                                                                                                   |
| 4      | `PUT /channels/:ota/matching` `SelfServeMatchingUpdate`           | `SelfServeMatching`, or 409 `SelfServeMatchingRefusal`                                                                                |
| 4      | `POST /channels/:ota/matching/refresh`                            | `SelfServeMatching` with the channel's rooms read again, or 409 `SelfServeRoomsRefreshRefusal`                                        |
| 3, 4   | `POST /channels/:ota/remove` `SelfServeRemove`                    | 200 `SelfServeChannelResponse`, or 409 `SelfServeRemoveRefusal`                                                                       |
| 5      | `POST /channels/:ota/go-live-check`                               | 202 `{ check }`, or 409 `SelfServeGoLiveCheckRefusal`                                                                                 |
| 5      | `GET /channels/:ota/go-live-check`                                | `SelfServeGoLiveCheckResponse`                                                                                                        |
| 5      | `POST /channels/:ota/go-live` `{ checkId, confirmReplace: true }` | 202 `SelfServeChannelResponse`, or 409 `SelfServeGoLiveRefusal`                                                                       |
| 6      | `POST /channels/:ota/pause`                                       | 202 `SelfServeChannelResponse`, or 409 `SelfServePauseRefusal`                                                                        |
| any    | `POST /channels/:ota/retry`                                       | 202 `SelfServeChannelResponse`, or 409 `SelfServeChannelRetryRefusal`                                                                 |

The screens poll `GET /channels` while a channel is `connecting`, `going_live` or `pausing` without a `problem`, and `GET /channels/:ota/go-live-check` while the check is `running`. Every 3 to 5 seconds is enough. A channel's `updatedAt` moves on every change of phase, problem, matches or markup, so the screens keep the newest answer.

## Rules the API enforces

- **Nothing sells until go live.** A channel exists in Channex from `matching` on and stays switched off until go live. Go live switches it on with "no sales" on the channel and every mapping, and takes "no sales" off last. Pause puts "no sales" back and leaves the channel on. Nothing ever deletes the hotel in Channex. A channel is deleted there only when self-serve made it, it's switched off and it never went live: when the owner removes the connection (below), or when a lost create left it behind for another hotel ID.
- **The Booking.com check only reads.** Connect creates the channel. A hotel ID already connected to another Channex hotel is refused (`hotel_id_in_use`).
  - `provider_not_selected` covers two cases that Channex doesn't tell apart: the hotel ID is wrong, or the hotel hasn't chosen Channex as its connectivity provider. The screen names both. A hotel that another Channex account already connected passes the check; only the create finds out, and answers `hotel_id_in_use`.
  - A channel that self-serve didn't create is never taken over: the owner reads `channel_not_ours` and contacts support. Ours carry an id in their title that follows from the hotel and the hotel ID.
  - Channex can refuse a create for another reason (`channex_refused`). That isn't `channex_unavailable`, where Channex couldn't be reached.
  - A connect that ends without a channel goes back to `not_connected`. The list then says why (`connectFailed`), also when the background job ended it, and `updatedAt` moves.
  - The check answers no hotel name, because Booking.com gives none. It answers the first rooms' names, so the owner sees whether it's their hotel. A hotel without rooms is refused (`no_rooms`).
  - Connect never creates a second channel. It reads Channex before a create, notes every create before it goes out, and reads Channex again after a lost or refused answer.
- **Airbnb is switched off for every hotel for now.** Signing in with an account that another hotel of ours uses might add this hotel to that one's live channel. Until that's tested, starting or completing a sign-in answers 409 `airbnb_not_available_yet`, and the list says the same in `connectRefusal`, so the card shows it instead of a button.
- **Airbnb sign-in** comes back to pms-web at `/channel-manager/airbnb-return/:attemptId`, in the tab that opened it. That page calls `complete`, then shows the Channel manager page.
  - An attempt belongs to the hotel that started it. An unknown attempt, or one started for another hotel, answers 404 `sign_in_not_found`.
  - Completing the same attempt again after it succeeded answers 202 with the channel, so a reload of the return page is harmless.
  - `complete` sends the `token` from the return address. Only a finished sign-in has it, so a cancelled one answers `sign_in_failed`.
  - Channex allows one connection per Airbnb account. An account another hotel already uses is refused (`account_in_use`).
  - The API looks for the new channel on the hotel's own Channex property. It never uses the channel id in Airbnb's return address, because that came through a browser.
  - While a sign-in is open the channel is `connecting`. It's `not_connected` again when every sign-in has run out.
- **Matching** (screen 4):
  - The owner matches each channel room to one vayada room, or chooses "Don't sell" (`roomTypeId: null`).
  - A room the owner hasn't saved a choice for has `decided: false`, and the screen shows "Choose a room". Before the first save, the API may suggest a room by name (`suggested: true`). `complete` needs every room decided.
  - The owner saves once, with every room: the screen keeps the edits until then.
  - Each channel rate is placed on one of that room's published offers by `selfServePlaceRates` in the package. The API saves that placement, and the screen shows it as soon as a room is picked. A room with one published offer sells every rate at it, except a rate that states more meals than the offer has.
  - Otherwise what a rate says decides (`says`): the channel's own meal plan and refundability where it gives them, else the rate's name. Free cancellation, a partial refund and no refund are kept apart. A rate that says nothing about cancellation takes the offer that refunds most.
  - A rate no offer fits isn't sold. Neither is one that says something the API can't read (`"unclear"`), or whose own offer has no Channex rate yet, or is switched off in Rooms & Rates (`offerId: null`): it is never sold at another offer's price. A matched room with no rate sold is refused (`no_rate_placed`).
  - **Meals:** a rate that says nothing about meals takes the fitting offer with the fewest. The owner must confirm that a rate includes no more meals than its offer in two cases: it says nothing and another offer of the room has more, or its name has words the API doesn't know (`mealSure: false`), which may name a meal in another language. `confirmMeals` lists each such rate with its offer and that offer's meals; when that isn't what the save would place now, it answers `meals_unconfirmed`. The answer is stored per rate and audited, and stops counting when the rate, the offer or the offer's meals change.
  - A room's placement is `outdated` when the hotel's offers or the channel's rates changed since the save, so that saving again would place its rates differently. The matching isn't `complete` until the owner saves again, and the go-live check needs it complete.
  - The owner never picks or types a rate. The screen shows the placement read-only.
- **Guest-count warning:** a room the channel sells for more guests than the vayada room takes has a warning. It must be confirmed with both counts as the owner saw them (`confirmGuests: { channel, room }`); other counts answer `guest_warning_unconfirmed`. The confirmation stops counting when the gap grows later. The rule is `selfServeGuestWarning` in the package, shared by the API and the screens: a count either side doesn't give never warns.
- **Rooms read again:** the matching answer carries `roomsReadAt`, and the update sends it back. When the channel's rooms were read again since, the update answers `channel_rooms_changed`, and the screen reads matching again. Before the channel is connected, matching answers `not_connected`.
- **Reading the rooms again:** the owner can do it on screen 4 (`matching/refresh`), for example after renaming a rate on Booking.com, and the go-live check does it first. A read that fails or comes back empty changes nothing. Airbnb's one price per listing is stored as "Airbnb price": the listing's title is the room's name, so words in it never place a rate.
- **Offer names:** each vayada offer has `nameKey`, the same meal and cancellation key Rooms & Rates words (`pricingOfferNameKeys`), so the screens show offers in the PMS's own words and language. `name` is English, for logs and support.
- **Refusals that name rooms:** the matching update's 409 body is `SelfServeMatchingRefusalBody`; its room codes list the refused rooms in `externalRoomIds`.
- **Markup:** one per channel, a percentage on vayada's published price, 0 by default, from 0 to 100 with at most two decimals.
- **Matches reach Channex only at the go-live check**, never on save. The update always sends the whole set, because Channex replaces a channel's mappings as a whole. On a live channel, saved changes wait for the next go live; the channel shows `changesPending`.
- **The go-live check** starts only when the matches are whole (otherwise `matches_incomplete`) and at least one room sells (otherwise `nothing_to_sell`). It passes only when every step below has answered.
  1. Before the first go live, it writes the matches to Channex while the channel is still off. If the channel in Channex carries a rule that isn't ours, nothing is written.
  2. It imports the channel's upcoming bookings and places them in rooms. A booking that can't be placed blocks going live, and carries its problem card's `alertId` (null when no card could be made). The step ends only after one whole read of the hotel's booking feed during which no booking was still on its way.
  3. It reads back 12 months of free rooms.
  4. It works out one night's price example, for 2 adults or the room's most, from the same published price and markup that will go out. Channex adds the markup and doesn't document how it rounds, so the example says whether its number is exact (`channelPriceExact`). When the hotel trades in another currency on the channel (`channelCurrency`), Channex converts the price on its way out.
  5. Booking.com refuses prices below 5 EUR. A price that would go out below that blocks going live (`price_below_minimum`). The comparison uses the booking page's exchange rates. Without a rate nothing is blocked, but the check says so and names the lowest price (`lowestPriceUnchecked`).
  6. A matched offer whose meals, guests or currency changed since its rate was made blocks going live (`offer_changed`), because Channex would keep selling it at the old price.
  7. The published prices have to be up to date: a changed room, term or payment setting that isn't published yet blocks going live (`prices_not_published`), also for a room that isn't matched, because the send refuses the whole hotel then. Going live checks it once more.
  - While the channel sells, the bookings step is `skipped`: its bookings already arrive. A paused channel runs it like the first go live, because bookings made on the channel while it was off may not have reached the PMS.
  - "Check again" also retries the bookings the last check couldn't place, through the Channel manager's Retry import (the channel's open "not imported" cards for stays not over). The owner doesn't need Retry import first. Each card has 3 rounds, which the checks and the card's own button share.
  - A check that finds blockers is finished: the channel has no `problem`, and goes back to `matching`, `live` or `paused`. A step that fails keeps the channel `checking` with its `problem`. The check then reads `done` with the blocker `check_failed`, and Retry runs every step of the same check again, because prices or matches may have changed meanwhile.
  - A pause during the check ends it: the check reads `done` with the blocker `check_stopped`.
  - **How it runs (VAY-2658):** the API's runner moves each running check every 10 seconds, one step after the other (`apps/api/src/domains/channexSelfServeCheck.ts`). The matches go out with "no sales" on every mapping and on the channel itself, and only what Channex shows on a read-back counts (`applied`). The bookings step asks Channex for the import, then waits for a whole read of the booking feed (every 5 minutes). The free rooms are compared once no sync or booking of the hotel is on its way. A call that Channex didn't answer is made again on the next turn (each one is safe to repeat). A check that hasn't finished 30 minutes after its start, or its Retry, stops with the step's problem (`step_timed_out` while it waited for the hotel's own jobs). A matched room sold cut to a lowered guest limit gets no new rate, so the check asks for "Save prices" (`prices_not_published`, the room in `roomsWithoutPrice`).
  - Airbnb has no check yet (`404 self_serve_unavailable`), because Airbnb can't be connected.
- **Go live** needs the last check's `checkId`, with `canGoLive` true and nothing changed since (otherwise `check_outdated`), plus `confirmReplace: true`. The runner then goes through one order (`apps/api/src/domains/channexSelfServeGoLive.ts`); Booking.com sells nothing until the last step:
  1. A channel that doesn't sell (never live, or paused): the checked matches with "no sales" everywhere, then the channel switched on once Channex has nothing against it (for example Booking.com hasn't accepted Channex for the hotel yet: `activation_failed`, Retry later).
  2. Its upcoming bookings imported again, and every one placed (else `bookings_import_failed`: the owner places them on the Channel manager's cards, then Retry).
  3. Every mapped rate open on the hotel's current binding, no price sync on its way, and no future night whose newest price send Channex didn't confirm. It waits for that (`step_timed_out` after 30 minutes).
  4. Last: the mappings and the channel without "no sales", the markup kept, read back. Only then `selling` and `live`.
  - A channel that already sells (going live with changes) skips 1 and 2: its new mappings go out in 4.
  - **Dropped rates stay closed (VAY-2712).** Booking.com keeps its own prices and restrictions for any rate Channex doesn't map. So every send (the check's, and go live's 1 and 4) keeps a rate the channel has mapped and the matches now leave out: it stays mapped with "no sales" and is no longer sold. Only a rate Booking.com still has is kept, with the guest counts it still has; in a room that still sells, it takes that room's rate ids. A derived (`readonly`) rate never reads `closedOnChannel`. `closed_on_channel` records these rates with `applied`.
  - Once 4's open send went out and the channel is still on, Retry sends it again without closing first, because Booking.com may already sell.
  - Saving matches or markup takes the phase back from `ready_to_go_live`. A price or room change elsewhere in the PMS may not, so `check_outdated` can still answer a channel that reads `ready_to_go_live`. That refusal takes the phase back too, so the screens read the channels again after it.
- **Selling:** `selling` says whether Channex sells on the channel, as Channex last confirmed it: switched on, without "no sales". It stays true while a live channel's changes are checked and go live, and until a pause is confirmed.
- **Pause** works whenever the channel is `selling`, also during a check, which it ends, and when a go live or a pause stopped with a problem. It also works once a go live sent its mappings without "no sales", whatever Channex answered, because Booking.com may sell from then on. It overtakes a go live of a channel that sells. It's refused (`channel_busy`) only while a pause runs. A pause that comes after a go live's open send waits two minutes before it says `paused`, in case that send still lands in Channex. The runner puts "no sales" on the channel and every mapping Channex has now, keeping everything else as it is, and reads it back; the phase is `pausing` until Channex shows it. It needs nothing but the channel, so a changed rate on Booking.com or ours can't stop it. The channel stays on, so bookings already made keep arriving. A pause that stops with a problem emails the ops recipient (the pricing alert's address) with the hotel, the problem and the reason, because the owner can't stop sales then (VAY-2712).
- **A go live that stopped** can be retried. If what its check saw changed since (prices, matches, rates), Retry sends the channel back to where it stood, to check again; not once its mappings without "no sales" went out. A first go live that stopped before then can also be left for a new check ("Check again").
- **A check of a channel that was live** that stops with a problem goes back to `live` or `paused`, where the owner can pause it or check again; only a channel that never went live stays `checking` for Retry or removal.
- **Removing a wrong connection:** the owner can remove a channel that never went live, for example after connecting the wrong hotel, also when its go-live check stopped with a problem. It's deleted in Channex too.
  - The owner confirms which channel, which Booking.com hotel ID and which connection (`connectedAt`). Anything else is refused (`confirmation_required`), so a confirmation left open in another tab never removes a newer connection.
  - Right before the delete, Channex has to show the channel on our row, on this hotel's property only, switched off, and with our own id in its title. Otherwise it stays, and the owner is sent to support (`contact_support`).
  - A channel that was ever live is never removed (`was_live`).
  - After a delete without a clear answer, Channex is asked for that one channel. Until it's really gone, the answer is `channex_unavailable`. A channel that isn't on this hotel any more but still exists in Channex goes to support.
  - Removing Airbnb also ends the sign-in links still open.
- **No Resume:** a paused channel goes live again through the screen 5 check.
- **Rates Booking.com sells on its own (VAY-2712):** GET matching marks each of the channel's rates with `readonly` (Booking.com derives it from another rate, so it follows that rate's prices) and `closedOnChannel` (Channex keeps it mapped with "no sales": mapped by an earlier send, placed on no offer now). Screen 5 asks the owner to close, in the Booking.com extranet, the rates of a "Don't sell" room and the rates placed on no offer. It leaves out the `closedOnChannel` ones, and the `readonly` ones of a room with a placed rate.
- **Opening offers for sale (part 4):** an offer starts closed for sale in Channex, and closes again when it gets a new version there.
  - Go live opens exactly the offers it maps.
  - When an offer that a live channel already sells gets a new version, it opens again by itself only after the new version passed its check in Channex and its prices were delivered.
  - Until then it stays closed, and screen 6 says so with the reason. It never stays closed silently.
- **Problems:** a failed step keeps its phase, and sets `problem` on the channel. `retry` runs that step again. Nothing is undone automatically.
- **Audit:** every action is audited, with the owner as the actor.

## Storage (migration 0584)

Migration 0588 adds `closed_on_channel`: the rates a send kept mapped with "no sales" (VAY-2712).

Migration 0585 adds what connect needs on the channel's row: a short lease for the step that talks to Channex, when a create was sent and under which id of ours, and one row per Channex channel. Every channel we create has that id in its title in Channex.

The API runtime login owns all of it. No Channex worker login reads or writes these tables.

| Table                                    | What it holds                                                                                                                                                                      |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pms.channex_self_serve_channels`        | One row per channel a hotel started; no row is `not_connected`. Phase, problem, `selling`, markup, `applied` (what Channex has), `changes_pending`, `live_since`, `rooms_read_at`. |
| `pms.channex_self_serve_channel_rooms`   | The channel's rooms as last read, with their rates (meal plan and refundability where the channel names them).                                                                     |
| `pms.channex_self_serve_room_matches`    | The owner's saved choice per channel room: a vayada room, or "Don't sell" (`room_type_id` null). No row: not decided yet.                                                          |
| `pms.channex_self_serve_rate_matches`    | The published offer each rate of a matched room was placed on (null: not sold).                                                                                                    |
| `pms.channex_self_serve_go_live_checks`  | Screen 5's checks, with what they checked (`basis`) and their result.                                                                                                              |
| `pms.channex_self_serve_airbnb_sign_ins` | Screen 3's Airbnb sign-ins: the hotel, the 2-hour expiry, the channel Channex created. Only a hash of the state token is stored.                                                   |
| `pms.channex_self_serve_channel_ends`    | Why and when a hotel's channel last went back to `not_connected` (0586): one row per hotel and channel, replaced each time.                                                        |

The steps write through `apps/api/src/domains/channexSelfServeChannels.ts`, so the phase rules stay in one place. A save of the matches takes the phase back from `ready_to_go_live` and sets `changes_pending`. A new read of the channel's rooms drops the matches of rooms the channel no longer has, and the placements of rates it lost. An empty read is refused.
