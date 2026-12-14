import { createFakeVerifier, type IdentityRepository } from "@vayada/backend-auth";
import type { PropertyAccessRepository } from "@vayada/backend-authorization";
import type { BookingPublicationCommandPort } from "@vayada/domain-booking";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.js";
import {
  createBookingPublicationStatusRead,
  STATUS_READ_JOIN_WINDOW_MS,
  type BookingPublicationRoutesOptions,
} from "./bookingPublication.js";

const organizationId = "11111111-1111-4111-8111-111111111111";
const propertyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const actorUserId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const path = `/api/hotel-setup/properties/${propertyId}/publications/booking`;
const auth = { authorization: "Bearer valid" };

const review = {
  propertyId,
  publishedUrl: "https://alpenrose.next-booking.vayada.com",
  activeContentRevisionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  latestOperation: null,
  recoveredOperation: null,
};
const readiness = {
  outcome: "evaluated",
  contractVersion: "onboarding-product-readiness.v1",
  propertyId,
  product: "booking",
  status: "ready",
  sourceManifest: {},
  groups: [],
  evaluatedAt: "2026-12-11T09:00:00.000Z",
  sourceManifestHash: `sha256:${"a".repeat(64)}`,
  readinessHash: `sha256:${"b".repeat(64)}`,
} as unknown as Awaited<
  ReturnType<BookingPublicationRoutesOptions["readinessProvider"]["getBookingReadiness"]>
>;

