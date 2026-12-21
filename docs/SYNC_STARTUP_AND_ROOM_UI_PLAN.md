# Sync startup, audible desync, and room UI implementation plan

Status: initial sync recovery implementation completed in the `nodejs-dev` worktree, with automated verification below. Loader consolidation and island recommendation removal are also applied to the running localhost checkout. The full sidebar/island layout remains a proposal. No deployment, push, or VM configuration change has been made.

Scope: pre-production (`dev.syncbeats.in` / `dev-api.syncbeats.in`), phone and laptop built-in speakers. Source checkout: `nodejs-dev`, inspected at `0eada435`. VM inspection: 19 November 2026, `syncbeats-vm`, `us-central1-f`, staging containers only.

## 1. What the investigation established

| Finding | Evidence | What it explains |
| --- | --- | --- |
| Normal room playback downloads and decodes the complete track first | `lib/trackDownload.ts` routes YouTube audio through the room `yt-proxy`; `useAudioPlayer.ts` awaits the blob and `decodeAudioData` before setting ready | A CDN URL does not make this renderer progressively stream. `/stream-test` uses an HTML audio element; it is a separate path |
| A cold track took about five seconds to prepare on the observed browser | Staging logs: first audio request 17:13:29 IST, RapidAPI link 17:13:30, completed server download 17:13:32, client ready 17:13:34 | Provider resolution, server download, device transfer, and decode all contribute. Logs do not split the final two seconds precisely |
| Two readiness gates reached their ten-second timeout | Staging logs at 17:25:53 and 20:14:36 IST | At least two slow starts involved waiting for participants, independently of cache speed. Which participant blocked each gate is not recorded |
| Play and seek have only 150ms of scheduling lead | Current `core/Room.ts` and deployed `/app/dist/core/Room.js`, both inspected | A strong candidate for late starts under this network; it is not yet a measured explanation of the audible skew |
| Recorded RTT is high | Ten staging telemetry batches: Mac average 272.2ms; iPhone average 314.8ms; both classified poor | Half those RTTs is approximately 136–157ms, leaving little scheduling margin at 150ms. Half RTT is an estimate, not a measured one-way delay |
| Existing drift reports look small but cannot establish audible alignment | Mac reported mean/max 0.6/2.6ms; iPhone 0.2/1.0ms, zero corrections in this small sample | Each device compares against its own clock estimate and playback model. This does not measure relative speaker output, start deadline misses, or all background/startup transitions |
| Complete server audio cache is not persistent across container replacement | Audio files are cached in `/app/tmp`; VM mounts include `/app/uploads` and `/root/.cache/yt-dlp`, not `/app/tmp` | Saved rooms can become cold after deployment. Only two `.m4a` files, about 6.6MB, were present at inspection |
| No obvious sustained VM saturation at inspection | Staging server 0% CPU, about 102MiB RAM; VM load average 0.37/0.21/0.15 | No evidence for constant CPU pressure. This single snapshot cannot exclude short spikes |

Logs and database queries were read-only. Raw logs contain personal/device data and provider key prefixes; they are deliberately excluded from this document and Git.

## 2. Returning to an empty room: current behavior

Correction after checking the exact current checkout: `Room.removeParticipant()` already paused playback immediately when the last participant left. The earlier investigation's statement that it kept advancing was incorrect. This implementation replaces immediate pause with a three-second reconnect grace, then pauses at a stable position; it retains the existing one-hour session-expiry timer. `initializeFromDatabase()` deliberately restores the room paused at its saved position, keeping its track/queue.

Joining resets the participant's readiness. The web client then prepares the track and reports `room:clientReady`. A new phone/browser has its own IndexedDB cache; it cannot instantly reuse the laptop's downloaded buffer. For persisted `ws-p2p:yt:` sources, the no-seeder path can add discovery/retry time before HTTP fallback. Reproduce this specific source type before attributing observed delays to it.

The server already shares in-flight YouTube downloads by video ID. Retain this behavior rather than adding a second concurrent-download registry.

## 3. Priority 1 — measure the delay and audible sync correctly

Files: `hooks/useRoom.ts`, `hooks/useSyncController.ts`, `hooks/useAudioPlayer.ts`, `hooks/useSyncTelemetry.ts`, backend `core/Room.ts`, `handlers/SocketHandler.ts`, `handlers/TelemetryRoutes.ts`, `handlers/SearchRoutes.ts`.

