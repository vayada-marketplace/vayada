import type { PmsManualBookingCreateCommand } from "@vayada/domain-pms";
import { expect, it, vi } from "vitest";

import { createBookingPmsManualAttributionOwner } from "./bookingPmsManualAttribution.js";
import { createPgPmsManualBookingCommandRepository } from "./pmsManualBookingCommandRepository.js";
import { createPmsManualBookingProductionCommandConfig } from "./pmsManualBookingProductionRuntime.js";
import { createPmsManualBookingCurrentPricingEvidence } from "./pmsManualBookingTransactionalPricing.js";
import type {
  PmsManualBookingTransaction,
  PmsManualBookingTransactionDependencies,
} from "./pmsManualBookingTransactionPorts.js";

const propertyId = "81000000-0000-4000-8000-000000000001";

it("rejects an invalid manual source before transaction collaborators run", async () => {
  const unexpected = vi.fn(() => {
    throw new Error("unexpected transaction collaborator call");
  });
  const unusedPort = new Proxy({}, { get: () => unexpected });
  const connect = vi.fn(unexpected);
  const repository = createPgPmsManualBookingCommandRepository({
    connectionString: "postgresql://unused",
    pool: { connect },
    dependencies: {
      attribution: createBookingPmsManualAttributionOwner(),
      booking: unusedPort,
      operations: unusedPort,
      platform: unusedPort,
      nightlyEvidence: unusedPort,
      financeSettlement: unusedPort,
      pricing: unusedPort,
      roomAssignmentOptimization: unusedPort,
    } as PmsManualBookingTransactionDependencies,
  });

  await expect(
    repository.createManualBooking({
      directSource: "booking_engine",
    } as unknown as PmsManualBookingCreateCommand),
  ).rejects.toMatchObject({ code: "invalid_source", field: "directSource" });
  expect(connect).not.toHaveBeenCalled();
  expect(unexpected).not.toHaveBeenCalled();
});

it("reads the pricing publication through the caller transaction without row locks", async () => {
  const query = vi.fn(async (sql: string) => {
    expect(sql).not.toMatch(/^\s*(BEGIN|COMMIT|ROLLBACK)/);
    return { rows: [], rowCount: 0 };
  });
  const transaction = { query } as unknown as PmsManualBookingTransaction;
  const evidence = createPmsManualBookingCurrentPricingEvidence();
  // No pricing head: no publication, so offer stays answer pricing_not_published.
  await expect(
    evidence.readCurrentPricingPublication({
      transaction,
      propertyId,
      organizationId: "81000000-0000-4000-8000-000000000002",
    }),
  ).resolves.toBeNull();
  await expect(
    evidence.readPropertyPricingCurrency({ transaction, propertyId }),
  ).resolves.toBeNull();
  const statements = query.mock.calls.map(([sql]) => sql);
  expect(statements.some((sql) => sql.includes("pms.pricing_v2_heads"))).toBe(true);
  expect(statements.some((sql) => sql.includes("pms.property_pricing_settings"))).toBe(true);
  // Front-desk pricing neither waits on nor blocks booking-engine authority or owner sources.
  expect(statements.some((sql) => /FOR (SHARE|UPDATE)|pricing_authority/.test(sql))).toBe(false);
});

it("composes the exact production owners only when both PMS runtimes are ready", () => {
  const roomPublication = {
    amenityVocabulary: { validateRoomAmenities: vi.fn() },
    mediaResolver: { resolvePublicMedia: vi.fn() },
  };
  expect(
    createPmsManualBookingProductionCommandConfig({
      connectionString: "postgresql://target",
      pmsOperationsReady: false,
      roomPublication,
    }),
  ).toBeNull();
  expect(
    createPmsManualBookingProductionCommandConfig({
      connectionString: "postgresql://target",
      pmsOperationsReady: true,
    }),
  ).toBeNull();

  const config = createPmsManualBookingProductionCommandConfig({
    connectionString: "postgresql://target",
    pmsOperationsReady: true,
    roomPublication,
  });
  expect(config?.connectionString).toBe("postgresql://target");
  expect(Object.keys(config?.dependencies ?? {}).sort()).toEqual([
    "attribution",
    "booking",
    "financeSettlement",
    "nightlyEvidence",
    "operations",
    "platform",
    "pricing",
    "roomAssignmentOptimization",
  ]);
  expect(config?.dependencies).toMatchObject({
    attribution: { resolveManualAttribution: expect.any(Function) },
    booking: { persistBookingFacts: expect.any(Function) },
    financeSettlement: { settleFull: expect.any(Function) },
    nightlyEvidence: { appendExactNightlyEvidence: expect.any(Function) },
    operations: { persistOperationalFacts: expect.any(Function) },
    platform: { reserveCommand: expect.any(Function) },
    pricing: { calculate: expect.any(Function) },
    roomAssignmentOptimization: { afterCreate: expect.any(Function) },
  });
});

