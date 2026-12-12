import { createHash } from "node:crypto";
import pg from "pg";
import {
  seedChannexAssignmentFixture,
  clearChannexAssignmentFixture,
} from "./channexAssignmentTestFixture.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HIDDEN_GUEST_CONTACT } from "../domains/bookingGuestContactAccess.js";
import { createTargetBookingGuestPiiPort } from "../platform/bookingGuestPii.js";
import { runChannexBookingJobs } from "./channexBookings.js";

const URL = process.env["TEST_DATABASE_URL"],
  P = "11890000-0000-4000-8000-000000000001",
  REQUEST = "11890000-0000-4000-8000-000000002577",
  C = "11890000-0000-4000-8000-000000000002",
  T = "11890000-0000-4000-8000-000000000003",
  R = "11890000-0000-4000-8000-000000000004",
  EXTERNAL = "chx-vay-1189";
if (URL && !/(^|[_-])(test|verify)([_-]|$)/i.test(new globalThis.URL(URL).pathname))
  throw new Error("Refusing non-test database");

// prettier-ignore
describe.skipIf(!URL)("Channex booking worker (PostgreSQL)",()=>{
  const db=new pg.Pool({connectionString:URL??"postgresql://disabled",max:4});let sequence=0,feed:Record<string,unknown>[]=[],owns=true,loseAck:string|null=null;const calls:string[]=[],acked=new Set<string>();
  const fetcher:typeof fetch=async(input,init)=>{const url=String(input),method=init?.method??"GET";calls.push(`${method} ${url}`);if(method==="GET")return Response.json({data:feed});const revisionId=url.split("/").at(-2)!,durable=await db.query("SELECT 1 FROM platform.jobs WHERE job_metadata->'handledRevisions' ? $1 LIMIT 1",[revisionId]);expect(durable.rowCount).toBe(1);const repeated=acked.has(revisionId);acked.add(revisionId);if(loseAck===revisionId){loseAck=null;throw new Error("ACK response lost")}return new Response(null,{status:repeated?404:204});};
  beforeAll(async()=>{await cleanup();await db.query("INSERT INTO hotel_catalog.properties(id,public_id,display_name) VALUES($1,'vay-1189','Channex worker')",[P]);await db.query("INSERT INTO pms.channel_binding_claims(property_id,provider,external_property_id,claim_state,claim_source) VALUES($1,'channex',$2,'active','repair')",[P,EXTERNAL]);await db.query("INSERT INTO pms.channel_connections(id,property_id,provider,connection_status,external_property_id) VALUES($2,$1,'channex','connected',$3)",[P,C,EXTERNAL]);await seedChannexAssignmentFixture(db,P);await db.query("INSERT INTO hotel_catalog.property_locations(property_id,timezone) VALUES($1,'Europe/Athens')",[P]);await db.query("INSERT INTO pms.room_types(id,property_id,name,currency,base_rate_amount) VALUES($1,$2,'Channel room next','EUR',100)",[T,P]);await db.query("INSERT INTO pms.rate_plans(id,property_id,room_type_id,code,name,currency) VALUES($1,$2,$3,'channel-next','Channel rate next','EUR')",[R,P,T]);await db.query("INSERT INTO pms.channel_room_type_mappings(property_id,connection_id,room_type_id,external_room_type_id) VALUES($1,$2,$3,'provider-room-next')",[P,C,T]);await db.query("INSERT INTO pms.channel_rate_plan_mappings(property_id,connection_id,room_type_id,rate_plan_id,external_room_type_id,external_rate_plan_id) VALUES($1,$2,$3,$4,'provider-room-next','provider-rate-next')",[P,C,T,R]);await db.query("WITH configured AS (SELECT set_config('session_replication_role','replica',true)) INSERT INTO pms.operating_calendar_room_bindings(property_id,calendar_revision,room_type_id,source_room_facts_revision,source_room_units_revision,physical_capacity_count,starting_sellable_limit_count) SELECT $1,1,$2,1,1,100,100 FROM configured",[P,T]);await db.query("INSERT INTO pms.inventory_days(property_id,room_type_id,stay_date,total_count,available_count,calendar_revision,effective_sellable_limit_count,inventory_revision,generated_sellable_limit_count,generated_source_revision,channel_source_revision,manual_source_revision,block_source_revision,booking_source_revision) SELECT $1,$2,day,100,100,1,100,1,100,1,0,0,0,0 FROM generate_series('2026-09-01'::date,'2026-10-31'::date,'1 day') day",[P,T]);});
  afterAll(async()=>{await cleanup();await db.end();});

  it("pulls, attributes, replays, retries atomically, dead-letters, and acknowledges only durable revisions",async()=>{
    feed=[revision("rev-booking","booking-1","BookingCom",2),revision(8,"booking-1","BookingCom",2)];const first=await job("booking-1","unknown",true,feed[0]!);expect(await run()).toEqual({succeeded:1,retryScheduled:0,deadLettered:0});
    const saved=await db.query(`SELECT booking_channel,(SELECT count(*)::int FROM pms.channel_booking_mappings WHERE guest_booking_id=booking.id) mappings,
      (SELECT bool_or(assignment_payload->'channexStay' ? 'days') FROM pms.operational_booking_assignments WHERE guest_booking_id=booking.id) AS "pmsPrices",
      (SELECT mapping_metadata->>'providerSource' FROM pms.channel_booking_mappings WHERE guest_booking_id=booking.id LIMIT 1) source
      FROM booking.guest_bookings booking WHERE source_booking_id=$1`,[`channex:${P}:booking-1`]);expect(saved.rows[0]).toEqual({booking_channel:"booking_com",mappings:2,pmsPrices:false,source:"BookingCom"});
    expect((await revenue("booking-1")).rows[0]).toMatchObject({lines:4,occupied:4,amount:"240.0000",ota:true,exact:true}); expect(await commissions("booking-1")).toBe(4);expect((await db.query(`SELECT bool_and(evidence_state='missing_rule' AND commission_amount IS NULL) AS "missingRule" FROM finance.ota_commission_evidence WHERE guest_booking_id=(SELECT id FROM booking.guest_bookings WHERE source_booking_id=$1)`,[`channex:${P}:booking-1`])).rows[0].missingRule).toBe(true);
    feed=[];await db.query("UPDATE platform.jobs SET status='pending',finished_at=NULL,run_after=now() WHERE id=$1",[first]);expect((await run()).succeeded).toBe(1);expect((await db.query("SELECT count(*)::int count FROM booking.guest_bookings WHERE source_booking_id=$1",[`channex:${P}:booking-1`])).rows[0].count).toBe(1);expect((await revenue("booking-1")).rows[0].lines).toBe(4);
    const partial=revision("partial-contact","booking-1","Expedia");partial.attributes.inserted_at="2026-08-20T12:00:00.123400Z";partial.attributes.amount="120.00";partial.attributes.rooms[0]!.days={"2026-09-01":"70.00","2026-09-02":"50.00"};Object.assign(partial.attributes,{customer:{name:"Partial"}});await job("booking-1","partial-contact",false,partial);expect((await run()).succeeded).toBe(1);expect((await db.query("SELECT first_name,email,phone FROM booking.booking_guests guest JOIN booking.guest_bookings booking ON booking.id=guest.guest_booking_id WHERE booking.source_booking_id=$1",[`channex:${P}:booking-1`])).rows[0]).toEqual({first_name:"Partial",email:"guest@example.test",phone:"+100"});expect((await revenue("booking-1")).rows[0]).toMatchObject({lines:8,occupied:2,amount:"120.0000",corrections:2,adjustments:2});
    const changed=revision(9,"booking-1","Expedia",0);changed.attributes.status="cancelled";changed.attributes.inserted_at="2026-08-20T12:00:00.123456Z";changed.attributes.customer={name:"Grace",surname:"Changed",mail:"changed@example.test",phone:"+123"};await job("booking-1","9",false,changed);expect((await run()).succeeded).toBe(1);expect((await db.query("SELECT lifecycle_status,booking_channel,room_count,(SELECT count(*)::int FROM pms.channel_booking_mappings WHERE guest_booking_id=booking.id AND sync_status='active') active,(SELECT first_name FROM booking.booking_guests WHERE guest_booking_id=booking.id AND guest_role='booker') guest,(SELECT email FROM booking.booking_guests WHERE guest_booking_id=booking.id AND guest_role='booker') email,(SELECT mapping_metadata->>'providerSource' FROM pms.channel_booking_mappings WHERE guest_booking_id=booking.id LIMIT 1) original,(SELECT mapping_metadata->>'latestProviderSource' FROM pms.channel_booking_mappings WHERE guest_booking_id=booking.id LIMIT 1) latest FROM booking.guest_bookings booking WHERE source_booking_id=$1",[`channex:${P}:booking-1`])).rows[0]).toEqual({lifecycle_status:"canceled",booking_channel:"booking_com",room_count:1,active:1,guest:"Grace",email:"changed@example.test",original:"BookingCom",latest:"Expedia"});expect((await revenue("booking-1")).rows[0]).toMatchObject({lines:10,occupied:0,amount:"0.0000",adjustments:4,retained:0,refunds:0});
    const older=revision(7,"booking-1","Airbnb");older.attributes.inserted_at="2026-08-20T12:00:00.123123Z";feed=[older];loseAck="7";const stale=await job("booking-1","7",true,older);expect((await run()).retryScheduled).toBe(1);feed=[];await db.query("UPDATE platform.jobs SET run_after=now() WHERE id=$1",[stale]);expect((await run()).succeeded).toBe(1);expect((await db.query("SELECT booking.booking_channel,booking.lifecycle_status,guest.first_name,(SELECT external_revision_id FROM pms.channel_booking_mappings WHERE guest_booking_id=booking.id AND sync_status='active' LIMIT 1) revision,job.job_metadata->'handledRevisions'->'7'->>'outcome' outcome,length(job.job_metadata->'handledRevisions'->'7'->>'fingerprint') fingerprint FROM booking.guest_bookings booking JOIN booking.booking_guests guest ON guest.guest_booking_id=booking.id AND guest.guest_role='booker' JOIN platform.jobs job ON job.id=$1::uuid WHERE booking.source_booking_id=$2",[stale,`channex:${P}:booking-1`])).rows[0]).toEqual({booking_channel:"booking_com",lifecycle_status:"canceled",first_name:"Grace",revision:"9",outcome:"stale",fingerprint:64});
    const providerShaped=revision("rev-other","booking-2","Hostelworld");providerShaped.attributes.inserted_at="2019-04-23T10:03:29.335485";Reflect.deleteProperty(providerShaped.attributes.rooms[0]!,"days");await job("booking-2","rev-other",false,providerShaped);expect((await run()).succeeded).toBe(1);expect((await db.query("SELECT mapping_metadata->>'providerInsertedAt' inserted FROM pms.channel_booking_mappings WHERE connection_id=$1 AND external_booking_id='booking-2'",[C])).rows[0].inserted).toBe("2019-04-23T10:03:29.335485Z");expect((await revenue("booking-2")).rows[0]).toMatchObject({lines:2,occupied:2,amount:null,ota:true,exact:false});
    await job("booking-3","rev-unknown",false,revision("rev-unknown","booking-3",null));expect((await run()).succeeded).toBe(1);const expanded=revision("rev-unknown-expanded","booking-3","Expedia",2);await job("booking-3","rev-unknown-expanded",false,expanded);expect((await run()).succeeded).toBe(1);expect((await db.query("SELECT count(*)::int mappings,count(*) FILTER(WHERE mapping_metadata->>'providerSource' IS NOT NULL)::int sources FROM pms.channel_booking_mappings WHERE connection_id=$1 AND external_booking_id='booking-3'",[C])).rows[0]).toEqual({mappings:2,sources:0});
    for(const [id,source] of [["4","Airbnb"],["5","Expedia.com"],["6","Agoda"]] as const){await job(`booking-${id}`,`rev-${id}`,false,revision(`rev-${id}`,`booking-${id}`,source));expect((await run()).succeeded).toBe(1)}expect((await db.query("SELECT source_booking_id,booking_channel FROM booking.guest_bookings WHERE property_id=$1 ORDER BY source_booking_id",[P])).rows.map(row=>row.booking_channel)).toEqual(["booking_com","other_ota","unknown","airbnb","expedia","agoda"]);
    for(const [hint,key] of [[41,"revision"],["42","revision_number"]] as const){const semantic=revision(`semantic-${hint}`,`booking-hint-${hint}`,"Agoda");Object.assign(semantic.attributes,{[key]:hint});if(hint===41){Object.assign(semantic.attributes,{occupancy:{adults:1,children:0}});Reflect.deleteProperty(semantic.attributes.rooms[0]!,"occupancy");loseAck=String(semantic.id)}feed=[semantic];const semanticJob=await job(`booking-hint-${hint}`,String(hint),true,semantic);expect((await run())[hint===41?"retryScheduled":"succeeded"]).toBe(1);if(hint===41){feed=[];await db.query("UPDATE platform.jobs SET run_after=now() WHERE id=$1",[semanticJob]);expect((await run()).succeeded).toBe(1)}}
    const feedFirst=revision("alias-feed-first","booking-alias-feed","Agoda");Object.assign(feedFirst.attributes,{revision:51});await job("booking-alias-feed","alias-feed-first",false,feedFirst);expect((await run()).succeeded).toBe(1);feed=[];await job("booking-alias-feed","51",true,feedFirst);expect((await run()).succeeded).toBe(1);const webhookFirst=revision("alias-webhook-first","booking-alias-webhook","Agoda");Object.assign(webhookFirst.attributes,{revision_number:"52"});feed=[webhookFirst];await job("booking-alias-webhook","52",true,webhookFirst);expect((await run()).succeeded).toBe(1);feed=[];await job("booking-alias-webhook","alias-webhook-first",false,webhookFirst);expect((await run()).succeeded).toBe(1);expect((await db.query("SELECT count(DISTINCT alias)::int count FROM platform.jobs evidence,jsonb_each(evidence.job_metadata->'handledRevisions') handled,jsonb_array_elements_text(handled.value->'aliases') alias WHERE evidence.payload->>'propertyId'=$1 AND alias IN('51','alias-feed-first','52','alias-webhook-first')",[P])).rows[0].count).toBe(4);expect((await revenue("booking-alias-feed")).rows[0].lines).toBe(2);expect((await revenue("booking-alias-webhook")).rows[0].lines).toBe(2);
    const compatible=revision("v2-compatible","booking-v2","Agoda"),compatibleJob=await job("booking-v2","v2-compatible",false,compatible);expect((await run()).succeeded).toBe(1);await db.query(`UPDATE platform.jobs SET status='pending',finished_at=NULL,run_after=now(),job_metadata=jsonb_set(jsonb_set(job_metadata,'{handledRevisions,v2-compatible,fingerprint}',$2::jsonb),'{handledRevisions,v2-compatible,fingerprintVersion}','2') WHERE id=$1`,[compatibleJob,JSON.stringify(v2Fingerprint(compatible))]);expect((await run()).succeeded).toBe(1);expect((await db.query("SELECT job_metadata->'handledRevisions'->'v2-compatible'->>'fingerprintVersion' version FROM platform.jobs WHERE id=$1",[compatibleJob])).rows[0].version).toBe("3");
    const exact=revision("exact-before-missing","booking-exact-missing","Agoda");await job("booking-exact-missing","exact-before-missing",false,exact);expect((await run()).succeeded).toBe(1);const noPrices=revision("exact-now-missing","booking-exact-missing","Agoda");noPrices.attributes.status="modified";noPrices.attributes.rooms.forEach(room=>Reflect.deleteProperty(room,"days"));const noPricesJob=await job("booking-exact-missing","exact-now-missing",false,noPrices);expect((await run()).succeeded).toBe(1);expect((await revenue("booking-exact-missing")).rows[0]).toMatchObject({lines:6,occupied:2,amount:"0.0000",adjustments:4,exact:false});expect((await db.query(`SELECT bool_and(evidence_quality='missing') missing FROM (SELECT DISTINCT ON(stay_date,line_position) evidence_quality FROM booking.nightly_revenue_evidence evidence JOIN booking.guest_bookings booking ON booking.id=evidence.guest_booking_id WHERE booking.source_booking_id=$1 AND economic_event<>'retained_charge' ORDER BY stay_date,line_position,source_revision DESC,evidence.created_at DESC,evidence.id DESC) tips`,[`channex:${P}:booking-exact-missing`])).rows[0].missing).toBe(true);await db.query("UPDATE platform.jobs SET status='pending',finished_at=NULL,run_after=now() WHERE id=$1",[noPricesJob]);expect((await run()).succeeded).toBe(1);expect((await revenue("booking-exact-missing")).rows[0].lines).toBe(6);
    await job("booking-room-move","room-move-create",false,revision("room-move-create","booking-room-move","Agoda"));expect((await run()).succeeded).toBe(1);const moved=revision("room-move-change","booking-room-move","Agoda");moved.attributes.status="modified";moved.attributes.amount="160.00";Object.assign(moved.attributes.rooms[0]!,{room_type_id:"provider-room-next",rate_plan_id:"provider-rate-next",days:{"2026-09-01":"80.00","2026-09-02":"80.00"}});await job("booking-room-move","room-move-change",false,moved);expect((await run()).succeeded).toBe(1);expect((await revenue("booking-room-move")).rows[0]).toMatchObject({lines:6,occupied:2,amount:"160.0000",adjustments:4});expect((await db.query(`SELECT bool_and(room_type_id=$2::uuid) moved FROM (SELECT DISTINCT ON(stay_date,line_position) room_type_id FROM booking.nightly_revenue_evidence evidence JOIN booking.guest_bookings booking ON booking.id=evidence.guest_booking_id WHERE booking.source_booking_id=$1 AND economic_event<>'retained_charge' ORDER BY stay_date,line_position,source_revision DESC,evidence.created_at DESC,evidence.id DESC) tips`,[`channex:${P}:booking-room-move`,T])).rows[0].moved).toBe(true);
    await job("booking-date-move","date-move-create",false,revision("date-move-create","booking-date-move","Agoda"));expect((await run()).succeeded).toBe(1);const dateMoved=revision("date-move-change","booking-date-move","Agoda");dateMoved.attributes.status="modified";dateMoved.attributes.arrival_date="2026-09-02";dateMoved.attributes.departure_date="2026-09-04";dateMoved.attributes.inserted_at="2026-10-06T22:30:00.000Z";Object.assign(dateMoved.attributes.rooms[0]!,{days:{"2026-09-02":"60.00","2026-09-03":"60.00"}});await job("booking-date-move","date-move-change",false,dateMoved);expect((await run()).succeeded).toBe(1);expect((await revenue("booking-date-move")).rows[0]).toMatchObject({lines:4,occupied:2,amount:"120.0000",adjustments:2});expect((await db.query("SELECT array_agg(DISTINCT recognized_on::text ORDER BY recognized_on::text) dates FROM booking.nightly_revenue_evidence evidence JOIN booking.guest_bookings booking ON booking.id=evidence.guest_booking_id WHERE booking.source_booking_id=$1 AND economic_event='occupancy_adjustment'",[`channex:${P}:booking-date-move`])).rows[0].dates).toEqual(["2026-10-07"]);
    await job("booking-retained","retained-create",false,revision("retained-create","booking-retained","BookingCom"));expect((await run()).succeeded).toBe(1);const retained=revision("retained-cancel","booking-retained","BookingCom",0);retained.attributes.status="cancelled";retained.attributes.inserted_at="2026-10-02T22:30:00.000Z";Object.assign(retained.attributes,{services:[{type:"Cancellation Fee",name:"Cancellation Fee",total_price:"38.25"},{type:"Cancellation Fee",name:"Cancellation Fee",total_price:"38.25"}]});await job("booking-retained","retained-cancel",false,retained);expect((await run()).succeeded).toBe(1);expect((await revenue("booking-retained")).rows[0]).toMatchObject({lines:5,occupied:0,amount:"76.5000",adjustments:2,retained:1,refunds:0});expect((await db.query("SELECT array_agg(DISTINCT recognized_on::text ORDER BY recognized_on::text) dates FROM booking.nightly_revenue_evidence evidence JOIN booking.guest_bookings booking ON booking.id=evidence.guest_booking_id WHERE booking.source_booking_id=$1 AND lifecycle_state='canceled'",[`channex:${P}:booking-retained`])).rows[0].dates).toEqual(["2026-10-03"]);const retainedCorrection=revision("retained-correction","booking-retained","BookingCom",0);retainedCorrection.attributes.status="cancelled";retainedCorrection.attributes.inserted_at="2026-10-03T22:30:00.000Z";Object.assign(retainedCorrection.attributes,{services:[{type:"Cancellation Fee",name:"Cancellation Fee",total_price:"50.00"}]});await job("booking-retained","retained-correction",false,retainedCorrection);expect((await run()).succeeded).toBe(1);expect((await revenue("booking-retained")).rows[0]).toMatchObject({lines:6,occupied:0,amount:"50.0000",corrections:1,retained:1});const retainedRemoved=revision("retained-removed","booking-retained","BookingCom",0);retainedRemoved.attributes.status="cancelled";retainedRemoved.attributes.inserted_at="2026-10-04T22:30:00.000Z";await job("booking-retained","retained-removed",false,retainedRemoved);expect((await run()).succeeded).toBe(1);expect((await revenue("booking-retained")).rows[0]).toMatchObject({lines:7,occupied:0,amount:"0.0000",corrections:2,retained:1}); expect(await commissions("booking-retained")).toBe(7);expect((await db.query("SELECT array_agg(recognized_on::text ORDER BY source_revision) dates FROM booking.nightly_revenue_evidence evidence JOIN booking.guest_bookings booking ON booking.id=evidence.guest_booking_id WHERE booking.source_booking_id=$1 AND economic_event='correction'",[`channex:${P}:booking-retained`])).rows[0].dates).toEqual(["2026-10-04","2026-10-05"]);
    await job("booking-ambiguous-fee","ambiguous-create",false,revision("ambiguous-create","booking-ambiguous-fee","BookingCom",2));expect((await run()).succeeded).toBe(1);const ambiguous=revision("ambiguous-cancel","booking-ambiguous-fee","BookingCom",0);ambiguous.attributes.status="cancelled";Object.assign(ambiguous.attributes,{services:[{type:"Cancellation Fee",name:"Cancellation Fee",total_price:"50.00"}]});await job("booking-ambiguous-fee","ambiguous-cancel",false,ambiguous,1);expect((await run()).deadLettered).toBe(1);expect((await db.query("SELECT lifecycle_status FROM booking.guest_bookings WHERE source_booking_id=$1",[`channex:${P}:booking-ambiguous-fee`])).rows[0].lifecycle_status).toBe("confirmed");expect((await revenue("booking-ambiguous-fee")).rows[0]).toMatchObject({lines:4,occupied:4,amount:"240.0000",retained:0});
    await db.query("INSERT INTO pms.inventory_days(property_id,room_type_id,stay_date,total_count,available_count,calendar_revision,effective_sellable_limit_count,inventory_revision,generated_sellable_limit_count,generated_source_revision,channel_source_revision,manual_source_revision,block_source_revision,booking_source_revision) SELECT $1,room_type_id,day,100,100,1,100,1,100,1,0,0,0,0 FROM pms.channel_room_type_mappings CROSS JOIN generate_series('2026-10-01'::date,'2026-10-31'::date,'1 day') day WHERE property_id=$1 AND external_room_type_id='provider-room'",[P]);const large=revision("large-revision","booking-large","Agoda",20);Object.assign(large.attributes,{arrival_date:"2026-09-10",departure_date:"2026-10-31",amount:"61200.00"});const largeDays=Object.fromEntries(Array.from({length:51},(_,index)=>{const date=new Date(Date.UTC(2026,8,10+index));return[date.toISOString().slice(0,10),"60.00"]}));large.attributes.rooms.forEach(room=>Object.assign(room,{days:largeDays}));await job("booking-large","large-revision",false,large);expect(await run()).toEqual({succeeded:1,retryScheduled:0,deadLettered:0});expect((await db.query("SELECT count(*)::int lines,count(DISTINCT source_revision)::int revisions FROM booking.nightly_revenue_evidence evidence JOIN booking.guest_bookings booking ON booking.id=evidence.guest_booking_id WHERE booking.source_booking_id=$1",[`channex:${P}:booking-large`])).rows[0]).toEqual({lines:1020,revisions:2});

    owns=false;const frozen=await job("booking-frozen","rev-frozen",false,revision("rev-frozen","booking-frozen","Agoda"),1);expect((await run()).deadLettered).toBe(1);owns=true;expect((await db.query("SELECT status,(SELECT count(*)::int FROM platform.dead_letter_events WHERE job_id=job.id) dead FROM platform.jobs job WHERE id=$1",[frozen])).rows[0]).toEqual({status:"dead_lettered",dead:1});
    await db.query("INSERT INTO platform.jobs(job_key,queue_name,job_type,tenant_scope,resource_product,resource_type,resource_id,payload) VALUES($1,'pms.channex.webhooks','channex.ingest-booking','external','pms','channel_booking','malformed','{}')",[`vay-1189:${++sequence}`]);expect((await run()).deadLettered).toBe(1);
    const missing=revision("missing-rooms","booking-missing","Agoda");Reflect.deleteProperty(missing.attributes,"rooms");await job("booking-missing","missing-rooms",false,missing,1);expect((await run()).deadLettered).toBe(1);const bad=revision("bad-occupancy","booking-bad","Agoda");bad.attributes.rooms[0]!.occupancy.adults=-1;await job("booking-bad","bad-occupancy",false,bad,1);expect((await run()).deadLettered).toBe(1);const empty=revision("multi-empty","booking-multi-empty","Agoda",2);Object.assign(empty.attributes,{occupancy:{adults:2,children:0}});empty.attributes.rooms.forEach(room=>Object.assign(room,{occupancy:{}}));await job("booking-multi-empty","multi-empty",false,empty,1);expect((await run()).deadLettered).toBe(1);const partialRoom=revision("multi-partial","booking-multi-partial","Agoda",2);Object.assign(partialRoom.attributes,{occupancy:{adults:2,children:0}});Object.assign(partialRoom.attributes.rooms[1]!,{occupancy:{children:0}});await job("booking-multi-partial","multi-partial",false,partialRoom,1);expect((await run()).deadLettered).toBe(1);const ignored=revision("ignored-cancel","booking-ignored","Agoda",0);ignored.attributes.status="cancelled";ignored.attributes.inserted_at="2026-08-20T12:00:00.500000Z";const ignoredJob=await job("booking-ignored","ignored-cancel",false,ignored);expect((await run()).succeeded).toBe(1);const olderCreate=revision("older-create","booking-ignored","Agoda");olderCreate.attributes.inserted_at="2026-08-20T12:00:00.400000Z";const olderJob=await job("booking-ignored","older-create",false,olderCreate);expect((await run()).succeeded).toBe(1);expect((await db.query("SELECT (SELECT count(*)::int FROM booking.guest_bookings WHERE source_booking_id=$3) bookings,cancel.job_metadata->'handledRevisions'->'ignored-cancel'->>'outcome' cancel_outcome,older.job_metadata->'handledRevisions'->'older-create'->>'outcome' older_outcome,(SELECT authoritative_revision_id FROM pms.channel_booking_revision_tombstones WHERE connection_id=$4 AND external_booking_id='booking-ignored' AND resolved_at IS NULL) watermark FROM platform.jobs cancel JOIN platform.jobs older ON older.id=$2 WHERE cancel.id=$1",[ignoredJob,olderJob,`channex:${P}:booking-ignored`,C])).rows[0]).toEqual({bookings:0,cancel_outcome:"ignored",older_outcome:"stale",watermark:"ignored-cancel"});const newerCreate=revision("newer-create","booking-ignored","Agoda");newerCreate.attributes.inserted_at="2026-08-20T12:00:00.600000Z";await job("booking-ignored","newer-create",false,newerCreate);expect((await run()).succeeded).toBe(1);expect((await db.query("SELECT (SELECT count(*)::int FROM booking.guest_bookings WHERE source_booking_id=$2) bookings,(SELECT resolved_at IS NOT NULL FROM pms.channel_booking_revision_tombstones WHERE connection_id=$1 AND external_booking_id='booking-ignored') resolved",[C,`channex:${P}:booking-ignored`])).rows[0]).toEqual({bookings:1,resolved:true});
    feed=[revision("lease-revision","booking-lease","BookingCom")];const leaseJob=await job("booking-lease","lease-revision",true,feed[0]!);let entered!:()=>void,release!:()=>void;const enteredP=new Promise<void>(resolve=>{entered=resolve}),releaseP=new Promise<void>(resolve=>{release=resolve}),held:typeof fetch=async(input,init)=>{if((init?.method??"GET")==="GET"){entered();await releaseP}return fetcher(input,init)},loser=runWith(held,"stale-worker");await enteredP;await db.query("UPDATE platform.jobs SET locked_at=now()-interval '6 minutes' WHERE id=$1",[leaseJob]);expect((await runWith(fetcher,"winner")).succeeded).toBe(1);release();await expect(loser).rejects.toThrow("lease_lost");expect((await db.query("SELECT array_agg(status ORDER BY attempt_number) statuses FROM platform.job_attempts WHERE job_id=$1",[leaseJob])).rows[0].statuses).toEqual(["timed_out","succeeded"]);
    const expired=await job("booking-expired","expired-revision",false,revision("expired-revision","booking-expired","Agoda"),1);await db.query("UPDATE platform.jobs SET status='running',attempts_count=1,locked_at=now()-interval '6 minutes',locked_by='gone' WHERE id=$1",[expired]);await db.query("INSERT INTO platform.job_attempts(job_id,attempt_number,status,worker_id) VALUES($1,1,'running','gone')",[expired]);expect((await run()).deadLettered).toBe(1);expect((await db.query("SELECT status,job_metadata->>'lastErrorCode' code,(SELECT count(*)::int FROM platform.product_audit_events WHERE job_id=job.id AND redacted_payload->>'failureCode'='worker_lease_expired') audits FROM platform.jobs job WHERE id=$1",[expired])).rows[0]).toEqual({status:"dead_lettered",code:"worker_lease_expired",audits:1});const abort=new AbortController();abort.abort();expect(await runWith(fetcher,"shutdown",abort.signal)).toEqual({succeeded:0,retryScheduled:0,deadLettered:0});
    await db.query("CREATE FUNCTION pms.vay1189_fail() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'forced rollback guest@example.test';END$$;CREATE TRIGGER vay1189_fail BEFORE INSERT ON pms.channel_booking_mappings FOR EACH ROW EXECUTE FUNCTION pms.vay1189_fail()");
    const evidenceBeforeRollback=(await db.query("SELECT count(*)::int count FROM booking.nightly_revenue_evidence WHERE property_id=$1",[P])).rows[0].count,rollback=await job("booking-rollback","rev-rollback",false,revision("rev-rollback","booking-rollback","Airbnb"));expect((await run()).retryScheduled).toBe(1);expect((await db.query("SELECT count(*)::int count FROM booking.guest_bookings WHERE source_booking_id=$1",[`channex:${P}:booking-rollback`])).rows[0].count).toBe(0);expect((await db.query("SELECT count(*)::int count FROM booking.nightly_revenue_evidence WHERE property_id=$1",[P])).rows[0].count).toBe(evidenceBeforeRollback);
    await db.query("DROP TRIGGER vay1189_fail ON pms.channel_booking_mappings;DROP FUNCTION pms.vay1189_fail()");await db.query("UPDATE platform.jobs SET run_after=now() WHERE id=$1",[rollback]);expect((await run()).succeeded).toBe(1);
    const evidence=await db.query("SELECT bool_or(redacted_payload::text LIKE '%BookingCom%' OR redacted_payload::text LIKE '%example.test%' OR redacted_payload::text LIKE '%changed@example.test%') leaked FROM platform.product_audit_events WHERE redacted_payload->>'propertyId'=$1",[P]);expect(evidence.rows[0].leaked).toBe(false);expect((await db.query("SELECT status FROM platform.jobs WHERE resource_id='malformed'")).rows[0].status).toBe("dead_lettered");expect(calls.some(value=>value.includes("/ack"))).toBe(true);
  },60_000);

  it("keeps initial Airbnb amounts unverified across modification, cancellation and replay",async()=>{
    const missing=revision("airbnb-no-amount","airbnb-no-amount","Airbnb");Reflect.deleteProperty(missing.attributes,"amount");await job("airbnb-no-amount","airbnb-no-amount",false,missing,1);expect((await run()).deadLettered).toBe(1);expect((await db.query("SELECT count(*)::int n FROM booking.guest_bookings WHERE source_booking_id=$1",[`channex:${P}:airbnb-no-amount`])).rows[0].n).toBe(0);
    const initial=revision("airbnb-initial","airbnb-money","Airbnb");
    const initialJob=await job("airbnb-money","airbnb-initial",false,initial);
    expect((await run()).succeeded).toBe(1);
    const money=async()=> (await db.query("SELECT id,total_amount::text total,balance_amount::text balance,booking_metadata->>'airbnbMoneyStatus' status,booking_metadata->'airbnbProviderAmount' provider FROM booking.guest_bookings WHERE source_booking_id=$1",[`channex:${P}:airbnb-money`])).rows[0];
    const first=await money();expect(first).toMatchObject({total:"120.00",balance:"120.00",status:"unverified",provider:{amount:"120.00",amountBasis:null,revisionId:"airbnb-initial"}});
    expect((await revenue("airbnb-money")).rows[0]).toMatchObject({lines:2,occupied:2,amount:null,exact:false});
    expect((await db.query("SELECT count(*)::int n FROM finance.ota_commission_evidence WHERE guest_booking_id=$1 AND gross_room_amount IS NULL",[first.id])).rows[0].n).toBe(2);
    const noCoordinator=revision("airbnb-no-coordinator","airbnb-money","Airbnb");noCoordinator.attributes.status="modified";const noCoordinatorJob=await job("airbnb-money","airbnb-no-coordinator",false,noCoordinator,1);expect((await runChannexBookingJobs(URL!,{apiBaseUrl:"https://app.channex.io",apiKey:"secret",ownsMutation:()=>owns,fetch:fetcher,workerId:"no-finance",limit:1,applyAirbnbAlterations:true})).deadLettered).toBe(1);expect((await db.query("SELECT job_metadata->>'lastErrorCode' code FROM platform.jobs WHERE id=$1",[noCoordinatorJob])).rows[0].code).toBe("alteration_finance_settings_required");expect((await money()).provider.revisionId).toBe("airbnb-initial");
    const wrongCurrency=revision("airbnb-wrong-currency","airbnb-money","Airbnb");wrongCurrency.attributes.status="modified";wrongCurrency.attributes.currency="USD";const currencyJob=await job("airbnb-money","airbnb-wrong-currency",false,wrongCurrency,1);expect((await run()).deadLettered).toBe(1);expect((await db.query("SELECT job_metadata->>'lastErrorCode' code FROM platform.jobs WHERE id=$1",[currencyJob])).rows[0].code).toBe("alteration_finance_currency_mismatch");expect((await money()).provider.currency).toBe("EUR");
    const modified=revision("airbnb-modified","airbnb-money","Airbnb");modified.attributes.status="modified";modified.attributes.amount="180.00";modified.attributes.rooms[0]!.days={"2026-09-01":"90.00","2026-09-02":"90.00"};
    await job("airbnb-money","airbnb-modified",false,modified);expect((await run()).succeeded).toBe(1);
    expect(await money()).toMatchObject({total:"120.00",balance:"120.00",status:"unverified",provider:{amount:"180.00",revisionId:"airbnb-modified"}});
    const canceled=revision("airbnb-canceled","airbnb-money","Airbnb",0);canceled.attributes.status="cancelled";Reflect.deleteProperty(canceled.attributes,"amount");const canceledJob=await job("airbnb-money","airbnb-canceled",false,canceled);expect((await run()).succeeded).toBe(1);
    expect(await money()).toMatchObject({total:"120.00",balance:"120.00",status:"unverified",provider:{amount:null,revisionId:"airbnb-canceled"}});
    expect((await revenue("airbnb-money")).rows[0]).toMatchObject({lines:4,occupied:0,amount:null,exact:false});
    await db.query("UPDATE platform.jobs SET status='pending',finished_at=NULL,run_after=now() WHERE id=ANY($1::uuid[])",[[initialJob,canceledJob]]);expect((await run()).succeeded).toBe(1);expect((await run()).succeeded).toBe(1);
    expect((await revenue("airbnb-money")).rows[0].lines).toBe(4);expect((await money()).provider.revisionId).toBe("airbnb-canceled");
  });

  it("keeps legacy unsnapshotted Booking.com corrections processable",async()=>{
    const first=revision("legacy-initial","booking-legacy","BookingCom");
    await job("booking-legacy","legacy-initial",false,first);
    expect((await run()).succeeded).toBe(1);
    const booking=(await db.query<{id:string}>("SELECT id::text FROM booking.guest_bookings WHERE source_booking_id=$1",[`channex:${P}:booking-legacy`])).rows[0]!.id;
    const client=await db.connect();
    try { await client.query("BEGIN"); await client.query("SET LOCAL session_replication_role=replica"); await client.query("DELETE FROM finance.ota_commission_evidence WHERE guest_booking_id=$1",[booking]); await client.query("COMMIT"); }
    catch(error){await client.query("ROLLBACK");throw error;}
    finally{client.release();}
    const modified=revision("legacy-modified","booking-legacy","BookingCom");
    modified.attributes.status="modified";
    modified.attributes.rooms[0]!.days={"2026-09-01":"70.00","2026-09-02":"50.00"};
    await job("booking-legacy","legacy-modified",false,modified);
    expect((await run()).succeeded).toBe(1);
    expect((await revenue("booking-legacy")).rows[0]).toMatchObject({lines:4,occupied:2,amount:"120.0000"});
    expect(await commissions("booking-legacy")).toBe(0);
  });

  // VAY-2420: staff edit the booker through the guest record; a revision writes only what the channel changed.
  it("keeps a staff edit of the booker until the channel itself changes that detail",async()=>{
    const send=async(id:string,customer:Record<string,string>,rooms=1,status="modified")=>{const value=revision(id,"booking-staff","BookingCom",rooms);value.attributes.status=status;value.attributes.customer={name:"Ada",surname:"Guest",...customer} as typeof value.attributes.customer;await job("booking-staff",id,false,value);expect((await run()).succeeded).toBe(1);};
    const edit=(firstName:string,email:string)=>db.query("UPDATE booking.booking_guests SET first_name=$2,email=$3 WHERE guest_role='booker' AND guest_booking_id=(SELECT id FROM booking.guest_bookings WHERE source_booking_id=$1)",[`channex:${P}:booking-staff`,firstName,email]);
    const booker=async()=>(await db.query("SELECT first_name,last_name,email,phone FROM booking.booking_guests guest JOIN booking.guest_bookings booking ON booking.id=guest.guest_booking_id WHERE booking.source_booking_id=$1 AND guest.guest_role='booker'",[`channex:${P}:booking-staff`])).rows[0];
    await send("staff-1",{mail:"guest@example.test",phone:"+100"},2,"new");
    await edit("Adele","adele@example.test");
    // The same customer again, with one room fewer, leaves the staff edit.
    await send("staff-2",{mail:"guest@example.test",phone:"+100"});
    expect(await booker()).toEqual({first_name:"Adele",last_name:"Guest",email:"adele@example.test",phone:"+100"});
    // The guest changes their phone, then their email, on Booking.com: only that detail follows.
    await send("staff-3",{mail:"guest@example.test",phone:"+200"});
    expect(await booker()).toEqual({first_name:"Adele",last_name:"Guest",email:"adele@example.test",phone:"+200"});
    await send("staff-4",{mail:"new@example.test",phone:"+200"});
    expect(await booker()).toEqual({first_name:"Adele",last_name:"Guest",email:"new@example.test",phone:"+200"});
    // What the channel last sent is kept as a hash, not the guest's details.
    expect(JSON.stringify((await db.query("SELECT mapping_metadata FROM pms.channel_booking_mappings WHERE property_id=$1 AND external_booking_id='booking-staff'",[P])).rows)).not.toMatch(/Ada|example\.test|\+[12]00/);
    // A booking imported before this has no record of its last import: it takes every sent detail once.
    await db.query("UPDATE pms.channel_booking_mappings SET mapping_metadata=mapping_metadata-'importedGuest' WHERE property_id=$1 AND external_booking_id='booking-staff'",[P]);
    await send("staff-5",{mail:"new@example.test",phone:"+200"});
    expect(await booker()).toEqual({first_name:"Ada",last_name:"Guest",email:"new@example.test",phone:"+200"});
    // A cancellation with an empty email and no phone keeps the staff edit and clears nothing.
    await edit("Adele","adele@example.test");
    await send("staff-6",{mail:""},0,"cancelled");
    expect(await booker()).toEqual({first_name:"Adele",last_name:"Guest",email:"adele@example.test",phone:"+200"});
  });

  // VAY-2577: what Booking.com and Airbnb send is stored and shown without an acceptance; Channex's mask never is.
  it("shows Booking.com and Airbnb contact at once and never stores Channex's *** mask",async()=>{
    const send=async(id:string,bookingId:string,source:string,customer:Record<string,string>,status="new")=>{const value=revision(id,bookingId,source);value.attributes.status=status;value.attributes.customer=customer as typeof value.attributes.customer;await job(bookingId,id,false,value);expect((await run()).succeeded).toBe(1);};
    const id=async(bookingId:string)=>(await db.query<{id:string}>("SELECT id::text FROM booking.guest_bookings WHERE source_booking_id=$1",[`channex:${P}:${bookingId}`])).rows[0]!.id;
    const stored=async(bookingId:string)=>(await db.query("SELECT email,phone FROM booking.booking_guests WHERE guest_booking_id=$1 AND guest_role='booker'",[await id(bookingId)])).rows[0];
    // What the PMS reservation shows (the property has no fixed-plan entitlement, so it is on commission).
    const pii=createTargetBookingGuestPiiPort({connectionString:URL!,max:1});
    const shown=async(guestBookingId:string)=>{const booker=(await pii.listGuestPiiForPmsOperations({propertyId:P,guestBookingId,canReadGuestContact:true}))!.primaryGuest!;return {email:booker.email,phone:booker.phone};};
    try{
      // Booking.com sends its masked address and, when the guest gave one, a phone.
      await send("contact-bcom-1","contact-bcom","BookingCom",{name:"Ada",surname:"Guest",mail:"ada.4x7k@guest.booking.com",phone:"+31 6 1234 5678"});
      expect(await shown(await id("contact-bcom"))).toEqual({email:"ada.4x7k@guest.booking.com",phone:"+31 6 1234 5678"});
      // Airbnb sends a phone and no email.
      await send("contact-airbnb-1","contact-airbnb","Airbnb",{name:"Bo",surname:"Guest",phone:"+44 20 7946 0000"});
      expect(await shown(await id("contact-airbnb"))).toEqual({email:null,phone:"+44 20 7946 0000"});
      // A revision read after Channex masked the booking ("***") keeps what was stored.
      await send("contact-bcom-2","contact-bcom","BookingCom",{name:"Ada",surname:"Guest",mail:"***",phone:"***"},"modified");
      expect(await stored("contact-bcom")).toEqual({email:"ada.4x7k@guest.booking.com",phone:"+31 6 1234 5678"});
      // A booking first read masked (Retry import of an acknowledged revision) stores no contact; a later real value fills it.
      await send("contact-masked-1","contact-masked","BookingCom",{name:"Cy",surname:"Guest",mail:"***",phone:"***"});
      expect(await stored("contact-masked")).toEqual({email:null,phone:null});
      await send("contact-masked-2","contact-masked","BookingCom",{name:"Cy",surname:"Guest",mail:"cy.9q2m@guest.booking.com",phone:"***"},"modified");
      expect(await stored("contact-masked")).toEqual({email:"cy.9q2m@guest.booking.com",phone:null});
      // A booking-page request has no channel: its stored contact stays hidden until the property accepts it.
      await fixture("INSERT INTO booking.guest_bookings(id,property_id,public_reference,lifecycle_status,check_in,check_out,currency) VALUES($1,$2,'VAY2577-REQUEST','pending_payment','2026-09-01','2026-09-03','EUR')",[REQUEST,P]);
      await fixture("INSERT INTO booking.booking_guests(guest_booking_id,guest_role,first_name,last_name,email,phone) VALUES($1,'booker','Di','Guest','di@example.test','+300')",[REQUEST]);
      expect(await shown(REQUEST)).toEqual({email:HIDDEN_GUEST_CONTACT,phone:HIDDEN_GUEST_CONTACT});
    }finally{await pii.close?.();}
  });

  // VAY-2368: OTA rooms take the first free unit of their type by the Assign button's rule.
  const UNIT={first:"11890000-0000-4000-8000-000000000011",second:"11890000-0000-4000-8000-000000000012",unverified:"11890000-0000-4000-8000-000000000013"};

  it("assigns a new OTA booking to the first verified free unit of its room type",async()=>{
    const type=(await db.query<{id:string}>("SELECT id::text FROM pms.room_types WHERE property_id=$1 AND name='Channel room'",[P])).rows[0]!.id;
    await fixture(`INSERT INTO pms.rooms(id,property_id,room_type_id,room_number,operational_label_status,sort_order)
      VALUES($2,$1,$5,'201','verified',1),($3,$1,$5,'202','verified',2),($4,$1,$5,'200','unverified',0)`,[P,UNIT.first,UNIT.second,UNIT.unverified,type]);
    await job("booking-auto","auto-create",false,stay(revision("auto-create","booking-auto","BookingCom"),"2026-09-10","2026-09-12"));
    expect(await run()).toEqual({succeeded:1,retryScheduled:0,deadLettered:0});
    expect(await units("booking-auto")).toEqual([{position:1,status:"assigned",room:"201",checkIn:"2026-09-10",auto:"true"}]);
  });

  it("keeps the auto-assigned unit through an alteration it still fits",async()=>{
    const moved=stay(revision("auto-move","booking-auto","BookingCom"),"2026-09-11","2026-09-13");moved.attributes.status="modified";
    await job("booking-auto","auto-move",false,moved);
    expect(await run()).toEqual({succeeded:1,retryScheduled:0,deadLettered:0});
    expect(await units("booking-auto")).toEqual([{position:1,status:"assigned",room:"201",checkIn:"2026-09-11",auto:"true"}]);
  });

  it("picks the next free unit when an alteration moves the stay onto a taken unit",async()=>{
    await job("booking-next","next-create",false,stay(revision("next-create","booking-next","BookingCom"),"2026-09-14","2026-09-16"));
    expect((await run()).succeeded).toBe(1);
    expect(await units("booking-next")).toEqual([{position:1,status:"assigned",room:"201",checkIn:"2026-09-14",auto:"true"}]);
    const clash=stay(revision("auto-clash","booking-auto","BookingCom"),"2026-09-14","2026-09-16");clash.attributes.status="modified";
    await job("booking-auto","auto-clash",false,clash);
    expect(await run()).toEqual({succeeded:1,retryScheduled:0,deadLettered:0});
    expect(await units("booking-auto")).toEqual([{position:1,status:"assigned",room:"202",checkIn:"2026-09-14",auto:"true"}]);
    expect(await units("booking-next")).toEqual([{position:1,status:"assigned",room:"201",checkIn:"2026-09-14",auto:"true"}]);
  });

  it("skips a blocked unit and leaves a room unassigned when no unit is free",async()=>{
    await fixture(`INSERT INTO pms.room_blocks(property_id,room_type_id,room_id,starts_on,ends_on,reason)
      SELECT $1,room_type_id,id,'2026-09-20','2026-09-20','Repairs' FROM pms.rooms WHERE id=$2`,[P,UNIT.first]);
    await job("booking-blocked","blocked-create",false,stay(revision("blocked-create","booking-blocked","BookingCom"),"2026-09-20","2026-09-22"));
    expect((await run()).succeeded).toBe(1);
    expect(await units("booking-blocked")).toEqual([{position:1,status:"assigned",room:"202",checkIn:"2026-09-20",auto:"true"}]);
    await job("booking-full","full-create",false,stay(revision("full-create","booking-full","BookingCom"),"2026-09-20","2026-09-22"));
    expect(await run()).toEqual({succeeded:1,retryScheduled:0,deadLettered:0});
    expect(await units("booking-full")).toEqual([{position:1,status:"pending",room:null,checkIn:"2026-09-20",auto:null}]);
  });

  it("gives each room of a two-room booking its own unit and frees both on cancellation",async()=>{
    await job("booking-pair","pair-create",false,stay(revision("pair-create","booking-pair","BookingCom",2),"2026-09-24","2026-09-26"));
    expect((await run()).succeeded).toBe(1);
    expect(await units("booking-pair")).toEqual([
      {position:1,status:"assigned",room:"201",checkIn:"2026-09-24",auto:"true"},
      {position:2,status:"assigned",room:"202",checkIn:"2026-09-24",auto:"true"},
    ]);
    const canceled=revision("pair-cancel","booking-pair","BookingCom",0);canceled.attributes.status="cancelled";
    await job("booking-pair","pair-cancel",false,canceled);
    expect((await run()).succeeded).toBe(1);
    expect((await units("booking-pair")).map(({status,room})=>[status,room])).toEqual([["canceled",null],["canceled",null]]);
  });

  // VAY-2665: a room the hotel chose (with the rearrangement, or by hand with the Move command: both
  // bump the version to reservation-vN and keep the auto mark) stays its choice, but the OTA's change
  // still applies: kept when the new stay fits the room, else another free unit plus an alert, and
  // refused only when no room of the type is free for the whole new stay.
  const roomType=async()=>(await db.query<{id:string}>("SELECT id::text FROM pms.room_types WHERE property_id=$1 AND name='Channel room'",[P])).rows[0]!.id;
  const choose=(bookingId:string,unit:string|null,version:string,position?:number)=>db.query(`UPDATE pms.operational_booking_assignments a SET room_id=COALESCE($2::uuid,a.room_id),
      assignment_payload=a.assignment_payload||jsonb_build_object('version',$3::text)
    FROM booking.guest_bookings b WHERE b.id=a.guest_booking_id AND b.source_booking_id=$1 AND ($4::int IS NULL OR a.position=$4::int)`,[`channex:${P}:${bookingId}`,unit,version,position??null]);
  const modify=async(bookingId:string,revisionId:string,checkIn:string,checkOut:string,maxAttempts=5,rooms=1)=>{const value=stay(revision(revisionId,bookingId,"BookingCom",rooms),checkIn,checkOut);value.attributes.status="modified";return {id:await job(bookingId,revisionId,false,value,maxAttempts),value};};
  const errorCode=async(id:string)=>(await db.query("SELECT job_metadata->>'lastErrorCode' code FROM platform.jobs WHERE id=$1",[id])).rows[0].code;
  const alerts=async(bookingId:string)=>(await db.query<{type:string}>("SELECT event_type AS type FROM pms.channel_operational_alerts WHERE property_id=$1 AND impact->>'bookingId'=$2 AND resolved_at IS NULL ORDER BY event_type",[P,bookingId])).rows.map(row=>row.type);
  const create=async(bookingId:string,checkIn:string,checkOut:string,rooms=1)=>{await job(bookingId,`${bookingId}-create`,false,stay(revision(`${bookingId}-create`,bookingId,"BookingCom",rooms),checkIn,checkOut));expect(await run()).toEqual({succeeded:1,retryScheduled:0,deadLettered:0});};

  it("keeps a room the hotel chose, by rearrangement or by hand, when the OTA's new nights still fit it",async()=>{
    // The rearrangement moved the room (Tiga, 2026-12-11).
    await create("booking-host","2026-09-27","2026-09-29");
    expect(await units("booking-host")).toEqual([{position:1,status:"assigned",room:"201",checkIn:"2026-09-27",auto:"true"}]);
    await choose("booking-host",UNIT.second,"reservation-v1");
    await modify("booking-host","host-move","2026-09-28","2026-09-30");
    expect(await run()).toEqual({succeeded:1,retryScheduled:0,deadLettered:0});
    expect(await units("booking-host")).toEqual([{position:1,status:"assigned",room:"202",checkIn:"2026-09-28",auto:null}]);
    expect(await alerts("booking-host")).toEqual([]);
    // A host moved the room with the Move command; the room stays the hotel's through later changes too.
    await create("booking-handpicked","2026-09-17","2026-09-18");
    await choose("booking-handpicked",UNIT.second,"reservation-v2");
    await modify("booking-handpicked","handpicked-longer","2026-09-17","2026-09-19");
    expect(await run()).toEqual({succeeded:1,retryScheduled:0,deadLettered:0});
    expect(await units("booking-handpicked")).toEqual([{position:1,status:"assigned",room:"202",checkIn:"2026-09-17",auto:null}]);
    await modify("booking-handpicked","handpicked-again","2026-09-16","2026-09-19");
    expect(await run()).toEqual({succeeded:1,retryScheduled:0,deadLettered:0});
    expect(await units("booking-handpicked")).toEqual([{position:1,status:"assigned",room:"202",checkIn:"2026-09-16",auto:null}]);
    expect(await alerts("booking-handpicked")).toEqual([]);
  });

  it("moves a chosen room the new nights don't fit to another free unit, with an alert that waits for the hotel",async()=>{
    await create("booking-chosen","2026-09-08","2026-09-09");
    await choose("booking-chosen",UNIT.second,"reservation-v2");
    // The chosen room is blocked on a new night.
    await fixture(`INSERT INTO pms.room_blocks(property_id,room_type_id,room_id,starts_on,ends_on,reason)
      SELECT $1,room_type_id,id,'2026-09-09','2026-09-09','Repairs' FROM pms.rooms WHERE id=$2`,[P,UNIT.second]);
    await modify("booking-chosen","chosen-longer","2026-09-08","2026-09-10");
    expect(await run()).toEqual({succeeded:1,retryScheduled:0,deadLettered:0});
    expect(await units("booking-chosen")).toEqual([{position:1,status:"assigned",room:"201",checkIn:"2026-09-08",auto:"true"}]);
    expect(await alerts("booking-chosen")).toEqual(["booking_room_changed"]);
    // A later change doesn't close it: only the hotel's "Mark as seen" does.
    await modify("booking-chosen","chosen-again","2026-09-08","2026-09-11");
    expect(await run()).toEqual({succeeded:1,retryScheduled:0,deadLettered:0});
    expect(await units("booking-chosen")).toEqual([{position:1,status:"assigned",room:"201",checkIn:"2026-09-08",auto:"true"}]);
    expect(await alerts("booking-chosen")).toEqual(["booking_room_changed"]);
  });

  it("refuses the change, with an alert, when no room of the type is left for the new nights",async()=>{
    // One night with as many rooms of the type as are already taken.
    await create("booking-taken","2026-09-13","2026-09-14");
    await fixture(`UPDATE pms.inventory_days SET total_count=assigned_count+blocked_count,generated_sellable_limit_count=assigned_count+blocked_count,
        channel_sellable_limit_count=NULL,manual_sellable_limit_count=NULL,effective_sellable_limit_count=assigned_count+blocked_count,available_count=0
      WHERE property_id=$1 AND stay_date='2026-09-13' AND room_type_id=$2`,[P,await roomType()]);
    await create("booking-squeezed","2026-09-11","2026-09-13");
    await choose("booking-squeezed",UNIT.second,"reservation-v3");
    const before=await units("booking-squeezed");
    const refused=await modify("booking-squeezed","squeezed-longer","2026-09-11","2026-09-14",1);
    expect(await run()).toEqual({succeeded:0,retryScheduled:0,deadLettered:1});
    expect(await errorCode(refused.id)).toBe("operational_inventory_unavailable");
    expect(await units("booking-squeezed")).toEqual(before);
    expect(await alerts("booking-squeezed")).toEqual(["booking_not_imported"]);
  });

  it("refuses the change when no single room of the type is free for the whole new stay, though the counts fit",async()=>{
    await create("booking-split","2026-09-22","2026-09-23");
    await choose("booking-split",UNIT.second,"reservation-v1");
    // Each room is taken on the new night by another guest.
    await create("booking-split-other-1","2026-09-23","2026-09-24");
    await create("booking-split-other-2","2026-09-23","2026-09-24");
    expect([...await units("booking-split-other-1"),...await units("booking-split-other-2")].map(unit=>unit.room).sort()).toEqual(["201","202"]);
    const before=await units("booking-split");
    const refused=await modify("booking-split","split-longer","2026-09-22","2026-09-24",1);
    expect(await run()).toEqual({succeeded:0,retryScheduled:0,deadLettered:1});
    expect(await errorCode(refused.id)).toBe("operational_inventory_unavailable");
    expect(await units("booking-split")).toEqual(before);
    expect(await alerts("booking-split")).toEqual(["booking_not_imported"]);
  });

  it("keeps a chosen room on a closed night: the closed night is the type's, not the room's",async()=>{
    await create("booking-closed","2026-09-25","2026-09-26");
    await choose("booking-closed",UNIT.second,"reservation-v1");
    await fixture("UPDATE pms.inventory_days SET status='closed',available_count=0 WHERE property_id=$1 AND stay_date='2026-09-26' AND room_type_id=$2",[P,await roomType()]);
    await modify("booking-closed","closed-longer","2026-09-25","2026-09-27");
    expect(await run()).toEqual({succeeded:1,retryScheduled:0,deadLettered:0});
    expect(await units("booking-closed")).toEqual([{position:1,status:"assigned",room:"202",checkIn:"2026-09-25",auto:null}]);
    expect(await alerts("booking-closed")).toEqual(["booking_on_closed_night"]);
    // A chosen room another guest holds moves to a room no one holds, closed night or not.
    await create("booking-closed-move","2026-09-24","2026-09-25");
    await choose("booking-closed-move",UNIT.second,"reservation-v1");
    await modify("booking-closed-move","closed-move-longer","2026-09-24","2026-09-27");
    expect(await run()).toEqual({succeeded:1,retryScheduled:0,deadLettered:0});
    expect(await units("booking-closed-move")).toEqual([{position:1,status:"assigned",room:"201",checkIn:"2026-09-24",auto:"true"}]);
    expect(await alerts("booking-closed-move")).toEqual(["booking_on_closed_night","booking_room_changed"]);
  });

  it("leaves the chosen room of a two-room booking alone when the OTA changes only the other room",async()=>{
    await create("booking-two","2026-09-19","2026-09-20",2);
    expect((await units("booking-two")).map(unit=>unit.room)).toEqual(["201","202"]);
    await choose("booking-two",null,"reservation-v1",2);
    const changed=stay(revision("two-adults","booking-two","BookingCom",2),"2026-09-19","2026-09-20");changed.attributes.status="modified";changed.attributes.rooms[0]!.occupancy.adults=2;
    await job("booking-two","two-adults",false,changed);
    expect(await run()).toEqual({succeeded:1,retryScheduled:0,deadLettered:0});
    expect(await units("booking-two")).toEqual([
      {position:1,status:"assigned",room:"201",checkIn:"2026-09-19",auto:"true"},
      {position:2,status:"assigned",room:"202",checkIn:"2026-09-19",auto:null},
    ]);
    expect(await alerts("booking-two")).toEqual([]);
  });

  it("still refuses a change to a room the hotel moved to another room type, or a guest already checked in",async()=>{
    const upgrade="11890000-0000-4000-8000-000000000014";
    await fixture(`INSERT INTO pms.rooms(id,property_id,room_type_id,room_number,operational_label_status,sort_order) VALUES($2,$1,$3,'301','verified',3)`,[P,upgrade,T]);
    await create("booking-upgraded","2026-09-02","2026-09-03");
    // As the Move command does for another room type: the plan goes, the version moves on.
    await fixture(`UPDATE pms.operational_booking_assignments a SET room_id=$2,room_type_id=$3,rate_plan_id=NULL,assignment_payload=a.assignment_payload||'{"version":"reservation-v1"}'::jsonb
      FROM booking.guest_bookings b WHERE b.id=a.guest_booking_id AND b.source_booking_id=$1`,[`channex:${P}:booking-upgraded`,upgrade,T]);
    const upgraded=await units("booking-upgraded");
    const refused=await modify("booking-upgraded","upgraded-longer","2026-09-02","2026-09-04");
    expect(await run()).toEqual({succeeded:0,retryScheduled:0,deadLettered:1});
    expect(await errorCode(refused.id)).toBe("operational_assignment_conflict");
    expect(await units("booking-upgraded")).toEqual(upgraded);
    await create("booking-arrived","2026-09-04","2026-09-05");
    await fixture("UPDATE pms.operational_booking_assignments a SET assignment_status='checked_in' FROM booking.guest_bookings b WHERE b.id=a.guest_booking_id AND b.source_booking_id=$1",[`channex:${P}:booking-arrived`]);
    const arrived=await units("booking-arrived");
    const late=await modify("booking-arrived","arrived-longer","2026-09-04","2026-09-06");
    expect(await run()).toEqual({succeeded:0,retryScheduled:0,deadLettered:1});
    expect(await errorCode(late.id)).toBe("operational_assignment_conflict");
    expect(await units("booking-arrived")).toEqual(arrived);
  });

  it("VAY-2647: a change without a rate plan keeps the plan of the room it holds; a new booking, another room type or room count without one stays refused",async()=>{
    const source=`channex:${P}:booking-2647`,lastError=async(id:string)=>(await db.query("SELECT job_metadata->>'lastErrorCode' code FROM platform.jobs WHERE id=$1",[id])).rows[0].code,noPlan=(value:ReturnType<typeof revision>)=>{for(const room of value.attributes.rooms)Object.assign(room,{rate_plan_id:null});value.attributes.status="modified";return value;};
    const held=async()=>(await db.query("SELECT a.position,a.room_type_id::text \"roomType\",a.rate_plan_id::text plan,a.room_id::text room,a.assignment_status status,a.assignment_payload->'channexStay' stay FROM pms.operational_booking_assignments a JOIN booking.guest_bookings b ON b.id=a.guest_booking_id WHERE b.source_booking_id=$1 ORDER BY a.position",[source])).rows;
    const original=stay(revision("2647-original","booking-2647","BookingCom"),"2026-09-05","2026-09-07"),originalJob=await job("booking-2647","2647-original",false,original);expect((await run()).succeeded).toBe(1);
    // A revision handled before this change still parses to the same fingerprint, so a retry of it can't conflict.
    expect((await db.query("SELECT job_metadata->'handledRevisions'->'2647-original'->>'fingerprint' fingerprint FROM platform.jobs WHERE id=$1",[originalJob])).rows[0].fingerprint).toBe(v3Fingerprint(original));
    const before=await held();expect(before).toHaveLength(1);expect(before[0].stay.externalRatePlanId).toBe("provider-rate");expect(before[0].plan).not.toBeNull();
    // Booking.com changes the booking after the rate remap: same room type and stay, no rate plan, a new total.
    const changed=noPlan(stay(revision("2647-changed","booking-2647","BookingCom"),"2026-09-05","2026-09-07"));changed.attributes.amount="138.00";await job("booking-2647","2647-changed",false,changed,1);
    expect(await run()).toEqual({succeeded:1,retryScheduled:0,deadLettered:0});
    expect((await db.query("SELECT b.total_amount::text total,(SELECT array_agg(DISTINCT external_revision_id) FROM pms.channel_booking_mappings WHERE guest_booking_id=b.id AND sync_status='active') revisions FROM booking.guest_bookings b WHERE b.source_booking_id=$1",[source])).rows[0]).toEqual({total:"138.00",revisions:["2647-changed"]});
    expect(await held()).toEqual(before);
    // A change that moves the room to another room type without a plan stays refused, and the booking keeps its room.
    const moved=noPlan(stay(revision("2647-moved","booking-2647","BookingCom"),"2026-09-05","2026-09-07"));moved.attributes.rooms[0]!.room_type_id="provider-room-next";const movedJob=await job("booking-2647","2647-moved",false,moved,1);
    expect(await run()).toEqual({succeeded:0,retryScheduled:0,deadLettered:1});expect(await lastError(movedJob)).toBe("invalid_room_revision");expect(await held()).toEqual(before);
    // A room already checked in still takes the change.
    const total=async()=>(await db.query("SELECT total_amount::text total FROM booking.guest_bookings WHERE source_booking_id=$1",[source])).rows[0].total;
    await fixture("UPDATE pms.operational_booking_assignments a SET assignment_status='checked_in' FROM booking.guest_bookings b WHERE b.id=a.guest_booking_id AND b.source_booking_id=$1",[source]);
    const late=noPlan(stay(revision("2647-late","booking-2647","BookingCom"),"2026-09-05","2026-09-07"));late.attributes.amount="150.00";await job("booking-2647","2647-late",false,late,1);
    expect(await run()).toEqual({succeeded:1,retryScheduled:0,deadLettered:0});expect(await total()).toBe("150.00");
    // Rooms pair with the rooms the booking holds one to one, so a change that adds a room without plans stays refused.
    const grown=noPlan(stay(revision("2647-grown","booking-2647","BookingCom",2),"2026-09-05","2026-09-07"));const grownJob=await job("booking-2647","2647-grown",false,grown,1);
    expect(await run()).toEqual({succeeded:0,retryScheduled:0,deadLettered:1});expect(await lastError(grownJob)).toBe("invalid_room_revision");expect(await total()).toBe("150.00");
    // A new booking without a plan stays refused and creates nothing.
    const fresh=stay(revision("2647-new","booking-2647-new","BookingCom"),"2026-09-05","2026-09-07");for(const room of fresh.attributes.rooms)Object.assign(room,{rate_plan_id:null});const freshJob=await job("booking-2647-new","2647-new",false,fresh,1);
    expect(await run()).toEqual({succeeded:0,retryScheduled:0,deadLettered:1});expect(await lastError(freshJob)).toBe("invalid_room_revision");
    expect((await db.query("SELECT count(*)::int n FROM booking.guest_bookings WHERE source_booking_id=$1",[`channex:${P}:booking-2647-new`])).rows[0].n).toBe(0);
  });

  function stay(value:ReturnType<typeof revision>,checkIn:string,checkOut:string){const a=value.attributes;a.arrival_date=checkIn;a.departure_date=checkOut;const nights:string[]=[];for(const day=new Date(`${checkIn}T00:00:00Z`);day.toISOString().slice(0,10)<checkOut;day.setUTCDate(day.getUTCDate()+1))nights.push(day.toISOString().slice(0,10));for(const room of a.rooms)room.days=Object.fromEntries(nights.map(night=>[night,"60.00"])) as typeof room.days;return value;}
  async function units(bookingId:string){return (await db.query<{position:number;status:string;room:string|null;checkIn:string;auto:string|null}>(`SELECT a.position,a.assignment_status AS status,room.room_number AS room,a.check_in::text AS "checkIn",a.assignment_payload->>'autoAssigned' AS auto FROM pms.operational_booking_assignments a JOIN booking.guest_bookings b ON b.id=a.guest_booking_id LEFT JOIN pms.rooms room ON room.id=a.room_id WHERE b.source_booking_id=$1 ORDER BY a.position`,[`channex:${P}:${bookingId}`])).rows;}
  async function fixture(sql:string,params:unknown[]=[]){const client=await db.connect();try{await client.query("BEGIN");await client.query("SET LOCAL session_replication_role=replica");await client.query(sql,params);await client.query("COMMIT");}catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}}
  function run(){return runWith(fetcher,"vay-1189")}function runWith(request:typeof fetch,workerId:string,signal?:AbortSignal){return runChannexBookingJobs(URL!,{apiBaseUrl:"https://app.channex.io",apiKey:"secret",ownsMutation:()=>owns,fetch:request,workerId,limit:1,signal})}
  async function commissions(bookingId:string){return (await db.query<{n:number}>(`SELECT count(*)::int n FROM finance.ota_commission_evidence WHERE guest_booking_id=(SELECT id FROM booking.guest_bookings WHERE source_booking_id=$1)`,[`channex:${P}:${bookingId}`])).rows[0]!.n;}
  function revenue(bookingId:string){return db.query(`SELECT count(*)::int lines,SUM(occupied_room_nights)::int occupied,SUM(gross_room_amount)::text amount,bool_and(source_kind='ota') ota,bool_and(evidence_quality='exact') exact,count(*) FILTER(WHERE economic_event='correction')::int corrections,count(*) FILTER(WHERE economic_event='occupancy_adjustment')::int adjustments,count(*) FILTER(WHERE economic_event='retained_charge')::int retained,count(*) FILTER(WHERE economic_event='refund')::int refunds FROM booking.nightly_revenue_evidence evidence JOIN booking.guest_bookings booking ON booking.id=evidence.guest_booking_id WHERE booking.source_booking_id=$1`,[`channex:${P}:${bookingId}`])}
  async function job(bookingId:string,revisionId:string,pullRequired:boolean,value:Record<string,unknown>,maxAttempts=5){const row=await db.query<{id:string}>(`INSERT INTO platform.jobs(job_key,queue_name,job_type,tenant_scope,resource_product,resource_type,resource_id,correlation_id,max_attempts,payload)
    VALUES($1,'pms.channex.webhooks','channex.ingest-booking','external','pms','channel_booking',$2,'vay-1189',$3,$4) RETURNING id::text`,[`vay-1189:${++sequence}`,bookingId,maxAttempts,{propertyId:P,providerPropertyId:EXTERNAL,channelBookingId:bookingId,revision:revisionId,revisionSource:pullRequired?"webhook_hint":"revision_feed",pullRequired,rawPayload:pullRequired?{event:"booking"}:{event:"booking",payload:value}}]);return row.rows[0]!.id;}
  function revision(id:string|number,bookingId:string,source:string|null,rooms=1){return {id,type:"booking_revision",attributes:{property_id:EXTERNAL,booking_id:bookingId,status:"new",arrival_date:"2026-09-01",departure_date:"2026-09-03",amount:`${rooms*120}.00`,currency:"EUR",inserted_at:new Date(Date.UTC(2026,7,20,12,0,sequence)).toISOString(),...(source?{ota_name:source}:{}),customer:{name:"Ada",surname:"Guest",mail:"guest@example.test",phone:"+100"},rooms:Array.from({length:rooms},()=>({room_type_id:"provider-room",rate_plan_id:"provider-rate",occupancy:{adults:1,children:0},days:{"2026-09-01":"60.00","2026-09-02":"60.00"}}))}};}
  function v2Fingerprint(value:ReturnType<typeof revision>){const a=value.attributes,parsed={rooms:a.rooms.map(room=>({externalRoomTypeId:room.room_type_id,externalRatePlanId:room.rate_plan_id,checkIn:a.arrival_date,checkOut:a.departure_date,adults:room.occupancy.adults,children:room.occupancy.children})),id:String(value.id),semanticRevision:null,providerPropertyId:a.property_id,bookingId:a.booking_id,status:"confirmed",checkIn:a.arrival_date,checkOut:a.departure_date,adults:a.rooms.length,children:0,roomCount:a.rooms.length,currency:a.currency,amount:a.amount,providerSource:a.ota_name??null,channel:"agoda",hasCustomer:true,hasEmail:true,hasPhone:true,firstName:"Ada",lastName:"Guest",email:"guest@example.test",phone:"+100",insertedAt:`${a.inserted_at.slice(0,19)}.${a.inserted_at.slice(20,23).padEnd(6,"0")}Z`};return createHash("sha256").update(JSON.stringify(parsed)).digest("hex")}
  // The fingerprint the import stores today (version 3): the parsed revision with every field, in parse order.
  function v3Fingerprint(value:ReturnType<typeof revision>){const a=value.attributes,parsed={rooms:a.rooms.map(room=>({externalRoomTypeId:room.room_type_id,externalRatePlanId:room.rate_plan_id,checkIn:a.arrival_date,checkOut:a.departure_date,adults:room.occupancy.adults,children:room.occupancy.children,days:Object.fromEntries(Object.entries(room.days).sort(([x],[y])=>x.localeCompare(y)))})),id:String(value.id),semanticRevision:null,providerPropertyId:a.property_id,bookingId:a.booking_id,status:"confirmed",checkIn:a.arrival_date,checkOut:a.departure_date,adults:a.rooms.length,children:0,roomCount:a.rooms.length,currency:a.currency,amount:a.amount,retainedCharges:[],providerSource:a.ota_name??null,channel:"booking_com",hasCustomer:true,hasEmail:true,hasPhone:true,firstName:"Ada",lastName:"Guest",email:"guest@example.test",phone:"+100",insertedAt:`${a.inserted_at.slice(0,19)}.${a.inserted_at.slice(20,23).padEnd(6,"0")}Z`};return createHash("sha256").update(JSON.stringify(parsed)).digest("hex")}
  async function cleanup(){await db.query("BEGIN;SET LOCAL session_replication_role=replica");await clearChannexAssignmentFixture(db,P);await db.query(`DROP TRIGGER IF EXISTS vay1189_fail ON pms.channel_booking_mappings;DROP FUNCTION IF EXISTS pms.vay1189_fail();BEGIN;SET LOCAL session_replication_role=replica;DELETE FROM platform.product_audit_events WHERE redacted_payload->>'propertyId'='${P}' OR target_resource_id='malformed';DELETE FROM platform.dead_letter_events WHERE job_id IN(SELECT id FROM platform.jobs WHERE payload->>'propertyId'='${P}' OR job_key LIKE 'vay-1189:%');DELETE FROM platform.job_attempts WHERE job_id IN(SELECT id FROM platform.jobs WHERE payload->>'propertyId'='${P}' OR job_key LIKE 'vay-1189:%');DELETE FROM platform.jobs WHERE payload->>'propertyId'='${P}' OR job_key LIKE 'vay-1189:%';DELETE FROM pms.room_blocks WHERE property_id='${P}';DELETE FROM pms.channel_booking_revision_tombstones WHERE property_id='${P}';DELETE FROM pms.channel_booking_mappings WHERE property_id='${P}';DELETE FROM finance.ota_commission_evidence WHERE property_id='${P}';DELETE FROM booking.guest_bookings WHERE property_id='${P}';DELETE FROM pms.channel_connections WHERE property_id='${P}';DELETE FROM pms.channel_binding_claims WHERE property_id='${P}';DELETE FROM hotel_catalog.property_locations WHERE property_id='${P}';DELETE FROM hotel_catalog.properties WHERE id='${P}';COMMIT`);}
});