1. Add one preparation/playback attempt ID, scoped to room instance, playback instance, and a session-local device ID.
2. Record join/snapshot, source selection, cache lookup, upstream resolve/download, client fetch, decode, ready, play request, schedule received, intended start, actual source scheduling, and cancellation/error. Use monotonic durations within each process. Do not subtract unrelated browser/server clocks to infer latency.
3. Include schedule lead remaining at receipt, deadline miss, NTP sample count/spread/age, RTT distribution, AudioContext state, base/output latency availability, visibility at each sample, and gate waiting count/reasons. Keep names, tokens, signed CDN URLs, and raw provider responses out of telemetry.
4. Log readiness gate membership and elapsed wait with explicit terminal reason: all ready, participant left/blocked, timeout, track superseded, or cancelled. A timeout must identify the session-local participants still unready.
5. Add an authenticated diagnostic view with per-phase durations and clock confidence. Separate buffering, clock estimation, and output-latency estimates in the labels.
6. Prefer existing telemetry fields and structured development logs initially. Add a Prisma migration only if durable fields are needed; do not use `prisma db push` for deployment-bound schema work.

Acceptance: one phone/laptop test can explain every long join/start using its actual phase timings; cold and warm attempts are distinguishable; late-start and clock-confidence data are captured during startup and visibility changes.

## 4. Priority 2 — fix the confirmed startup constraints

### 4.1 Schedule with network and device margin

- Replace duplicated 150ms play/seek lead times with one server scheduling policy. Pass measured client timing/confidence separately from readiness so reconnect and ready state remain well defined.
- Proposed policy: choose a bounded lead using the slowest eligible participant's recent RTT distribution, a conservative delivery budget, jitter, and device scheduling margin. Treat one-way latency as uncertain; a conservative RTT budget may be appropriate before enough evidence exists.
- Initial experiment: compare a conservative 800ms baseline with measured adaptive lead. Final bounds and defaults come from the phone/laptop results, not this document.
- Apply the same policy to play, resume, seek, next/jump, and any client-driven schedule path. Preserve `startEpoch`, `pauseOffset`, and `playbackInstanceId` semantics.
- Record a late schedule explicitly. Preserve the existing catch-up scheduling behavior; do not add a conflicting client timeline or optimistic playback command.
- Preserve pitch at 1.0 and current crossfade correction. Read `useAdaptiveSync.ts` before changing thresholds; do not relax them to hide errors. The poor tier currently permits a 50ms hard-seek threshold, which must be evaluated against the product's <25ms goal.

### 4.2 Give empty rooms a consistent timeline

- Proposed behavior: pause at the current position when the final active participant leaves; retain queue and track. Persist that stable position. A later join prepares audio and resumes through the normal ready/schedule path.
- Add a short, explicitly tested disconnect grace period if transient reconnects otherwise interrupt playback. Cancel the grace timer when someone rejoins and guard it with room/playback instance IDs.
- Hydration must never resurrect an obsolete playing timeline or transient readiness. Check elapsed-track/end-of-queue behavior during the first snapshot.
- On reconnect, a prepared client re-declares ready for the matching playback instance. Unready or gesture-blocked clients remain visible with a reason; they cannot silently hold a room for ten seconds.
- Keep the readiness gate for synchronization. Make its policy explicit for a participant who joins an already-playing room, and preserve host-independent play controls.

### 4.3 Preserve and prewarm audio safely

- Add a staging/production-separated volume for completed server audio cache, preferably a configurable cache directory. Keep partial files temporary, rename atomically, and validate media before declaring a cache hit.
- Bound cache size with TTL/LRU cleanup and active-download protection. Coordinate cleanup with the existing in-flight map. Exercise restart and stale/corrupt cache recovery before rollout.
- On a paused room snapshot, prepare the selected track promptly, without waiting for the play click. Reuse existing prefetch/deduplication and cancel superseded requests.
- For a verified empty P2P room, go promptly to the HTTP cache/provider path rather than waiting for absent seeders. Preserve P2P where a reachable peer is actually available.
- Continue serving AAC/M4A compatible with Safari and the Swift client; do not introduce WebM/Opus into the native download path.

Acceptance: a prepared single participant resumes without the ten-second gate; cold starts show honest phase status; warm server cache survives replacement; reconnects do not reuse another track's readiness; all playback operations use the same scheduling policy.

## 5. Direct CDN streaming is a separate experiment

