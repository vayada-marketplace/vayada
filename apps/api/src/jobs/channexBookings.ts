import { assertChannexUnverifiedAlterationSupport } from "../domains/channexUnverifiedAlterationSupport.js";
import {
  raiseChannexBookingAlert,
  resolveSupersededChannexBookingAlerts,
  resolveVerifiedChannexAlert,
  type ChannexBookingAlertImpact,
} from "../domains/channexOperationalAlerts.js";
import { CHANNEX_RESERVED_TEST_IDS, channexExcludedIds } from "../domains/channexOwnershipGate.js";
import {
  captureChannexAlterationFinance,
  type ChannexAirbnbFinanceSettingsPort,
} from "../domains/channexAlterationFinance.js";
import { hasBookingFinancialEvidence } from "../domains/financeBookingAlterationGuard.js";
import { applyChannexAlterationRevision } from "../domains/channexAlterationRevision.js";
import { lockPmsInventoryMutationScope } from "../domains/pmsInventoryMutationLock.js";
import {
  assertStagingAlertApproval,
  type StagingAlertApproval,
} from "../domains/channexStagingAlertRecovery.js";
import { adoptChannexStagingCatalog } from "../domains/channexStagingCatalogAdoption.js";
import { stagingRevisionHash } from "../domains/channexStagingCatalogEvidence.js";
import type { BookingChannel } from "@vayada/domain-booking";
import { createHash } from "node:crypto";
import pg from "pg";
import type { ApiConfig } from "../config.js";
import {
  PmsOccupiedInventoryCoverageError,
  PmsOccupiedInventoryInvariantError,
} from "../domains/pmsOccupiedInventory.js";
import {
  ChannexAssignmentConflict,
  persistChannexAssignments,
  type ChannexInventoryWarning,
  type ChannexRoomChange,
  type ChannexRoomStay,
} from "../domains/channexBookingAssignments.js";
import { readChannexFeed } from "./channexRevisionFeed.js";
import {
  appendChannexNightlyRevenueEvidence,
  ChannexRevenueEvidenceConflict,
  type ChannexRevenueRoom,
} from "../domains/channexBookingNightlyRevenueEvidence.js";
import { channexOwnedIds, type ChannexOwnedIds } from "../channexOwnedHotels.js";

const QUEUE = "pms.channex.webhooks",
  TYPE = "channex.ingest-booking",
  LEASE_MS = 5 * 60_000;
// prettier-ignore
type Payload={recoveryAlertId?:string;propertyId:string;providerPropertyId:string;channelBookingId:string;revision:string;revisionSource:"webhook_hint"|"revision_feed";pullRequired:boolean;rawPayload:Record<string,unknown>};
// prettier-ignore
type Job=Payload&{id:string;correlationId:string|null;attempt:number;maxAttempts:number;workerId:string;handledRevisions:Record<string,unknown>;invalidPayload?:true;alertError?:string};
// prettier-ignore
type RevisionRoom=ChannexRoomStay&ChannexRevenueRoom;
// prettier-ignore
type Revision={rooms:RevisionRoom[];id:string;semanticRevision:string|null;providerPropertyId:string;bookingId:string;status:"confirmed"|"canceled";checkIn:string;checkOut:string;adults:number;children:number;roomCount:number;currency:string;amount:string|null;retainedCharges:{roomIndex:number|null;amount:string}[];providerSource:string|null;channel:BookingChannel;hasCustomer:boolean;hasEmail:boolean;hasPhone:boolean;firstName:string|null;lastName:string|null;email:string|null;phone:string|null;insertedAt:string|null};
type Counters = { succeeded: number; retryScheduled: number; deadLettered: number };
/** How a booking alert write ended: `superseded` when the PMS already holds a newer revision. */
type AlertOutcome = "raised" | "superseded" | "unbound" | "failed";
/** VAY-2108 W1d: what the worker reports for its log lines, each naming the hotel. */
export type ChannexBookingWorkerEvent =
  | {
      kind: "dead_lettered";
      propertyId: string;
      channelBookingId: string;
      code: string;
      reason: string;
      /** VAY-2622: what refused it, e.g. the full night and its room counts. */
      detail?: string;
      alert: AlertOutcome;
      alertError?: string;
    }
  | { kind: "alert_failed"; propertyId: string; channelBookingId: string; alertError: string }
  | { kind: "feed_truncated"; propertyId: string; total: number | null; unpaged: boolean };
// `reason` refines `code` for the hotel's alert; the job keeps the code.
// prettier-ignore
class Failure extends Error{constructor(readonly code:string,readonly retryable:boolean,readonly reason:string=code,readonly detail?:string){super(code)}}
// prettier-ignore
class LeaseLost extends Error{constructor(){super("lease_lost")}}

// prettier-ignore
export async function runChannexBookingJobs(
  connectionString: string,
  options:{apiBaseUrl:string;apiKey:string;ownsMutation:()=>boolean;ownedPropertyIds?:ChannexOwnedIds;fetch?:typeof fetch;workerId?:string;limit?:number;signal?:AbortSignal;applyAirbnbAlterations?:boolean;allowUnverifiedAirbnbAlterations?:boolean;airbnbAlterationPropertyIds?:readonly string[];airbnbFinanceSettings?:ChannexAirbnbFinanceSettingsPort;stagingImport?:StagingImportScope;onEvent?:(event:ChannexBookingWorkerEvent)=>void},
): Promise<Counters> {
  if (options.stagingImport && options.apiBaseUrl !== "https://staging.channex.io") throw new Error("staging_import_required");
  const pool = new pg.Pool({ connectionString, max: 2, connectionTimeoutMillis: 5_000 }),
    counters: Counters = { succeeded: 0, retryScheduled: 0, deadLettered: 0 };
  try {
    for (let index = 0; index < (options.limit ?? 25); index += 1) {
      if(options.signal?.aborted)break;
      const claimed = await claim(pool, options.workerId ?? `channex-bookings:${process.pid}`, options.stagingImport, channexOwnedIds(options.ownedPropertyIds));
      if (!claimed) break;
      if ("expired" in claimed) {
        counters.deadLettered += 1;
        report(options, claimed.expired);
        continue;
      }
      const outcome = await processJob(pool, claimed, options);
      counters[outcome] += 1;
    }
    return counters;
  } finally {
    await pool.end();
  }
}

// prettier-ignore
async function processJob(pool:pg.Pool,job:Job,options:Parameters<typeof runChannexBookingJobs>[1]):Promise<keyof Counters>{
  let current:Record<string,unknown>|undefined;
  try {
    if(job.invalidPayload)throw new Failure("invalid_job_payload",false);
    active(options);
    const loaded = await loadRevisions(pool,job,options);
    for(const item of loaded){current=item;active(options);if(job.recoveryAlertId)await validateAlertRevision(pool,job,item);const revision=parseRevision(item,job);await persist(pool,job,revision,item,(options.applyAirbnbAlterations ?? false)&&(!options.airbnbAlterationPropertyIds||options.airbnbAlterationPropertyIds.includes(job.propertyId)),()=>active(options),options.stagingImport,options.airbnbFinanceSettings,options.allowUnverifiedAirbnbAlterations ?? false,channexExcludedIds(options.apiBaseUrl));if(job.alertError){report(options,{kind:"alert_failed",propertyId:job.propertyId,channelBookingId:job.channelBookingId,alertError:job.alertError});job.alertError=undefined}await heartbeat(pool,job,options);await providerRequest(options,`/api/v1/booking_revisions/${revision.id}/ack`,"POST",true)}
    await finish(pool, job, "succeeded");
    return "succeeded";
  } catch (error) {
    if(error instanceof LeaseLost)throw error;
    const failure=error instanceof PmsOccupiedInventoryCoverageError?new Failure("operational_inventory_unavailable",true,"inventory_not_open",error.message):error instanceof PmsOccupiedInventoryInvariantError?new Failure("operational_inventory_unavailable",true,"operational_inventory_unavailable",error.message):error instanceof ChannexAssignmentConflict||error instanceof ChannexRevenueEvidenceConflict?new Failure(error.message,false):error instanceof Failure?error:error instanceof Error&&/^(?:alteration|airbnb_finance|airbnb_alteration)_[a-z_]{1,80}$/.test(error.message)?new Failure(error.message,true):new Failure(pgCode(error)?"write_unavailable":"handler_failed",true);
    const finished=await finish(pool,job,failure,current??record(record(job.rawPayload).payload));
    if(finished.outcome==="deadLettered")report(options,{kind:"dead_lettered",propertyId:job.propertyId,channelBookingId:job.channelBookingId,code:failure.code,reason:failure.reason,...(failure.detail?{detail:failure.detail.slice(0,500)}:{}),...finished.alert});
    return finished.outcome;
  }
}

// prettier-ignore
function report(options:Parameters<typeof runChannexBookingJobs>[1],event:ChannexBookingWorkerEvent){try{options.onEvent?.(event)}catch{/* logging never stops the worker */}}

