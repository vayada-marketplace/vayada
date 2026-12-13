import type {
  ChannelManagerOta,
  SelfServeAirbnbSignInResponse,
  SelfServeBookingComCheckResponse,
  SelfServeChannelResponse,
  SelfServeChannelsResponse,
  SelfServeGoLiveCheck,
  SelfServeGoLiveCheckResponse,
  SelfServeMatching,
  SelfServeMatchingUpdate,
  SelfServeReadyCheckResponse,
  SelfServeRemove,
  SelfServeSetup,
  SelfServeSetupResponse,
} from "@vayada/domain-pms-channex";

import {
  pmsOperationsClient,
  pmsOperationsRequestOptions,
} from "@/services/api/pmsOperationsClient";

/**
 * VAY-2659 (self-serve part 5): the hotel connects Booking.com and Airbnb itself. The shapes are the API's
 * contract (`@vayada/domain-pms-channex` selfServe.ts, docs/channex-self-serve-channels.md). Reads are for
 * everyone who reads the Channel manager; every POST is the account owner's. While self-serve is switched
 * off (or before a route ships) each answers 404.
 */
export {
  SELF_SERVE_SETUP_STEPS,
  type SelfServeChannel,
  type SelfServeChannelPhase,
  type SelfServeChannelProblem,
  type SelfServeChannelRoom,
  type SelfServeGoLiveBlocker,
  type SelfServeGoLiveCheck,
  type SelfServeMatching,
  type SelfServeMatchingUpdate,
  type SelfServeRoomMatch,
  type SelfServeVayadaRoom,
  type SelfServeBookingComCheckResponse,
  type SelfServeReadyCheckResponse,
  type SelfServeSetup,
  type SelfServeSetupFailure,
} from "@vayada/domain-pms-channex";

const base = (propertyId: string) =>
  `/api/pms/properties/${encodeURIComponent(propertyId)}/channel-manager/self-serve`;
const read = (signal?: AbortSignal) => ({ ...pmsOperationsRequestOptions, signal });

// Screens 1–2 ---------------------------------------------------------------------------------

/** The ready check. `available: false` for every hotel self-serve isn't open to. */
export function getSelfServeReadiness(propertyId: string, signal?: AbortSignal) {
  return pmsOperationsClient.get<SelfServeReadyCheckResponse>(base(propertyId), read(signal));
}

export async function getSelfServeSetup(propertyId: string, signal?: AbortSignal) {
  const answer = await pmsOperationsClient.get<SelfServeSetupResponse>(
    `${base(propertyId)}/setup`,
    read(signal),
  );
  return answer.setup;
}

/** 202 with the set-up, or 409 with a code. */
export async function startSelfServeSetup(propertyId: string) {
  const answer = await pmsOperationsClient.post<{ setup: SelfServeSetup }>(
    `${base(propertyId)}/start`,
    undefined,
    pmsOperationsRequestOptions,
  );
  return answer.setup;
}

/** Runs the stopped step again. 202 with the set-up, or 409 with a code. */
export async function retrySelfServeSetup(propertyId: string) {
  const answer = await pmsOperationsClient.post<{ setup: SelfServeSetup }>(
    `${base(propertyId)}/setup/retry`,
    undefined,
    pmsOperationsRequestOptions,
  );
  return answer.setup;
}

// Screens 3–6: one channel at a time ----------------------------------------------------------

/** Both channels, always (`not_connected` before anything was done). */
export function getSelfServeChannels(propertyId: string, signal?: AbortSignal) {
  return pmsOperationsClient.get<SelfServeChannelsResponse>(
    `${base(propertyId)}/channels`,
    read(signal),
  );
}

/** Reads the Booking.com hotel through Channex and changes nothing ("Check connection"). */
export function checkBookingComHotel(propertyId: string, hotelId: string) {
  return pmsOperationsClient.post<SelfServeBookingComCheckResponse>(
    `${base(propertyId)}/channels/booking_com/check`,
    { hotelId },
    pmsOperationsRequestOptions,
  );
}

/** Checks again, then creates the Booking.com channel in Channex, switched off. */
export async function connectBookingCom(propertyId: string, hotelId: string) {
  const answer = await pmsOperationsClient.post<SelfServeChannelResponse>(
    `${base(propertyId)}/channels/booking_com/connect`,
    { hotelId },
    pmsOperationsRequestOptions,
  );
  return answer.channel;
}

/** Airbnb's sign-in link (2 hours); Airbnb comes back to /channel-manager/airbnb-return/:attemptId. */
export function startAirbnbSignIn(propertyId: string) {
  return pmsOperationsClient.post<SelfServeAirbnbSignInResponse>(
    `${base(propertyId)}/channels/airbnb/sign-in`,
    undefined,
    pmsOperationsRequestOptions,
  );
}