it("rolls back the booking transaction when create optimization fails", async () => {
  const query = vi.fn(async (_sql: string) => ({ rows: [], rowCount: 0 }));
  const transaction = { query, release: vi.fn() };
  const writeEvidence = vi.fn();
  const completeCommand = vi.fn();
  const repository = createPgPmsManualBookingCommandRepository({
    connectionString: "postgresql://unused",
    pool: { connect: vi.fn(async () => transaction) },
    now: () => new Date("2026-08-18T00:00:00.000Z"),
    randomId: () => "81000000-0000-4000-8000-000000000099",
    dependencies: {
      attribution: createBookingPmsManualAttributionOwner(),
      booking: {
        assertSourceCommandUnused: vi.fn(),
        persistBookingFacts: vi.fn(async () => ({
          guestBookingId: "81000000-0000-4000-8000-000000000099",
          bookingReference: "PMS-TEST",
          total: { amountDecimal: "100.00", currency: "EUR" },
          checkIn: "2026-08-20",
          checkOut: "2026-08-21",
        })),
        markPaid: vi.fn(),
        enqueueGuestConfirmation: vi.fn(),
      },
      operations: {
        lockRooms: vi.fn(async () => [{ roomId: "room-1", roomTypeId: "type-1" }]),
        persistOperationalFacts: vi.fn(),
      },
      platform: {
        findReplay: vi.fn(async () => null),
        reserveCommand: vi.fn(async () => ({
          id: "81000000-0000-4000-8000-000000000098",
          keyHash: "key-hash",
          requestFingerprint: "fingerprint",
        })),
        writeEvidence,
        completeCommand,
      },
      nightlyEvidence: { appendExactNightlyEvidence: vi.fn() },
      financeSettlement: { settleFull: vi.fn() },
      pricing: {
        calculate: vi.fn(async () => ({
          contractVersion: "pms-manual-booking.v1" as const,
          currency: "EUR",
          pricingRevision: null,
          stays: [],
          addOns: [],
          grandTotal: { amountDecimal: "100.00", currency: "EUR" },
        })),
      },
      roomAssignmentOptimization: {
        afterCreate: vi.fn(async () => {
          throw new Error("optimizer failed");
        }),
        afterChange: vi.fn(),
      },
    },
  });
  const command = {
    contractVersion: "pms-manual-booking.v1",
    commandId: "create-1",
    idempotencyKey: "key-1",
    propertyId,
    directSource: "email",
    stays: [{ checkIn: "2026-08-20", checkOut: "2026-08-21" }],
    payment: { expectedMethod: "cash", settlement: { status: "unpaid" } },
  } as unknown as PmsManualBookingCreateCommand;

  await expect(repository.createManualBooking(command)).rejects.toThrow("optimizer failed");
  expect(query.mock.calls.map(([sql]) => sql)).toEqual([
    "BEGIN",
    expect.stringContaining("pg_advisory_xact_lock"),
    "ROLLBACK",
  ]);
  expect(writeEvidence).not.toHaveBeenCalled();
  expect(completeCommand).not.toHaveBeenCalled();
  expect(transaction.release).toHaveBeenCalledOnce();
});

