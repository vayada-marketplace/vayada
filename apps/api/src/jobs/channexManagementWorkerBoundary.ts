import { createHash } from "node:crypto";
import type pg from "pg";
import {
  CHANNEX_MANAGEMENT_WORKER_ROLE,
  channexManagementWorkerPrivileges,
  optionalChannexAvailabilityBatchRelations,
  optionalChannexClaimedGrants,
  optionalChannexDeliveryRelations,
  optionalChannexReadGrants,
} from "./channexManagementWorkerPrivileges.js";

// Worker policy catalog with the VAY-2108 claimed scope (0519), and with the ongoing offer ARI
// delivery scope (0521), both checked on PG16 and PG17. This image lists the 0520 delivery tables
// in its privilege matrix, so it needs 0519 and 0520 (cloud job 6dc8de37 computed both values on
// that base); accepting both lets it start on either side of 0521, so it is released before 0521
// and stays a safe rollback target once 0521 ships. The third value is the same catalog with
// 0542's claimed-branch-first order on the claim and connection policies (VAY-2108, PG16 and PG17,
// cloud job bfd1c0c7); this image ships one release before 0542 so the rollback target accepts it.
// VAY-2565: the fourth adds 0561's worker policies on the batched availability tables (PG16 and
// PG17, cloud job 6c389231); this image ships one release before 0561 so the rollback target
// accepts it. Before 0561 the third still applies (0560 adds no policies).
const POLICY_DIGESTS = new Set([
  "f9a53a613884875be8387bfb59bf5772038eda202d0f213c32854585d247b7be",
  "4b14279a210c9f240ea9fefbc8c78dd3886dcccd5e42c1f7f67a436fe6685e3a",
  "ed4d1b523dba2945ac5af65932049a941f4f8ecd5e8699f2c03d270655dd1b11",
  "bf98e7082e664d9dbc757bc282d212ad2989ebe36a5785197f24c9e3ad40ceba",
  // VAY-2656: after 0580 (the parked D7b: plain provisioning on the claimed jobs branch and the
  // room-type mapping insert policy for self-serve claims), on top of 0561. Local PG17 probe, 2026-12-10.
  "1c5dfbc7295a78164988655b5dabd7f0bde8a0f722dc990169d179255346c157",
]);
// Shared trigger catalog over the privilege-matrix relations plus the pinned helpers: with 0519
// and 0520 (the delivery tables' guard triggers are attested through the matrix), and with 0521's
// delivery helper and sales reset trigger. Earlier catalogs are unreachable for this image, which
// refuses a database without the delivery tables (relation_missing). The third is the same catalog
// with 0543's delivery guard, which reads the active target version without FOR SHARE (VAY-2108,
// PG16 and PG17, cloud job d9a340f4); accepted one release before 0543 ships.
// VAY-2565: this image lists the 0560 batched availability tables, so their guard triggers join
// the catalog (fourth: with 0560), and 0561 adds its delivery helper and the attempts' wait
// trigger (fifth). PG16 and PG17, cloud job 6c389231, whose main-matrix catalog on the same
// database equalled the third value. This image refuses a database without 0560 (relation_missing).
// VAY-2656 (sixth): 0582's claim-source guard on pms.channel_binding_claims (trigger and function),
// on top of the fifth. Local PG16 and PG17 probe, 2026-12-11; accepted one release before 0582.
// VAY-2656 (seventh): the matrix now lists finance.bank_transfer_destinations, so its update guard
// (0151) joins the sixth. No migration. Local PG16 and PG17, 2026-12-12. Earlier catalogs are
// unreachable for this image: the guard has been there since 0151.
// VAY-2675 (eighth): 0587 changes the 0521 sales reset (pms.close_channex_offer_sales_on_version_move) so
// that a meals update in place of the same rate keeps sales as they were; on top of the seventh. Local PG16
// and PG17, 2026-12-15 (both the same). Accepted one release before 0587, so this image is its rollback target.
const CATALOG_DIGESTS = new Set([
  "64b538202053714d7a486cbdfd8940ce55a063db5618e6eef123859f9e0e1139",
  "3ffdd1b6dcb578a87c62bdcc7b04828fbaee45596cfaa1601a73f15f95f294bb",
  "8f32b0e5b5bc5829da64dddf148d7329583d95423478d3d9f9d4dff93c410c8d",
  "572e17666d673ce8f7f82eebef2e651182403ffafb2b885451695e09040dcb09",
  "48ec79e3b34ed5d3dbee7b568dae5d4fbedf2fabfd2affcb3ee1c45bc57eb9b2",
  "2daab0716c356cd1ff126dccb30478b23bfa604df7b93fd8b3e653d2b84b5b0c",
  "f27bbd773b6f717abe3d09a9d6ce9d5d11d8e86d7047e211224e0958c8c73561",
  "1517d21d65981325bb48f7632af765e3f48d13faf061e5c1a0f1801f909fbf2d",
]);
export const channexManagementWorkerFunctions = [
  "platform.channex_management_worker_scope(text,text,uuid)",
  "platform.channex_management_worker_source(text,text,uuid)",
  "platform.tenant_scope_key(text,uuid,uuid)",
  "platform.valid_tenant_scope(text,uuid,uuid)",
  "pms.claim_channex_external_rate(uuid,text,text,uuid,jsonb)",
  "pms.enqueue_restriction_ari(uuid,text)",
] as const;
// Reads tolerated beyond the privilege map: the pricing scope view, and the claimed scope's owner
// table (VAY-2108, 0519), whose read the claimed grant adds after 0519.
const toleratedReads = new Set([
  "booking.pricing_runtime_effective_property_scopes",
  "platform.channex_management_worker_claimed_operations",
]);
export async function assertChannexManagementWorkerBoundary(
  client: Pick<pg.Client, "query">,
  options: {
    allowMissingGrants?: boolean;
    propertyId?: string;
    connectionScope?: boolean;
    claimedScope?: boolean;
    /** VAY-2108 D3: ongoing offer delivery is on, so the delivery tables must be granted and
     * row-secured (migration D3a plus the platform's delivery grant). Off: they may still be
     * ungranted and without policies. */
    offerDelivery?: boolean;
    /** VAY-2565: batched availability is on for at least one hotel, so the batch tables must be
     * granted and row-secured (0561 plus the platform's grant). Off: they may still be ungranted
     * and without policies. */
    availabilityBatch?: boolean;
    /** VAY-2656: self-serve set-up is on, so the claimed room-type mapping insert (0580 plus the
     * platform's grant) must be granted. Off: it may still be ungranted. */
    selfServeProvisioning?: boolean;
  } = {},
): Promise<void> {
  const role = CHANNEX_MANAGEMENT_WORKER_ROLE;
  const fail = (code: string): never => {
    throw new Error(`channex_worker_${code}`);
  };
  const account = (
    await client.query(
      `SELECT oid, rolcanlogin AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolinherit OR rolbypassrls OR rolreplication) AS safe FROM pg_roles WHERE rolname=$1`,
      [role],
    )
  ).rows[0];
  if (!account?.safe) fail("role_unsafe");
  const unsafe = await client.query(
    `SELECT 1 FROM pg_auth_members WHERE member=$1 OR roleid=$1
    UNION ALL SELECT 1 FROM pg_shdepend WHERE refclassid='pg_authid'::regclass AND refobjid=$1 AND deptype='o'`,
    [account.oid],
  );
  if (unsafe.rowCount) fail("membership_or_owner");
  const settings = await client.query(
    `SELECT 1 FROM pg_db_role_setting,unnest(setconfig) setting
    WHERE setrole IN (0,$1) AND setdatabase IN (0,(SELECT oid FROM pg_database WHERE datname=current_database()))
      AND setting LIKE 'session_replication_role=%' AND setting<>'session_replication_role=origin'`,
    [account.oid],
  );
  if (
    settings.rowCount ||
    (await client.query("SHOW session_replication_role")).rows[0].session_replication_role !==
      "origin"
  )
    fail("trigger_bypass");
  const functions = await client.query(
    `WITH required(name) AS (SELECT unnest($2::text[])), resolved AS (
       SELECT required.name,to_regprocedure(required.name) AS oid FROM required)
     SELECT resolved.name,resolved.oid IS NOT NULL AS exists,
       EXISTS (SELECT 1 FROM pg_proc p CROSS JOIN LATERAL
         aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) acl
         WHERE p.oid=resolved.oid AND acl.grantee=$1 AND acl.privilege_type='EXECUTE') AS direct,
       EXISTS (SELECT 1 FROM pg_proc p CROSS JOIN LATERAL
         aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) acl
         WHERE p.oid=resolved.oid AND acl.grantee=0 AND acl.privilege_type='EXECUTE') AS public
     FROM resolved`,
    [account.oid, channexManagementWorkerFunctions],
  );
  if (functions.rows.some((row) => !row.exists || !row.direct || row.public))
    fail("function_access_missing");
  const ddl = await client.query(
    `SELECT 1 WHERE has_database_privilege($1,current_database(),'CREATE') OR has_database_privilege($1,current_database(),'TEMP')
    UNION ALL SELECT 1 FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND has_schema_privilege($1,oid,'CREATE')
    UNION ALL SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname NOT LIKE 'pg_%' AND n.nspname<>'information_schema' AND p.prosecdef AND has_function_privilege($1,p.oid,'EXECUTE')
    UNION ALL SELECT 1 FROM pg_parameter_acl WHERE has_parameter_privilege($1,parname,'SET') OR has_parameter_privilege($1,parname,'ALTER SYSTEM')
    UNION ALL SELECT 1 FROM pg_class WHERE relkind='S' AND (has_sequence_privilege($1,oid,'USAGE') OR has_sequence_privilege($1,oid,'SELECT') OR has_sequence_privilege($1,oid,'UPDATE'))`,
    [role],
  );
  if (ddl.rowCount) fail("ddl_function_or_sequence");
  const policyRows = (
    await client.query(
      `SELECT schemaname,tablename,policyname,permissive,roles::text,cmd,qual,with_check FROM pg_policies WHERE policyname LIKE 'channex_management_worker_%' ORDER BY schemaname,tablename,policyname`,
    )
  ).rows;
  // The drift codes carry the actual digest, so a re-pin can be read from the failure.
  const policyDigest = createHash("sha256").update(JSON.stringify(policyRows)).digest("hex");
  if (!POLICY_DIGESTS.has(policyDigest)) fail(`policy_drift:${policyDigest}`);
  const relations = (
    await client.query(
      `SELECT n.nspname||'.'||c.relname AS name,c.oid,c.relrowsecurity AS rls FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p','v','m','f') AND n.nspname NOT LIKE 'pg_%' AND n.nspname<>'information_schema'`,
    )
  ).rows;
  for (const name of Object.keys(channexManagementWorkerPrivileges))
    if (!relations.some((row) => row.name === name)) fail("relation_missing");
  const catalog = (
    await client.query(channexWorkerCatalogSql, [Object.keys(channexManagementWorkerPrivileges)])
  ).rows;
  const catalogDigest = createHash("sha256").update(JSON.stringify(catalog)).digest("hex");
  if (!CATALOG_DIGESTS.has(catalogDigest)) fail(`catalog_drift:${catalogDigest}`);
  const version = Number(
    (await client.query("SHOW server_version_num")).rows[0].server_version_num,
  );
  const kinds = [
    "SELECT",
    "INSERT",
    "UPDATE",
    "DELETE",
    "TRUNCATE",
    "REFERENCES",
    "TRIGGER",
    ...(version >= 170000 ? ["MAINTAIN"] : []),
  ];
  const tableGrants = (
    await client.query(
      `SELECT n.nspname||'.'||c.relname AS name,privilege,has_table_privilege($1,c.oid,privilege||' WITH GRANT OPTION') AS delegate FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace CROSS JOIN unnest($2::text[]) privilege WHERE c.relkind IN ('r','p','v','m','f') AND n.nspname NOT LIKE 'pg_%' AND n.nspname<>'information_schema' AND has_table_privilege($1,c.oid,privilege)`,
      [role, kinds],
    )
  ).rows;
  for (const row of tableGrants)
    if (
      row.delegate ||
      (channexManagementWorkerPrivileges[row.name]?.[row.privilege] !== true &&
        !(row.privilege === "SELECT" && toleratedReads.has(row.name)))
    )
      fail("table_privileges");
  const columnGrants = (
    await client.query(
      `SELECT n.nspname||'.'||c.relname AS name,a.attname,privilege,has_column_privilege($1,c.oid,a.attname,privilege||' WITH GRANT OPTION') AS delegate FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) privilege WHERE c.relkind IN ('r','p','v','m','f') AND n.nspname NOT LIKE 'pg_%' AND n.nspname<>'information_schema' AND a.attnum>0 AND NOT a.attisdropped AND has_column_privilege($1,c.oid,a.attname,privilege)`,
      [role],
    )
  ).rows;
  for (const row of columnGrants) {
    const grant = channexManagementWorkerPrivileges[row.name]?.[row.privilege];
    if (
      row.delegate ||
      !(
        grant === true ||
        (Array.isArray(grant) && grant.includes(row.attname)) ||
        (row.privilege === "SELECT" && toleratedReads.has(row.name))
      )
    )
      fail("column_privileges");
  }
  // VAY-2108: the claimed scope is exactly ARI plus published-offer provisioning. Its SELECT comes
  // from the platform's claimed grant, never the matrix (this preflight gates every next-api
  // start); without it the claimed helper grants nothing. The grant may land before an image asks
  // for claimedScope, so only an explicit claimedScope requires it.
  const readable = (
    await client.query(
      "SELECT has_table_privilege($1,'platform.channex_management_worker_claimed_operations','SELECT') AS ok",
      [role],
    )
  ).rows[0]?.ok;
  const claimed = readable
    ? (
        await client.query(
          "SELECT operation_type FROM platform.channex_management_worker_claimed_operations ORDER BY 1",
        )
      ).rows
        .map((row) => row.operation_type)
        .join(",")
    : "";
  if (claimed !== "provision,sync_ari" && (options.claimedScope || claimed !== ""))
    fail("claimed_scope_mismatch");
  // D7b: a claimed-only grant must never outrun its insert policy (0580); until the policy exists
  // 0408's scope policy alone would admit the write.
  for (const [name, privileges] of optionalChannexClaimedGrants)
    for (const privilege of privileges)
      if (
        columnGrants.some((row) => row.name === name && row.privilege === privilege) &&
        !policyRows.some(
          (row) =>
            `${row.schemaname}.${row.tablename}` === name &&
            row.policyname === "channex_management_worker_insert" &&
            row.cmd === privilege,
        )
      )
        fail("claimed_grant_before_policy");
  for (const [name, privileges] of Object.entries(channexManagementWorkerPrivileges)) {
    const deliveryPending =
      (optionalChannexDeliveryRelations.has(name) && !options.offerDelivery) ||
      (optionalChannexAvailabilityBatchRelations.has(name) && !options.availabilityBatch);
    if (
      name !== "platform.channex_management_worker_properties" &&
      name !== "platform.channex_management_worker_operations" &&
      name !== "finance.online_card_readiness" &&
      // VAY-2656: this finance table has no row security, so the worker can read these two columns
      // for every hotel: whether it has an enabled destination. Any other column, the encrypted
      // bank details included, fails column_privileges above.
      name !== "finance.bank_transfer_destinations" &&
      !deliveryPending &&
      !relations.find((row) => row.name === name)?.rls
    )
      fail("rls_disabled");
    if (options.allowMissingGrants || deliveryPending) continue;
    for (const [privilege, columns] of Object.entries(privileges)) {
      // D7b: the room-type mapping insert is required only once self-serve set-up is on (VAY-2656);
      // production has run the claimed scope since before the grant, so the scope alone can't.
      if (
        !options.selfServeProvisioning &&
        optionalChannexClaimedGrants.get(name)?.includes(privilege)
      )
        continue;
      // VAY-2656: the platform grant may come after this image; it is never required here.
      if (optionalChannexReadGrants.get(name)?.includes(privilege)) continue;
      if (
        columns === true
          ? !tableGrants.some((row) => row.name === name && row.privilege === privilege)
          : columns.some(
              (column) =>
                !columnGrants.some(
                  (row) =>
                    row.name === name && row.privilege === privilege && row.attname === column,
                ),
            )
      )
        fail("grant_missing");
    }
  }
  if (!options.allowMissingGrants) {
    const schemas = [
      ...new Set(Object.keys(channexManagementWorkerPrivileges).map((name) => name.split(".")[0])),
    ];
    const access = (
      await client.query(
        "SELECT has_database_privilege($1,current_database(),'CONNECT') AND bool_and(has_schema_privilege($1,name,'USAGE')) AS ok FROM unnest($2::text[]) name",
        [role, schemas],
      )
    ).rows[0];
    if (!access?.ok) fail("access_missing");
  }
  if (options.propertyId) {
    const rows = (
      await client.query(
        "SELECT property_id::text FROM platform.channex_management_worker_properties",
      )
    ).rows;
    if (rows.length !== 1 || rows[0].property_id !== options.propertyId)
      fail("property_scope_mismatch");
  }
  if (options.connectionScope) {
    const rows = (
      await client.query("SELECT operation_type FROM platform.channex_management_worker_operations")
    ).rows;
    if (rows.length !== 1 || rows[0].operation_type !== "enable") fail("operation_scope_mismatch");
  }
}

