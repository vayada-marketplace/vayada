import type { RequestContext } from "@vayada/backend-auth";
import {
  CHANNEX_MANAGEMENT_CONTRACT_VERSION,
  type ChannexManagementCapabilityModes,
  type ChannexManagementOperation,
} from "@vayada/domain-pms-channex";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PmsChannexManagementCommandPort } from "./domains/pmsChannexManagementCommands.js";
import type { PmsChannexManagementReadRepository } from "./domains/pmsChannexManagementReadModel.js";
import { registerPmsChannexManagementRoutes } from "./routes/pmsChannexManagement.js";

const propertyId = "123e4567-e89b-42d3-a456-426614174000";
const operationId = "223e4567-e89b-42d3-a456-426614174000";
const mutating: ChannexManagementCapabilityModes = {
  connection: "mutating",
  provisioning: "mutating",
  ariSync: "mutating",
  bookingSync: "mutating",
  markups: "mutating",
  messaging: "mutating",
  iframe: "observe_only",
};

type Access = {
  authenticated?: boolean;
  permission?: boolean;
  permissions?: Array<
    | "pms.operations.read"
    | "pms.operations.manage"
    | "pms.rooms_rates.manage"
    | "pms.reservation.read"
    | "pms.channel_manager.read"
  >;
  entitlement?: "active" | "suspended" | "missing";
  linked?: boolean;
  relationship?: "operator" | "finance_manager";
};

