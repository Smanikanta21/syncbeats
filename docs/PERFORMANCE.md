# Search and playback performance

## Measure a production connection

From `dev/frontend` on Node 24, use `npm run probe:latency -- https://api.syncbeats.in`. With no URL it defaults to the local server. The [probe](../dev/frontend/tooling/probe-latency.mjs) opens one WebSocket and sends 16 sequenced clock probes. It does not join a room, change playback, use provider quota or need a staging container. Run from each network you want to compare. Keep the mixed-load benchmark below on loopback.

The client calculates round trip as `(t3 − t0) − (t2 − t1)` and server clock offset as `((t1 − t0) + (t2 − t3)) / 2`. The two estimates answer different questions. An asymmetric link can bias the offset by half the difference in directional delays. Do not add a regional constant or half the RTT to the shared epoch. The server uses fresh, unblocked participants' median round trips and interquartile jitter to [choose a lead](../dev/syncbeats-server/src/core/PlaybackTiming.ts) between 800 and 2500 ms. Each client's output latency is applied once when scheduling audio.

### Preview the web player against the live API

For an intentional production test, stop any local Next development server in this checkout, then run `npm run preview:prod` from `dev/frontend`. Open [the loopback preview](http://127.0.0.1:3100) in a new private browser session. The local UI uses the production API for both HTTP and Socket.IO. **Account, playlist and room changes are real.** Use a test account and a dedicated room. This command requires no local database, provider keys or staging container. Exit with Ctrl+C. Normal `npm run dev` retains its local defaults. A hosted preview configured for the staging API needs a running staging backend.

### Private playback test

Set `SYNCBEATS_TEST_USER_ID` in the frontend's ignored `.env.local` to a single verified account's `users.id` from the target backend. Restart Next.js. For a hosted release, set the same server-only variable on the frontend deployment and redeploy. Keep it out of `NEXT_PUBLIC_*` variables and version control. Leave it blank to disable both routes.

1. Open [the private test page](http://127.0.0.1:3100/test) and sign in. The Next.js server checks the session with `/auth/me` before fetching `/rooms/mine`. Other accounts and unavailable backends see the not-found page. The service worker skips these routes.
2. Select **Run test** for eight Socket.IO clock probes. Round trip shows the median, jitter shows the interquartile range and clock offset estimates server time minus device time. These measurements do not start playback or measure CDN startup.
3. Choose **Open player** for a dedicated room you host. Every `/test/room/<code>` request repeats the account and active host checks. The player uses the normal room and its current queue. **Anyone listening in that room hears your changes.** Existing room URLs and membership rules stay the same.

For a release check, use a dedicated test room. Open three independent clients, select one track and compare the resolver's `Server-Timing` values for a miss, shared requests and cache hits. Verify that each client receives media from the CDN, reaches `canplay`, reports readiness and receives the same playback epoch. Record startup separately from RTT. Test failure responses in an isolated room with intercepted network requests. Verify physical speaker alignment separately.

## Local audit, 20 December 2026

On one development Mac with Node 24.18 and PostgreSQL 16, the following times include the loopback HTTP request and JSON parsing. Each measurement used three warmups and 40 sequential requests, with nearest-rank percentiles. The comparison mounted the two Express search routers in isolation using source at `323b9a5a` and the updated working tree. Both databases had the same synthetic data, with the new trigram indexes only on the updated copy. The test excludes proxy hops, internet providers, Sentry, real user data and playback.

| Request | Prior p50 / p95 | Updated p50 / p95 | Verification |
| --- | ---: | ---: | --- |
| Unique title fragment | 33.03 / 33.83 ms | 2.12 / 2.57 ms | 40 cache misses, one match each |
| Repeated artist | 13.33 / 13.58 ms | 1.61 / 1.70 ms | 40 cache hits, ten matches each |
| Saved playlist summaries | 36.13 / 39.38 ms | 5.51 / 6.04 ms | Eight playlists, 1,000 tracks each |

With the full server middleware enabled, a separate sequential run recorded p95 values of 6.33 ms for unique searches, 1.74 ms for repeated artists and 6.14 ms for playlist counts.

A mixed-load loopback run used the full server with four HTTP workers and three Socket.IO clients. All 240 searches completed, with p95 of 9.15 ms and maximum of 48.06 ms. All 300 pings received matching replies. WebSocket RTT p95 was 0.95 and 1.04 ms, polling p95 was 5.85 ms. This short burst exercises contention on a local machine. It cannot predict sustainable throughput, mobile network delay or audible alignment.

Three local Chromium contexts joined one room using the same 16-second demo MP3 supplied through a stub resolver and CDN. A control socket requested play, seek, pause and resume. All three audio graphs scheduled positions 0, 3 and 3.905 seconds with matching server epochs. One browser went offline and rejoined after pause. In a search with a simulated 2.2-second provider delay, saved results appeared first and editing the query discarded the previous provider reply. Live provider availability, WAN congestion, production database timings and physical speaker output remain unmeasured.

## Reproduce the search fixture

Follow [local setup](../dev/LOCAL_DEVELOPMENT.md) through dependency installation and Prisma generation. Start the development PostgreSQL container. Use a fresh disposable database with the example role and password, or substitute your local credentials. The commands below use a local PostgreSQL client and run from `dev/syncbeats-server`. Stop other servers using port 4000.

```sh
export DOTENV_CONFIG_PATH=../../.env
export DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5439/syncbeats_search_test
export TELEMETRY_DATABASE_URL="$DATABASE_URL"
export NODE_ENV=development PORT=4000 SENTRY_DSN=''
createdb -h 127.0.0.1 -p 5439 -U postgres syncbeats_search_test
npx prisma migrate deploy
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f tooling/benchmark-search.sql
npm run build
npm start
```

In a second terminal from the same folder, with both server and frontend dependencies installed, run the following commands.

```sh
PORT=4000 node tooling/benchmark-search.mjs
PORT=4000 node ../frontend/tooling/benchmark-network.mjs
curl -i 'http://127.0.0.1:4000/search/songs?q=Artist%203399'
```

The fixture inserts 100,000 songs, 10,000 playlists and 8,000 tracks once. Restart the server before another cold run to clear the process cache. These scripts hit the full server, so expect some differences from the isolated router results. Development rate limits are higher. Avoid running them on a shared deployment.

## Diagnose slow requests

1. Open the browser Network panel. Separate input debounce, queueing, connection time, time to first byte and download. Compare the local API directly with the same-origin Next.js proxy.
2. Inspect `Server-Timing`. The `app` duration covers Express handling after JSON body parsing through the call to send the response. It excludes wire transfer, socket events, streaming bodies and browser rendering. The nested `room`, `catalog`, `playlists` and `provider` durations must not be added to `app`. Catalog status distinguishes a hit, miss or joined request. Database-facing timers include pool waits and transformation.
3. On a test database, verify plans with a rare substring and a common one. The local selective lookup used a bitmap OR of the title and artist GIN indexes. Very short terms or frequent matches can still favor scans. Check cold starts, pool contention, database region and query plans before increasing connections on a small VM.
4. For playback, measure resolver time, CDN transfer, decode, readiness, schedule arrival and output separately. Missing telemetry can mean a different `TELEMETRY_DATABASE_URL` needs migrations. The server accepts a sync batch per IP/session per nine-second window with a shared 30-request per ten-second IP limit across telemetry routes.

```sql
EXPLAIN (ANALYZE, BUFFERS)
SELECT title, artist, youtube_id, youtube_thumbnail, album_art, duration
FROM songs
WHERE youtube_id IS NOT NULL
  AND (title ILIKE '%f9f152a07e42%' OR artist ILIKE '%f9f152a07e42%')
LIMIT 10;
```

## Before a release

- Apply the [catalog migration](../dev/syncbeats-server/prisma/migrations/20261220175257_catalog_substring_indexes/migration.sql) on staging first. The database must support `pg_trgm` and the migration role must be able to enable it, or an administrator can install it first. Ordinary index creation can block writes. Measure build time and disk use on representative tables and schedule a suitable window. GIN indexes add write cost.
- Compare p50, p95 and worst case against the last staging build with identical data and concurrency. Include misses, one- and two-character queries, provider errors, playlist imports and large active queues. Inspect CPU, memory, event-loop delay, database waits and command delivery while searching.
- Verify WebSocket and polling through the deployed proxy. Reconnect a device during playback and retry after sleep. Confirm no old command replays, no readiness stall on resume, and one authoritative timeline. Measure three physical outputs with a shared recording and report acoustic onset and drift separately from ping RTT. See [global sync validation](GLOBAL_SYNC_DESIGN.md).
- Share only sanitized timings and reproduction steps. Keep private queries, user IDs, cookies, signed CDN links and authorization headers out of reports.
