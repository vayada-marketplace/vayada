import {
  getChannexAlertDiagnostics,
  type ChannexAlertDiagnostics,
} from "./channexAlertDiagnostics.js";
import { listChannexAlerts, type ChannexAlert } from "./channexOperationalAlerts.js";
import {
  readChannelManagerView,
  readChannelProblems,
  type ChannelManagerChannelReader,
} from "./pmsChannelManagerView.js";
import {
  CHANNEX_MANAGEMENT_CONTRACT_VERSION,
  type ChannexConnectedChannel,
  type ChannexManagementCapabilityModes,
  type ChannexManagementOperation,
  type ChannexManagementOperationStatus,
  type ChannexManagementOperationType,
  type ChannexManagementSnapshot,
  type ChannexSyncDomainState,
  type ChannelManagerProblem,
  type ChannelManagerView,
  type ChannelSettingUpOffer,
  type ChannelSoldOffer,
} from "@vayada/domain-pms-channex";
import pg from "pg";
import { CHANNEX_ARI_MAPPING_MISSING_SQL } from "./pmsChannexAriMapping.js";
import { listChannelSettingUpOffers, listChannelSoldOffers } from "./pmsChannelSoldOffers.js";

export const PMS_CHANNEX_MANAGEMENT_QUEUE = "pms.channex.management";

type Pool = Pick<pg.Pool, "query" | "end">;

type ConnectionRow = {
  status: ChannexManagementSnapshot["connection"]["status"];
  externalPropertyId: string | null;
  messagingAppInstalled: boolean;
  metadata: Record<string, unknown>;
  ariMappingMissing: boolean;
};

export type PmsChannexManagementJobRow = {
  operationId: string;
  propertyId: string;
  status: "pending" | "running" | "succeeded" | "failed" | "canceled" | "dead_lettered";
  attemptsMade: number;
  maxAttempts: number;
  runAfter: string | Date;
  acceptedAt: string | Date;
  payload: Record<string, unknown>;
  metadata: Record<string, unknown>;
};

export type PmsChannexManagementReadRepository = {
  getSnapshot(
    propertyId: string,
    capabilityModes: ChannexManagementCapabilityModes,
  ): Promise<ChannexManagementSnapshot>;
  getOperation(propertyId: string, operationId: string): Promise<ChannexManagementOperation | null>;
  getAlertDiagnostics?(
    propertyId: string,
    alertId: string,
  ): Promise<ChannexAlertDiagnostics | null>;
  getAlerts?(propertyId: string): Promise<ChannexAlert[]>;
  /** VAY-2606: the read-only Channel manager page. */
  getChannelManagerView?(propertyId: string): Promise<ChannelManagerView>;
  /** VAY-2694: the offers on sale on Booking.com or Airbnb, and what their rates are made for. */
  listChannelSoldOffers?(propertyId: string): Promise<ChannelSoldOffer[]>;
  /** VAY-2709: the offers whose rate is still being set up in Channex. */
  listChannelSettingUpOffers?(propertyId: string): Promise<ChannelSettingUpOffer[]>;
  /** VAY-2744: the open problems the Channel manager page, the PMS dashboard and the bells show. */
  getChannelProblems?(propertyId: string): Promise<ChannelManagerProblem[]>;
  /**
   * VAY-2744: "Mark as solved" (was "Mark as seen"): hides the problem for the whole team until it happens again.
   * Only our own message changes: never the booking, the calendar or anything at Channex. A booking that couldn't be
   * added is solved only once the person said its guest has been moved or cancelled (`confirmed`).
   */
  solveAlert?(
    propertyId: string,
    alertId: string,
    userId: string,
    confirmed: boolean,
  ): Promise<"solved" | "not_found" | "confirmation_required">;
  /** VAY-2744: Undo of a "Mark as solved" made in the last minutes. False when there is none to undo. */
  unsolveAlert?(propertyId: string, alertId: string): Promise<boolean>;
  close?(): Promise<void>;
};

/** VAY-2744: the alerts that "Mark as solved" also closes: nothing more happens to them on their own. */
const SOLVED_CLOSES = "'booking_on_closed_night','booking_cancel_unlinked','booking_room_changed'";
/** VAY-2744: how long after "Mark as solved" Undo still brings the problem back (the page offers it for ~8 s). */
export const UNDO_SOLVE_MINUTES = 10;

