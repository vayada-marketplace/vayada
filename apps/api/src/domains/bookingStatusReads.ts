import {
  createBookingDesignReadinessProvider,
  type ManualPricingPaymentMethod,
} from "@vayada/domain-booking";
import { createHotelMediaResolutionPort } from "@vayada/domain-hotels";
import pg from "pg";
import type { Pool, PoolClient, PoolConfig, QueryConfig } from "pg";

import { createPgBookingDesignCatalogEvidenceRepository } from "./bookingDesignCatalogEvidenceRepository.js";
import { createPgBookingDesignRepository } from "./bookingDesignRepository.js";
import { createBookingGuestChoicePublicationReader } from "./bookingGuestChoicePublication.js";
import type { BookingLaunchOwners } from "./bookingPublicationProductionRuntime.js";
import { createFinanceManualPaymentReadinessReader } from "./financeManualPaymentReadiness.js";
import { createPgFinancePaymentReadinessReadModel } from "./financePaymentReadinessReadModel.js";
import { createPgHotelCatalogOperatingCalendarPropertyProfileEvidencePort } from "./hotelCatalogOperatingCalendarPropertyProfileEvidence.js";
import { createPgPmsInventoryMaterializationRepository } from "./pmsInventoryMaterializationRepository.js";
import { createPgPmsOperatingCalendarReadModel } from "./pmsOperatingCalendarReadModel.js";
import { createPgPmsPricingReadModel } from "./pmsPricingReadModel.js";
import { createPmsRoomAmenityVocabularyValidationPort } from "./pmsRoomAmenityVocabulary.js";
import { createPgPmsRoomFactsReadModel } from "./pmsRoomFactsReadModel.js";
import { createPgPmsRoomPublicationReadModel } from "./pmsRoomPublicationReadModel.js";
import { createPublicPricingDisplayPool } from "./publicPricingDisplayPool.js";
import { createReplacementPricingPublicationReader } from "./replacementPricingPublicationReader.js";
import {
  createPgHotelMediaResolutionPort,
  type PgHotelMediaResolverConfig,
} from "../platform/hotelMediaResolver.js";

/** How many booking status checks one API task runs at once, each on one connection. */
export const BOOKING_STATUS_CHECKS = 2;

export type BookingStatusReads = {
  /** Runs one check. Everything it reads through `reads` is one connection and one snapshot. */
  check<T>(run: (reads: Pool) => Promise<T>): Promise<T>;
  end(): Promise<void>;
};

/**
 * VAY-2662: showing a hotel's booking page status is a read, but the owners' reads lock as a
 * publish does. Two checks of one hotel, or a check and a guest's quote, could wait for each other
 * on different connections, which PostgreSQL can't see, and one check held up to four connections.
 *
 * Here a whole check reads in one read-only transaction on one connection, with the lock-free
 * statements display prices use (`createPublicPricingDisplayPool`): no lock to wait for or to hold,
 * nothing written, and what the owners say belongs together. At most `BOOKING_STATUS_CHECKS` run at
 * once, on connections of their own, apart from the ones guests use. A check past that waits up to
 * 3 s, then its reads fail and the status says "temporarily unavailable".
 *
 * Fine for showing a status, never for publishing: that keeps the locking reads.
 */
export function createBookingStatusReads(
  connectionString: string,
  PoolClass: new (config: PoolConfig) => Pool = pg.Pool,
): BookingStatusReads {
  const pool = createPublicPricingDisplayPool(
    {
      connectionString,
      max: BOOKING_STATUS_CHECKS,
      applicationName: "vayada-booking-status",
    },
    PoolClass,
  );
  return {
    async check(run) {
      let client: PoolClient;
      try {
        client = await pool.connect();
      } catch (error) {
        // The check still runs, so its answer has the usual shape; each of its reads fails at once.
        return run(checkPool(() => Promise.reject(error)));
      }
      const snapshot = snapshotQuery(client);
      try {
        return await run(checkPool(snapshot.query));
      } finally {
        await snapshot.close();
        client.release();
      }
    },
    end: () => pool.end(),
  };
}

type Query = (query: string | QueryConfig, values?: unknown[]) => Promise<unknown>;

/** A pool whose connections are all the check's own one. */
function checkPool(query: Query): Pool {
  return {
    query,
    connect: async () => ({ query, release: () => undefined }),
    end: async () => undefined,
  } as unknown as Pool;
}

