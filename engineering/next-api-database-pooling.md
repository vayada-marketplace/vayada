# next-api PostgreSQL connection budget

VAY-1308 measured the shared target RDS instance on 2026-08-19:

- PostgreSQL `max_connections`: 80
- reserved connections: 5 (3 superuser, 2 reserved-role)
- application-usable ceiling: 75
- observed steady state: 18 instance connections, 4 from the target database
- next-api ECS service: 1 desired task, rolling deployment maximum 2 tasks
- static next-api runtime constructors: 122 independent `pg.Pool` instances

The independent pools previously defaulted to as many as ten connections each.
Sequential staging requests therefore left enough route-specific idle clients to
exhaust the database despite low HTTP concurrency.

The next-api process now shares pools with identical database/client settings.
General pools, including query-timeout or application-name variants, allow eight
connections; pools with server/session tuning allow one. Acquisition is bounded at three seconds.
With the current two database URLs and three specialized target configurations,
the process budget is 19 connections, or 38 during a two-task rolling deploy.
Conservatively treating all 18 observed connections as external to those two
tasks leaves 19 usable connections of headroom.

The runtime logs its configured budget at startup and emits a warning containing
physical pool, connection, idle, and waiting counts while callers remain queued
for a connection. Acquisition exhaustion is returned as HTTP 503
`database_unavailable`, not an untyped HTTP 500.

Recheck this budget whenever the RDS class, ECS deployment maximum, database
URLs, or any key-distinguishing pool configuration changes.

## AI share (VAY-2510)

AI reads (MCP apps and the in-app assistant) run inside next-api. They use the
same general target pool as the PMS pages, the booking pages and the webhooks.
There is no separate AI pool, so the totals above do not change: 19 connections
per task, 38 during a rolling deploy. What AI changes is who waits inside a
pool's eight connections.

The AI share is bounded by the call limits in `apps/api/src/ai/limits`:

- **At most 3 AI calls run their reads at once per task.** A price read also
  needs the price lane's one slot, so at most 1 of the 3 reads prices. A
  combined read (such as `performance_compare`) runs its base reads one after
  another, so one AI call holds one connection at a time. The exception is the
  dashboard stats read, which runs up to four queries together.
- **Calls a minute:** 30 per MCP connection or person, 120 per account and 300
  for all MCP traffic per task (decision 226: two tasks during a rolling deploy
  let through 600 together), and 120 requests of any kind per AI app grant.
  `/mcp` asks `limits.precheck` (memory only) for each tool call right after
  the connection check, so a call over these limits costs only that check: no
  access resolution and no action log row (the refusals are summed in memory
  for the app log).