export function createPgPmsChannexManagementReadRepository(config: {
  connectionString: string;
  pool?: Pool;
  now?: () => Date;
  stagingAlertPropertyId?: string;
  readChannels?: ChannelManagerChannelReader;
  onChannelsUnavailable?: (error: unknown) => void;
}): PmsChannexManagementReadRepository {
  const pool =
    config.pool ?? new pg.Pool({ connectionString: required(config.connectionString), max: 5 });

  return {
    getAlertDiagnostics: (propertyId, alertId) =>
      getChannexAlertDiagnostics(pool, propertyId, alertId),
    getChannelManagerView: (propertyId) =>
      readChannelManagerView(pool, propertyId, {
        now: config.now?.(),
        readChannels: config.readChannels,
        onChannelsUnavailable: config.onChannelsUnavailable,
      }),
    listChannelSoldOffers: (propertyId) => listChannelSoldOffers(pool, propertyId),
    listChannelSettingUpOffers: (propertyId) => listChannelSettingUpOffers(pool, propertyId),
    getAlerts: (propertyId) =>
      listChannexAlerts(pool, propertyId, propertyId === config.stagingAlertPropertyId),
    getChannelProblems: (propertyId) => readChannelProblems(pool, propertyId, config.now?.()),
    async solveAlert(propertyId, alertId, userId, confirmed) {
      const row = (
        await pool.query<{ eventType: string | null; solved: string | null }>(
          // VAY-2108 W1d: a closed-night booking already landed; the hotel's check is what closes it.
          // VAY-2622: so does an OTA cancellation with no linked PMS booking. VAY-2665: and a booking an
          // OTA change moved to another room. Every other alert stays unresolved, so a booking that wasn't
          // imported keeps Retry import (after Undo) and the drift check keeps holding its nights.
          `WITH target AS (
             SELECT id, event_type FROM pms.channel_operational_alerts WHERE property_id = $1::uuid AND id = $2::uuid
           ), solved AS (
             UPDATE pms.channel_operational_alerts alert
             SET acknowledged_at = now(), acknowledged_by = $3::uuid,
                 resolved_at = CASE WHEN alert.event_type IN (${SOLVED_CLOSES})
                   THEN COALESCE(alert.resolved_at, now()) ELSE alert.resolved_at END
             FROM target WHERE alert.id = target.id
               AND (target.event_type <> 'booking_not_imported' OR $4::boolean)
             RETURNING alert.id
           )
           SELECT (SELECT event_type FROM target) AS "eventType", (SELECT id::text FROM solved) AS solved`,
          [propertyId, alertId, userId, confirmed],
        )
      ).rows[0];
      if (!row?.eventType) return "not_found";
      return row.solved ? "solved" : "confirmation_required";
    },
    async unsolveAlert(propertyId, alertId) {
      const result = await pool
        .query(
          // Reopens only what solving closed (resolved at the same moment it was solved), and never next to a newer
          // open copy of the same problem (one open alert per problem).
          `UPDATE pms.channel_operational_alerts alert
         SET acknowledged_at = NULL, acknowledged_by = NULL,
             resolved_at = CASE WHEN alert.event_type IN (${SOLVED_CLOSES})
               AND alert.resolved_at = alert.acknowledged_at THEN NULL ELSE alert.resolved_at END
         WHERE alert.property_id = $1::uuid AND alert.id = $2::uuid
           AND alert.acknowledged_at > now() - make_interval(mins => $3)
           AND NOT (alert.event_type IN (${SOLVED_CLOSES}) AND alert.resolved_at = alert.acknowledged_at
             AND EXISTS (SELECT 1 FROM pms.channel_operational_alerts other
               WHERE other.connection_id = alert.connection_id
                 AND other.binding_generation = alert.binding_generation
                 AND other.problem_key = alert.problem_key AND other.resolved_at IS NULL
                 AND other.id <> alert.id))
         RETURNING alert.id`,
          [propertyId, alertId, UNDO_SOLVE_MINUTES],
        )
        // A newer open copy raised in the same instant: the one open alert per problem stays, nothing to undo.
        .catch((error: unknown) => {
          if ((error as { code?: unknown })?.code === "23505") return { rows: [] };
          throw error;
        });
      return result.rows.length === 1;
    },
    async getSnapshot(propertyId, capabilityModes) {
      const [connection, roomMappings, rateMappings, syncRows, activeOperation] = await Promise.all(
        [
          pool.query<ConnectionRow>(
            `SELECT connection_status AS status,
                    external_property_id AS "externalPropertyId",
                    messaging_app_installed AS "messagingAppInstalled",
                    connection_metadata AS metadata,
                    EXISTS (
                      SELECT 1 FROM pms.inventory_days inventory
                      WHERE inventory.property_id = connection.property_id
                        AND inventory.stay_date >= ($2::timestamptz AT TIME ZONE COALESCE(location.timezone, 'UTC'))::date
                        AND ${CHANNEX_ARI_MAPPING_MISSING_SQL}
                    ) AS "ariMappingMissing"
             FROM pms.channel_connections connection
             LEFT JOIN hotel_catalog.property_locations location ON location.property_id = connection.property_id
             WHERE connection.property_id = $1::uuid AND connection.provider = 'channex'`,
            [propertyId, (config.now?.() ?? new Date()).toISOString()],
          ),
          pool.query(
            `SELECT mapping.id::text AS "mappingId", mapping.room_type_id::text AS "roomTypeId",
                    room.name AS "roomTypeName", mapping.external_room_type_id AS "externalRoomTypeId",
                    mapping.status
             FROM pms.channel_room_type_mappings mapping
             JOIN pms.channel_connections connection
               ON connection.id = mapping.connection_id
              AND connection.property_id = mapping.property_id
              AND connection.provider = 'channex'
             JOIN pms.room_types room ON room.id = mapping.room_type_id
             WHERE mapping.property_id = $1::uuid ORDER BY room.sort_order, room.name`,
            [propertyId],
          ),
          pool.query(
            `SELECT mapping.id::text AS "mappingId", mapping.room_type_id::text AS "roomTypeId",
                    mapping.rate_plan_id::text AS "ratePlanId", plan.name AS "ratePlanName",
                    mapping.channel, mapping.external_room_type_id AS "externalRoomTypeId",
                    mapping.external_rate_plan_id AS "externalRatePlanId", mapping.sell_mode AS "sellMode",
                    mapping.markup_percent::float8 AS "markupPercent", mapping.status
             FROM pms.channel_rate_plan_mappings mapping
             JOIN pms.channel_connections connection
               ON connection.id = mapping.connection_id
              AND connection.property_id = mapping.property_id
              AND connection.provider = 'channex'
             JOIN pms.rate_plans plan ON plan.id = mapping.rate_plan_id
             WHERE mapping.property_id = $1::uuid ORDER BY plan.name, mapping.channel`,
            [propertyId],
          ),
          pool.query<{
            domain: keyof ChannexManagementSnapshot["sync"];
            state: ChannexSyncDomainState;
          }>(
            `SELECT sync_domain AS domain,
                    jsonb_build_object(
                      'status', status, 'lastAttemptAt', last_attempt_at,
                      'lastSuccessAt', last_success_at, 'lastErrorCode', last_error_code,
                      'lastErrorMessage', last_error_message, 'retryAfter', retry_after
                    ) AS state
             FROM pms.channel_sync_status sync
             JOIN pms.channel_connections connection
               ON connection.id = sync.connection_id
              AND connection.property_id = sync.property_id
              AND connection.provider = 'channex'
             WHERE sync.property_id = $1::uuid`,
            [propertyId],
          ),
          pool.query<PmsChannexManagementJobRow>(
            operationSelect("property_id = $1::uuid AND status IN ('pending', 'running')") +
              " LIMIT 1",
            [propertyId],
          ),
        ],
      );

      const row = connection.rows[0];
      const inventoryState = row?.metadata.inventoryRules as
        | {
            rules: import("@vayada/domain-pms-channex").ChannexInventoryRule[];
            operationId: string;
          }
        | undefined;
      const inventoryOperation = inventoryState
        ? await pool.query<PmsChannexManagementJobRow>(
            operationSelect("property_id = $1::uuid AND id = $2::uuid") + " LIMIT 1",
            [propertyId, inventoryState.operationId],
          )
        : null;
      const sync = emptySyncState();
      for (const item of syncRows.rows)
        sync[item.domain] = {
          ...item.state,
          lastErrorMessage:
            item.state.lastErrorMessage && withoutDatabaseCause(item.state.lastErrorMessage),
        };
      if (row?.ariMappingMissing && (row.status === "connected" || row.status === "degraded")) {
        sync.ari = {
          ...sync.ari,
          status: "failed",
          lastErrorCode: "mapping_missing",
          lastErrorMessage:
            "Future availability cannot sync: an active Channex room or rate mapping is missing.",
          retryAfter: null,
        };
      }

      return {
        contractVersion: CHANNEX_MANAGEMENT_CONTRACT_VERSION,
        propertyId,
        connection: row
          ? {
              status: row.status,
              externalPropertyId: row.externalPropertyId,
              messagingAppInstalled: row.messagingAppInstalled,
            }
          : {
              status: "disconnected",
              externalPropertyId: null,
              messagingAppInstalled: false,
            },
        mappings: {
          roomTypes: roomMappings.rows as ChannexManagementSnapshot["mappings"]["roomTypes"],
          ratePlans: rateMappings.rows as ChannexManagementSnapshot["mappings"]["ratePlans"],
        },
        channels: connectedChannels(row?.metadata),
        inventoryRules: {
          rules: inventoryState?.rules ?? [],
          operation: inventoryOperation?.rows[0]
            ? mapPmsChannexManagementOperation(inventoryOperation.rows[0])
            : null,
        },
        markups:
          row && (row.status === "connected" || row.status === "degraded")
            ? uniqueMarkups(
                rateMappings.rows as Array<{
                  channel: string;
                  markupPercent: number;
                  status: string;
                }>,
              )
            : [],
        sync,
        capabilityModes,
        activeOperation: activeOperation.rows[0]
          ? mapPmsChannexManagementOperation(activeOperation.rows[0])
          : null,
      };
    },

    async getOperation(propertyId, operationId) {
      const result = await pool.query<PmsChannexManagementJobRow>(
        operationSelect("property_id = $1::uuid AND id = $2::uuid") + " LIMIT 1",
        [propertyId, operationId],
      );
      return result.rows[0] ? mapPmsChannexManagementOperation(result.rows[0]) : null;
    },

    async close() {
      await pool.end();
    },
  };
}