describe("PMS Channex management command routes", () => {
  let app: ReturnType<typeof Fastify> | null = null;

  afterEach(async () => {
    await app?.close();
    app = null;
  });

  it.each([
    [{ authenticated: false }, 401],
    [{ permission: false }, 403],
    [{ entitlement: "missing" }, 403],
    [{ entitlement: "suspended" }, 403],
    [{ linked: false }, 403],
    [{ relationship: "finance_manager" }, 403],
  ] as const)("denies unauthorized command access %#", async (access, statusCode) => {
    const harness = await testApp(access);
    app = harness.app;

    expect((await command(app)).statusCode).toBe(statusCode);
    for (const [method, path] of [
      ["GET", "alerts"],
      ["GET", `alerts/${operationId}/diagnostics`],
      ["POST", `alerts/${operationId}/recover`],
      ["POST", `alerts/${operationId}/acknowledge`],
    ] as const) {
      expect(
        (
          await app.inject({
            method,
            url: `/properties/${propertyId}/channex/${path}`,
            headers: { authorization: "Bearer valid" },
            ...(method === "POST" ? { payload: { round: 0 } } : {}),
          })
        ).statusCode,
      ).toBe(statusCode);
    }
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `/properties/${propertyId}/channex/inventory-rules`,
          headers: { authorization: "Bearer valid" },
          payload: {
            commandId: "rule-command",
            idempotencyKey: "rule-key",
            expectedOperationId: null,
            rules: [],
          },
        })
      ).statusCode,
    ).toBe(statusCode);
    expect(harness.getAlertDiagnostics).not.toHaveBeenCalled();
    expect(harness.enqueue).not.toHaveBeenCalled();
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/properties/${propertyId}/reservations/booking-1/no-show-report`,
          headers: { authorization: "Bearer valid" },
          payload: { waivedFees: false, retry: false },
        })
      ).statusCode,
    ).toBe(statusCode);
    expect(harness.reportSubmit).not.toHaveBeenCalled();
  });

  it("reads diagnostics with read permission, validates identity and never invokes recovery", async () => {
    const h = await testApp({ permissions: ["pms.operations.read"] });
    app = h.app;
    const request = {
      method: "GET" as const,
      url: `/properties/${propertyId}/channex/alerts/${operationId}/diagnostics`,
      headers: { authorization: "Bearer valid" },
    };
    expect(
      (await app.inject({ ...request, headers: { authorization: "Bearer invalid" } })).statusCode,
    ).toBe(401);
    expect(
      (await app.inject({ ...request, url: request.url.replace(propertyId, operationId) }))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          ...request,
          url: request.url.replace(`/alerts/${operationId}`, "/alerts/invalid"),
        })
      ).statusCode,
    ).toBe(400);
    expect(h.getAlertDiagnostics).not.toHaveBeenCalled();
    expect((await app.inject(request)).statusCode).toBe(404);
    h.getAlertDiagnostics.mockResolvedValueOnce({ alertId: operationId });
    const response = await app.inject(request);
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(h.getAlertDiagnostics).toHaveBeenLastCalledWith(propertyId, operationId);
    expect(h.enqueue).not.toHaveBeenCalled();
    expect(h.recoverAlert).not.toHaveBeenCalled();
  });

  it("denies an authorized property outside the staged reporting scope on GET and POST", async () => {
    const harness = await testApp({}, { ...mutating, bookingSync: "observe_only" }, operationId);
    app = harness.app;
    const request = {
      url: `/properties/${propertyId}/reservations/booking-1/no-show-report`,
      headers: { authorization: "Bearer valid" },
    };
    expect((await app.inject({ ...request, method: "GET" })).json()).toMatchObject({
      eligible: false,
      retryable: false,
    });
    expect(
      (
        await app.inject({
          ...request,
          method: "POST",
          payload: { waivedFees: false, retry: false },
        })
      ).statusCode,
    ).toBe(409);
    expect(harness.reportSubmit).not.toHaveBeenCalled();
    await app.close();
    const scoped = await testApp({}, { ...mutating, bookingSync: "observe_only" }, propertyId);
    app = scoped.app;
    expect((await app.inject({ ...request, method: "GET" })).json()).toMatchObject({
      eligible: true,
    });
    expect(
      (
        await app.inject({
          ...request,
          method: "POST",
          payload: { waivedFees: false, retry: false },
        })
      ).statusCode,
    ).toBe(202);
    expect(scoped.reportSubmit).toHaveBeenCalledOnce();
  });

  it("requires an explicit fee choice and property-scoped authorization for reporting", async () => {
    const harness = await testApp();
    app = harness.app;
    const call = (payload: unknown, property = propertyId) =>
      app!.inject({
        method: "POST",
        url: `/properties/${property}/reservations/booking-1/no-show-report`,
        headers: { authorization: "Bearer valid" },
        payload,
      });
    expect((await call({ retry: false })).statusCode).toBe(400);
    expect((await call({ waivedFees: false, retry: false }, operationId)).statusCode).toBe(403);
    expect(harness.reportSubmit).not.toHaveBeenCalled();
    expect((await call({ waivedFees: false, retry: false })).statusCode).toBe(202);
    expect(harness.reportSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ actor: { internalUserId: "actor-1" } }),
      propertyId,
      "booking-1",
      false,
      false,
    );
    await app.close();
    const disabled = await testApp({}, { ...mutating, bookingSync: "observe_only" });
    app = disabled.app;
    expect((await call({ waivedFees: false, retry: false })).statusCode).toBe(409);
    expect(disabled.reportSubmit).not.toHaveBeenCalled();
  });

  it("lets a Hotel Admin read the no-show status and the connection, never report (VAY-2614)", async () => {
    const harness = await testApp({
      permissions: ["pms.reservation.read", "pms.channel_manager.read", "pms.rooms_rates.manage"],
    });
    app = harness.app;
    const headers = { authorization: "Bearer valid" };
    const report = `/properties/${propertyId}/reservations/booking-1/no-show-report`;
    const status = await app.inject({ method: "GET", url: report, headers });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toMatchObject({ eligible: true });
    const submit = await app.inject({
      method: "POST",
      url: report,
      headers,
      payload: { waivedFees: false, retry: false },
    });
    expect(submit.statusCode).toBe(403);
    expect(harness.reportSubmit).not.toHaveBeenCalled();
    const connection = await app.inject({
      method: "GET",
      url: `/properties/${propertyId}/channex`,
      headers,
    });
    expect(connection.statusCode).toBe(200);
    // Only what the calendar's channel legend reads.
    expect(connection.json()).toEqual({
      channels: [
        { key: "booking_com", application: "BookingCom", title: "Booking.com", isActive: true },
      ],
    });
    expect(harness.getSnapshot).toHaveBeenCalledWith(propertyId, mutating);
    // Another property stays closed.
    for (const url of [
      `/properties/${operationId}/reservations/booking-1/no-show-report`,
      `/properties/${operationId}/channex`,
    ])
      expect((await app.inject({ method: "GET", url, headers })).statusCode).toBe(403);
    await app.close();

    // Bookings access alone opens the no-show status, not the connection; neither key, neither.
    const member = await testApp({ permissions: ["pms.reservation.read"] });
    app = member.app;
    expect((await app.inject({ method: "GET", url: report, headers })).statusCode).toBe(200);
    expect(
      (await app.inject({ method: "GET", url: `/properties/${propertyId}/channex`, headers }))
        .statusCode,
    ).toBe(403);
    await app.close();
    const rooms = await testApp({ permissions: ["pms.rooms_rates.manage"] });
    app = rooms.app;
    expect((await app.inject({ method: "GET", url: report, headers })).statusCode).toBe(403);
    expect(rooms.getSnapshot).not.toHaveBeenCalled();
    await app.close();

    // The owner key still reads the whole snapshot.
    const owner = await testApp({ permissions: ["pms.operations.read"] });
    app = owner.app;
    const full = await app.inject({
      method: "GET",
      url: `/properties/${propertyId}/channex`,
      headers,
    });
    expect(full.json()).toMatchObject({ propertyId, activeOperation: { operationId } });
  });

  it("denies recovery to a member with read-only PMS permission", async () => {
    const harness = await testApp({ permissions: ["pms.operations.read"] });
    app = harness.app;
    const response = await app.inject({
      method: "POST",
      url: `/properties/${propertyId}/channex/alerts/${operationId}/recover`,
      headers: { authorization: "Bearer valid" },
      payload: { round: 0 },
    });
    expect(response.statusCode).toBe(403);
    expect(harness.recoverAlert).not.toHaveBeenCalled();
  });

  it("authorizes property alert reads and recovery, and rejects another property", async () => {
    const harness = await testApp();
    app = harness.app;
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/properties/${propertyId}/channex/alerts`,
          headers: { authorization: "Bearer valid" },
        })
      ).statusCode,
    ).toBe(200);
    const recover = (scope = propertyId) =>
      app!.inject({
        method: "POST",
        url: `/properties/${scope}/channex/alerts/${operationId}/recover`,
        headers: { authorization: "Bearer valid" },
        payload: { round: 0 },
      });
    expect((await recover()).statusCode).toBe(202);
    expect((await recover(operationId)).statusCode).toBe(403);
    expect(harness.recoverAlert).toHaveBeenCalledTimes(1);
    await app.close();
    const blocked = await testApp({}, { ...mutating, ariSync: "observe_only" });
    app = blocked.app;
    expect((await recover()).statusCode).toBe(409);
    expect(blocked.recoverAlert).not.toHaveBeenCalled();
  });

  // VAY-2622: Retry import is Rooms & Rates work (Hotel Admin); other alert actions stay owner-only.
  it("lets Rooms & Rates staff retry a refused booking import, never a sync alert, and mark problems as solved (VAY-2744)", async () => {
    const staff: Access = { permissions: ["pms.rooms_rates.manage", "pms.operations.read"] };
    const post = (target: NonNullable<typeof app>, action: string) =>
      target.inject({
        method: "POST",
        url: `/properties/${propertyId}/channex/alerts/${operationId}/${action}`,
        headers: { authorization: "Bearer valid" },
        payload: { round: 0 },
      });
    const harness = (eventType: string) =>
      testApp(
        staff,
        mutating,
        undefined,
        false,
        false,
        propertyId,
        false,
        undefined,
        [propertyId],
        eventType,
      );
    const refused = await harness("booking_not_imported");
    app = refused.app;
    expect((await post(app, "recover")).statusCode).toBe(202);
    expect(refused.recoverAlert).toHaveBeenCalledWith(
      expect.anything(),
      propertyId,
      operationId,
      0,
    );
    // VAY-2744: whoever may Retry import may mark a problem as solved (unwired here, so not refused: 503).
    expect((await post(app, "acknowledge")).statusCode).toBe(503);
    await app.close();
    for (const eventType of ["booking_unmapped_room", "sync_error", "disconnected_channel"]) {
      const owned = await harness(eventType);
      app = owned.app;
      expect((await post(app, "recover")).statusCode).toBe(403);
      expect(owned.recoverAlert).not.toHaveBeenCalled();
      await app.close();
    }
    app = null;
  });

  // VAY-2622: under the claimed scope the routes see booking sync as observe_only, but the booking
  // worker imports an owned hotel's jobs, so its refused bookings can be imported again.
  it("re-imports a refused booking of an owned hotel under the claimed scope, and nothing else", async () => {
    const claimed = { ...mutating, bookingSync: "observe_only" as const };
    const recover = (target: NonNullable<typeof app>) =>
      target.inject({
        method: "POST",
        url: `/properties/${propertyId}/channex/alerts/${operationId}/recover`,
        headers: { authorization: "Bearer valid" },
        payload: { round: 0 },
      });
    const harness = (eventType: string, owned: readonly string[]) =>
      testApp(
        {},
        claimed,
        undefined,
        false,
        false,
        propertyId,
        false,
        undefined,
        [propertyId],
        eventType,
        owned,
      );
    const owned = await harness("booking_not_imported", [propertyId]);
    app = owned.app;
    expect((await recover(app)).statusCode).toBe(202);
    expect(owned.recoverAlert).toHaveBeenCalledWith(expect.anything(), propertyId, operationId, 0);
    expect(owned.recoverStagingAlert).not.toHaveBeenCalled();
    await app.close();
    // Rooms & Rates staff (Hotel Admin) can press it there too.
    const staffOwned = await testApp(
      { permissions: ["pms.rooms_rates.manage", "pms.operations.read"] },
      claimed,
      undefined,
      false,
      false,
      propertyId,
      false,
      undefined,
      [propertyId],
      "booking_not_imported",
      [propertyId],
    );
    app = staffOwned.app;
    expect((await recover(app)).statusCode).toBe(202);
    expect(staffOwned.recoverAlert).toHaveBeenCalledOnce();
    await app.close();
    for (const [eventType, ownedIds] of [
      ["booking_not_imported", [operationId]],
      ["booking_unmapped_room", [propertyId]],
      ["sync_error", [propertyId]],
    ] as const) {
      const refused = await harness(eventType, ownedIds);
      app = refused.app;
      expect((await recover(app)).statusCode).toBe(409);
      expect(refused.recoverAlert).not.toHaveBeenCalled();
      await app.close();
    }
    app = null;
  });

  // VAY-2108 W1d: our own booking intake alerts.
  it("re-imports a booking that was not imported, never one that landed on a closed night", async () => {
    const recover = (target: NonNullable<typeof app>) =>
      target.inject({
        method: "POST",
        url: `/properties/${propertyId}/channex/alerts/${operationId}/recover`,
        headers: { authorization: "Bearer valid" },
        payload: { round: 0 },
      });
    const harness = (eventType: string, modes = mutating) =>
      testApp(
        {},
        modes,
        undefined,
        false,
        false,
        propertyId,
        false,
        undefined,
        [propertyId],
        eventType,
      );
    const missing = await harness("booking_not_imported");
    app = missing.app;
    expect((await recover(app)).statusCode).toBe(202);
    expect(missing.recoverAlert).toHaveBeenCalledWith(
      expect.anything(),
      propertyId,
      operationId,
      0,
    );
    await app.close();
    const observing = await harness("booking_not_imported", {
      ...mutating,
      bookingSync: "observe_only",
    });
    app = observing.app;
    expect((await recover(app)).json()).toEqual({ code: "channex_capability_not_mutating" });
    expect(observing.recoverAlert).not.toHaveBeenCalled();
    await app.close();
    const landed = await harness("booking_on_closed_night");
    app = landed.app;
    const refused = await recover(app);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({ code: "alert_not_recoverable" });
    expect(landed.recoverAlert).not.toHaveBeenCalled();
    // VAY-2622: nor is an OTA cancellation of a booking the PMS has no link to.
    await app.close();
    const unlinked = await harness("booking_cancel_unlinked");
    app = unlinked.app;
    expect((await recover(app)).json()).toEqual({ code: "alert_not_recoverable" });
    expect(unlinked.recoverAlert).not.toHaveBeenCalled();
  });

  it("keeps PMS authorization and approval checks on the scoped observe-only path", async () => {
    for (const access of [
      { authenticated: false },
      { permission: false },
      { permissions: ["pms.operations.read"] },
      { entitlement: "missing" },
      { entitlement: "suspended" },
      { linked: false },
    ] as Access[]) {
      const h = await testApp(
        access,
        { ...mutating, bookingSync: "observe_only" },
        undefined,
        true,
      );
      const response = await h.app.inject({
        method: "POST",
        url: `/properties/${propertyId}/channex/alerts/${operationId}/recover`,
        headers: { authorization: "Bearer valid" },
        payload: { round: 0 },
      });
      expect([401, 403]).toContain(response.statusCode);
      expect(h.recoverStagingAlert).not.toHaveBeenCalled();
      await h.app.close();
    }
    const h = await testApp({}, { ...mutating, bookingSync: "observe_only" }, undefined, true);
    app = h.app;
    const click = (scope = propertyId, round = 0) =>
      app!.inject({
        method: "POST",
        url: `/properties/${scope}/channex/alerts/${operationId}/recover`,
        headers: { authorization: "Bearer valid" },
        payload: { round, approvalRef: "forged", revision: "forged" },
      });
    expect((await click(operationId)).statusCode).toBe(403);
    expect((await click(propertyId, 3)).statusCode).toBe(400);
    expect((await click()).statusCode).toBe(409);
    h.recoverStagingAlert.mockResolvedValue({ ok: true });
    expect((await click()).statusCode).toBe(202);
    expect(h.recoverStagingAlert).toHaveBeenLastCalledWith(
      expect.anything(),
      propertyId,
      operationId,
      0,
    );
    expect(h.recoverAlert).not.toHaveBeenCalled();
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it("lets Rooms & Rates staff press Sync now, never another command (VAY-2625)", async () => {
    const staff = await testApp({ permissions: ["pms.rooms_rates.manage"] });
    app = staff.app;
    const send = (operationType: string) =>
      app!.inject({
        method: "POST",
        url: `/properties/${propertyId}/channex/commands`,
        headers: { authorization: "Bearer valid" },
        payload: {
          commandId: `c-${operationType}`,
          idempotencyKey: `k-${operationType}`,
          operationType,
        },
      });
    expect((await send("sync_ari")).statusCode).toBe(202);
    expect(staff.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ actor: { internalUserId: "actor-1" } }),
      propertyId,
      { commandId: "c-sync_ari", idempotencyKey: "k-sync_ari", operationType: "sync_ari" },
    );
    for (const operationType of ["sync_bookings", "enable", "disable", "provision"])
      expect((await send(operationType)).statusCode, operationType).toBe(403);
    expect(staff.enqueue).toHaveBeenCalledTimes(1);
    await app.close();

    // Reading the Channel manager page alone isn't enough.
    const reader = await testApp({
      permissions: ["pms.channel_manager.read", "pms.reservation.read"],
    });
    app = reader.app;
    expect((await send("sync_ari")).statusCode).toBe(403);
    expect(reader.enqueue).not.toHaveBeenCalled();
  });

  it("reads the live owned set on each request (VAY-2654)", async () => {
    let owned: readonly string[] = [];
    const harness = await testApp(
      {},
      mutating,
      undefined,
      false,
      false,
      propertyId,
      false,
      undefined,
      () => owned,
    );
    app = harness.app;
    const sync = () =>
      app!.inject({
        method: "POST",
        url: `/properties/${propertyId}/channex/commands`,
        headers: { authorization: "Bearer valid" },
        payload: {
          commandId: `c-${owned.length}`,
          idempotencyKey: `k-${owned.length}`,
          operationType: "sync_ari",
        },
      });
    expect((await sync()).statusCode).toBe(409);
    owned = [propertyId];
    expect((await sync()).statusCode).toBe(202);
    expect(harness.enqueue).toHaveBeenCalledTimes(1);
  });

  it("answers a Sync now that joined a running sync with that sync (VAY-2625)", async () => {
    const harness = await testApp({ permissions: ["pms.rooms_rates.manage"] });
    app = harness.app;
    const running = {
      ...operation(),
      operationType: "sync_ari" as const,
      status: "running" as const,
    };
    harness.enqueue.mockResolvedValueOnce({
      ok: true,
      operation: running,
      replayed: false,
      joined: true,
    });
    const response = await app.inject({
      method: "POST",
      url: `/properties/${propertyId}/channex/commands`,
      headers: { authorization: "Bearer valid" },
      payload: { commandId: "c-2", idempotencyKey: "k-2", operationType: "sync_ari" },
    });
    expect(response.statusCode).toBe(202);
    expect(response.json()).toEqual({ ...running, joined: true });
  });

  it("lets Rooms & Rates staff follow a price sync, and no other operation (VAY-2625)", async () => {
    const read = async (access: Access, found: ChannexManagementOperation | null) => {
      const harness = await testApp(
        access,
        mutating,
        undefined,
        false,
        false,
        propertyId,
        false,
        undefined,
        undefined,
        undefined,
        undefined,
        found,
      );
      app = harness.app;
      const response = await app.inject({
        method: "GET",
        url: `/properties/${propertyId}/channex/operations/${operationId}`,
        headers: { authorization: "Bearer valid" },
      });
      await app.close();
      app = null;
      return response;
    };
    const sync = { ...operation(), operationType: "sync_ari" as const };
    const staff: Access = { permissions: ["pms.rooms_rates.manage"] };
    const synced = await read(staff, sync);
    expect(synced.statusCode).toBe(200);
    expect(synced.json()).toEqual(sync);
    expect((await read(staff, operation())).statusCode).toBe(404);
    expect((await read(staff, null)).statusCode).toBe(404);
    expect((await read({ permissions: ["pms.operations.read"] }, operation())).statusCode).toBe(
      200,
    );
    expect((await read({ permissions: ["pms.channel_manager.read"] }, sync)).statusCode).toBe(403);
    // A malformed id is simply not found (no database cast error).
    const harness = await testApp(staff, mutating);
    app = harness.app;
    const malformed = await app.inject({
      method: "GET",
      url: `/properties/${propertyId}/channex/operations/not-an-id`,
      headers: { authorization: "Bearer valid" },
    });
    expect(malformed.statusCode).toBe(404);
  });

  it("queues an authorized command and preserves actor context", async () => {
    const harness = await testApp();
    app = harness.app;

    const response = await command(app);

    expect(response.statusCode).toBe(202);
    expect(response.json()).toEqual(operation());
    expect(harness.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ actor: { internalUserId: "actor-1" } }),
      propertyId,
      {
        commandId: "command-1",
        idempotencyKey: "key-1",
        operationType: "sync_bookings",
      },
    );
  });

  it("refuses enable, even for the owner with the connection capability on (VAY-2653)", async () => {
    const harness = await testApp();
    app = harness.app;
    const response = await app.inject({
      method: "POST",
      url: `/properties/${propertyId}/channex/commands`,
      headers: { authorization: "Bearer valid" },
      payload: { commandId: "c-enable", idempotencyKey: "k-enable", operationType: "enable" },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: "channex_enable_closed" });
    expect(harness.enqueue).not.toHaveBeenCalled();
  });

  it("queues only an explicit, scoped published-offer provisioning request", async () => {
    const harness = await testApp();
    app = harness.app;
    const payload = {
      commandId: "323e4567-e89b-42d3-a456-426614174000",
      idempotencyKey: "offer-provision-1",
      roomTypeId: operationId,
      offerId: "breakfast",
      publicationRevision: 7,
      primaryOccupancy: 2,
    };
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/properties/${propertyId}/channex/published-offers/provision`,
          headers: { authorization: "Bearer valid" },
          payload,
        })
      ).statusCode,
    ).toBe(409);
    await app.close();
    const enabled = await testApp({}, mutating, undefined, false, true);
    app = enabled.app;
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/properties/${propertyId}/channex/published-offers/provision`,
          headers: { authorization: "Bearer valid" },
          payload,
        })
      ).statusCode,
    ).toBe(202);
    // VAY-2108 D7: the claimed scope's owned hotels may provision, others may not.
    const owned = await testApp({}, mutating, undefined, false, true, "other-property", false, [
      propertyId,
    ]);
    expect(
      (
        await owned.app.inject({
          method: "POST",
          url: `/properties/${propertyId}/channex/published-offers/provision`,
          headers: { authorization: "Bearer valid" },
          payload,
        })
      ).statusCode,
    ).toBe(202);
    await owned.app.close();
    const foreign = await testApp({}, mutating, undefined, false, true, "other-property", false, [
      "29f39aae-0000-4000-8000-000000000001",
    ]);
    expect(
      (
        await foreign.app.inject({
          method: "POST",
          url: `/properties/${propertyId}/channex/published-offers/provision`,
          headers: { authorization: "Bearer valid" },
          payload,
        })
      ).statusCode,
    ).toBe(409);
    expect(foreign.enqueue).not.toHaveBeenCalled();
    await foreign.app.close();
    expect(enabled.enqueue).toHaveBeenCalledWith(expect.anything(), propertyId, {
      commandId: payload.commandId,
      idempotencyKey: payload.idempotencyKey,
      operationType: "provision",
      publishedOffer: {
        roomTypeId: payload.roomTypeId,
        offerId: payload.offerId,
        publicationRevision: 7,
        primaryOccupancy: 2,
      },
    });
    for (const invalid of [
      { ...payload, primaryOccupancy: 0 },
      { ...payload, publicationRevision: 0 },
      { ...payload, roomTypeId: "not-a-uuid" },
      { ...payload, providerRatePlanId: "forged" },
    ])
      expect(
        (
          await app.inject({
            method: "POST",
            url: `/properties/${propertyId}/channex/published-offers/provision`,
            headers: { authorization: "Bearer valid" },
            payload: invalid,
          })
        ).statusCode,
      ).toBe(400);
    await app.close();
    const wrongScope = await testApp(
      {},
      mutating,
      undefined,
      false,
      true,
      "99999999-9999-4999-8999-999999999999",
    );
    app = wrongScope.app;
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/properties/${propertyId}/channex/published-offers/provision`,
          headers: { authorization: "Bearer valid" },
          payload,
        })
      ).statusCode,
    ).toBe(409);
    expect(wrongScope.enqueue).not.toHaveBeenCalled();
  });

  it("refuses disable in the connection-only scope while still queueing other commands", async () => {
    const harness = await testApp({}, mutating, undefined, false, false, propertyId, true);
    app = harness.app;

    const disable = await app.inject({
      method: "POST",
      url: `/properties/${propertyId}/channex/commands`,
      headers: { authorization: "Bearer valid" },
      payload: { commandId: "command-2", idempotencyKey: "key-2", operationType: "disable" },
    });
    expect(disable.statusCode).toBe(409);
    expect(disable.json()).toEqual({ code: "channex_capability_not_mutating" });
    expect(harness.enqueue).not.toHaveBeenCalled();
    expect((await command(app)).statusCode).toBe(202);
    expect(harness.enqueue).toHaveBeenCalledTimes(1);
  });

  it("queues ARI only for owned hotels in the claimed scope, never provisioning, inventory rules or ARI recovery", async () => {
    const owned = await testApp(
      {},
      mutating,
      undefined,
      false,
      false,
      propertyId,
      false,
      undefined,
      [propertyId],
    );
    app = owned.app;
    const accepted = await app.inject({
      method: "POST",
      url: `/properties/${propertyId}/channex/commands`,
      headers: { authorization: "Bearer valid" },
      payload: { commandId: "c-sync", idempotencyKey: "k-sync", operationType: "sync_ari" },
    });
    expect(accepted.statusCode).toBe(202);
    const plain = await app.inject({
      method: "POST",
      url: `/properties/${propertyId}/channex/commands`,
      headers: { authorization: "Bearer valid" },
      payload: { commandId: "c-prov", idempotencyKey: "k-prov", operationType: "provision" },
    });
    expect(plain.statusCode).toBe(409);
    expect(owned.enqueue).toHaveBeenCalledTimes(1);
    const recovery = await app.inject({
      method: "POST",
      url: `/properties/${propertyId}/channex/alerts/${operationId}/recover`,
      headers: { authorization: "Bearer valid" },
      payload: { round: 0 },
    });
    expect(recovery.statusCode).toBe(409);
    expect(owned.recoverAlert).not.toHaveBeenCalled();
    const rules = await app.inject({
      method: "PUT",
      url: `/properties/${propertyId}/channex/inventory-rules`,
      headers: { authorization: "Bearer valid" },
      payload: {
        commandId: "c-rules",
        idempotencyKey: "k-rules",
        expectedOperationId: null,
        rules: [],
      },
    });
    expect(rules.statusCode).toBe(409);
    await app.close();
    const foreign = await testApp(
      {},
      mutating,
      undefined,
      false,
      false,
      propertyId,
      false,
      undefined,
      ["29f39aae-0000-4000-8000-000000000001"],
    );
    app = foreign.app;
    for (const operationType of ["sync_ari", "provision"] as const) {
      const refused = await app.inject({
        method: "POST",
        url: `/properties/${propertyId}/channex/commands`,
        headers: { authorization: "Bearer valid" },
        payload: {
          commandId: `c-${operationType}`,
          idempotencyKey: `k-${operationType}`,
          operationType,
        },
      });
      expect(refused.statusCode).toBe(409);
      expect(refused.json()).toEqual({ code: "channex_capability_not_mutating" });
    }
    expect(foreign.enqueue).not.toHaveBeenCalled();
  });

  it("fails closed for observe-only capabilities and invalid payloads", async () => {
    const harness = await testApp({}, { ...mutating, bookingSync: "observe_only" });
    app = harness.app;

    expect((await command(app)).json()).toEqual({ code: "channex_capability_not_mutating" });
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/properties/${propertyId}/channex/commands`,
          headers: { authorization: "Bearer valid" },
          payload: { operationType: "webhook_setup" },
        })
      ).statusCode,
    ).toBe(400);
    expect(harness.enqueue).not.toHaveBeenCalled();
  });

  it("applies authentication policy before command or markup validation", async () => {
    const harness = await testApp({ authenticated: false });
    app = harness.app;
    for (const [method, path] of [
      ["POST", "commands"],
      ["PUT", "markups"],
    ] as const) {
      const response = await app.inject({
        method,
        url: `/properties/${propertyId}/channex/${path}`,
        payload: { malformed: true },
      });
      expect(response.statusCode).toBe(401);
    }
    expect(harness.enqueue).not.toHaveBeenCalled();
  });

  it("validates and queues target-owned markups", async () => {
    const harness = await testApp();
    app = harness.app;
    const response = await app.inject({
      method: "PUT",
      url: `/properties/${propertyId}/channex/markups`,
      headers: { authorization: "Bearer valid" },
      payload: {
        commandId: "command-2",
        idempotencyKey: "key-2",
        markups: [{ channel: "airbnb", markupPercent: 12.5 }],
      },
    });

    expect(response.statusCode).toBe(202);
    expect(harness.enqueue).toHaveBeenCalledWith(expect.anything(), propertyId, {
      commandId: "command-2",
      idempotencyKey: "key-2",
      operationType: "update_markups",
      markups: [{ channel: "airbnb", markupPercent: 12.5 }],
    });

    const invalid = await app.inject({
      method: "PUT",
      url: `/properties/${propertyId}/channex/markups`,
      headers: { authorization: "Bearer valid" },
      payload: {
        commandId: "command-3",
        idempotencyKey: "key-3",
        markups: [{ channel: "direct", markupPercent: 10 }],
      },
    });
    expect(invalid.statusCode).toBe(400);
    expect(harness.enqueue).toHaveBeenCalledTimes(1);
  });

  it("accepts rule replacement only through the guarded inventory route", async () => {
    const harness = await testApp();
    app = harness.app;
    const request = {
      method: "PUT" as const,
      url: `/properties/${propertyId}/channex/inventory-rules`,
      headers: { authorization: "Bearer valid" },
      payload: {
        commandId: "rules",
        idempotencyKey: "rules",
        expectedOperationId: null,
        rules: [],
      },
    };
    expect((await app.inject(request)).statusCode).toBe(202);
    expect(harness.enqueue).toHaveBeenCalledWith(expect.anything(), propertyId, {
      commandId: "rules",
      idempotencyKey: "rules",
      operationType: "update_inventory_rules",
      inventoryRules: { expectedOperationId: null, rules: [] },
    });
    expect(
      (await app.inject({ ...request, url: `/properties/${operationId}/channex/inventory-rules` }))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          ...request,
          payload: { ...request.payload, expectedOperationId: "invalid" },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          ...request,
          method: "POST",
          url: `/properties/${propertyId}/channex/commands`,
          payload: {
            commandId: "rules",
            idempotencyKey: "rules",
            operationType: "update_inventory_rules",
          },
        })
      ).statusCode,
    ).toBe(400);
    await app.close();
    const observe = await testApp({}, { ...mutating, ariSync: "observe_only" });
    app = observe.app;
    expect((await app.inject(request)).statusCode).toBe(409);
    expect(observe.enqueue).not.toHaveBeenCalled();
  });

  it("no longer serves the retired stay-restrictions route", async () => {
    const harness = await testApp();
    app = harness.app;
    for (const method of ["GET", "PUT"] as const)
      expect(
        (
          await app.inject({
            method,
            url: `/properties/${propertyId}/channex/stay-restrictions`,
            headers: { authorization: "Bearer valid" },
            payload: method === "PUT" ? {} : undefined,
          })
        ).statusCode,
      ).toBe(404);
    expect(harness.enqueue).not.toHaveBeenCalled();
  });

  it("guards short-lived iframe sessions with the iframe cutover mode", async () => {
    let harness = await testApp({}, { ...mutating, iframe: "mutating" });
    app = harness.app;
    const unavailable = await app.inject({
      method: "POST",
      url: `/properties/${propertyId}/channex/iframe-session`,
      headers: { authorization: "Bearer valid" },
    });
    expect(unavailable).toMatchObject({ statusCode: 503 });
    await app.close();

    harness = await testApp({}, { ...mutating, iframe: "observe_only" });
    app = harness.app;
    const disabled = await app.inject({
      method: "POST",
      url: `/properties/${propertyId}/channex/iframe-session`,
      headers: { authorization: "Bearer valid" },
    });
    expect(disabled).toMatchObject({ statusCode: 409 });
  });
});