const TRANSACTION_EDGE = /^\s*(?:BEGIN|START\s+TRANSACTION|COMMIT|ROLLBACK|END|ABORT)\b/i;

/**
 * The owners begin and end transactions of their own, several at a time: here those are parts of
 * the check's one transaction, read in turn. A failed read ends it (PostgreSQL would refuse the
 * rest), and the next one starts a new one, so each owner reports its own error.
 */
function snapshotQuery(client: PoolClient): { query: Query; close(): Promise<void> } {
  let begun = false;
  let closed = false;
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const turn = last.then(work);
    last = turn.catch(() => undefined);
    return turn;
  };
  const rollback = async () => {
    begun = false;
    await client.query("ROLLBACK").catch(() => undefined);
  };
  return {
    query: (query, values) =>
      inTurn(async () => {
        // A read left over from a failed check must not land on a connection the next check has.
        if (closed) throw new Error("The booking status check has ended");
        if (TRANSACTION_EDGE.test(typeof query === "string" ? query : query.text))
          return { rows: [], rowCount: 0 };
        try {
          if (!begun) await client.query("BEGIN");
          begun = true;
          return await client.query(query as string, values);
        } catch (error) {
          await rollback();
          throw error;
        }
      }),
    close: () =>
      inTurn(async () => {
        closed = true;
        if (begun) await rollback();
      }),
  };
}

/** The hotel's calendar, read through one check's connection. */
export function createBookingStatusOperatingCalendar(reads: Pool) {
  const roomFacts = createPgPmsRoomFactsReadModel({ pool: reads });
  return createPgPmsOperatingCalendarReadModel({
    pool: reads,
    propertyProfileEvidence: createPgHotelCatalogOperatingCalendarPropertyProfileEvidencePort({
      pool: reads,
      readOnly: true,
    }),
    roomEvidence: { roomFacts, roomCapacity: roomFacts },
  });
}

/** What server.ts composes for publishing, reading through one check's connection instead. */
export function createBookingStatusOwners(
  reads: Pool,
  config: {
    connectionString: string;
    mediaServing: PgHotelMediaResolverConfig["serving"];
    /** Bank transfer and PayPal, only while their acceptance is on (VAY-2139). */
    manualMethods?: readonly ManualPricingPaymentMethod[];
  },
): BookingLaunchOwners {
  const source = { connectionString: config.connectionString, pool: reads };
  const mediaResolver = createHotelMediaResolutionPort(
    createPgHotelMediaResolutionPort({ ...source, serving: config.mediaServing }),
  );
  const propertyProfileEvidence = createPgHotelCatalogOperatingCalendarPropertyProfileEvidencePort({
    pool: reads,
    readOnly: true,
  });
  const roomFacts = createPgPmsRoomFactsReadModel({ pool: reads });
  const operatingCalendar = createBookingStatusOperatingCalendar(reads);
  const pricingCurrency = createPgPmsPricingReadModel(source);
  const finance = createPgFinancePaymentReadinessReadModel({
    ...source,
    pricingReadPort: pricingCurrency,
  });
  const catalogEvidence = createPgBookingDesignCatalogEvidenceRepository({
    ...source,
    mediaResolver,
  });
  return {
    mediaResolver,
    design: createBookingDesignReadinessProvider({
      design: createPgBookingDesignRepository(source),
      profile: catalogEvidence.profile,
      coverAssignment: catalogEvidence.coverAssignment,
      safeMedia: catalogEvidence.safeMedia,
    }),
    guestRules: createBookingGuestChoicePublicationReader(reads),
    rooms: createPgPmsRoomPublicationReadModel({
      ...source,
      roomFacts,
      roomCapacity: roomFacts,
      amenityVocabulary: createPmsRoomAmenityVocabularyValidationPort(),
      mediaResolver,
    }),
    pricing: createReplacementPricingPublicationReader(reads),
    pricingCurrency,
    operatingCalendar,
    inventory: createPgPmsInventoryMaterializationRepository({
      pool: reads,
      // Only the launch check is used here; opening the calendar stays refused.
      authorization: { authorizeInventoryMaterialization: async () => false },
      operatingCalendar,
      propertyProfileEvidence,
      roomCapacity: roomFacts,
    }),
    finance,
    financeScope: finance,
    ...(config.manualMethods && {
      manualPayments: createFinanceManualPaymentReadinessReader({
        pool: reads,
        methods: config.manualMethods,
      }),
    }),
  };
}
