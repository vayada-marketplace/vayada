/**
 * VAY-2657 (self-serve parts 3 and 4): the channel steps as server.ts offers them to the routes, and what the
 * runner moves on. One place, so a test sees which steps answer: a step that isn't here answers 404.
 */
import type { ChannexSelfServeChannelClient } from "../integrations/channexSelfServeChannelClient.js";
import {
  createChannexSelfServeChannels,
  SELF_SERVE_OTAS,
  type ChannexSelfServeChannelsPort,
} from "./channexSelfServeChannels.js";
import {
  createChannexSelfServeConnect,
  type ChannexSelfServeConnectDependencies,
} from "./channexSelfServeConnect.js";
import { createChannexSelfServeMatching } from "./channexSelfServeMatching.js";
import { createChannexSelfServeRemove } from "./channexSelfServeRemove.js";
import type pg from "pg";

export function createChannexSelfServeChannelsPort(
  dependencies: Omit<ChannexSelfServeConnectDependencies, "pool" | "channex"> &
    Readonly<{ pool: pg.Pool; channex: ChannexSelfServeChannelClient }>,
) {
  const { pool, channex } = dependencies;
  const connect = createChannexSelfServeConnect(dependencies);
  const port: ChannexSelfServeChannelsPort = {
    ...createChannexSelfServeChannels({ pool }),
    matching: createChannexSelfServeMatching({ pool }),
    bookingComCheck: connect.bookingComCheck,
    bookingComConnect: connect.bookingComConnect,
    airbnbSignIn: connect.airbnbSignIn,
    airbnbComplete: connect.airbnbComplete,
    refreshRooms: connect.refreshRooms,
    remove: createChannexSelfServeRemove({ pool, channex }),
    // Other phases' Retry comes with their steps (part 4).
    retry: connect.retryConnecting,
  };
  return {
    port,
    /** Finishes a connect that a slow or lost answer from Channex left behind, and takes back Airbnb rows
     * whose sign-ins ran out. */
    connecting: {
      running: () => connect.running(),
      advance: async (propertyId: string) => {
        for (const ota of SELF_SERVE_OTAS) await connect.advance(propertyId, ota);
      },
    },
  };
}