// prettier-ignore
async function claim(pool:pg.Pool,workerId:string,scope?:StagingImportScope,owned?:readonly string[]):Promise<Job|{expired:ChannexBookingWorkerEvent}|null>{
  return transaction(pool, async (client) => {
    const row = (
      await client.query<{id:string;propertyId:string|null;resourceId:string;correlationId:string|null;status:"pending"|"running";attemptsCount:number;maxAttempts:number;handledRevisions:unknown;payload:unknown}>(
        `SELECT id::text,payload->>'propertyId' AS "propertyId",resource_id AS "resourceId",correlation_id AS "correlationId",job_metadata->'handledRevisions' AS "handledRevisions",
          status,attempts_count::int AS "attemptsCount",max_attempts::int AS "maxAttempts",payload
         FROM platform.jobs WHERE queue_name=$1 AND job_type=$2 AND
          (($4::uuid IS NULL AND NOT job_metadata ? 'stagingImport') OR
           (id=$4::uuid AND payload->>'propertyId'=$5 AND payload->>'providerPropertyId'=$6
            AND resource_id=$7 AND payload->>'channelBookingId'=$7 AND payload->>'revision'=$8
            AND job_metadata->'stagingImport'->>'bindingGeneration'=$9
            AND job_metadata#>>'{stagingImport,catalogHash}' IS NOT DISTINCT FROM $10::text
            AND job_metadata->'stagingAlertRecovery' IS NOT DISTINCT FROM $11::jsonb)) AND
          ($12::text[] IS NULL OR payload->>'propertyId' = ANY($12::text[])) AND
          ((status='pending' AND run_after<=now() AND attempts_count<max_attempts) OR
           (status='running' AND locked_at<=now()-($3::bigint*interval '1 millisecond')))
         ORDER BY priority DESC,run_after,created_at FOR UPDATE SKIP LOCKED LIMIT 1`,
        [QUEUE, TYPE, LEASE_MS, scope?.jobId??null, scope?.propertyId??null, scope?.providerPropertyId??null, scope?.channelBookingId??null, scope?.revision??null, scope?.bindingGeneration??null, scope?.catalogHash??null,scope?.alertRecovery?JSON.stringify(scope.alertRecovery):null,owned?[...owned]:null],
      )
    ).rows[0];
    if (!row) return null;
    if (row.status === "running") {
      await client.query("UPDATE platform.job_attempts SET status='timed_out',finished_at=now(),error_type='worker_lease_expired',error_message='Channex booking worker lease expired' WHERE job_id=$1::uuid AND attempt_number=$2 AND status='running'",[row.id,row.attemptsCount]);
      if (row.attemptsCount >= row.maxAttempts) {
        const alert = await expire(client, row);
        return { expired: { kind: "dead_lettered", propertyId: row.propertyId ?? "", channelBookingId: row.resourceId, code: "worker_lease_expired", reason: "worker_lease_expired", ...alert } };
      }
    }
    let payload:Payload,invalidPayload:false|true=false;
    try{payload=parsePayload(row.payload,row.propertyId??"",row.resourceId)}catch{invalidPayload=true;payload={propertyId:row.propertyId??"",providerPropertyId:"",channelBookingId:row.resourceId,revision:"invalid",revisionSource:"revision_feed",pullRequired:false,rawPayload:{}}}
    const attempt = row.attemptsCount + 1;
    await client.query("UPDATE platform.jobs SET status='running',attempts_count=$2,locked_at=now(),locked_by=$3,updated_at=now() WHERE id=$1::uuid",[row.id,attempt,workerId]);
    await client.query("INSERT INTO platform.job_attempts(job_id,attempt_number,status,worker_id) VALUES($1::uuid,$2,'running',$3)",[row.id,attempt,workerId]);
    return {...payload,id:row.id,correlationId:row.correlationId,attempt,maxAttempts:row.maxAttempts,workerId,handledRevisions:record(row.handledRevisions),...(invalidPayload?{invalidPayload:true as const}:{})};
  });
}

// prettier-ignore
async function loadRevisions(pool:pg.Pool,job:Job,options:Parameters<typeof runChannexBookingJobs>[1]):Promise<Record<string,unknown>[]>{
  if(options.stagingImport){
    const response=record(await providerRequest(options,`/api/v1/booking_revisions/${encodeURIComponent(job.revision)}`,"GET"));
    const item=record(response.data),revision=parseRevision(item,job);
    if(options.stagingImport.retainedRevision && (record(item.attributes).channel_id!==null || record(item.attributes).is_crs_revision!==false))throw new Failure("invalid_retained_revision_scope",false);
    if(options.stagingImport.revisionHash && stagingRevisionHash(item)!==options.stagingImport.revisionHash)throw new Failure("staging_catalog_revision_changed",false);
    if(revision.id!==options.stagingImport.revision||revision.channel!=="booking_com"||revision.status!=="confirmed")throw new Failure("invalid_staging_revision",false);
    return [item];
  }
  if (!job.pullRequired) return [record(record(job.rawPayload).payload)];
  const matches=(item:Record<string,unknown>)=>{
    const attributes = record(item.attributes);
    return text(attributes.booking_id)===job.channelBookingId&&(job.revision==="unknown"||text(item.id)===job.revision||text(attributes.revision)===job.revision||text(attributes.revision_number)===job.revision);
  };
  // VAY-2108 W1d: refused revisions stay in the feed, so page past them (an unknown revision reads it all).
  const feed=await readChannexFeed(async url=>{if(url.searchParams.get("pagination[page]")!=="1")await heartbeat(pool,job,options);const response=record(await providerRequest(options,`${url.pathname}${url.search}`,"GET"));return{data:Array.isArray(response.data)?response.data.map(record):[],meta:record(response.meta)}},{apiBaseUrl:options.apiBaseUrl,providerPropertyId:job.providerPropertyId,found:revisions=>job.revision!=="unknown"&&revisions.some(matches)});
  if(feed.truncated)report(options,{kind:"feed_truncated",propertyId:job.propertyId,total:feed.total,unpaged:feed.unpaged});
  const found = feed.revisions.filter(matches);
  if (found.length) return found;
  if(job.recoveryAlertId){
    const response=record(await providerRequest(options,`/api/v1/booking_revisions/${encodeURIComponent(job.revision)}`,"GET"));
    if(!response.data)throw new Failure("revision_not_available",true);
    return [record(response.data)];
  }
  if(durablyHandled(job)||await converged(pool,job))return [];
  throw new Failure("revision_not_available", true, feed.truncated?"feed_truncated":"revision_not_available");
}

