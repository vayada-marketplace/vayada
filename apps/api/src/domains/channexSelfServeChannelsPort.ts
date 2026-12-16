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
import {
  createChannexSelfServeCheck,
  type ChannexSelfServeCheckDependencies,
} from "./channexSelfServeCheck.js";
import {
  createChannexSelfServeGoLive,
  type ChannexSelfServeGoLiveDependencies,
} from "./channexSelfServeGoLive.js";
import { createChannexSelfServeMatching } from "./channexSelfServeMatching.js";
import { createChannexSelfServeRemove } from "./channexSelfServeRemove.js";
import type pg from "pg";

export function createChannexSelfServeChannelsPort(
  dependencies: Omit<ChannexSelfServeConnectDependencies, "pool" | "channex"> &
    Pick<
      ChannexSelfServeCheckDependencies,
      "channexGet" | "toEur" | "freshness" | "recoverBookings"
    > &
    Pick<ChannexSelfServeGoLiveDependencies, "pauseStopped"> &
    Readonly<{ pool: pg.Pool; channex: ChannexSelfServeChannelClient }>,
) {
  const { pool, channex } = dependencies;
  const connect = createChannexSelfServeConnect(dependencies);
  const check = createChannexSelfServeCheck(dependencies);
  const going = createChannexSelfServeGoLive(dependencies);
  const port: ChannexSelfServeChannelsPort = {
    ...createChannexSelfServeChannels({ pool }),
    matching: createChannexSelfServeMatching({ pool }),
    bookingComCheck: connect.bookingComCheck,
    bookingComConnect: connect.bookingComConnect,
    airbnbSignIn: connect.airbnbSignIn,
    airbnbComplete: connect.airbnbComplete,
    refreshRooms: connect.refreshRooms,
    remove: createChannexSelfServeRemove({ pool, channex }),
    goLiveCheck: { start: check.start, read: check.read },
    goLive: going.goLive,
    pause: going.pause,
    // Whichever step stopped: a connect, a check, a go live or a pause.
    retry: async (context, propertyId, ota) => {
      for (const retry of [connect.retryConnecting, check.retry, going.retry]) {
        const answer = await retry(context, propertyId, ota);
        if (answer.status !== 409 || answer.body.code !== "nothing_to_retry") return answer;
      }
      return { status: 409, body: { code: "nothing_to_retry" } };
    },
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
    /** Moves the go-live checks on (VAY-2658). */
    checking: {
      running: () => check.running(),
      advance: async (propertyId: string) => {
        for (const ota of SELF_SERVE_OTAS) await check.advance(propertyId, ota);
      },
    },
    /** Moves the go lives and pauses on (VAY-2658). */
    goingLive: {
      running: () => going.running(),
      advance: async (propertyId: string) => {
        for (const ota of SELF_SERVE_OTAS) await going.advance(propertyId, ota);
      },
    },
  };
}