function operationSelect(where: string): string {
  return `SELECT id::text AS "operationId", property_id::text AS "propertyId", status,
                 attempts_count AS "attemptsMade", max_attempts AS "maxAttempts",
                 run_after AS "runAfter", created_at AS "acceptedAt", payload, job_metadata AS metadata
          FROM platform.jobs WHERE queue_name = '${PMS_CHANNEX_MANAGEMENT_QUEUE}' AND ${where}
          ORDER BY created_at DESC`;
}

export function mapPmsChannexManagementOperation(
  row: PmsChannexManagementJobRow,
): ChannexManagementOperation {
  const operationType = row.payload.operationType as ChannexManagementOperationType;
  const status = operationStatus(row);
  return {
    contractVersion: CHANNEX_MANAGEMENT_CONTRACT_VERSION,
    operationId: row.operationId,
    propertyId: row.propertyId,
    operationType,
    status,
    commandId: String(row.payload.commandId ?? ""),
    idempotencyKey: String(row.payload.idempotencyKey ?? ""),
    acceptedAt: iso(row.acceptedAt),
    attemptsMade: row.attemptsMade,
    maxAttempts: row.maxAttempts,
    retryAfter: status === "retry_scheduled" ? iso(row.runAfter) : null,
    lastError:
      typeof row.metadata.lastErrorCode === "string"
        ? {
            code: row.metadata.lastErrorCode,
            message: withoutDatabaseCause(
              String(row.metadata.lastErrorMessage ?? "Provider operation failed."),
            ),
          }
        : null,
  };
}