Changing the room renderer to `<audio>` is not automatically a sync fix. Compare it with the existing decoded-buffer renderer on the same devices and track: time to first sound, seek accuracy, cross-device output skew, reconnect, URL expiry, range support, and mobile autoplay/background behavior.

Use `/stream-test` to establish playback/format compatibility, then a controlled room experiment behind a feature flag if its behavior warrants it. Prefer a stable application URL with refreshable upstream resolution; signed provider URLs expire. Do not promise that hundreds of playlist tracks should all download before playback. Import metadata, resolve on demand, and prefetch a bounded next-track window using the existing queue model.

## 6. Priority 3 — neutral progress and existing island polish

Design direction: use the web room tokens in `app/globals.css`, not the native/app-icon palette. Light mode uses `#f1f1ef` paper, `#111111` ink, and translucent white panels; dark mode uses `#0a0a0b`, `#ededeb`, and smoked-glass panels. Preserve subtle borders and blur. The existing Dynamic Island stays black in both themes, at the top center, with its compact/extended/expanded states. Retain the existing animated SyncBeats loader.

Verified source inventory:

- `components/dynamic-island/index.tsx`: defaults to `glowColor: "violet"`; `dark` and `none` accent entries also resolve to purple. The local `SyncProgressBar` inherits that accent, including text and glow/shadow.
- `components/room/SpatialBeatNodes.tsx`: first default spatial node is `#8b5cf6`; saved node colors can preserve older choices.
- `components/dynamic-island/IslandCustomizer.tsx`: intentional color choices also contain violet. These controls are distinct from unwanted default progress coloring.
- `RoomDashboard.tsx`, `DevicesPane.tsx`, and `SearchPanel.tsx`: inspect every mounted download/preparation presentation and its CSS variables during visual QA. The attached screenshots were unusable, so exact screenshot matching is not yet verified.

Implementation:

1. Make default/none/dark island feedback neutral and remove progress glow. Separate progress colors from optional personalized island color.
2. Only migrate known old defaults. Preserve explicitly chosen custom colors using a settings version/explicit-choice marker; if old stored values are ambiguous, keep user data and provide a reset rather than silently erasing preferences.
3. Use one shared preparation activity model: looking up audio, downloading with real byte progress, preparing audio with the existing loader, waiting for devices, ready, and retry/error. Never show a fabricated percentage or leave a download label at 100% during decode.
4. Present preparation in the island; use brief local status where needed. Avoid two independent loaders/progress bars describing the same work. Keep per-device readiness status useful and distinct.
5. Bound island content by state and viewport. Give controls fixed hit targets, labels a truncating region, progress its own row, and artwork a fixed allocation. Check long titles, large text, and narrow phones; retain safe areas and reduced-motion behavior.

Acceptance: no accidental violet in default transfer/preparation UI; one existing loader identity; long title + progress + transport controls never overlap; retries/errors and device waiting are distinguishable.

## 7. Priority 4 — compact device/queue/chat rail

Primary files: `components/room/RoomDashboard.tsx`, `DevicesPane.tsx`, shared room UI settings. The current desktop panel reserves up to 34% width and remains fully open. Keep participant grouping, volume/spatial controls, active tabs, drafts, and the configurable left/right side.

| State | Trigger | Proposed behavior |
| --- | --- | --- |
| Compact | Default on desktop | 56px rail with Devices/Queue/Chat icons, participant count, compact account avatars, unread badge, and connection/readiness indicator |
| Preview | Fine-pointer hover intent ~120ms or keyboard focus | Expand a 300–340px panel inward over the workspace; reserve only rail width so the player does not jump |
| Pinned | Explicit pin | Keep the full panel open and reserve its width where the viewport allows |
| Touch open | Tap rail control on a coarse-pointer device | Open the active tab as a dismissible drawer; keep the current small-phone bottom-sheet navigation where side expansion would crowd the player |

- Collapse preview about 250ms after both pointer and focus leave. Do not collapse during volume dragging, menus, dialogs, or touch interaction.
- Use transform/opacity with ~200ms transitions; disable motion when requested. Keep labels/controls out of the tab order when collapsed.
- Keyboard: labeled tab controls, visible focus, Escape closes an unpinned preview, focus returns to its trigger. Touch drawer supports outside-tap close and focus containment.
- Coarse pointer uses tap rather than synthetic hover. Hybrid laptops respond to the actual interaction. All touch targets remain at least 44px.
- Pin preference may persist; preview/touch-open state does not. Preserve tab scroll, chat draft, selected tab, participant grouping, and dialogs while transitioning.
- Constrain expanded panels away from the island and mobile safe areas. A small viewport switches to the drawer rather than creating a permanent 340px obstruction.

