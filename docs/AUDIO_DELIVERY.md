# Audio delivery

## Web rooms: direct CDN, temporary RAM, scheduled Web Audio

The web backend stores accounts, rooms, queue metadata and history. It does not download, cache, seed or serve online song files.

For an online song the browser requests `GET /rooms/:roomId/yt-resolve?videoId=:id&format=json`. The response is `{ "url": "https://…", "provider": "yt-dlp" | "rapidapi" }` with `Cache-Control: no-store`. The browser fetches that CDN URL with `cache: no-store` and without forwarding the SyncBeats authorization header or cookies to the CDN.

The compressed audio stays in temporary device RAM. Web Audio decodes the current song into an `AudioBuffer`; only after decoding does the client report `room:clientReady`. The server then schedules all ready participants using the shared timeline. The normal web room player uses `AudioBufferSourceNode` scheduling and instantaneous buffered seeks. It does not use the experimental HTML-media streaming renderer.

The compressed RAM cache holds at most two tracks and 64 MiB in total. The player owns the current decoded buffer. Only one upcoming song is prefetched as compressed data; the queue/library is never bulk-downloaded or fully decoded. Track replacement stops/disconnects the previous source and releases its decoded buffer. Closing the page releases the temporary cache; reloading requires fetching audio again.

## No persistent web audio storage

The IndexedDB audio store and persistent-storage permission request are removed. The PWA uses network-only handling for audio, resolver requests and explicitly uncached fetches, before its ordinary asset cache rules. Authentication, account preferences, artwork and other app assets keep their existing behavior.

Startup cleanup deletes the old `SyncBeatsDB` audio database and app audio cache entries. It leaves auth/preferences and unrelated assets intact. An old tab can block DB deletion; close old web tabs and reload to finish retirement. No stored song copies are read as a fallback.

Browser/OS memory management remains platform behavior; this means no app-managed song file, IndexedDB song entry or service-worker audio copy. User-selected local files retain their original `File` references in the page session, rather than being copied into app storage. Local-file sharing keeps its Socket.IO chunk relay. Legacy magnet transfers explicitly use an in-memory WebTorrent chunk store. Online catalog tracks bypass those relays.

## Native and server compatibility

Native Mac storage/playback is unchanged. Native clients omit `format=json` and receive a 302 CDN redirect from the same resolver. The old `/rooms/:roomId/yt-proxy` and `/search/youtube/download` URLs are compatibility resolver/redirect aliases and never stream audio bytes.

The `/files/:filename`, server seed upload and server audio-prefetch handlers, audio cache utilities and audio storage mounts have been removed. This source change does not delete existing production Docker volumes. Deploy the backend resolver before the updated frontend; no deployment is part of this local change.

## Timing and sourcing

Room commands still round-trip through the server. Existing NTP estimation, latency compensation, readiness, pause/resume, pitch-perfect rate 1 and crossfade seek correction remain in place. No adaptive sync parameter was changed. Sample-scheduled playback supports the below-25ms target; actual audible alignment still requires physical-device measurement.

Fresh CDN resolution retains the yt-dlp/RapidAPI fallback. If a Google URL rejects the browser download, the client resolves the alternate CDN once. There is no cloud audio-byte proxy fallback. This uses the music provider's CDN and does not require an additional CloudFront distribution.

ByTune's progressive-streaming source research remains in [BYTUNE_STREAMING_ANALYSIS.md](./BYTUNE_STREAMING_ANALYSIS.md). The selected SyncBeats web-room method is RAM-buffered Web Audio, with native Mac storage retained.

## Validation

Frontend typecheck/tests, backend package tests and targeted memory/cleanup tests cover the implementation. Two isolated browser clients joined a room backed by a disposable local database, loaded CDN audio into RAM, reported readiness, played from a shared schedule, paused together, sought while paused and resumed at the shared position without another audio download. A seeded old audio DB/cache was removed while a test preference was retained. Production accounts and rooms were not used. This validates the browser/room flow, not audible alignment between different physical speakers.