async function testApp(
  access: Access = {},
  capabilityModes: ChannexManagementCapabilityModes = mutating,
  reportScope?: string,
  stagingRecovery = false,
  publishedOfferProvisioningEnabled = false,
  publishedOfferProvisioningPropertyId = propertyId,
  connectionOnly = false,
  publishedOfferProvisioningPropertyIds?: readonly string[],
  claimedOwnedPropertyIds?: readonly string[] | (() => readonly string[]),
  alertEventType?: string,
  claimedBookingRecoveryPropertyIds?: readonly string[],
  readOperation: ChannexManagementOperation | null = null,
) {
  const app = Fastify({ logger: false });
  const getAlertDiagnostics = vi.fn().mockResolvedValue(null);
  const recoverAlert = vi.fn().mockResolvedValue({ ok: true });
  const recoverStagingAlert = vi
    .fn()
    .mockResolvedValue({ ok: false, code: "staging_alert_approval_invalid" });
  const enqueue = vi.fn<PmsChannexManagementCommandPort["enqueue"]>();
  const reportSubmit = vi.fn().mockResolvedValue({
    eligible: true,
    reason: null,
    localNoShow: true,
    status: "pending",
    retryable: false,
    waivedFees: false,
  });
  enqueue.mockResolvedValue({ ok: true, operation: operation(), replayed: false });
  const getSnapshot = vi.fn().mockResolvedValue({
    propertyId,
    channels: [
      {
        externalChannelId: "channel-1",
        key: "booking_com",
        application: "BookingCom",
        title: "Booking.com",
        isActive: true,
      },
    ],
    activeOperation: operation(),
  });
  app.decorateRequest("authContext", null);
  app.addHook("onRequest", async (request) => {
    if (request.headers.authorization !== "Bearer valid" || access.authenticated === false) return;
    request.authContext = context(access);
  });
  await app.register(registerPmsChannexManagementRoutes, {
    repository: {
      ...repository(),
      getOperation: async () => readOperation,
      getSnapshot,
      getAlertDiagnostics,
      getAlerts: async () => [
        {
          id: operationId,
          eventType: alertEventType ?? (stagingRecovery ? "non_acked_booking" : "sync_error"),
          impact: {
            bookingId: null,
            revisionId: null,
            channelId: null,
            channel: null,
            roomTypeId: null,
            ratePlanId: null,
            dateFrom: null,
            dateTo: null,
            errorType: null,
          },
          firstOccurredAt: "2026-09-01T00:00:00Z",
          lastOccurredAt: "2026-09-01T00:00:00Z",
          acknowledgedAt: null,
          resolvedAt: null,
          recoveryRound: 0,
          occurrences: 1,
          recovery: [],
        },
      ],
    },
    capabilityModes,
    commandPort: { enqueue, recoverAlert, ...(stagingRecovery ? { recoverStagingAlert } : {}) },
    noShowReports: {
      get: vi.fn().mockResolvedValue({ eligible: true, retryable: true }),
      submit: reportSubmit,
    },
    noShowReportingEnabled: Boolean(reportScope) || capabilityModes.bookingSync === "mutating",
    noShowReportingPropertyId: reportScope,
    publishedOfferProvisioningEnabled,
    publishedOfferProvisioningPropertyId,
    publishedOfferProvisioningPropertyIds,
    claimedOwnedPropertyIds,
    claimedBookingRecoveryPropertyIds,
    connectionOnly,
  });
  return {
    app,
    enqueue,
    recoverAlert,
    recoverStagingAlert,
    reportSubmit,
    getAlertDiagnostics,
    getSnapshot,
  };
}