/** VAY-2656: the job and its dead letter keep a database error's cause ("… (SQLSTATE 42501):
 * permission denied for table …"). Hotel staff read this API, so it returns the part before it. */
function withoutDatabaseCause(message: string): string {
  return message.replace(/ \(SQLSTATE [0-9A-Z]{5}\)[\s\S]*$/, ".");
}

function operationStatus(row: PmsChannexManagementJobRow): ChannexManagementOperationStatus {
  if (row.status === "pending") return row.attemptsMade > 0 ? "retry_scheduled" : "queued";
  if (row.status === "canceled") return "failed";
  return row.status;
}

function emptySyncState(): ChannexManagementSnapshot["sync"] {
  const idle = (): ChannexSyncDomainState => ({
    status: "idle",
    lastAttemptAt: null,
    lastSuccessAt: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    retryAfter: null,
  });
  return { booking: idle(), ari: idle(), message: idle(), mapping: idle() };
}

function connectedChannels(
  metadata: Record<string, unknown> | undefined,
): ChannexConnectedChannel[] {
  if (!Array.isArray(metadata?.connectedChannels)) return [];
  return metadata.connectedChannels.filter(isConnectedChannel);
}

function isConnectedChannel(value: unknown): value is ChannexConnectedChannel {
  if (!value || typeof value !== "object") return false;
  const channel = value as Record<string, unknown>;
  return (
    typeof channel.key === "string" &&
    typeof channel.application === "string" &&
    (typeof channel.title === "string" || channel.title === null) &&
    typeof channel.isActive === "boolean"
  );
}

function uniqueMarkups(rows: Array<{ channel: string; markupPercent: number; status: string }>) {
  return [
    ...new Map(
      rows
        .filter((row) => row.status === "active" && row.channel !== "direct")
        .map((row) => [row.channel, row.markupPercent]),
    ).entries(),
  ].map(([channel, markupPercent]) => ({ channel, markupPercent }));
}

function required(value: string): string {
  if (!value.trim()) throw new Error("PMS Channex connectionString must not be empty");
  return value;
}

function iso(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : value;
}