// prettier-ignore
async function persist(pool:pg.Pool,job:Job,revision:Revision,rawRevision:unknown,applyAlterations:boolean,assertActive:()=>void,scope?:StagingImportScope,financeSettings?:ChannexAirbnbFinanceSettingsPort,allowUnverifiedAirbnbAlterations=false,excludedIds:readonly string[]=CHANNEX_RESERVED_TEST_IDS):Promise<boolean>{
  return transaction(pool, async (client) => {
    await fence(client,job);
    await lockPmsInventoryMutationScope(client,job.propertyId);
    if(scope)await stagingBinding(client,scope);
    // VAY-2108: write only for a hotel the target owns (active claim on the connected binding).
    const connection = (
      await client.query<{id:string;bindingGeneration:string}>(
        `SELECT c.id::text,c.binding_generation::text AS "bindingGeneration" FROM pms.channel_connections c
         JOIN pms.channel_binding_claims claim ON claim.property_id=c.property_id AND claim.provider=c.provider
           AND claim.external_property_id=c.external_property_id AND claim.claim_state='active'
         WHERE c.property_id=$1::uuid AND c.provider='channex' AND c.external_property_id=$2 AND c.connection_status='connected'
           AND NOT (c.property_id::text=ANY($3::text[]) OR lower(c.external_property_id)=ANY($3::text[]))
         FOR UPDATE OF c FOR SHARE OF claim`,
        [job.propertyId, job.providerPropertyId, excludedIds],
      )
    ).rows;
    if (connection.length !== 1) throw new Failure("connection_not_owned", true);
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`channex-booking:${job.propertyId}:${job.channelBookingId}`]);
    const tombstone=(await client.query<{insertedAt:string}>(`SELECT to_char(inserted_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "insertedAt" FROM pms.channel_booking_revision_tombstones WHERE connection_id=$1::uuid AND property_id=$2::uuid AND binding_generation=$3::uuid AND external_booking_id=$4 AND resolved_at IS NULL AND retention_expires_at>now() FOR UPDATE`,[connection[0]!.id,job.propertyId,connection[0]!.bindingGeneration,job.channelBookingId])).rows[0];
    const mappings = (
      await client.query<{guestBookingId:string;revisionId:string|null;insertedAt:string|null;providerSource:string|null;importedGuest:Record<string,string>|null}>(
        `SELECT guest_booking_id::text AS "guestBookingId",external_revision_id AS "revisionId",
           mapping_metadata->>'providerInsertedAt' AS "insertedAt",mapping_metadata->>'providerSource' AS "providerSource",
           mapping_metadata->'importedGuest' AS "importedGuest" FROM pms.channel_booking_mappings
         WHERE connection_id=$1::uuid AND external_booking_id=$2 ORDER BY channel_room_index FOR UPDATE`,
        [connection[0]!.id, job.channelBookingId],
      )
    ).rows;
    const bookingIds = new Set(mappings.map((row) => row.guestBookingId));
    if (bookingIds.size > 1) throw new Failure("ambiguous_booking_mapping", false);
    // VAY-2420: staff edit the booker, so a revision writes only the customer details the channel changed
    // since its last import (`importedGuest`, hashed per booking so no guest data is copied); an empty one
    // never clears a value. A booking imported before that record takes every sent detail once.
    const importedGuest=mappings[0]?.importedGuest??null,sentGuest:Record<string,string>={};
    for(const [key,value] of Object.entries({firstName:revision.firstName,lastName:revision.lastName,email:revision.email,phone:revision.phone}))if(value!==null)sentGuest[key]=createHash("sha256").update(`${job.channelBookingId}:${value}`).digest("hex");
    const guestChanged=(key:string)=>key in sentGuest&&importedGuest?.[key]!==sentGuest[key];
    // VAY-2644: the OTA's own reservation number (Booking.com, Airbnb), so an AI message may name the
    // conversation's own booking. Read from the raw revision, never the parsed one: that one is
    // fingerprinted. A revision without it keeps the number stored before.
    const otaReservationCode=text(record(record(rawRevision).attributes).ota_reservation_code)??text(record(rawRevision).ota_reservation_code);
    const replayed=mappings.some(row=>row.revisionId===revision.id),metadata=JSON.stringify({providerSource:mappings.length?mappings[0]!.providerSource:revision.providerSource,latestProviderSource:revision.providerSource,providerPropertyId:job.providerPropertyId,providerInsertedAt:revision.insertedAt,providerRevision:revision.semanticRevision,importedGuest:{...importedGuest,...sentGuest},...(otaReservationCode?{otaReservationCode}:{})});
    if(scope?.alertRecovery){
      if(await assertStagingAlertApproval(client,scope,scope.alertRecovery,job.id)!==revision.roomCount)throw new Failure("staging_alert_mapping_changed",false);
      if(!replayed || mappings.some(m=>m.revisionId!==revision.id || m.guestBookingId!==scope.alertRecovery!.canonicalBookingId))throw new Failure("staging_alert_mapping_changed",false);
    }
    if(replayed){await recordHandled(client,job,revision,"replayed");return true}
    const newest=mappings.reduce<string|null>((latest,row)=>row.insertedAt&&(!latest||row.insertedAt>latest)?row.insertedAt:latest,tombstone?.insertedAt??null);
    if(newest&&revision.insertedAt&&revision.insertedAt<newest){await recordHandled(client,job,revision,"stale");return true}
    const isAirbnb=canonicalChannel(mappings.length?mappings[0]!.providerSource:revision.providerSource)==="airbnb";
    let guestBookingId = mappings[0]?.guestBookingId,alreadyCanceled=false;
    if(!guestBookingId&&revision.status==="canceled"){
      // VAY-2622: the OTA cancelled a booking no PMS booking is linked to. It may be a copy entered by
      // hand (the "couldn't be added" card suggests one) that still holds a room, so the hotel is told
      // once per booking and binding, even when its import was refused (that alert closes below).
      // A cancellation needs no amount, so this runs before the amount check (Airbnb sends none).
      if(!(await client.query(`SELECT 1 FROM pms.channel_operational_alerts WHERE connection_id=$1::uuid AND binding_generation=$3::uuid AND impact->>'bookingId'=$2 AND event_type='booking_cancel_unlinked' LIMIT 1`,[connection[0]!.id,job.channelBookingId,connection[0]!.bindingGeneration])).rows.length)await alertUnlinkedCancel(client,job,rawRevision);
      await resolveSupersededChannexBookingAlerts(client,{connectionId:connection[0]!.id,bookingId:job.channelBookingId,revisionInsertedAt:revision.insertedAt!,eventTypes:["booking_not_imported"]});await client.query(`INSERT INTO pms.channel_booking_revision_tombstones(connection_id,property_id,binding_generation,external_booking_id,authoritative_revision_id,inserted_at) VALUES($1::uuid,$2::uuid,$3::uuid,$4,$5,$6::timestamptz) ON CONFLICT(connection_id,binding_generation,external_booking_id) DO UPDATE SET authoritative_revision_id=EXCLUDED.authoritative_revision_id,inserted_at=EXCLUDED.inserted_at,resolved_at=NULL,created_at=now(),retention_expires_at=now()+interval '90 days',updated_at=now()`,[connection[0]!.id,job.propertyId,connection[0]!.bindingGeneration,job.channelBookingId,revision.id,revision.insertedAt]);await recordHandled(client,job,revision,"ignored");return true}
    if(!guestBookingId&&revision.amount===null)throw new Failure("invalid_revision",false);
    const isModified=(text(record(record(rawRevision).attributes).status)??text(record(rawRevision).status))?.toLowerCase()==="modified";
    // VAY-2647: once an OTA's rates moved to our offer plans, Channex sends a change to a booking made on an
    // old plan with no rate plan (the OTA's rate code points to none). The change keeps the plan of the room
    // it holds; a new booking, a changed room count or room type, or an Airbnb alteration the runtime applies
    // itself stays refused. The parsed revision, and so its fingerprint, stays as Channex sent it.
    const plannedRooms=revision.status==="canceled"||revision.rooms.every(room=>room.externalRatePlanId)?revision.rooms:await keepHeldRatePlans(client,job.propertyId,guestBookingId,revision.rooms,applyAlterations&&isModified);
    if(isAirbnb&&isModified&&guestBookingId&&!applyAlterations&&(await client.query(`SELECT 1 FROM booking.booking_change_requests WHERE guest_booking_id=$1 AND status='pending' AND requested_changes ? 'channex' LIMIT 1`,[guestBookingId])).rows.length)throw new Failure("alteration_runtime_disabled",true);
    const financialHistory=guestBookingId&&(await client.query(`SELECT 1 FROM finance.airbnb_provider_snapshots WHERE property_id=$1 AND guest_booking_id=$2 LIMIT 1`,[job.propertyId,guestBookingId])).rows.length;
    if(revision.amount===null&&!financialHistory&&!isAirbnb)throw new Failure("invalid_revision",false);
    if(financialHistory&&(!applyAlterations||!financeSettings))throw new Failure("alteration_finance_settings_required",false);
    const unverifiedAlteration=Boolean(allowUnverifiedAirbnbAlterations&&isAirbnb&&applyAlterations&&isModified&&guestBookingId&&!financialHistory&&!financeSettings);
    if(isAirbnb&&applyAlterations&&isModified&&!financeSettings&&!unverifiedAlteration)throw new Failure("alteration_finance_settings_required",false);
    if(unverifiedAlteration){
      await client.query("SELECT id FROM booking.guest_bookings WHERE id=$1 AND property_id=$2 FOR UPDATE",[guestBookingId,job.propertyId]);
      await assertChannexUnverifiedAlterationSupport(client,{propertyId:job.propertyId,bookingId:guestBookingId!,providerBookingId:job.channelBookingId});
    }
    const alterationApplied=Boolean(applyAlterations&&isModified&&guestBookingId&&await applyChannexAlterationRevision(client,{propertyId:job.propertyId,bookingId:guestBookingId,connectionId:connection[0]!.id,bindingGeneration:connection[0]!.bindingGeneration,providerPropertyId:job.providerPropertyId},rawRevision,financeSettings?async revisionScope=>captureChannexAlterationFinance(client,{propertyId:job.propertyId,bookingId:guestBookingId!,connectionId:connection[0]!.id,bindingGeneration:connection[0]!.bindingGeneration,providerRevisionAt:revision.insertedAt!,rawRevision,revisionScope},financeSettings):unverifiedAlteration?async revisionScope=>appendChannexNightlyRevenueEvidence(client,{propertyId:job.propertyId,bookingId:guestBookingId!,providerBookingId:revisionScope.providerBookingId,revisionId:revisionScope.revisionId,revisionAt:revision.insertedAt!,canceled:false,retainedCharges:[],captureEconomics:true,rooms:revisionScope.rooms.map(()=>({checkIn:revisionScope.checkIn,checkOut:revisionScope.checkOut,days:null}))}):undefined));
    if(financialHistory&&!alterationApplied&&!isModified&&revision.status!=="canceled")throw new Failure("alteration_finance_lifecycle_unsupported",false);
    if (!guestBookingId) {
      guestBookingId = (
        await client.query<{id:string}>(
          `INSERT INTO booking.guest_bookings(property_id,public_reference,source_system,source_booking_id,
             lifecycle_status,payment_status,check_in,check_out,adults,children,room_count,currency,
             total_amount,balance_amount,booking_channel,booking_metadata)
           VALUES($1::uuid,'CHX-'||upper(substr(md5($2),1,20)),'pms',$2,$3,'unpaid',$4::date,$5::date,
             $6,$7,$8,$9,$10::numeric,$10::numeric,$11,jsonb_build_object('provider','channex')) RETURNING id::text`,
          [job.propertyId,`channex:${job.propertyId}:${job.channelBookingId}`,revision.status,revision.checkIn,revision.checkOut,revision.adults,revision.children,revision.roomCount,revision.currency,revision.amount,revision.channel],
        )
      ).rows[0]!.id;
      await client.query(
        `INSERT INTO booking.booking_guests(guest_booking_id,guest_role,first_name,last_name,email,phone)
         VALUES($1::uuid,'booker',$2,$3,$4,$5)`,
        [guestBookingId,revision.firstName??"Guest",revision.lastName??"",revision.email,revision.phone],
      );
    } else {
      const current=(await client.query<{status:string;currency:string}>(`SELECT lifecycle_status status,currency FROM booking.guest_bookings WHERE id=$1::uuid AND property_id=$2::uuid FOR UPDATE`,[guestBookingId,job.propertyId])).rows[0];
      if(!current||(current.status!=="confirmed"&&(current.status!=="canceled"||revision.status!=="canceled")))throw new ChannexAssignmentConflict("operational_booking_terminal");
      if((isAirbnb||financialHistory)&&current.currency!==revision.currency)throw new Failure("alteration_finance_currency_mismatch",false);
      alreadyCanceled=current.status==="canceled";
      if((financialHistory||isAirbnb)&&!alterationApplied&&await hasBookingFinancialEvidence(client,{propertyId:job.propertyId,bookingId:guestBookingId},true))throw new Failure("alteration_finance_reconciliation_required",false);
      if(!alterationApplied)await client.query(revision.roomCount?`UPDATE booking.guest_bookings SET lifecycle_status=$3,check_in=$4::date,check_out=$5::date,
           adults=$6,children=$7,room_count=$8,currency=$9,total_amount=CASE WHEN $11 THEN total_amount ELSE COALESCE($10::numeric,total_amount) END,
           balance_amount=CASE WHEN NOT $11 AND payment_status='unpaid' THEN COALESCE($10::numeric,balance_amount) ELSE balance_amount END,
           booking_metadata=CASE WHEN $11 THEN booking_metadata || '{"airbnbMoneyStatus":"unverified"}'::jsonb ELSE booking_metadata END,updated_at=now()
         WHERE id=$1::uuid AND property_id=$2::uuid`:`UPDATE booking.guest_bookings SET lifecycle_status='canceled',booking_metadata=CASE WHEN $3 THEN booking_metadata || '{"airbnbMoneyStatus":"unverified"}'::jsonb ELSE booking_metadata END,updated_at=now() WHERE id=$1::uuid AND property_id=$2::uuid`,
        revision.roomCount?[guestBookingId,job.propertyId,revision.status,revision.checkIn,revision.checkOut,revision.adults,revision.children,revision.roomCount,revision.currency,revision.amount,Boolean(financialHistory)||isAirbnb]:[guestBookingId,job.propertyId,Boolean(financialHistory)||isAirbnb],
      );
      if(Object.keys(sentGuest).some(guestChanged))await client.query("UPDATE booking.booking_guests SET first_name=CASE WHEN $6 THEN $2 ELSE first_name END,last_name=CASE WHEN $7 THEN $3 ELSE last_name END,email=CASE WHEN $8 THEN $4 ELSE email END,phone=CASE WHEN $9 THEN $5 ELSE phone END,updated_at=now() WHERE guest_booking_id=$1::uuid AND guest_role='booker'",[guestBookingId,revision.firstName,revision.lastName,revision.email,revision.phone,guestChanged("firstName"),guestChanged("lastName"),guestChanged("email"),guestChanged("phone")]);
    }
    if(isAirbnb)await client.query(`UPDATE booking.guest_bookings SET booking_metadata=booking_metadata || jsonb_build_object('airbnbMoneyStatus','unverified','airbnbProviderAmount',jsonb_build_object('amount',$3::text,'currency',$4::text,'revisionId',$5::text,'revisionAt',$6::text,'amountBasis',NULL)) WHERE id=$1::uuid AND property_id=$2::uuid`,[guestBookingId,job.propertyId,revision.amount,revision.currency,revision.id,revision.insertedAt]);
    // VAY-2108 W1d: this revision imports the booking, so its earlier not-imported alerts close. Closed-night
    // alerts close only when the stay was rewritten or canceled; a stay still on closed nights raises a new one.
    await resolveSupersededChannexBookingAlerts(client,{connectionId:connection[0]!.id,bookingId:job.channelBookingId,revisionInsertedAt:revision.insertedAt!,eventTypes:["booking_not_imported"]});
    const inventoryWarnings:ChannexInventoryWarning[]=[],roomChanges:ChannexRoomChange[]=[];
    const rewritten=!alreadyCanceled&&!alterationApplied&&await persistChannexAssignments(client,{propertyId:job.propertyId,connectionId:connection[0]!.id,bookingId:guestBookingId,providerBookingId:job.channelBookingId,revisionId:revision.id,channel:canonicalChannel(mappings.length?mappings[0]!.providerSource:revision.providerSource),canceled:revision.status==="canceled",rooms:assignmentRooms(plannedRooms),inventoryWarnings,roomChanges,...(scope?.catalogHash?{stagingCatalogBindingGeneration:scope.bindingGeneration,bootstrapHash:scope.catalogHash}:{})});
    if(rewritten)await resolveSupersededChannexBookingAlerts(client,{connectionId:connection[0]!.id,bookingId:job.channelBookingId,revisionInsertedAt:revision.insertedAt!,eventTypes:["booking_on_closed_night","booking_room_changed"]});
    if(inventoryWarnings.length)await alertClosedNights(client,job,rawRevision,inventoryWarnings);
    if(roomChanges.length)await alertRoomChanged(client,job,rawRevision,roomChanges);
    if(financialHistory&&!alterationApplied){
      const rooms=revision.status==="canceled"?[]:(await client.query<{position:number;roomTypeId:string}>(`SELECT position,room_type_id::text AS "roomTypeId" FROM pms.operational_booking_assignments WHERE property_id=$1 AND guest_booking_id=$2 AND assignment_status IN ('pending','assigned') ORDER BY position`,[job.propertyId,guestBookingId])).rows;
      if(revision.status!=="canceled"&&(rooms.length!==revision.rooms.length||rooms.some((room,index)=>room.position!==index+1)))throw new Failure("alteration_finance_room_scope_unavailable",false);
      await captureChannexAlterationFinance(client,{propertyId:job.propertyId,bookingId:guestBookingId,connectionId:connection[0]!.id,bindingGeneration:connection[0]!.bindingGeneration,providerRevisionAt:revision.insertedAt!,rawRevision,revisionScope:{revisionId:revision.id,providerPropertyId:job.providerPropertyId,providerBookingId:job.channelBookingId,currency:revision.currency,checkIn:revision.checkIn,checkOut:revision.checkOut,rooms:rooms.map((room,index)=>({roomTypeId:room.roomTypeId,providerRoomTypeId:revision.rooms[index]!.externalRoomTypeId}))}},financeSettings!);
    }
    if(!alterationApplied&&!financialHistory){
      const captureEconomics=isAirbnb||((await client.query(`SELECT 1 FROM booking.nightly_revenue_evidence revenue
        LEFT JOIN finance.ota_commission_evidence commission ON commission.booking_revenue_evidence_id=revenue.id
        WHERE revenue.property_id=$1::uuid AND revenue.guest_booking_id=$2::uuid
          AND revenue.source_kind='ota' AND commission.id IS NULL LIMIT 1`,[job.propertyId,guestBookingId])).rows.length===0
        &&(await client.query(`SELECT 1 FROM hotel_catalog.properties property
          JOIN hotel_catalog.property_locations location ON location.property_id=property.id
          WHERE property.id=$1::uuid AND EXISTS(SELECT 1 FROM pms.operating_calendar_revisions calendar
            WHERE calendar.property_id=property.id AND calendar.calendar_revision=(SELECT max(calendar_revision) FROM pms.operating_calendar_revisions WHERE property_id=property.id)
              AND calendar.property_time_zone=location.timezone)`,[job.propertyId])).rows.length>0);
      await appendChannexNightlyRevenueEvidence(client,{propertyId:job.propertyId,bookingId:guestBookingId,providerBookingId:job.channelBookingId,revisionId:revision.id,revisionAt:revision.insertedAt!,canceled:revision.status==="canceled",retainedCharges:isAirbnb?[]:revision.retainedCharges,rooms:isAirbnb?revision.rooms.map(room=>({...room,days:null})):revision.rooms,captureEconomics,captureRetainedEconomics:!isAirbnb});
    }
    if(revision.roomCount)await client.query(
      `INSERT INTO pms.channel_booking_mappings(property_id,connection_id,guest_booking_id,
         external_booking_id,external_revision_id,channel,channel_room_index,sync_status,last_synced_at,mapping_metadata)
       SELECT $1::uuid,$2::uuid,$3::uuid,$4,$5,'channex',slot,'active',now(),$7::jsonb
       FROM generate_series(0,$6::int-1) slot ON CONFLICT(connection_id,external_booking_id,channel_room_index)
       DO UPDATE SET external_revision_id=EXCLUDED.external_revision_id,sync_status='active',last_synced_at=now(),
         mapping_metadata=pms.channel_booking_mappings.mapping_metadata||(EXCLUDED.mapping_metadata-'providerSource'),updated_at=now()`,
      [job.propertyId,connection[0]!.id,guestBookingId,job.channelBookingId,revision.id,revision.roomCount,metadata],
    );
    if(revision.roomCount)await client.query(
      "UPDATE pms.channel_booking_mappings SET sync_status='superseded',updated_at=now() WHERE connection_id=$1::uuid AND external_booking_id=$2 AND channel_room_index>=$3",
      [connection[0]!.id, job.channelBookingId, revision.roomCount],
    );
    else await client.query("UPDATE pms.channel_booking_mappings SET external_revision_id=$3,last_synced_at=now(),mapping_metadata=mapping_metadata||($4::jsonb-'providerSource'),updated_at=now() WHERE connection_id=$1::uuid AND external_booking_id=$2",[connection[0]!.id,job.channelBookingId,revision.id,metadata]);
    await linkAssignments(client,job.propertyId,guestBookingId,connection[0]!.id,job.channelBookingId);
    await client.query("UPDATE pms.channel_booking_revision_tombstones SET resolved_at=COALESCE(resolved_at,now()),updated_at=now() WHERE connection_id=$1::uuid AND binding_generation=$2::uuid AND external_booking_id=$3 AND resolved_at IS NULL",[connection[0]!.id,connection[0]!.bindingGeneration,job.channelBookingId]);await client.query("UPDATE pms.channel_connections SET last_booking_sync_at=now(),updated_at=now() WHERE id=$1::uuid",[connection[0]!.id]);
    await recordHandled(client,job,revision,"applied");if(applyAlterations)assertActive();return false;
  });
}

