# SyncBeats web architecture

Start with [local setup](../dev/LOCAL_DEVELOPMENT.md), [frontend loading and fetching](#frontend-loading-hierarchy), [performance measurements](PERFORMANCE.md), [audio delivery](AUDIO_DELIVERY.md) or [clock math](GLOBAL_SYNC_DESIGN.md). These diagrams describe the web packages in this checkout. Native implementations have separate playback and networking paths.

## Deployment and adapters

```mermaid
flowchart LR
  Browser["Browser and Web Audio"] -->|HTTP /api| Next["Next.js"]
  Next -->|rewrites| API["Express routes"]
  Browser <-->|Socket.IO| Socket["SocketHandler"]
  subgraph Node["One Node.js room authority"]
    API --> Rooms["RoomManager"]
    Socket --> Rooms
    Rooms --> Room["Room and RoomQueue"]
    Room -->|events via manager| Socket
    Socket --> Persist["RoomPersistence"]
    Persist --> Repo["RoomRepository"]
    API --> Prisma["Prisma Client"]
    Repo --> Prisma
  end
  Prisma --> PG[(PostgreSQL)]
  Socket -. optional broadcast adapter .-> Redis[(Redis)]
  API -->|metadata and URL resolution| Providers["Music providers"]
  Browser -->|fresh HTTPS URL| CDN["Provider CDN"]
  Visualizer["Optional private visualizer"] --> PG
```

This is a modular monolith. Express and Socket.IO adapt HTTP requests and socket events to application operations. The transport-independent [Room](../dev/syncbeats-server/src/core/Room.ts) emits state transitions. [RoomManager](../dev/syncbeats-server/src/core/RoomManager.ts) owns the in-process registry. [SocketHandler](../dev/syncbeats-server/src/handlers/SocketHandler.ts) broadcasts events and schedules writes. Repositories wrap some Prisma access, while catalog routes also query Prisma directly. This is a partial separation of adapters and domain logic.

**Keep one room authority per room.** Single-process Socket.IO uses its memory adapter. Setting `REDIS_URL` on the server enables an optional Redis broadcast adapter. The included Compose server does not set that variable. Redis does not replicate Room objects, readiness, timers, cache entries or write ordering. Two workers independently changing the same room can issue different epochs and overwrite the queue. Before adding replicas, route HTTP and socket commands for a room to one owner, handle failover with versioned writes, and keep polling connections on the same worker. Test owner failure and reconnects before enabling this topology.

## Frontend loading hierarchy

**A visible room, a joined device and a playable track are three separate milestones.** The first allows the page to show data, the second enables shared commands, and the third lets this device participate in synchronized playback.

### What appears on screen

The [root layout](../dev/frontend/app/layout.tsx) mounts loading, theme, connection, authentication, audio, search, beat and visualizer providers. The [session layout](../dev/frontend/app/%28session%29/layout.tsx) adds upload and sync state. Provider nesting determines which state a component can read. Requests can overlap.

```mermaid
flowchart TD
  Mount["Mount browser shell"] --> Auth{"Saved sign-in token?"}
  Auth -->|No| Login["Sign in and return to the requested page"]
  Auth -->|Yes| Me["GET /auth/me"]
  Me -->|Rejected session| Login
  Me -->|Network failure| Retry["Keep token and offer retry"]
  Me -->|Signed in| Device{"Device needs a name?"}
  Device -->|Yes| Name["Load trusted devices and show setup"]
  Name -->|Setup complete| Prefs
  Device -->|No| Prefs["Fetch music catalog and feed together"]
  Prefs -->|New profile| Setup["Choose interests or skip"]
  Prefs -->|Initial load failed| Choice["Retry or continue for this session"]
  Choice -->|Retry| Prefs
  Choice -->|Continue| Route
  Setup --> Route
  Prefs -->|Returning listener| Route{"Requested page"}
  Route -->|Hub| Hub["Load owned and online room lists separately"]
  Route -->|Profile| Profile["Load devices and YouTube status together"]
  Route -->|Default room| Default["POST /rooms/default"]
  Default -->|Replace URL with room ID| Room["Open room by ID"]
  Route -->|Direct link| Room
```

[AuthContext](../dev/frontend/context/AuthContext.tsx) checks the saved token after mount. The [music preferences gate](../dev/frontend/components/recommendations/MusicPreferencesProvider.tsx) normally waits for both `/recommendations/catalog` and `/recommendations/feed`. While device naming is required, the gate passes children through and postpones the preference requests. The route can therefore mount behind device setup. A direct room link skips both the hub and default-room lookup.

[LoadingProvider](../dev/frontend/context/LoadingContext.tsx) renders one shared overlay above mounted content. The highest active priority wins. Ties favor the most recently registered task. Updating a task preserves its original order. Clearing it reveals the next pending task.

| Priority | Task key | What the user sees | When it clears |
| ---: | --- | --- | --- |
| 8 | `room:<id>` | Connecting, loading the room or awaiting approval | A snapshot is available, or denial, missing room or timeout takes over |
| 6 | `default-room` | Opening the persistent room | Navigation unmounts the director or lookup fails and offers retry |
| 5 | `session` | Restoring sign-in or preparing the device | Session check and any required device list fetch finish |
| 4 | `profile` | Opening the profile | Device and YouTube status requests settle for the signed-in user |

These numbers select a **visual overlay**. They do not assign HTTP priority. The root [route fallback](../dev/frontend/app/loading.tsx) returns `null`. Music onboarding renders its own loading page. Hub lists, search skeletons, playlist spinners, track progress and the reconnect banner belong to their respective views.

### Room fetching and playback readiness

[useRoom](../dev/frontend/hooks/useRoom.ts) starts the room lookup alongside the socket connection. On connection, joining the room and measuring clock offset can proceed independently. The HTTP paths below use backend route names. In the browser, [the REST client](../dev/frontend/lib/api.ts) sends them through the same-origin `/api` proxy.

```mermaid
sequenceDiagram
  participant UI as Room page
  participant API as HTTP API
  participant WS as Socket.IO
  participant Player as Browser audio
  par Initial room details
    UI->>API: GET /rooms/:id
    API-->>UI: Live details or persisted room state
    opt Same connection generation and no snapshot yet
      UI->>UI: Show provisional room and start track preparation if present
    end
  and Live membership
    UI->>WS: Connect or reuse socket, then room:join
    opt Private room requires approval
      WS-->>UI: room:joinPendingApproval
    end
    WS-->>UI: room:snapshot after admission
    UI->>UI: Reconcile queue and participants, enable shared controls
  and Clock measurement
    UI->>WS: sync:ping burst after connection
    WS-->>UI: Matched sync:pong replies
    UI->>UI: Estimate server clock offset
  end
  opt Room has a current track
    UI->>Player: Reconcile the current track with prepared audio
    Player-->>UI: Current track decoded or already ready
    UI->>WS: room:clientReady after joining
    WS-->>UI: Playback schedule or existing playing timeline
    UI->>Player: Use shared epoch once clock and audio are usable
  end
```

The diagram shows a successful join. HTTP failure leaves the socket path available. A late HTTP result cannot overwrite an accepted socket snapshot. An already-playing room can deliver its timeline **before** decoding finishes. The player retains the original epoch and catches up when ready. Browser audio unlock may still require a gesture.

[Join retries](../dev/frontend/lib/roomJoinRetry.ts) run immediately, then after 6 and 12 seconds if still needed. A snapshot, pending approval, denial or missing room stops retries. The [room page](../dev/frontend/app/%28session%29/room/%5Bid%5D/page.tsx) times out after 20 seconds in the connecting state once authentication finishes. Waiting for the host is outside that timer. Reconnecting keeps the previous view visible and rechecks membership, clock and track readiness.

### Which audio bytes load first

```mermaid
flowchart TD
  Current["Current online track"] --> Resolve["Resolve a lazy track ID if needed"]
  Resolve --> Match{"Matching download already running?"}
  Match -->|Yes| Adopt["Share the in-flight download"]
  Match -->|No| Cache{"Reusable bytes in memory?"}
  Cache -->|Yes| Decode["Decode current audio in Web Audio"]
  Cache -->|No| URL["Request fresh CDN URL"]
  URL --> Fetch["Fetch compressed bytes directly from CDN"]
  Fetch -->|Success| Decode
  Fetch -->|Initial yt-dlp URL rejected| Alternate["Resolve alternate CDN once"]
  Alternate -->|Download succeeds| Decode
  Adopt --> Decode
  Decode --> Ready["Current track ready"]
  Ready --> Play["Report readiness when joined"]
  Ready --> Next{"Eligible next track?"}
  Next -->|Yes| Delay["Estimate when to start from time left and download speed"]
  Delay --> Prefetch["Prefetch one compressed track"]
  Prefetch -->|Becomes current| Reuse["Reuse bytes or adopt the running job"]
  Prefetch -->|Queue changes| Stop["Cancel obsolete speculation"]
```

[The player](../dev/frontend/hooks/useAudioPlayer.ts) and [download coordinator](../dev/frontend/lib/trackDownload.ts) prioritize the current track. A track change cancels obsolete work while preserving jobs with active playback consumers. [Next-track prefetch](../dev/frontend/hooks/useTrackPrefetcher.ts) waits for the current track to be ready. Its [timing policy](../dev/frontend/lib/prefetchPolicy.ts) estimates transfer time from bytes and throughput, adds 22 seconds of preparation margin and another 8 seconds for a lazy lookup. Failed prefetch leaves foreground loading available. See [audio delivery](AUDIO_DELIVERY.md) for local file and legacy peer transfers.

### Independent fetches and refreshes

| View | Trigger and request order | User-visible behavior |
| --- | --- | --- |
| [Hub](../dev/frontend/app/%28session%29/hub/page.tsx) | Start `/rooms/mine` and `/rooms/online` together. Refresh online rooms every 20 seconds. | Each list has its own loading and error state. Code entry stays available. |
| [Search](../dev/frontend/components/room/SearchTab.tsx) | Wait 300 ms for video suggestions or 200 ms for playlist text search. Submitting a song query starts saved and provider searches together. | Show the first nonempty result set, then append the other source. Edits cancel obsolete requests. |
| [Library](../dev/frontend/hooks/useAccountRevalidation.ts) | Fetch account summaries on open and revalidate on relevant account changes or return to the view. Fetch selected playlist details separately. YouTube library import starts on demand. | Library and track-list indicators stay inside the panel. A stale selection cannot replace the current one. |
| [Connection](../dev/frontend/context/ConnectionContext.tsx) | Monitor connectivity and probe `/api/health` when needed. Normal checks are throttled to one per three seconds with a six-second deadline. | Reachability is independent of room admission and media readiness. |

For a slow launch, identify the last completed milestone in the Network panel. Compare session and preference requests, room HTTP response, socket snapshot, clock burst, CDN transfer, decode and schedule arrival separately. Use the [timing guide](PERFORMANCE.md#diagnose-slow-requests) to isolate server time.

## Search and media

```mermaid
sequenceDiagram
  participant UI as SearchTab
  participant API as Express
  participant DB as PostgreSQL
  participant YT as Video provider
  par Saved songs
    UI->>API: GET /search/songs?q=...
    alt Cache miss
      API->>DB: ILIKE title or artist, resolved records only
      DB-->>API: Up to ten song summaries
    end
    API-->>UI: Render saved songs when available
  and Provider results
    UI->>API: GET /rooms/:id/youtube-search
    API->>DB: Check room exists and has not ended
    API->>YT: Share identical pending searches
    YT-->>API: Video metadata
    API-->>UI: Render provider results if query is current
  end
  opt Playlist mode
    UI->>API: GET /spotify/search?q=...
    API->>DB: Match saved playlists and count tracks
    API-->>UI: Up to eight summaries
  end
```

The playlist search route reads the shared local playlist catalog, including owner names. It has no per-user filter. Review visibility and authorization before hosting private libraries. Personal library endpoints have a separate contract. A result provides metadata. Playback resolves a fresh HTTPS URL through `/rooms/:id/yt-resolve?format=json&videoId=...` and fetches audio directly from the CDN. Local file sharing uses a separate socket chunk relay.

| Data | Where it lives | Freshness and limits |
| --- | --- | --- |
| Resolved song summaries | Per-server LRU in [catalogSearch.ts](../dev/syncbeats-server/src/services/catalogSearch.ts) | Exact trimmed terms, 30 seconds, 256 entries, 32 KiB serialized per entry. Empty results and failures are uncached. Up to 64 distinct pending lookups. |
| Playlist results | PostgreSQL | Read on demand with counts. Renames and deletions need no cache invalidation. |
| Interactive video search | [videoSearch.ts](../dev/syncbeats-server/src/services/videoSearch.ts) | Up to 12 distinct concurrent searches. Identical calls share work. Eight-second response deadline. The library cannot abort underlying I/O, so the slot remains occupied until settlement. |
| Signed audio URLs | Fresh resolver response | No storage or reuse by the resolver. |
| Compressed catalog audio | Browser RAM | Up to two tracks and 64 MiB in the reusable cache. Current decoded audio is separate. |
| Live rooms | Node.js memory | Durable playback and queue checkpoints in PostgreSQL. On restart a restored track starts paused. |
| Lyrics | Next.js lyrics handler | Requests one-hour revalidation from Next for provider results. |

## Room control and persistence

```mermaid
sequenceDiagram
  participant A as Browser A
  participant R as Room authority
  participant B as Browser B
  participant PG as PostgreSQL
  A->>R: room:join
  R->>PG: Validate room and hydrate on cold start
  R-->>A: room:snapshot
  B->>R: room:join
  R-->>B: room:snapshot
  loop Independent clock bursts on each device
    A->>R: sync:ping (t0, seq)
    R-->>A: sync:pong (t0, t1, t2, seq)
  end
  A->>R: playback:play
  opt Waiting for decode
    A->>R: room:clientReady
    B->>R: room:clientReady
  end
  R-->>A: playback:schedule
  R-->>B: Same playback instance and epoch
  R-->>A: room:stateChanged
  R-->>B: room:stateChanged
  R->>PG: Coalesced durable checkpoint
```

The readiness gate skips waiting when everyone is ready or blocked. Otherwise play waits up to ten seconds. Each browser translates the shared epoch to its local audio clock. Late clients catch up to the timeline. Polling is available if WebSocket fails. Reconnects rejoin, refresh the clock, reconcile a snapshot and report readiness for an already decoded track.

[RoomPersistence](../dev/syncbeats-server/src/core/RoomPersistence.ts) normally coalesces updates for one second, serializes writes per room and flushes on selected transitions and graceful shutdown. A crash can lose unflushed changes. Full snapshots include queue metadata, so large queues and many listeners still need load testing.

## Durable data model

```mermaid
erDiagram
  User ||--o{ Device : registers
  User ||--o{ Room : hosts
  User ||--o{ RoomParticipant : joins
  Room ||--o{ RoomParticipant : records
  Room ||--o{ RoomInvite : has
  User ||--o{ Playlist : owns
  Playlist ||--o{ PlaylistTrack : contains
  Song o|--o{ PlaylistTrack : resolves
  User ||--o{ ListenHistory : logs
  Song o|--o{ ListenHistory : identifies
  User ||--o{ SearchHistory : searches
  User ||--o| MusicTasteProfile : configures
  User ||--o{ RecommendationEvent : generates
  Room {
    string id PK
    string hostId FK
    string trackUrl
    string playbackState
    bigint positionMs
    json queue
  }
```

The [server schema](../dev/syncbeats-server/prisma/schema.prisma) and migrations define the database. The visualizer has its own copy for its Docker build. Queue JSON contains items, order, current ID, shuffle and repeat state. Live socket membership is more granular than the room-participant table keyed by room and user. Legacy `cached_tracks.s3_url` remains in the schema for compatibility. Catalog playback has no S3, CloudFront or server audio-file dependency.
