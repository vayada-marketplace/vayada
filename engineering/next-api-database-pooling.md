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
- **Calls a minute:** 30 per MCP connection or person, 120 per account and 600
  for all MCP traffic per task, and 120 requests of any kind per AI app grant.
  A call over a limit is refused from memory, but on `/mcp` only after the
  work below: today a refused tool call still costs that work.
- **Outside the cap of 3.** The work of a `/mcp` request before a call takes
  its slot is not bounded by that cap: the connection check (one or two
  queries, plus a `last_used_at` update now and then), resolving the person's
  access (about 7 queries) for the request's tool list and again for the call,
  the first call's day count of the connection, and the action log row.
  VAY-2515 adds `limits.precheck` at the start of each `/mcp` request, so a
  call over its limits is refused before any of it.

Measured with the load test (`apps/api/src/ai/loadTest`, run on the cloud worker
on 2026-12-02 against a local PostgreSQL 16 test database). Setup: 40 hotels,
300 bookings each, the PMS bookings list, calendar and Prices tab at 15 requests
a second, Inbox AI buttons at 0.5 a second, 180 s per scenario.

| Scenario                                                     | Task pool peak         | Callers waited | DB connections peak | Normal pages p95 (bookings, calendar, prices) |
| ------------------------------------------------------------ | ---------------------- | -------------- | ------------------- | --------------------------------------------- |
| No AI (baseline)                                             | 4 of 8, none waiting   | 0 of 195 s     | 5                   | 8, 17, 11 ms                                  |
| 60 MCP connections at their limits (the 600 a minute cap)    | 8 of 8, 4 waiting      | 1 of 195 s     | 9                   | 11, 16, 13 ms                                 |
| 10 MCP connections ignoring the limits                       | 8 of 8, 16 waiting     | 1 of 194 s     | 9                   | 13, 17, 15 ms                                 |
| AI price reads while one hotel publishes prices back to back | 7 of 8, none waiting   | 0 of 182 s     | 8                   | 9, 12, 10 ms                                  |
| Two tasks at once (rolling deploy), AI at its limits in both | 8 of 8 each, 5 waiting | 3 of 195 s     | 18                  | 28, 45, 35 ms (second task 26, 41, 35 ms)     |

No normal page failed in any scenario. AI calls over the limits got only
`rate_limited` or `busy`, never an error. In the price scenario, 3,333 price saves
ran with none failing (p95 62 ms), and one lock wait was seen at the peak. An AI
call at the cap costs about 12 database transactions: 124 transactions a second
without AI, 237 with it, at about 10 AI calls a second.

Read these numbers with three differences from production in mind:

- **CPU:** the worker has 4 vCPUs and the database on the same machine, where
  production runs a 0.5 vCPU task against RDS. Waits that depend on CPU or on
  the network will be longer there.
- **Rolling deploy:** every limit except the day count is kept in memory per
  task. During a rolling deploy each of the two tasks has its own 3 in-flight
  calls, 600 MCP calls a minute, and per-connection, per-account and per-grant
  minutes, so together they let through twice as much. The day count comes
  from the action log and stays shared.
- **Bursts:** no limit holds back many first calls at the same moment: each
  one is under its limits when it arrives. Only the cap of 3 bounds the reads
  themselves; the work before the slot runs for every call at once.

### When AI needs its own service (VAY-2534)

Move AI traffic to its own service and pool when any of these is true:

- next-api answers a normal route with 503 `database_unavailable`, or logs a
  pool saturation warning outside a boot, while AI calls are running.
- A limit has to go up: more than 600 MCP calls a minute, or more than 3 AI
  calls in flight per task.
- next-api runs more than one task outside deploys. The limits are per task
  and would multiply with each task.
- In production, normal pages' p95 rises by more than 25% (or 20 ms) at times
  when AI traffic is near its limits.