Interactive review artifact: `docs/room-sidebar-preview.html` (fixture only, not wired to live rooms). Revised after web review: actual light/dark web room tokens, lyrics/EQ workspace, top-center black Dynamic Island, desktop hover/focus, touch-style tap, and pin. Preparation feedback lives inside the island rather than an extra card in the workspace.

Loader consolidation implemented separately at user request: `MusicOnboardingGate` now uses the same `LoadingPage` and animated `SyncBeatsLoader` as session restoration, removing the extra wordmark/card from the music-interests loading state. Error/retry/bypass behavior remains. Applied to this checkout and the running localhost checkout; not pushed.

At user request, removed the recommendations feed from the web Dynamic Island's `SearchTab`. Source selection, direct search, Spotify playlist import, and queue controls remain; hub music-preference setup and recommendation services remain available. Applied to this checkout and localhost; not pushed.

## 8. Implemented sync recovery checkpoint

- Shared `PlaybackTiming.ts` policy for play/seek: 800ms minimum, growing to `RTT + 2 × jitter + 200ms`, capped at 2500ms. Existing `sync:stats` reports RTT despite naming the field `latency`; no protocol or native client change is needed. Non-finite/out-of-range stats are rejected. No new pitch/rate tuning was introduced.
- Empty-room starts are prevented. Last-participant departure cancels a pending ready gate and pauses after three seconds; joining during that grace cancels the pause timer. Rejoining still resets readiness as before.
- Server logs include schedule lead/participant count and unready/ready counts at gate timeout. Browser logs `[AudioPrepare]` separate fetch/cache and decode timing; `[AudioSchedule]` reports remaining lead, lateness, readiness, context state, and visibility without exposing signed URLs.
- `/rooms/:roomId/yt-resolve` now serves validated cached audio first. On miss it tries fresh yt-dlp AAC/M4A resolution, bounded to 3 seconds per IPv4/IPv6 attempt, then RapidAPI with a 12-second signal. Its direct route bypasses potentially unbounded legacy resolver fallbacks. It retains redirect semantics and sets `no-store`. Persistent room/queue state keeps track identities, not signed links. The normal web player continues to use the room proxy after its join snapshot, so its miss path also refreshes the source.
- Existing server proxy keeps its yt-dlp/RapidAPI race after a cache miss; its first successful **validated audio file** wins. Cache is preferred ahead of either external provider. Neither provider is yet proven the most reliable in production; a future provider success/latency history can tune the race/order. This release does not switch the synchronized web renderer to progressive `<audio>` streaming.
- Complete audio cache uses `AUDIO_CACHE_DIR` with a separate Compose volume at `/app/audio-cache`, default 2GiB/7-day LRU/TTL cleanup when serving audio. Active responses and in-flight targets are protected; cleanup does not delete partial files. Cache/seed/provider bodies receive a lightweight M4A/MP3 header check before reuse. This is not full media-decoder validation.
- Existing NTP clock estimation, single sync controller, readiness gate, hybrid transport, AAC compatibility, and bounded prefetch behavior remain. CDN/RapidAPI source fallback is distinct from Cloud/LAN hybrid room synchronization.

Verification: backend typecheck and playback/queue/persistence suite, adaptive lead policy, actual empty-room/reconnect timer tests, corrupt/missing file handling, TTL cleanup protection, and HTTP provider recovery passed. Postman API simulation established direct resolver HTTP 503 → alternate HTTP 200 with the fresh URL selected; fixture only, no claim of live provider reliability. Frontend typecheck and 48 tests passed, including `startEpoch + pauseOffset` diagnostic timing. Backend and frontend production builds passed. Compose YAML structure/cache mounts checked separately because Docker CLI is unavailable here; container replacement and acoustic phone/laptop validation remain pending. The sync/cache changes have not been copied over unrelated dirty backend work in `/Users/abhinay/syncbeats`.

Pre-production release checks for this checkpoint:

1. Record the currently deployed image, deploy this branch, and verify `/health`, room joins, and migrations as usual. The new cache volume starts cold; existing container `/app/tmp` audio is not automatically migrated.
2. Join a persisted paused room on a new phone. Check `[AudioPrepare]` fetch/decode timings and verify the ready gate starts with a schedule lead at least 800ms. Compare the next warm join.
3. Confirm `/yt-resolve` returns cached audio on a hit, or a non-cacheable redirect on a miss; do not save its signed target URL in durable room state. Verify AAC/M4A decoding on Safari/native separately.
4. Leave with the final client, reconnect within three seconds, then repeat with a longer absence. The first keeps its timeline; the second joins a paused room with retained track/position.
5. Replace the staging server container and verify the same cache file remains in the named volume. Exercise configured TTL/size cleanup and check it is isolated from production's Compose project.
6. Use phone + laptop built-in speakers and an identifiable pulse track. Compare ten play/resume/seek attempts; report acoustic skew separately from `[AudioSchedule]` late arrival and local drift reports. No sub-25ms result is claimed until this is measured.
7. If direct CDN download fails from a client (for example, IP-bound URL or browser CORS), retain the working room proxy path. This change does not guarantee that every CDN URL works directly on every device.

## 9. Remaining implementation order and verification

1. Instrument and reproduce phone + laptop speaker desync on pre-production. Capture at least ten starts/resumes per network condition and a recording with identifiable impulses on both outputs. Report measurement uncertainty; web telemetry alone is not acoustic proof.
2. Correct scheduling policy and stale/readiness lifecycle; run existing room playback/queue/persistence tests and focused reconnect/gate cases. Existing tests are present despite older AGENTS guidance saying there is no suite.
3. Add persistent bounded audio cache and test container replacement in staging. Verify cache hit, miss, partial/corrupt file, concurrent requests, provider error, and cleanup.
4. Implement neutral progress/island geometry, then rail/drawer behavior. Run frontend build/typecheck and existing checks appropriate to the touched files.
5. Manual two-device matrix: Safari iPhone + Chrome/Safari laptop; cold/warm cache; empty room before/after restart; short disconnect/rejoin; same-track pause/resume; seek; next; late join; lock/background and visibility return; slow network; long titles; 320/390px phones; 768px tablet; 1280/1440px desktop; keyboard/reduced motion.
6. Aim for measured steady-state speaker skew below the existing 25ms product target; report p50/p95/max and startup separately. If the target fails, isolate clock confidence and output-latency compensation before tuning correction thresholds.
7. Roll out changes separately to `nodejs-dev`, inspect phase/error metrics and acoustic results, and retain rollback. The first sync recovery phase and the UI changes below are implemented locally. Push and rollout remain separate steps.

Remaining uncertainties: actual relative acoustic delay; which clients held the two timeout gates; browser output-latency reliability; cold decode distribution; source type in the reported stale room; and exact visuals in the unreadable screenshots.

## UI validation checkpoint (19 November 2026)

- Main-worktree frontend typecheck, production build, and all 48 existing frontend tests pass; the new rail passes targeted ESLint.
- The checkout serving localhost passes its typecheck; loader render checks confirm the shared animated mark/presentation, error controls, and onboarding completion path.
- A browser fixture rendering the actual React rail passed compact width, hover/focus opening, stable player position, Escape/focus return, pin persistence, retained drafts, left docking, coarse-pointer tap/dismissal, keyboard focus loop, overflow, and reduced-motion checks.
- Localhost `/login` returned HTTP 200 and rendered its Google sign-in control without page errors in a fresh browser session. Current screenshot output is unreadable and browser access to the existing signed-in tab is unavailable. These checks establish component behavior and build integration; a live signed-in room on a real phone remains to be reviewed.
- UI-only commit `c72b9915` was pushed to `origin/nodejs-dev` on 19 November 2026. Vercel reported the frontend deployment pending immediately afterward. Pending sync/backend changes remain local and uncommitted.

## Profile and iPad follow-up (20 November 2026)

Commit `b16fd955` was pushed to `origin/nodejs-dev`: desktop-mode iPad detection, browser hint for saved-device labels, old generated-name recovery with custom-name preservation, tablet icons, duplicate rail header/tabs removed, profile layout and labels cleaned, Rooms hosted removed. The isolated commit passed 49 frontend tests, frontend/backend builds, backend tests, and profile browser fixtures at 390/820/1280px. Vercel reported pending after push. Real iPad verification and completed deployment are still pending. Unrelated sync changes remain local.