/** Called by the return page once Airbnb sent the owner back; only a finished sign-in has a token. */
export async function completeAirbnbSignIn(
  propertyId: string,
  attemptId: string,
  token: string | null,
) {
  const answer = await pmsOperationsClient.post<SelfServeChannelResponse>(
    `${base(propertyId)}/channels/airbnb/sign-in/${encodeURIComponent(attemptId)}/complete`,
    { token },
    pmsOperationsRequestOptions,
  );
  return answer.channel;
}

/** Runs a channel's stopped step again. */
export async function retrySelfServeChannel(propertyId: string, ota: ChannelManagerOta) {
  const answer = await pmsOperationsClient.post<SelfServeChannelResponse>(
    `${base(propertyId)}/channels/${ota}/retry`,
    undefined,
    pmsOperationsRequestOptions,
  );
  return answer.channel;
}

// Screen 4: match ----------------------------------------------------------------------------

/** The channel's rooms, vayada's rooms with their published offers, and the matches as saved or suggested. */
export function getSelfServeMatching(
  propertyId: string,
  ota: ChannelManagerOta,
  signal?: AbortSignal,
) {
  return pmsOperationsClient.get<SelfServeMatching>(
    `${base(propertyId)}/channels/${ota}/matching`,
    read(signal),
  );
}

/** Saves the whole set (Channex replaces a channel's mappings as a whole); it reaches Channex only when
 * the go-live check starts. Answers the matching as saved, with the API's rate placements. */
export function saveSelfServeMatching(
  propertyId: string,
  ota: ChannelManagerOta,
  update: SelfServeMatchingUpdate,
) {
  return pmsOperationsClient.put<SelfServeMatching>(
    `${base(propertyId)}/channels/${ota}/matching`,
    update,
    pmsOperationsRequestOptions,
  );
}

/** Reads the channel's rooms and rates from Booking.com or Airbnb again and answers the matching on them. */
export function refreshSelfServeMatching(propertyId: string, ota: ChannelManagerOta) {
  return pmsOperationsClient.post<SelfServeMatching>(
    `${base(propertyId)}/channels/${ota}/matching/refresh`,
    undefined,
    pmsOperationsRequestOptions,
  );
}

// Screen 5: check and go live ----------------------------------------------------------------

/** The last check, or null before the first one; read again while it is `running`. */
export async function getSelfServeGoLiveCheck(
  propertyId: string,
  ota: ChannelManagerOta,
  signal?: AbortSignal,
) {
  const answer = await pmsOperationsClient.get<SelfServeGoLiveCheckResponse>(
    `${base(propertyId)}/channels/${ota}/go-live-check`,
    read(signal),
  );
  return answer.check;
}

/** Starts the check: matches go to Channex (channel still off), bookings come in, free rooms are read back. */
export async function startSelfServeGoLiveCheck(propertyId: string, ota: ChannelManagerOta) {
  const answer = await pmsOperationsClient.post<{ check: SelfServeGoLiveCheck }>(
    `${base(propertyId)}/channels/${ota}/go-live-check`,
    undefined,
    pmsOperationsRequestOptions,
  );
  return answer.check;
}

/** One full send, then the channel is switched on. `checkId` is the check the owner saw; the owner ticked
 * that the channel's own prices and open nights are replaced. */
export async function goLiveSelfServeChannel(
  propertyId: string,
  ota: ChannelManagerOta,
  checkId: string,
) {
  const answer = await pmsOperationsClient.post<SelfServeChannelResponse>(
    `${base(propertyId)}/channels/${ota}/go-live`,
    { checkId, confirmReplace: true },
    pmsOperationsRequestOptions,
  );
  return answer.channel;
}

// Screen 6: pause ------------------------------------------------------------------------------

/** Switches the channel off in Channex; nothing is deleted. There is no Resume: it goes live again through
 * the check. */
export async function pauseSelfServeChannel(propertyId: string, ota: ChannelManagerOta) {
  const answer = await pmsOperationsClient.post<SelfServeChannelResponse>(
    `${base(propertyId)}/channels/${ota}/pause`,
    undefined,
    pmsOperationsRequestOptions,
  );
  return answer.channel;
}

/** Removes a connection that never went live, exactly the one the owner confirmed; answers the channel. */
export async function removeSelfServeChannel(propertyId: string, confirmed: SelfServeRemove) {
  const answer = await pmsOperationsClient.post<SelfServeChannelResponse>(
    `${base(propertyId)}/channels/${confirmed.ota}/remove`,
    confirmed,
    pmsOperationsRequestOptions,
  );
  return answer.channel;
}