- **At most 4 `/mcp` requests work at once per task**, from the connection
  check to the answer; the others wait up to 2 s, then get HTTP 429 with
  `retry-after: 2`. This bounds what the limits above don't: the connection
  check (one or two queries, plus a `last_used_at` update now and then), the
  person's access (about 7 queries) for the tool list and again for the call,
  the first call's day count and the action log row, and requests no call limit
  counts (`tools/list`, `initialize`, a tool name vayada doesn't have). With 3
  of the 4 places reading, one more request does that work at a time.

Measured with the load test (`apps/api/src/ai/loadTest`, run on the cloud worker
on 2026-12-03 against a local PostgreSQL 16 test database, with these limits).
Setup: 40 hotels, 300 bookings each; the PMS bookings list, calendar and Prices
tab at 15 requests a second, Channex booking webhooks at 2 a second and Inbox AI
buttons at 0.5 a second; 180 s per run (the burst 30 s), each starting on a fresh
minute.

| Run                                                                    | Task pool peak              | Callers waited | AI reads at once | DB transactions a second | Normal pages p95 (bookings, calendar, prices) | Webhook p95 |
| ---------------------------------------------------------------------- | --------------------------- | -------------- | ---------------- | ------------------------ | --------------------------------------------- | ----------- |
| No AI (baseline)                                                       | 5 of 8, none waiting        | 0 of 195 s     | 0                | 127                      | 10, 12, 15 ms                                 | 5 ms        |
| 60 MCP connections at their limits (over the 300 a minute)             | 8 of 8, 2 waiting           | 0 of 194 s     | 3                | 274                      | 10, 13, 15 ms                                 | 6 ms        |
| 10 AI apps ignoring the limits, and 10 looping on tool lists and names | 8 of 8, none waiting        | 0 of 194 s     | 3                | 420                      | 22, 24, **38 ms**                             | 13 ms       |
| AI price reads while one hotel publishes prices back to back           | 8 of 8, none waiting        | 0 of 195 s     | 1                | 236                      | 10, 12, 13 ms                                 | 6 ms        |
| Two tasks (rolling deploy), no AI                                      | 5 and 5 of 8                | 0 s            | 0                | 127                      | 10, 13, 16 ms (second task 10, 13, 16)        | 5, 6 ms     |
| Two tasks (rolling deploy), AI at its limits in both                   | 8 of 8 each, 1 waiting each | 0 s            | 3                | 364                      | 12, 17, 16 ms (second task 18, 20, 22)        | 9, 7 ms     |
| 60 AI apps' first calls at the same moment (30 s)                      | 8 of 8, none waiting        | 0 of 50 s      | 3                | 228                      | 23, 16, 16 ms                                 | 17 ms       |

No normal page or webhook failed in any run (all HTTP 200, no 503). AI calls got
answers or the limits' refusals (`rate_limited`, `busy`, HTTP 429), never an
error; the limits refused in every run where AI went over them, and the caps of
3 AI reads and 4 `/mcp` requests at once were reached. In the price run, 2,650
price saves ran with none failing (p95 90 ms): price reads stay one at a time in
their lane (decision 206 point 1).

Every run is within 25% or 20 ms of its baseline (the two-task runs against the
two tasks without AI), except the Prices tab with AI apps ignoring the limits
(bold). That run is a flood: about 2,700 requests a second, almost all refused
with HTTP 429 in about 1 ms before any database work. What is left costs CPU,
not database connections (no caller waited for one), and next-api can't refuse
more cheaply. Its p95 is reported, not required (decision 226); a rate limit in
front of `mcp.vayada.com` stops such a flood before it reaches next-api
(VAY-2629). The test sends it from inside the app's process with no network
delay, so it is harsher than real clients. Over the last three runs its p95
varied between 22 and 31 ms for the bookings list and between 38 and 57 ms for
the Prices tab.

How the limits got here (the same load):

- **Without the `/mcp` gate, at 600 MCP calls a minute per task**, the flood
  slowed normal pages to 127, 121 and 153 ms (55 callers waiting for a
  connection), the burst to 81, 109 and 46 ms, and the rolling deploy to 35, 51
  and 44 ms against 11, 14 and 17 ms without AI.
- **The gate of 4** brought the flood to 24, 26 and 43 ms and the burst to 23,
  21 and 28 ms. The rolling deploy stayed at 33, 47 and 46 ms: each task let
  through its own 600 calls a minute, twice the AI work of one task on the
  same database.
- **300 a minute per task** (two tasks together 600) brought the rolling deploy
  within the bound. Lowering the per-grant limit from 120 to 60 a minute didn't
  change the flood (it is almost all refused either way), so it stays at 120.
- Before `/mcp` refused calls from memory, 10 AI apps ignoring the limits (no
  looping apps; a 20 s run) slowed normal pages to 99, 77 and 130 ms.

Read these numbers with these differences from production in mind:

- **CPU:** the worker has 4 vCPUs and the database on the same machine, where
  production runs a 0.5 vCPU task against RDS. Waits that depend on CPU or on
  the network will be longer there.
- **Rolling deploy:** every limit is kept in memory per task. During a rolling
  deploy each of the two tasks has its own 3 in-flight calls, 4 `/mcp`
  requests, 300 MCP calls a minute, and per-connection, per-account and
  per-grant minutes, so together they let through twice as much (measured:
  the two-task runs above). The day count starts from the action log on a
  connection's first call of the day in each task and is then counted in
  memory, so each task may let through what was left of the day's 1,000.
- **Tokens:** the test's tokens name the vayada user, so the connection check
  skips the WorkOS user lookup that production makes (one query a request),
  and no token signature is checked. The traffic itself runs in the same
  process as the app.

### When AI needs its own service (VAY-2534)

Move AI traffic to its own service and pool when any of these is true:

- next-api answers a normal route with 503 `database_unavailable`, or logs a
  pool saturation warning outside a boot, while AI calls are running.
- A limit has to go up: more than 300 MCP calls a minute, more than 3 AI calls
  in flight or more than 4 `/mcp` requests at once per task.
- next-api runs more than one task outside deploys. The limits are per task
  and would multiply with each task.
- In production, normal pages' p95 rises by more than 25% (or 20 ms) at times
  when AI traffic is near its limits.