// prettier-ignore
async function finish(pool:pg.Pool,job:Job,result:"succeeded"|Failure,rawRevision?:unknown):Promise<{outcome:keyof Counters;alert:{alert:AlertOutcome;alertError?:string}}>{
  return transaction(pool, async (client) => {
    const now = new Date(),
      succeeded = result === "succeeded",
      failure = succeeded ? null : result,
      retry = failure !== null && failure.retryable && job.attempt < job.maxAttempts,
      outcome: keyof Counters = succeeded ? "succeeded" : retry ? "retryScheduled" : "deadLettered",
      status = succeeded ? "succeeded" : retry ? "pending" : "dead_lettered",
      retryAt=retry?new Date(now.getTime()+Math.min(60_000,1_000*2**(job.attempt-1))):null,
      code = failure?.code ?? null;
    const finished=await client.query(
      `UPDATE platform.jobs SET status=$3,run_after=COALESCE($4::timestamptz,run_after),finished_at=CASE WHEN $3::text='pending' THEN NULL ELSE $5::timestamptz END,
         locked_at=NULL,locked_by=NULL,updated_at=$5::timestamptz,job_metadata=(job_metadata-'lastErrorCode')||jsonb_strip_nulls(jsonb_build_object('lastErrorCode',$6::text,'alertRecoveryVerified',CASE WHEN payload ? 'recoveryAlertId' AND $3='succeeded' THEN true ELSE NULL END))
       WHERE id=$1::uuid AND attempts_count=$2 AND status='running' AND locked_by=$7 RETURNING id`,
      [job.id,job.attempt,status,retryAt,now,code,job.workerId],
    );
    if(!finished.rowCount)throw new LeaseLost();
    if (succeeded && job.recoveryAlertId)
      await resolveVerifiedChannexAlert(client, job.id);
    await client.query(`UPDATE platform.job_attempts SET status=$3,finished_at=$4,error_type=$5,error_message=CASE WHEN $5::text IS NULL THEN NULL ELSE 'Channex booking ingestion failed ('||$5||').' END,retry_after=$6,error_metadata=jsonb_build_object('retryable',$7::boolean) WHERE job_id=$1::uuid AND attempt_number=$2 AND status='running'`,[job.id,job.attempt,succeeded?"succeeded":"failed",now,code,retryAt,failure?.retryable??false]);
    if (!succeeded && !retry)
      await client.query(
        `INSERT INTO platform.dead_letter_events(source_kind,job_id,job_attempt_id,tenant_scope,
           resource_product,resource_type,resource_id,correlation_id,reason_code,failure_summary,failure_payload)
         SELECT 'job',$1::uuid,id,'external','pms','channel_booking',$2,$3,$4,
           'Channex booking ingestion failed ('||$4||').',jsonb_build_object('replayEligible',$5::boolean)
         FROM platform.job_attempts WHERE job_id=$1::uuid AND attempt_number=$6`,
        [job.id,job.channelBookingId,job.correlationId,code,failure!.retryable,job.attempt],
      );
    // VAY-2108 W1d: never silent. The dead letter and the hotel's alert commit together.
    const alert:{alert:AlertOutcome;alertError?:string}=!succeeded&&!retry?await alertNotImported(client,job,rawRevision,failure!.reason):{alert:"unbound"};
    await client.query(
      `INSERT INTO platform.product_audit_events(audit_key,product,action,occurred_at,tenant_scope,
         actor_type,target_resource_product,target_resource_type,target_resource_id,job_id,correlation_id,redacted_payload,retention_class,privacy_scope)
       VALUES($1,'pms',$2,$3,'external','system','pms','channel_booking',$4,$5::uuid,$6,
         jsonb_strip_nulls(jsonb_build_object('propertyId',$7::text,'outcome',$8::text,'failureCode',$9::text)),'provider_receipt','restricted')`,
      [`channex.booking:${job.id}:attempt:${job.attempt}:${outcome}`,`channex.booking_ingestion.${outcome}`,now,job.channelBookingId,job.id,job.correlationId,job.propertyId,outcome,code],
    );
    return {outcome,alert};
  });
}