// Attest transitive invoker functions, enabled triggers and the invoker view as
// well as policies. A matching grant list alone must not accept a disabled guard.
// The VAY-2055 connection-scope helper keeps PUBLIC execution on purpose: it is
// referenced from policies every runtime role evaluates and returns true for
// them before reading worker tables. Its definition is attested here instead.
// The canary allowlist and the operation scope share this login; a provisioned
// canary property stays readable to a connection-only worker by design.
export const channexWorkerCatalogSql = `
WITH relations AS (SELECT oid FROM pg_class WHERE oid=ANY($1::regclass[])),
functions AS (
  SELECT tgfoid AS oid FROM pg_trigger WHERE tgrelid IN (SELECT oid FROM relations) AND NOT tgisinternal
  UNION SELECT to_regprocedure(name)::oid FROM unnest(ARRAY[
    'platform.channex_management_worker_scope(text,text,uuid)',
    'platform.channex_management_worker_connection_scope(text,text)',
    'platform.channex_management_worker_claimed_scope(text,text)',
    'platform.channex_management_worker_delivery_source(text,text)',
    'platform.channex_management_worker_availability_source(text,text)',
    'platform.channex_management_worker_source(text,text,uuid)',
    'platform.tenant_scope_key(text,uuid,uuid)',
    'platform.valid_tenant_scope(text,uuid,uuid)',
    'pms.claim_channex_external_rate(uuid,text,text,uuid,jsonb)',
    'pms.enqueue_restriction_ari(uuid,text)'
  ]) name WHERE to_regprocedure(name) IS NOT NULL
)
SELECT 'function:'||n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')' AS name,
  pg_get_functiondef(p.oid) AS definition
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE p.oid IN (SELECT oid FROM functions)
UNION ALL
SELECT 'trigger:'||n.nspname||'.'||c.relname||'.'||t.tgname,
  t.tgenabled::text||':'||pg_get_triggerdef(t.oid)
FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE t.tgrelid IN (SELECT oid FROM relations) AND NOT t.tgisinternal
UNION ALL
SELECT 'view:finance.online_card_readiness',reloptions::text||':'||pg_get_viewdef(oid)
FROM pg_class WHERE oid='finance.online_card_readiness'::regclass
ORDER BY name`;
