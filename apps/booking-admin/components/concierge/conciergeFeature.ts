"use client";

import { useEffect, useState } from "react";

import {
  getSelectedBookingHotelId,
  SELECTED_HOTEL_CHANGED_EVENT,
} from "@/services/api/bookingHotelScope";
import {
  readConciergeConnection,
  type ConciergeState,
} from "@/services/api/conciergeConnectClient";

/**
 * VAY-2547: what the Feature Hub card and the menu show of Concierge, for the selected hotel.
 * "setup": no Instagram, or the hotel disconnected it; "off": connected, switched off; "live":
 * answering guests; "attention": Meta ended the connection, or a reconnect didn't finish
 * (VAY-2552): Concierge is paused until the hotel reconnects.
 */
export type ConciergeFeature =
  | { kind: "setup" }
  | { kind: "off"; username: string | null }
  | { kind: "live"; username: string | null }
  | { kind: "attention"; since: string | null };

const CONCIERGE_CHANGED_EVENT = "booking-admin:concierge-changed";

export function conciergeFeature(state: ConciergeState): ConciergeFeature {
  const connection = state.connection;
  if (connection?.reconnectFailed) return { kind: "attention", since: connection.endedAt };
  if (!connection || connection.status === "disconnected") return { kind: "setup" };
  if (connection.status === "revoked") return { kind: "attention", since: connection.endedAt };
  return { kind: state.live ? "live" : "off", username: connection.username };
}

/** One read per hotel, shared by the menu and Feature Hub (the menu asks on every page); the
 * Concierge page replaces it with what it reads or changes. A refusal or failure is null. */
let shared: { hotelId: string; feature: Promise<ConciergeFeature | null> } | null = null;

export function readConciergeFeature(hotelId: string): Promise<ConciergeFeature | null> {
  if (shared?.hotelId !== hotelId)
    shared = {
      hotelId,
      feature: readConciergeConnection(hotelId).then(conciergeFeature, () => null),
    };
  return shared.feature;
}

/** The Concierge page tells the menu and Feature Hub what it read or changed. */
export function shareConciergeState(hotelId: string, state: ConciergeState) {
  shared = { hotelId, feature: Promise.resolve(conciergeFeature(state)) };
  window.dispatchEvent(new Event(CONCIERGE_CHANGED_EVENT));
}

/**
 * Null while loading, and for hotels that may not use Concierge: not on the Concierge list,
 * Concierge switched off for Vayada, or a person without its rights (the API refuses them all).
 */
export function useConciergeFeature(): ConciergeFeature | null {
  const [feature, setFeature] = useState<ConciergeFeature | null>(null);
  useEffect(() => {
    let read = 0;
    const load = () => {
      const current = ++read;
      const hotelId = getSelectedBookingHotelId();
      if (!hotelId) return setFeature(null);
      void readConciergeFeature(hotelId).then((next) => current === read && setFeature(next));
    };
    load();
    window.addEventListener(SELECTED_HOTEL_CHANGED_EVENT, load);
    window.addEventListener(CONCIERGE_CHANGED_EVENT, load);
    return () => {
      read++;
      window.removeEventListener(SELECTED_HOTEL_CHANGED_EVENT, load);
      window.removeEventListener(CONCIERGE_CHANGED_EVENT, load);
    };
  }, []);
  return feature;
}