// prettier-ignore
async function expire(client:pg.PoolClient,row:{id:string;propertyId:string|null;resourceId:string;correlationId:string|null;attemptsCount:number;payload:unknown}):Promise<{alert:AlertOutcome;alertError?:string}>{
  await client.query("UPDATE platform.jobs SET status='dead_lettered',finished_at=now(),locked_at=NULL,locked_by=NULL,updated_at=now(),job_metadata=job_metadata||jsonb_build_object('lastErrorCode','worker_lease_expired') WHERE id=$1::uuid",[row.id]);
  await client.query(
    `INSERT INTO platform.dead_letter_events(source_kind,job_id,job_attempt_id,tenant_scope,resource_product,resource_type,resource_id,correlation_id,reason_code,failure_summary,failure_payload)
     SELECT 'job',$1::uuid,id,'external','pms','channel_booking',$2,$3,'worker_lease_expired','Channex booking worker lease expired.',jsonb_build_object('replayEligible',true)
     FROM platform.job_attempts WHERE job_id=$1::uuid AND attempt_number=$4`,
    [row.id,row.resourceId,row.correlationId,row.attemptsCount],
  );
  await client.query(`INSERT INTO platform.product_audit_events(audit_key,product,action,occurred_at,tenant_scope,actor_type,target_resource_product,target_resource_type,target_resource_id,job_id,correlation_id,redacted_payload,retention_class,privacy_scope) VALUES($1,'pms','channex.booking_ingestion.deadLettered',now(),'external','system','pms','channel_booking',$2,$3::uuid,$4,jsonb_strip_nulls(jsonb_build_object('propertyId',$5::text,'outcome','deadLettered','failureCode','worker_lease_expired')),'provider_receipt','restricted')`,[`channex.booking:${row.id}:attempt:${row.attemptsCount}:deadLettered`,row.resourceId,row.id,row.correlationId,row.propertyId]);
  const payload=record(row.payload);
  return alertNotImported(client,{propertyId:row.propertyId??"",providerPropertyId:text(payload.providerPropertyId)??"",channelBookingId:row.resourceId,revision:text(payload.revision)??"unknown"},record(record(payload.rawPayload).payload),"worker_lease_expired");
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * VAY-2108 W1d: the hotel's "booking not imported" alert, written in the dead letter's transaction.
 * Its own savepoint keeps a failed alert write from undoing the dead letter (the log line still
 * names the hotel and reason, with alert "failed" and the database error code).
 */
// prettier-ignore
async function alertNotImported(client:pg.PoolClient,job:Pick<Job,"propertyId"|"providerPropertyId"|"channelBookingId"|"revision">,rawRevision:unknown,reason:string):Promise<{alert:AlertOutcome;alertError?:string}>{
  if(!UUID.test(job.propertyId)||!job.providerPropertyId)return {alert:"unbound"};
  await client.query("SAVEPOINT channex_booking_alert");
  try{const alert=await raiseChannexBookingAlert(client,{propertyId:job.propertyId,providerPropertyId:job.providerPropertyId,eventType:"booking_not_imported",impact:bookingAlertImpact(job,rawRevision,reason)});await client.query("RELEASE SAVEPOINT channex_booking_alert");return {alert}}
  catch(error){await client.query("ROLLBACK TO SAVEPOINT channex_booking_alert");await client.query("RELEASE SAVEPOINT channex_booking_alert");return {alert:"failed",alertError:pgCode(error)??"alert_write_failed"}}
}
/** VAY-2108 W1d: the booking landed on closed or linked stop-sell nights; the hotel checks it can host the guest. */
// prettier-ignore
async function alertClosedNights(client:pg.PoolClient,job:Job,rawRevision:unknown,warnings:readonly ChannexInventoryWarning[]){
  // The booking is saved either way: a failed alert write never refuses it (the assignment keeps its marker).
  await client.query("SAVEPOINT channex_closed_night_alert");
  try{
    const names=(await client.query<{name:string}>("SELECT name FROM pms.room_types WHERE property_id=$1::uuid AND id=ANY($2::uuid[]) ORDER BY name",[job.propertyId,[...new Set(warnings.map(warning=>warning.roomTypeId))]])).rows.map(row=>row.name).join(", ")||null;
    await raiseChannexBookingAlert(client,{propertyId:job.propertyId,providerPropertyId:job.providerPropertyId,eventType:"booking_on_closed_night",impact:{...bookingAlertImpact(job,rawRevision,warnings.some(warning=>warning.warning==="closed")?"inventory_closed":"inventory_linked_stop_sell"),roomTypeNames:names}});
  }catch(error){await client.query("ROLLBACK TO SAVEPOINT channex_closed_night_alert");job.alertError=pgCode(error)??"alert_write_failed"}
  await client.query("RELEASE SAVEPOINT channex_closed_night_alert");
}
/** VAY-2665: the OTA's new stay no longer fit the room the hotel chose, so another free room of its type
 * took it; the hotel checks the move. A failed alert write never refuses the booking. */
// prettier-ignore
async function alertRoomChanged(client:pg.PoolClient,job:Job,rawRevision:unknown,changes:readonly ChannexRoomChange[]){
  await client.query("SAVEPOINT channex_room_changed_alert");
  try{
    const names=(await client.query<{name:string}>("SELECT name FROM pms.room_types WHERE property_id=$1::uuid AND id=ANY($2::uuid[]) ORDER BY name",[job.propertyId,[...new Set(changes.map(change=>change.roomTypeId))]])).rows.map(row=>row.name).join(", ")||null;
    await raiseChannexBookingAlert(client,{propertyId:job.propertyId,providerPropertyId:job.providerPropertyId,eventType:"booking_room_changed",impact:{...bookingAlertImpact(job,rawRevision,"chosen_room_not_free"),roomTypeNames:names}});
  }catch(error){await client.query("ROLLBACK TO SAVEPOINT channex_room_changed_alert");job.alertError=pgCode(error)??"alert_write_failed"}
  await client.query("RELEASE SAVEPOINT channex_room_changed_alert");
}
/** VAY-2622: written with the tombstone; a failed alert write never stops the cancellation's handling. */
// prettier-ignore
async function alertUnlinkedCancel(client:pg.PoolClient,job:Job,rawRevision:unknown){
  await client.query("SAVEPOINT channex_unlinked_cancel_alert");
  try{await raiseChannexBookingAlert(client,{propertyId:job.propertyId,providerPropertyId:job.providerPropertyId,eventType:"booking_cancel_unlinked",impact:bookingAlertImpact(job,rawRevision,"cancel_without_pms_booking")})}
  catch(error){await client.query("ROLLBACK TO SAVEPOINT channex_unlinked_cancel_alert");job.alertError=pgCode(error)??"alert_write_failed"}
  await client.query("RELEASE SAVEPOINT channex_unlinked_cancel_alert");
}
/** What the hotel needs to find the booking: OTA, its reservation code, the stay and the Channex ids. */
// prettier-ignore
function bookingAlertImpact(job:Pick<Job,"channelBookingId"|"revision">,rawRevision:unknown,reason:string):ChannexBookingAlertImpact{
  const item=record(rawRevision),attributes=Object.keys(record(item.attributes)).length?record(item.attributes):item,rooms=Array.isArray(attributes.rooms)?attributes.rooms.map(record):[],ids=(key:string)=>[...new Set(rooms.map(room=>text(room[key])).filter((value):value is string=>Boolean(value)))].slice(0,5).join(", ")||null,day=(value:unknown)=>{const parsed=text(value);return parsed&&/^\d{4}-\d{2}-\d{2}$/.test(parsed)?parsed:null};
  return {bookingId:job.channelBookingId,revisionId:text(item.id)??text(attributes.id)??(UUID.test(job.revision)?job.revision:null),channelId:null,channel:text(attributes.ota_name),roomTypeId:ids("room_type_id"),ratePlanId:ids("rate_plan_id"),dateFrom:day(attributes.arrival_date),dateTo:day(attributes.departure_date),errorType:reason,reference:text(attributes.ota_reservation_code),revisionInsertedAt:timestamp(attributes.inserted_at??item.inserted_at)};
}

// prettier-ignore
function parsePayload(value:unknown,propertyId:string,resourceId:string):Payload{
  const payload=record(value),rawPayload=record(payload.rawPayload),parsed={...(text(payload.recoveryAlertId)?{recoveryAlertId:text(payload.recoveryAlertId)}:{}),propertyId:text(payload.propertyId),providerPropertyId:text(payload.providerPropertyId),channelBookingId:text(payload.channelBookingId),revision:text(payload.revision),revisionSource:text(payload.revisionSource),pullRequired:payload.pullRequired===true,rawPayload};
  if(!parsed.propertyId||parsed.propertyId!==propertyId||!parsed.providerPropertyId||!parsed.channelBookingId||parsed.channelBookingId!==resourceId||!parsed.revision||parsed.revisionSource!==(parsed.pullRequired?"webhook_hint":"revision_feed")||typeof payload.pullRequired!=="boolean"||!Object.keys(rawPayload).length)throw new Failure("invalid_job_payload",false);
  return parsed as Payload;
}

// prettier-ignore
function parseRevision(value:Record<string,unknown>,job:Pick<Job,"channelBookingId"|"providerPropertyId"|"revision">):Revision{
  const attributes=Object.keys(record(value.attributes)).length?record(value.attributes):value,id=text(value.id)??text(attributes.id),semanticRevision=text(attributes.revision)??text(attributes.revision_number),bookingId=text(attributes.booking_id),providerPropertyId=text(attributes.property_id),rawRooms=attributes.rooms,status=(text(attributes.status)??"").toLowerCase(),canceled=status==="cancelled"||status==="canceled",roomShape=(rawRooms===undefined&&canceled)||(Array.isArray(rawRooms)&&rawRooms.every(item=>isRecord(item)&&((rawRooms.length===1&&record(item).occupancy===undefined)||isRecord(record(item).occupancy)&&(rawRooms.length===1||record(item.occupancy).adults!==undefined)))),rooms=Array.isArray(rawRooms)&&rawRooms.every(isRecord)?rawRooms.map(record):[],topOccupancy=record(attributes.occupancy),date=(key:string)=>isoDate(attributes[key]),occupancy=(key:string,required:boolean)=>rooms.reduce((sum,room)=>{const local=record(room.occupancy),value=local[key]===undefined?(rooms.length===1?topOccupancy[key]:key==="children"?0:undefined):local[key];return sum+integer(value,required?null:0)},0),providerSource=text(attributes.ota_name),customer=record(attributes.customer),revision:Revision={rooms:[],id:id??"",semanticRevision,providerPropertyId:providerPropertyId??"",bookingId:bookingId??"",status:canceled?"canceled":"confirmed",checkIn:date("arrival_date"),checkOut:date("departure_date"),adults:rooms.length?occupancy("adults",true):0,children:rooms.length?occupancy("children",false):0,roomCount:rooms.length,currency:currency(attributes.currency),amount:canceled&&attributes.amount==null?null:amount(attributes.amount),retainedCharges:cancellationFees(attributes.services,canceled),providerSource,channel:canonicalChannel(providerSource),hasCustomer:Object.keys(customer).length>0,hasEmail:Object.hasOwn(customer,"mail"),hasPhone:Object.hasOwn(customer,"phone"),firstName:text(customer.name),lastName:text(customer.surname),email:contact(customer.mail),phone:contact(customer.phone),insertedAt:timestamp(attributes.inserted_at??value.inserted_at)};
  if(!roomShape||rooms.length>100||(!canceled&&!rooms.length)||(rooms.length&&revision.adults<1)||!revision.id||!revision.insertedAt||!["new","modified","confirmed","cancelled","canceled"].includes(status)||revision.bookingId!==job.channelBookingId||revision.providerPropertyId!==job.providerPropertyId||(job.revision!=="unknown"&&revision.id!==job.revision&&semanticRevision!==job.revision)||revision.checkIn>=revision.checkOut)throw new Failure("invalid_revision",false);
  revision.rooms=rooms.map(room=>{const checkIn=isoDate(room.checkin_date??attributes.arrival_date),checkOut=isoDate(room.checkout_date??attributes.departure_date);return{externalRoomTypeId:text(room.room_type_id)??"",externalRatePlanId:text(room.rate_plan_id)??"",checkIn,checkOut,adults:integer(record(room.occupancy).adults??(rooms.length===1?topOccupancy.adults:undefined),null),children:integer(record(room.occupancy).children??(rooms.length===1?topOccupancy.children:undefined),0),days:dailyPrices(room.days,checkIn,checkOut),...parentRatePlan(room)}});
  if(!canceled&&revision.rooms.some(room=>!room.externalRoomTypeId||room.checkIn>=room.checkOut||room.checkIn<revision.checkIn||room.checkOut>revision.checkOut))throw new Failure("invalid_room_revision",false);
  return revision;
}

// prettier-ignore
async function providerRequest(options:Parameters<typeof runChannexBookingJobs>[1],path:string,method:"GET"|"POST",allowMissing=false):Promise<unknown>{
  let response: Response;
  try {
    response=await(options.fetch??fetch)(new URL(path,`${options.apiBaseUrl}/`),{method,headers:{"user-api-key":options.apiKey},signal:options.signal?AbortSignal.any([options.signal,AbortSignal.timeout(30_000)]):AbortSignal.timeout(30_000)});
  } catch {
    throw new Failure("provider_unavailable", true);
  }
  if (allowMissing && response.status === 404) return {};
  if (!response.ok)
    throw new Failure(response.status===429?"rate_limited":response.status>=500?"provider_unavailable":"provider_rejected",response.status===429||response.status>=500);
  return response.status === 204 ? {} : response.json();
}

// prettier-ignore
function active(options:Parameters<typeof runChannexBookingJobs>[1]){if(options.signal?.aborted)throw new Failure("worker_shutdown",true);if(!options.ownsMutation())throw new Failure("ownership_frozen",true)}
// prettier-ignore
async function heartbeat(pool:pg.Pool,job:Job,options:Parameters<typeof runChannexBookingJobs>[1]){active(options);await transaction(pool,async client=>{await fence(client,job);if(options.stagingImport){await stagingBinding(client,options.stagingImport);if(options.stagingImport.alertRecovery)await assertStagingAlertApproval(client,options.stagingImport,options.stagingImport.alertRecovery,job.id)}})}
// prettier-ignore
async function fence(client:pg.PoolClient,job:Job){const locked=await client.query("UPDATE platform.jobs SET locked_at=now(),updated_at=now() WHERE id=$1::uuid AND attempts_count=$2 AND status='running' AND locked_by=$3 RETURNING id",[job.id,job.attempt,job.workerId]);if(!locked.rowCount)throw new LeaseLost()}
// prettier-ignore
async function keepHeldRatePlans(client:pg.PoolClient,propertyId:string,guestBookingId:string|undefined,rooms:readonly RevisionRoom[],alteration:boolean):Promise<readonly RevisionRoom[]>{
  if(!guestBookingId||(alteration&&(await client.query(`SELECT 1 FROM booking.booking_change_requests WHERE guest_booking_id=$1 AND status='pending' AND requested_changes ? 'channex' LIMIT 1`,[guestBookingId])).rows.length))throw new Failure("invalid_room_revision",false);
  // The rooms the booking holds now, checked in or out included, in the order the import saved them.
  const held=(await client.query<{stay:Partial<ChannexRoomStay>|null}>(`SELECT assignment_payload->'channexStay' AS stay FROM pms.operational_booking_assignments WHERE property_id=$1::uuid AND guest_booking_id=$2::uuid AND assignment_status NOT IN ('canceled','released') ORDER BY position`,[propertyId,guestBookingId])).rows;
  if(held.length!==rooms.length)throw new Failure("invalid_room_revision",false);
  return rooms.map((room,index)=>{if(room.externalRatePlanId)return room;const stay=held[index]!.stay;if(!stay?.externalRatePlanId||stay.externalRoomTypeId!==room.externalRoomTypeId)throw new Failure("invalid_room_revision",false);return{...room,externalRatePlanId:stay.externalRatePlanId,...(stay.externalParentRatePlanId?{externalParentRatePlanId:stay.externalParentRatePlanId}:{})}});
}
// VAY-2108: the fingerprint leaves out externalParentRatePlanId, so a revision handled before intake
// read meta.parent_rate_plan_id keeps its fingerprint when a retry handles it again.
// prettier-ignore
async function recordHandled(client:pg.PoolClient,job:Job,revision:Revision,outcome:"applied"|"replayed"|"stale"|"ignored"){const hashed={...revision,rooms:revision.rooms.map(({externalParentRatePlanId:_parent,...room})=>room)},fingerprint=createHash("sha256").update(JSON.stringify(hashed)).digest("hex"),{retainedCharges:_retainedCharges,...withoutTypedRevenue}=hashed,v2Revision={...withoutTypedRevenue,rooms:assignmentRooms(hashed.rooms)},v2Fingerprint=createHash("sha256").update(JSON.stringify(v2Revision)).digest("hex"),{rooms:_rooms,...legacyRevision}=withoutTypedRevenue,legacyFingerprint=createHash("sha256").update(JSON.stringify(legacyRevision)).digest("hex"),priorEvidence=record(job.handledRevisions[revision.id]),prior=text(priorEvidence.fingerprint),aliases=[...new Set([revision.id,revision.semanticRevision].filter((value):value is string=>Boolean(value)))];if(prior&&prior!==fingerprint&&!(priorEvidence.fingerprintVersion===2&&prior===v2Fingerprint)&&!(priorEvidence.fingerprintVersion===undefined&&prior===legacyFingerprint))throw new Failure("revision_fingerprint_conflict",false);const saved=await client.query(`UPDATE platform.jobs SET job_metadata=jsonb_set(job_metadata,'{handledRevisions}',COALESCE(job_metadata->'handledRevisions','{}')||jsonb_build_object($2::text,jsonb_build_object('outcome',$3::text,'fingerprint',$4::text,'fingerprintVersion',3,'aliases',$7::jsonb)),true),updated_at=now() WHERE id=$1::uuid AND attempts_count=$5 AND status='running' AND locked_by=$6 RETURNING id`,[job.id,revision.id,outcome,fingerprint,job.attempt,job.workerId,JSON.stringify(aliases)]);if(!saved.rowCount)throw new LeaseLost();job.handledRevisions[revision.id]={outcome,fingerprint,fingerprintVersion:3,aliases}}
// prettier-ignore
function durablyHandled(job:Job):boolean{return Object.values(job.handledRevisions).some(value=>{const evidence=record(value),fingerprint=text(evidence.fingerprint),outcome=text(evidence.outcome);return Boolean(fingerprint&&/^[a-f0-9]{64}$/.test(fingerprint)&&outcome&&["applied","replayed","stale","ignored"].includes(outcome))})}
// prettier-ignore
async function converged(pool:pg.Pool,job:Job):Promise<boolean>{return Boolean((await transaction(pool,client=>client.query(`SELECT 1 FROM platform.jobs evidence,jsonb_each(COALESCE(evidence.job_metadata->'handledRevisions','{}')) handled WHERE evidence.id<>$1::uuid AND evidence.queue_name=$2 AND evidence.job_type=$3 AND evidence.resource_id=$4 AND evidence.payload->>'propertyId'=$5 AND evidence.payload->>'providerPropertyId'=$6 AND ($7::text='unknown' OR COALESCE(handled.value->'aliases','[]'::jsonb)?$7) AND EXISTS(SELECT 1 FROM pms.channel_connections connection WHERE connection.property_id=$5::uuid AND connection.provider='channex' AND connection.external_property_id=$6 AND connection.connection_status='connected') LIMIT 1`,[job.id,QUEUE,TYPE,job.channelBookingId,job.propertyId,job.providerPropertyId,job.revision]))).rowCount)}
// prettier-ignore
function canonicalChannel(value:string|null):BookingChannel{if(!value)return "unknown";const key=value.replace(/[^a-z0-9]/gi,"").toLowerCase();if(key==="booking"||key==="bookingcom")return "booking_com";if(key==="airbnb")return "airbnb";if(key==="expedia"||key==="expediacom")return "expedia";if(key==="agoda")return "agoda";return "other_ota"}
// prettier-ignore
function record(value:unknown):Record<string,unknown>{return value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:{};}
// prettier-ignore
function isRecord(value:unknown):value is Record<string,unknown>{return Boolean(value)&&typeof value==="object"&&!Array.isArray(value)}
// prettier-ignore
function text(value:unknown):string|null{const parsed=typeof value==="number"&&Number.isFinite(value)?String(value):typeof value==="string"?value.trim():"";return parsed&&parsed.length<=200?parsed:null}
// VAY-2577: since 2026-11-16 Channex masks an acknowledged booking's email and phone as "***" (a
// by-id re-read, Retry import); a mask is no value, so it is never stored and never replaces one.
// prettier-ignore
function contact(value:unknown):string|null{const parsed=text(value);return parsed&&/^\*+$/.test(parsed)?null:parsed}
// prettier-ignore
function integer(value:unknown,fallback:number|null):number{if(value===undefined&&fallback!==null)return fallback;if(typeof value!=="number"||!Number.isInteger(value)||value<0||value>100)throw new Failure("invalid_revision",false);return value}
// prettier-ignore
function isoDate(value:unknown):string{const parsed=text(value);if(!parsed||!/^\d{4}-\d{2}-\d{2}$/.test(parsed)||new Date(`${parsed}T00:00:00Z`).toISOString().slice(0,10)!==parsed)throw new Failure("invalid_revision",false);return parsed}
// prettier-ignore
function currency(value:unknown):string{const parsed=text(value)?.toUpperCase();if(!parsed||!/^[A-Z]{3}$/.test(parsed))throw new Failure("invalid_revision",false);return parsed}
// prettier-ignore
function amount(value:unknown):string{const parsed=typeof value==="number"&&Number.isFinite(value)?value.toFixed(2):text(value);if(!parsed||!/^\d{1,13}(\.\d{1,2})?$/.test(parsed))throw new Failure("invalid_revision",false);return parsed}
// prettier-ignore
function cancellationFees(value:unknown,canceled:boolean):{roomIndex:number|null;amount:string}[]{if(!canceled||value===undefined||value===null)return[];if(!Array.isArray(value)||!value.every(isRecord))throw new Failure("invalid_revision",false);return value.map(record).filter(service=>text(service.type)?.toLowerCase()==="cancellation fee").map(service=>({roomIndex:service.room_index===undefined||service.room_index===null?null:integer(service.room_index,null),amount:amount(service.total_price)}))}
// prettier-ignore
function dailyPrices(value:unknown,checkIn:string,checkOut:string):Record<string,string>|null{if(value===undefined||value===null)return null;if(!isRecord(value))throw new Failure("invalid_room_revision",false);const result:Record<string,string>={};for(const [date,price] of Object.entries(value).sort(([left],[right])=>left.localeCompare(right))){const day=isoDate(date);if(day<checkIn||day>=checkOut)throw new Failure("invalid_room_revision",false);result[day]=amount(price)}return result}
// VAY-2108: Channex names the plan behind a booked occupancy option (or derived plan) in the room's
// meta.parent_rate_plan_id. Kept only as a UUID; only the offer-plan resolution reads it.
// prettier-ignore
function parentRatePlan(room:Record<string,unknown>):{externalParentRatePlanId?:string}{const parent=text(record(room.meta).parent_rate_plan_id);return parent&&UUID.test(parent)?{externalParentRatePlanId:parent}:{}}
// prettier-ignore
function assignmentRooms(rooms:readonly RevisionRoom[]):ChannexRoomStay[]{return rooms.map(({days:_days,...room})=>room)}
// prettier-ignore
function timestamp(value:unknown):string|null{const parsed=text(value),match=parsed?.match(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.(\d{1,6}))?(Z|[+-]\d\d:\d\d)?$/),instant=match&&parsed?(match[2]?parsed:`${parsed}Z`):null;return instant&&!Number.isNaN(Date.parse(instant))?`${new Date(instant).toISOString().slice(0,19)}.${(match?.[1]??"").padEnd(6,"0")}Z`:null}
// prettier-ignore
function pgCode(value:unknown):string|null{return value&&typeof value==="object"&&"code" in value&&typeof value.code==="string"?value.code:null}
// prettier-ignore
async function transaction<T>(pool:pg.Pool,run:(client:pg.PoolClient)=>Promise<T>):Promise<T>{
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout='5s';SET LOCAL statement_timeout='30s'");
    const value = await run(client);
    await client.query("COMMIT");
    return value;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function validateAlertRevision(pool: pg.Pool, job: Job, item: Record<string, unknown>) {
  const alert = (
    await pool.query<{ eventType: string }>(
      `SELECT event_type AS "eventType" FROM pms.channel_operational_alerts alert JOIN pms.channel_connections connection ON connection.id=alert.connection_id AND connection.binding_generation=alert.binding_generation WHERE alert.id=$1::uuid AND alert.property_id=$2::uuid AND connection.external_property_id=$3`,
      [job.recoveryAlertId, job.propertyId, job.providerPropertyId],
    )
  ).rows[0];
  if (!alert) throw new Failure("connection_not_owned", false);
  const attributes = record(item.attributes);
  if (text(item.id) !== job.revision) throw new Failure("revision_not_available", false);
  if (alert.eventType.startsWith("booking_unmapped")) {
    const rooms = Array.isArray(attributes.rooms) ? attributes.rooms.map(record) : [];
    if (
      !rooms.length ||
      rooms.some(
        (room) =>
          !text(room.room_type_id) ||
          (alert.eventType === "booking_unmapped_rate" && !text(room.rate_plan_id)),
      )
    )
      throw new Failure("mapping_missing", false);
  }
}

type StagingImportScope = {
  jobId: string;
  propertyId: string;
  providerPropertyId: string;
  channelBookingId: string;
  revision: string;
  bindingGeneration: string;
  alertRecovery?: StagingAlertApproval;
  catalogHash?: string;
  revisionHash?: string;
  retainedRevision?: boolean;
};

// Privileged one-shot operator boundary; never called by the API server.
export async function importChannexStagingReservation(
  config: ApiConfig,
  input: {
    providerPropertyId: string;
    channelBookingId: string;
    revision: string;
    approvalRef: string;
    repairAssignments?: boolean;
    catalogHash?: string;
    channelId?: string;
    retainedRevision?: boolean;
  },
  request: typeof fetch = fetch,
) {
  const management = config.channexManagement;
  const ownsMutation = () =>
    config.apiRuntime === "next" &&
    !config.backgroundWorkersEnabled &&
    management.apiBaseUrl === "https://staging.channex.io" &&
    management.capabilityModes.bookingSync === "observe_only" &&
    Boolean(management.stagingRestrictionsPropertyId && management.apiKey);
  const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
  if (
    !ownsMutation() ||
    !config.targetDatabaseUrl ||
    ![
      management.stagingRestrictionsPropertyId,
      input.providerPropertyId,
      input.channelBookingId,
      input.revision,
    ].every((value) => value && uuid.test(value)) ||
    !/^VAY-\d+:[a-zA-Z0-9:_-]{1,120}$/.test(input.approvalRef) ||
    (input.catalogHash !== undefined &&
      (!/^[a-f0-9]{64}$/.test(input.catalogHash) ||
        (input.retainedRevision
          ? input.channelId !== undefined
          : !uuid.test(input.channelId ?? "")) ||
        input.repairAssignments)) ||
    ((input.channelId !== undefined || input.retainedRevision) && !input.catalogHash)
  ) {
    throw new Error("invalid_staging_import_scope");
  }
  const pool = new pg.Pool({
    connectionString: config.targetDatabaseUrl,
    max: 2,
    connectionTimeoutMillis: 5_000,
  });
  try {
    if (input.repairAssignments)
      return await repairStagingAssignments(pool, config, input, request);
    let revisionHash: string | undefined;
    if (input.catalogHash) {
      const preview = await adoptChannexStagingCatalog(
        config,
        {
          providerPropertyId: input.providerPropertyId,
          bookingId: input.channelBookingId,
          revisionId: input.revision,
          channelId: input.channelId,
          retainedRevision: input.retainedRevision,
          approvalRef: input.approvalRef,
          preImport: true,
        },
        request,
      );
      if (
        preview.outcome !== "replayed" ||
        preview.hash !== input.catalogHash ||
        !preview.revisionHash
      )
        throw new Error("staging_bootstrap_receipt_required");
      revisionHash = preview.revisionHash;
    }
    const scope = await transaction(pool, async (client) => {
      const requested = { ...input, propertyId: management.stagingRestrictionsPropertyId! };
      const bindingGeneration = await stagingBinding(client, requested);
      const originalKey = `channex.staging-import:${requested.propertyId}:${input.channelBookingId}:${input.revision}:v1`;
      const key = input.catalogHash ? `${originalKey}:catalog:${input.catalogHash}` : originalKey;
      if (
        (
          await client.query(
            `SELECT 1 FROM platform.jobs WHERE queue_name=$1 AND job_key<>$3
             AND (job_key=$2 OR starts_with(job_key,$2||':catalog:'))
             AND status NOT IN ('dead_lettered','succeeded')`,
            [QUEUE, originalKey, key],
          )
        ).rowCount
      )
        throw new Error("staging_original_import_in_progress");
      await client.query(
        `INSERT INTO platform.jobs(job_key,queue_name,job_type,tenant_scope,resource_product,
          resource_type,resource_id,correlation_id,payload,job_metadata)
         VALUES($1,$2,$3,'external','pms','channel_booking',$4,$5,$6,$7)
         ON CONFLICT(queue_name,job_key) DO NOTHING`,
        [
          key,
          QUEUE,
          TYPE,
          input.channelBookingId,
          input.approvalRef,
          {
            ...requested,
            revisionSource: "webhook_hint",
            pullRequired: true,
            rawPayload: { event: "booking" },
          },
          {
            stagingImport: {
              bindingGeneration,
              approvalRef: input.approvalRef,
              ...(input.catalogHash ? { catalogHash: input.catalogHash } : {}),
            },
          },
        ],
      );
      const row = (
        await client.query<{ id: string; generation: string }>(
          `SELECT id::text,job_metadata->'stagingImport'->>'bindingGeneration' generation
         FROM platform.jobs WHERE job_key=$1 AND queue_name=$2`,
          [key, QUEUE],
        )
      ).rows[0]!;
      if (row.generation !== bindingGeneration) throw new Error("staging_binding_changed");
      return { ...requested, jobId: row.id, bindingGeneration, revisionHash };
    });
    const counters = await runChannexBookingJobs(config.targetDatabaseUrl, {
      apiBaseUrl: management.apiBaseUrl!,
      apiKey: management.apiKey!,
      ownsMutation,
      stagingImport: scope,
      limit: 1,
      fetch: request,
    });
    const result = (
      await pool.query<{ status: string; attempts: number; failureCode: string | null }>(
        `SELECT status,attempts_count::int attempts,job_metadata->>'lastErrorCode' AS "failureCode"
       FROM platform.jobs WHERE id=$1::uuid`,
        [scope.jobId],
      )
    ).rows[0]!;
    return { jobId: scope.jobId, ...result, ...counters };
  } finally {
    await pool.end();
  }
}

async function stagingBinding(
  client: pg.PoolClient,
  scope: { propertyId: string; providerPropertyId: string; bindingGeneration?: string },
) {
  const rows = (
    await client.query<{ generation: string }>(
      `SELECT c.binding_generation::text generation FROM pms.channel_connections c
     JOIN pms.channel_binding_claims claim ON claim.property_id=c.property_id
       AND claim.provider=c.provider AND claim.external_property_id=c.external_property_id
     WHERE c.property_id=$1::uuid AND c.provider='channex' AND c.external_property_id=$2
       AND c.connection_status='connected' AND claim.claim_state='active'
     FOR UPDATE OF c,claim`,
      [scope.propertyId, scope.providerPropertyId],
    )
  ).rows;
  if (
    rows.length !== 1 ||
    (scope.bindingGeneration && rows[0]!.generation !== scope.bindingGeneration)
  )
    throw new Failure("staging_binding_changed", false);
  return rows[0]!.generation;
}

async function linkAssignments(
  client: pg.PoolClient,
  propertyId: string,
  bookingId: string,
  connectionId: string,
  providerBookingId: string,
) {
  await client.query(
    `UPDATE pms.channel_booking_mappings m SET assignment_id=a.id
    FROM pms.operational_booking_assignments a WHERE m.property_id=$1::uuid AND m.guest_booking_id=$2::uuid
      AND m.connection_id=$3::uuid AND m.external_booking_id=$4 AND m.sync_status='active'
      AND a.property_id=m.property_id AND a.guest_booking_id=m.guest_booking_id AND a.position=m.channel_room_index+1`,
    [propertyId, bookingId, connectionId, providerBookingId],
  );
}

async function repairStagingAssignments(
  pool: pg.Pool,
  config: ApiConfig,
  input: Parameters<typeof importChannexStagingReservation>[1],
  request: typeof fetch,
) {
  const propertyId = config.channexManagement.stagingRestrictionsPropertyId!;
  const requested = { ...input, propertyId };
  const generation = await transaction(pool, (client) => stagingBinding(client, requested));
  const response = record(
    await providerRequest(
      {
        apiBaseUrl: config.channexManagement.apiBaseUrl!,
        apiKey: config.channexManagement.apiKey!,
        ownsMutation: () => true,
        fetch: request,
      },
      `/api/v1/booking_revisions/${input.revision}`,
      "GET",
    ),
  );
  // This parser only consumes scoped identity fields from the job.
  const revision = parseRevision(record(response.data), {
    providerPropertyId: input.providerPropertyId,
    channelBookingId: input.channelBookingId,
    revision: input.revision,
  });
  if (
    revision.id !== input.revision ||
    revision.channel !== "booking_com" ||
    revision.status !== "confirmed"
  )
    throw new Failure("invalid_staging_revision", false);
  return transaction(pool, async (client) => {
    await lockPmsInventoryMutationScope(client, propertyId);
    await stagingBinding(client, { ...requested, bindingGeneration: generation });
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
      `channex-booking:${propertyId}:${input.channelBookingId}`,
    ]);
    const key = `channex.staging-import:${propertyId}:${input.channelBookingId}:${input.revision}:v1`;
    const job = (
      await client.query<{ id: string }>(
        `SELECT id::text FROM platform.jobs WHERE queue_name=$1 AND job_key=$2
      AND status='succeeded' AND job_metadata#>>'{stagingImport,bindingGeneration}'=$3`,
        [QUEUE, key, generation],
      )
    ).rows[0];
    if (!job) throw new Failure("completed_staging_import_required", false);
    const mappings = (
      await client.query<{
        bookingId: string;
        connectionId: string;
        revisionId: string;
        status: string;
      }>(
        `SELECT m.guest_booking_id::text AS "bookingId",m.connection_id::text AS "connectionId",m.external_revision_id AS "revisionId",m.sync_status status
       FROM pms.channel_booking_mappings m JOIN pms.channel_connections c ON c.id=m.connection_id AND c.property_id=m.property_id
       WHERE m.property_id=$1::uuid AND m.external_booking_id=$2 AND c.external_property_id=$3 FOR UPDATE OF m`,
        [propertyId, input.channelBookingId, input.providerPropertyId],
      )
    ).rows;
    if (
      mappings.length !== revision.roomCount ||
      mappings.some(
        (m) =>
          m.revisionId !== input.revision ||
          m.status !== "active" ||
          m.bookingId !== mappings[0]?.bookingId,
      )
    )
      throw new Failure("staging_repair_revision_changed", false);
    const bookingId = mappings[0]!.bookingId;
    const booking = (
      await client.query(
        `SELECT 1 FROM booking.guest_bookings WHERE id=$1::uuid AND property_id=$2::uuid
      AND source_system='pms' AND source_booking_id=$3 AND booking_channel='booking_com' AND lifecycle_status='confirmed'
      AND check_in=$4::date AND check_out=$5::date AND room_count=$6 AND adults=$7 AND children=$8 FOR UPDATE`,
        [
          bookingId,
          propertyId,
          `channex:${propertyId}:${input.channelBookingId}`,
          revision.checkIn,
          revision.checkOut,
          revision.roomCount,
          revision.adults,
          revision.children,
        ],
      )
    ).rowCount;
    if (!booking) throw new Failure("staging_repair_booking_changed", false);
    const repaired = await persistChannexAssignments(client, {
      propertyId,
      bookingId,
      connectionId: mappings[0]!.connectionId,
      providerBookingId: input.channelBookingId,
      revisionId: input.revision,
      channel: revision.channel,
      canceled: false,
      rooms: assignmentRooms(revision.rooms),
      repair: true,
      stagingCatalogBindingGeneration: generation,
    });
    if (repaired) {
      await linkAssignments(
        client,
        propertyId,
        bookingId,
        mappings[0]!.connectionId,
        input.channelBookingId,
      );
      await client.query(
        `INSERT INTO platform.product_audit_events(audit_key,product,action,occurred_at,tenant_scope,actor_type,
        target_resource_product,target_resource_type,target_resource_id,job_id,correlation_id,redacted_payload,retention_class,privacy_scope)
        VALUES($1,'pms','channex.booking_assignments.repaired',now(),'external','system','pms','channel_booking',$2,$3::uuid,$4,
          jsonb_build_object('propertyId',$5::text,'assignmentCount',$6::int),'provider_receipt','restricted') ON CONFLICT(product,audit_key) DO NOTHING`,
        [
          `channex.assignment-repair:${bookingId}:${input.revision}`,
          input.channelBookingId,
          job.id,
          input.approvalRef,
          propertyId,
          revision.roomCount,
        ],
      );
    }
    return { jobId: job.id, status: "succeeded", repaired };
  });
}