function context(access: Access): RequestContext {
  const entitlement = access.entitlement ?? "active";
  return {
    actor: { internalUserId: "actor-1" },
    selectedOrganization: { organizationId: "organization-1", kind: "hotel_group" },
    membership: {
      permissions:
        access.permission === false
          ? []
          : (access.permissions ?? ["pms.operations.manage", "pms.operations.read"]),
    },
    entitlements:
      entitlement === "missing"
        ? []
        : [
            {
              product: "pms",
              key: "property-management",
              status: entitlement,
              resource: { product: "pms", resourceType: "pms_property", resourceId: propertyId },
            },
          ],
    linkedResources:
      access.linked === false
        ? []
        : [
            {
              product: "pms",
              resourceType: "pms_property",
              resourceId: propertyId,
              relationship: access.relationship ?? "operator",
              status: "active",
            },
          ],
    audit: { requestId: "request-1", source: "api", receivedAt: "2026-08-13T10:00:00.000Z" },
  } as RequestContext;
}

function repository(): PmsChannexManagementReadRepository {
  return {
    async getSnapshot() {
      throw new Error("not used");
    },
    async getOperation() {
      return null;
    },
  };
}

function operation(): ChannexManagementOperation {
  return {
    contractVersion: CHANNEX_MANAGEMENT_CONTRACT_VERSION,
    operationId,
    propertyId,
    operationType: "enable",
    status: "queued",
    commandId: "command-1",
    idempotencyKey: "key-1",
    acceptedAt: "2026-08-13T10:00:00.000Z",
    attemptsMade: 0,
    maxAttempts: 5,
    retryAfter: null,
    lastError: null,
  };
}

function command(app: ReturnType<typeof Fastify>) {
  return app.inject({
    method: "POST",
    url: `/properties/${propertyId}/channex/commands`,
    headers: { authorization: "Bearer valid" },
    payload: { commandId: "command-1", idempotencyKey: "key-1", operationType: "sync_bookings" },
  });
}