// VAY-2492: a calendar booking queues the guest's "Booking confirmed" email in its own transaction.
it("queues the guest's confirmation after the desk payment and before the commit", async () => {
  const steps: string[] = [];
  const query = vi.fn(async (sql: string) => {
    if (sql === "COMMIT") steps.push("commit");
    if (sql.includes("txid_current"))
      return { rows: [{ transactionId: "7" }] as never[], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  const transaction = { query, release: vi.fn() };
  const enqueueGuestConfirmation = vi.fn(async () => {
    steps.push("confirmation");
  });
  const findReplay = vi.fn(async () => null);
  const repository = createPgPmsManualBookingCommandRepository({
    connectionString: "postgresql://unused",
    pool: { connect: vi.fn(async () => transaction) },
    now: () => new Date("2026-08-18T00:00:00.000Z"),
    randomId: () => "81000000-0000-4000-8000-000000000099",
    dependencies: {
      attribution: createBookingPmsManualAttributionOwner(),
      booking: {
        assertSourceCommandUnused: vi.fn(),
        persistBookingFacts: vi.fn(async () => ({
          guestBookingId: "81000000-0000-4000-8000-000000000099",
          bookingReference: "PMS-TEST",
          total: { amountDecimal: "100.00", currency: "EUR" },
          checkIn: "2026-08-20",
          checkOut: "2026-08-21",
        })),
        markPaid: vi.fn(async () => {
          steps.push("paid");
        }),
        enqueueGuestConfirmation,
      },
      operations: {
        lockRooms: vi.fn(async () => [{ roomId: "room-1", roomTypeId: "type-1" }]),
        persistOperationalFacts: vi.fn(async () => []),
      },
      platform: {
        findReplay,
        reserveCommand: vi.fn(async () => ({
          id: "81000000-0000-4000-8000-000000000098",
          keyHash: "key-hash",
          requestFingerprint: "fingerprint",
        })),
        writeEvidence: vi.fn(async () => {
          steps.push("evidence");
        }),
        completeCommand: vi.fn(),
      },
      nightlyEvidence: { appendExactNightlyEvidence: vi.fn() },
      financeSettlement: {
        settleFull: vi.fn(async () => {
          steps.push("settled");
          return { paymentEvidenceId: "81000000-0000-4000-8000-000000000097" } as never;
        }),
      },
      pricing: {
        calculate: vi.fn(async () => ({
          contractVersion: "pms-manual-booking.v1" as const,
          currency: "EUR",
          pricingRevision: null,
          stays: [],
          addOns: [],
          grandTotal: { amountDecimal: "100.00", currency: "EUR" },
        })),
      },
      roomAssignmentOptimization: { afterCreate: vi.fn(async () => []), afterChange: vi.fn() },
    },
  });
  const command = {
    contractVersion: "pms-manual-booking.v1",
    commandId: "create-1",
    idempotencyKey: "key-1",
    propertyId,
    guest: { firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" },
    directSource: "email",
    stays: [{ checkIn: "2026-08-20", checkOut: "2026-08-21" }],
    payment: { expectedMethod: "cash", settlement: { status: "paid", reference: null } },
    audit: {
      actor: { kind: "user", userId: "81000000-0000-4000-8000-000000000096", organizationId: "o" },
      requestId: "request-1",
      correlationId: null,
      requestedAt: "2026-08-18T00:00:00.000Z",
    },
  } as unknown as PmsManualBookingCreateCommand;

  await expect(repository.createManualBooking(command)).resolves.toMatchObject({
    outcome: "created",
    paymentStatus: "paid",
  });
  expect(steps).toEqual(["settled", "paid", "confirmation", "evidence", "commit"]);
  expect(enqueueGuestConfirmation).toHaveBeenCalledWith({
    transaction,
    command,
    guestBookingId: "81000000-0000-4000-8000-000000000099",
    acceptedAt: "2026-08-18T00:00:00.000Z",
  });

  // A replay answers from the first create and queues nothing.
  findReplay.mockResolvedValueOnce({ outcome: "replayed" } as never);
  await expect(repository.createManualBooking(command)).resolves.toEqual({
    outcome: "replayed",
  });
  expect(enqueueGuestConfirmation).toHaveBeenCalledOnce();

  // VAY-2525: a booking an AI change made without a guest email queues no confirmation.
  steps.length = 0;
  const withoutEmail = {
    ...command,
    commandId: "create-2",
    idempotencyKey: "key-2",
    guest: { ...command.guest, email: null },
  } as PmsManualBookingCreateCommand;
  const created = await repository.createManualBooking(withoutEmail);
  expect(created).toMatchObject({ outcome: "created" });
  expect(steps).toEqual(["settled", "paid", "evidence", "commit"]);
  expect(enqueueGuestConfirmation).toHaveBeenCalledOnce();
  expect(created.outcome === "created" && created.sideEffects).toEqual([
    "calendar_refresh",
    "ari_changed",
    "audit_event",
  ]);
});
