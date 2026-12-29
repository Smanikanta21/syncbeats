# Audio delivery

## Web rooms stream catalog audio from the CDN

The room player requests `/api/rooms/:roomId/yt-resolve?videoId=:id&format=json` once to read the HTTP status and a short-lived HTTPS provider URL. It assigns only that URL to an anonymous HTML audio element. The browser requests media directly from the CDN and controls buffering and byte ranges. A fast connection can still buffer an entire song. The app does not assemble a full song Blob, decode it into an AudioBuffer or prefetch the next track in this mode.

The play/pause control shows a spinner during startup and rebuffering. On `canplay`, the client reports readiness to the room. The player uses the shared room epoch, clock offset and output latency to time playback, then reads the media element's position for drift correction. Audio passes through the existing Web Audio gain, EQ and analyser. The CDN must allow anonymous cross-origin media for that graph.

### Loading and recovery

The island keeps the selected title and cover visible. It shows **Finding stream** during lookup, **Buffering audio** while the CDN prepares playback, **Waiting for devices** during the room gate and **Rebuffering** for interruptions longer than 120 ms. Transfer percentages apply to actual file transfers.

- Resolve within 9.5 seconds including at most one automatic retry. **Reconnecting** covers transient gateway or network errors and early media errors. Honor the service's retry delay when it fits. Allow 3.1 seconds before requesting a new CDN link after an early media error.
- After a link arrives, allow up to 10 seconds without media progress and 30 seconds total to reach `canplay`. An already playing stream gets 15 seconds to recover from a stall. Skipping cancels the request, media source and timers.
- A JSON 502 or 504 can reflect a server-side negative cache entry. Show a countdown for the 15-second cache window and keep Skip available. A 429 uses the server's retry delay or a 60-second default. Retry requests a refreshed link and clears the listener's blocked state before asking the room to play.
- The room gate remains ten seconds. A slow listener can catch up to a playing room. If nobody became ready, the room remains paused until a new play command.

## How the resolver keeps playback responsive

Set `RAPID_API_KEY` or a comma-separated `RAPID_API_KEYS` on the backend for the configured RapidAPI provider. Keep these keys out of frontend builds. Without a usable key, the resolver reports 503. Catalog playback never spawns a local extractor. The separate YouTube playlist importer is outside this path.

The [resolver](../dev/syncbeats-server/src/services/catalogAudio.ts) shares one pending lookup per video across rooms and devices on the same process. Up to four distinct lookups run at once. Additional misses receive 503 with a retry hint. Each lookup has a seven-second deadline, including any processing polls. Losing the last listener cancels the lookup. Three consecutive provider failures open a 60-second cooldown.

The backend retains up to 256 results in memory. Successful links last up to 30 seconds, shortened for recognized expiry timestamps. Unavailable songs and timeouts are remembered for 15 seconds. A refresh can replace a link after three seconds. HTTP responses use `Cache-Control: no-store`. Never record provider keys or signed links in logs.

Use `Server-Timing` to distinguish room validation and resolution time. Compare cold misses, shared lookups and cache hits separately from CDN time to first audio byte and browser time to `canplay`. Verify that concurrent clients can use the same URL, that the CDN accepts range requests and anonymous CORS, and that no audio bytes flow through the backend.

## Restoring the buffered player

Set `NEXT_PUBLIC_CATALOG_PLAYBACK=buffered` in the frontend build environment and rebuild. This path requires a backend that supports `yt-resolve?videoId=:id&format=json`. It fetches audio into temporary RAM, decodes the full current track for sample-scheduled Web Audio playback and allows one upcoming track to be prefetched. The compressed audio cache is bounded to two tracks and 64 MiB. Remove the override and rebuild to resume CDN streaming.

## No persistent web audio storage

The IndexedDB audio store and persistent-storage permission request are removed. The PWA uses network-only handling for audio, resolver requests and explicitly uncached fetches, before its ordinary asset cache rules. Authentication, account preferences, artwork and other app assets keep their existing behavior.

Startup cleanup deletes the old `SyncBeatsDB` audio database and app audio cache entries. It leaves auth/preferences and unrelated assets intact. An old tab can block DB deletion; close old web tabs and reload to finish retirement. No stored song copies are read as a fallback.

Browser/OS memory management remains platform behavior; this means no app-managed song file, IndexedDB song entry or service-worker audio copy. User-selected local files retain their original `File` references in the page session, rather than being copied into app storage. Local-file sharing keeps its Socket.IO chunk relay. Legacy magnet transfers explicitly use an in-memory WebTorrent chunk store. Online catalog tracks bypass those relays.

## Native and server compatibility

Native Mac storage/playback is unchanged. Native clients omit `format=json` and receive a 302 CDN redirect from the same resolver. The old `/rooms/:roomId/yt-proxy` and `/search/youtube/download` URLs are compatibility resolver/redirect aliases and never stream audio bytes.

The `/files/:filename`, server seed upload and server audio-prefetch handlers, audio cache utilities and audio storage mounts have been removed. This source change does not delete existing production Docker volumes. Deploy the backend resolver before the updated frontend.

## Timing and validation

Media element starts and seeks depend on browser scheduling and available buffered data. Measure audible drift on physical devices before claiming the 25 ms target. The room waits up to ten seconds for slow listeners and stays paused if nobody is ready to play.

For a local check, join the same room in multiple browser clients, throttle the media response and verify that playback starts while the response is still in progress. Check that the second queued track makes no media requests until selected. Exercise pause, resume, seek, skip and a failed source. Run `npm test` and `npm run typecheck` in `dev/frontend`.