/** Resolves every pending read at once, so concurrent requests overlap for sure. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

const apps: ReturnType<typeof buildApp>[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function setup({
  failReview = false,
  statusReadinessProvider,
}: {
  failReview?: boolean;
  statusReadinessProvider?: BookingPublicationRoutesOptions["statusReadinessProvider"];
} = {}) {
  const held = gate();
  let hold = false;
  const getPublicationReview = vi.fn(async (input: { propertyId: string }) => {
    if (hold) await held.opened;
    if (failReview) throw new Error("review read failed");
    return { ...review, propertyId: input.propertyId };
  });
  const getBookingReadiness = vi.fn(async () => readiness);
  const requestPublication = vi.fn(async (command: { propertyId: string }) => ({
    ok: true,
    operation: {
      operationId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
      propertyId: command.propertyId,
      status: "pending",
      expectedActiveContentRevisionId: null,
      resultContentRevisionId: null,
      failureCode: null,
      requestedAt: "2026-12-11T09:00:00.000Z",
      updatedAt: "2026-12-11T09:00:00.000Z",
      completedAt: null,
    },
  }));
  const repository = {
    getPublicationReview,
    requestPublication,
    getPublicationStatus: vi.fn(),
  } as unknown as BookingPublicationRoutesOptions["repository"];
  const identity: IdentityRepository = {
    async findUserByProviderUserId() {
      return { userId: actorUserId, email: "owner@example.test", status: "active" };
    },
    async findOrganizationByWorkosOrgId() {
      return { organizationId, workosOrgId: "org", kind: "hotel_group", status: "active" };
    },
    async findActiveMembership() {
      return {
        membershipId: "member",
        status: "active",
        roleKey: "hotel_owner",
        workosMembershipId: "om",
        workosRoleSlugs: ["hotel_owner"],
      };
    },
    async findLinkedResources() {
      return [
        {
          product: "hotel_catalog",
          resourceType: "property",
          resourceId: propertyId,
          relationship: "owner",
          status: "active",
        },
        {
          product: "booking",
          resourceType: "booking_hotel",
          resourceId: propertyId,
          relationship: "owner",
          status: "active",
        },
      ];
    },
  };
  const propertyAccessRepository: PropertyAccessRepository = {
    async findMembershipPropertyScope() {
      return {
        mode: "all",
        roleKey: "hotel_owner",
        accessOrigin: "agency",
        productAccess: { pms: true, booking: true },
        assignedPropertyIds: [],
      };
    },
  };
  const app = buildApp({
    logger: false,
    bookingPublication: {
      propertyAccessRepository,
      repository,
      readinessProvider: { getBookingReadiness },
      statusReadinessProvider,
      publicSiteServesPublications: true,
    },
    auth: {
      verifier: createFakeVerifier(
        new Map([
          [
            "valid",
            {
              workosUserId: "user",
              workosOrgId: "org",
              sessionId: "session",
              expiresAt: Math.floor(Date.now() / 1000) + 3600,
            },
          ],
        ]),
      ),
      repository: identity,
      propertyAccessRepository,
      rolePermissionRepository: {
        async findPermissionsForRole() {
          return ["booking.settings.manage"];
        },
      },
      entitlementRepository: {
        async findEntitlementsForContext() {
          return [{ product: "booking", key: "booking-engine", status: "active" }];
        },
      },
    },
  });
  apps.push(app);
  return {
    app,
    getPublicationReview,
    getBookingReadiness,
    holdReads: () => (hold = true),
    releaseReads: held.open,
  };
}

describe("GET booking publication status (VAY-2660)", () => {
  it("answers the review with readiness, in this exact shape", async () => {
    const { app } = setup();
    const response = await app.inject({ method: "GET", url: path, headers: auth });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toEqual({
      contractVersion: "booking-publication-review.v1",
      ...review,
      publicSite: "serving",
      readiness,
    });
  });

  it("gives requests that arrive together one evaluation and the same answer", async () => {
    const { app, getPublicationReview, getBookingReadiness, holdReads, releaseReads } = setup();
    holdReads();
    const first = app.inject({ method: "GET", url: path, headers: auth });
    const second = app.inject({ method: "GET", url: path, headers: auth });
    await vi.waitFor(() => expect(getPublicationReview).toHaveBeenCalledTimes(1));
    releaseReads();
    const [a, b] = await Promise.all([first, second]);
    expect(a.statusCode).toBe(200);
    expect(b.body).toBe(a.body);
    expect(getPublicationReview).toHaveBeenCalledTimes(1);
    expect(getBookingReadiness).toHaveBeenCalledTimes(1);
    // Once settled, the next read is a fresh one.
    await app.inject({ method: "GET", url: path, headers: auth });
    expect(getPublicationReview).toHaveBeenCalledTimes(2);
    expect(getBookingReadiness).toHaveBeenCalledTimes(2);
  });

  it("gives every request sharing a failed read the failure, and the next read starts fresh", async () => {
    const { app, getPublicationReview, holdReads, releaseReads } = setup({ failReview: true });
    holdReads();
    const first = app.inject({ method: "GET", url: path, headers: auth });
    const second = app.inject({ method: "GET", url: path, headers: auth });
    await vi.waitFor(() => expect(getPublicationReview).toHaveBeenCalledTimes(1));
    releaseReads();
    const [a, b] = await Promise.all([first, second]);
    expect(a.statusCode).toBe(500);
    expect(b.statusCode).toBe(500);
    expect(getPublicationReview).toHaveBeenCalledTimes(1);
    expect((await app.inject({ method: "GET", url: path, headers: auth })).statusCode).toBe(500);
    expect(getPublicationReview).toHaveBeenCalledTimes(2);
  });

  it("starts a fresh read after a publish, never joining one that began before it", async () => {
    const { app, getPublicationReview, holdReads, releaseReads } = setup();
    holdReads();
    const before = app.inject({ method: "GET", url: path, headers: auth });
    await vi.waitFor(() => expect(getPublicationReview).toHaveBeenCalledTimes(1));
    const publish = await app.inject({
      method: "POST",
      url: path,
      headers: { ...auth, "idempotency-key": "booking-admin:publish-1" },
      payload: {
        expectedActiveContentRevisionId: null,
        expectedSourceManifestHash: `sha256:${"a".repeat(64)}`,
        expectedReadinessHash: `sha256:${"b".repeat(64)}`,
      },
    });
    expect(publish.statusCode).toBe(202);
    const after = app.inject({ method: "GET", url: path, headers: auth });
    await vi.waitFor(() => expect(getPublicationReview).toHaveBeenCalledTimes(2));
    releaseReads();
    await Promise.all([before, after]);
  });

  it("reads the status without locks, and checks a publish with them (VAY-2662)", async () => {
    const lockFree = vi.fn(async () => readiness);
    const { app, getBookingReadiness } = setup({
      statusReadinessProvider: { getBookingReadiness: lockFree },
    });
    expect((await app.inject({ method: "GET", url: path, headers: auth })).statusCode).toBe(200);
    expect([lockFree, getBookingReadiness].map((read) => read.mock.calls.length)).toEqual([1, 0]);
    const publish = await app.inject({
      method: "POST",
      url: path,
      headers: { ...auth, "idempotency-key": "booking-admin:publish-1" },
      payload: {
        expectedActiveContentRevisionId: null,
        expectedSourceManifestHash: `sha256:${"a".repeat(64)}`,
        expectedReadinessHash: `sha256:${"b".repeat(64)}`,
      },
    });
    expect(publish.statusCode).toBe(202);
    expect([lockFree, getBookingReadiness].map((read) => read.mock.calls.length)).toEqual([1, 1]);
  });

  it("never shares a read with a recovery key", async () => {
    const { app, getPublicationReview, holdReads, releaseReads } = setup();
    holdReads();
    const plain = app.inject({ method: "GET", url: path, headers: auth });
    const recovery = app.inject({
      method: "GET",
      url: path,
      headers: { ...auth, "idempotency-key": "publish-attempt-1" },
    });
    await vi.waitFor(() => expect(getPublicationReview).toHaveBeenCalledTimes(2));
    releaseReads();
    await Promise.all([plain, recovery]);
    expect(getPublicationReview.mock.calls.map(([input]) => "idempotencyKey" in input)).toEqual([
      false,
      true,
    ]);
  });
});

describe("createBookingPublicationStatusRead", () => {
  const otherUser = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const otherOrganization = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

  it("lets a read join one that started within the window only", async () => {
    const held = gate();
    let clock = 1_000;
    const getPublicationReview = vi.fn(async (input: { propertyId: string }) => {
      await held.opened;
      return { ...review, propertyId: input.propertyId };
    });
    const read = createBookingPublicationStatusRead({
      repository: { getPublicationReview } as unknown as Parameters<
        typeof createBookingPublicationStatusRead
      >[0]["repository"],
      readinessProvider: { getBookingReadiness: async () => readiness },
      now: () => clock,
    });
    const scope = { organizationId, propertyId, actorUserId };
    const first = read(scope);
    clock += STATUS_READ_JOIN_WINDOW_MS;
    const joined = read(scope);
    clock += 1;
    const late = read(scope);
    expect(joined).toBe(first);
    expect(late).not.toBe(first);
    held.open();
    await Promise.all([first, late]);
    expect(getPublicationReview).toHaveBeenCalledTimes(2);
  });

  it("after forget, a read for that property starts fresh", async () => {
    const held = gate();
    const getPublicationReview = vi.fn(async (input: { propertyId: string }) => {
      await held.opened;
      return { ...review, propertyId: input.propertyId };
    });
    const read = createBookingPublicationStatusRead({
      repository: { getPublicationReview } as unknown as Parameters<
        typeof createBookingPublicationStatusRead
      >[0]["repository"],
      readinessProvider: { getBookingReadiness: async () => readiness },
    });
    const scope = { organizationId, propertyId, actorUserId };
    const first = read(scope);
    read.forget({ organizationId, propertyId });
    const after = read(scope);
    expect(after).not.toBe(first);
    held.open();
    await Promise.all([first, after]);
    expect(getPublicationReview).toHaveBeenCalledTimes(2);
  });

  it("shares only between the same user, account and property", async () => {
    const held = gate();
    const getPublicationReview = vi.fn(async (input: { propertyId: string }) => {
      await held.opened;
      return { ...review, propertyId: input.propertyId };
    });
    const read = createBookingPublicationStatusRead({
      repository: { getPublicationReview } as unknown as Parameters<
        typeof createBookingPublicationStatusRead
      >[0]["repository"],
      readinessProvider: { getBookingReadiness: async () => readiness },
    });
    const scope = { organizationId, propertyId, actorUserId };
    const otherProperty = "ffffffff-0000-4fff-8fff-000000000001";
    const reads = [
      read(scope),
      read(scope),
      read({ ...scope, actorUserId: otherUser }),
      read({ ...scope, organizationId: otherOrganization }),
      read({ ...scope, propertyId: otherProperty }),
    ];
    held.open();
    const answers = await Promise.all(reads);
    expect(getPublicationReview).toHaveBeenCalledTimes(4);
    expect(answers[1]).toBe(answers[0]);
    for (const other of answers.slice(2)) expect(other).not.toBe(answers[0]);
    expect(answers[4]?.review.propertyId).toBe(otherProperty);
  });

  it("answers a readiness failure as before: provider_failure beside the review", async () => {
    const read = createBookingPublicationStatusRead({
      repository: {
        getPublicationReview: async () => review,
      } as unknown as Parameters<typeof createBookingPublicationStatusRead>[0]["repository"],
      readinessProvider: {
        getBookingReadiness: async () => {
          throw new Error("owner unavailable");
        },
      },
    });
    const status = await read({ organizationId, propertyId, actorUserId });
    expect(status?.review).toEqual(review);
    expect(status?.readiness).toMatchObject({
      outcome: "provider_failure",
      contractVersion: "onboarding-product-readiness.v1",
      propertyId,
      product: "booking",
      status: "error",
      error: { code: "readiness_unavailable", retryable: true },
    });
  });

  it("answers null for a review of another property", async () => {
    const read = createBookingPublicationStatusRead({
      repository: {
        getPublicationReview: async () => ({ ...review, propertyId: otherOrganization }),
      } as unknown as Parameters<typeof createBookingPublicationStatusRead>[0]["repository"],
      readinessProvider: { getBookingReadiness: async () => readiness },
    });
    await expect(read({ organizationId, propertyId, actorUserId })).resolves.toBeNull();
  });
});
