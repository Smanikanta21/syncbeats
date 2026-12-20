# ByTune streaming analysis

This report records the earlier streaming experiment. The current selected web-room implementation is direct CDN fetching into temporary RAM followed by scheduled Web Audio playback; see [AUDIO_DELIVERY.md](./AUDIO_DELIVERY.md). Native Mac storage is unchanged.

Source inspected: [Smanikanta21/ByTune](https://github.com/Smanikanta21/ByTune), commit `00fb3c6645510f1372af27f92b216dd176380c9f`, package version 1.2.0. This is source analysis under the reverse-engineer-anything skill's repository workflow, not decompilation or observation of the installed app. The installed ByTune app reports 1.1.1; its packaged behavior was not used to establish these findings.

## How normal ByTune playback works

1. The renderer asks its Electron bridge for a track's playable URL. The main process returns a loopback proxy URL, rather than giving Chromium the raw Google CDN URL. See [main.ts](https://github.com/Smanikanta21/ByTune/blob/00fb3c6645510f1372af27f92b216dd176380c9f/electron/main.ts#L644).
2. The audio engine creates `HTMLAudioElement` instances with `preload="auto"` and `crossOrigin="anonymous"`. It assigns the URL to `audio.src` and calls `play()`. It does not wait for a full-song `arrayBuffer()` or `decodeAudioData()`. See [audio.ts](https://github.com/Smanikanta21/ByTune/blob/00fb3c6645510f1372af27f92b216dd176380c9f/src/lib/audio.ts#L1140) and [the URL-loading branch](https://github.com/Smanikanta21/ByTune/blob/00fb3c6645510f1372af27f92b216dd176380c9f/src/lib/audio.ts#L1505).
3. The local proxy resolves the YouTube ID through `youtubei.js`/Innertube, including session handling, audio format selection and URL expiry/retry handling. Its resolution cache holds URL metadata. See [music-service.ts](https://github.com/Smanikanta21/ByTune/blob/00fb3c6645510f1372af27f92b216dd176380c9f/electron/music-service.ts).
4. The Electron main process requests the CDN audio, forwards byte ranges, and writes each incoming chunk to the renderer's HTTP response with backpressure. The response has `Cache-Control: no-store`. Normal network playback does not create a song file. See [stream-proxy.ts](https://github.com/Smanikanta21/ByTune/blob/00fb3c6645510f1372af27f92b216dd176380c9f/electron/stream-proxy.ts#L273).

```mermaid
sequenceDiagram
    participant UI as ByTune audio element
    participant Main as Electron loopback proxy
    participant Resolve as YouTube URL resolver
    participant CDN as YouTube CDN
    UI->>Main: GET stream URL / Range request
    Main->>Resolve: Resolve YouTube ID
    Resolve-->>Main: Signed audio URL
    Main->>CDN: Request audio range
    CDN-->>Main: Audio chunks
    Main-->>UI: Forward chunks progressively
    Note over UI: Buffer and play; no full-song file required
```

The proxy's own source documents why it exists: direct Chromium requests to Google video can get HTTP 403 even when main-process requests to the same URL work. That is the repository's documented workaround, not a newly reproduced ByTune runtime failure. A website cannot assume it has Electron's native networking privileges.

## What is stored

Normal streaming still buffers media. The code also caches resolution/loudness metadata and persists settings, playlists and history. The separate, user-requested Downloads feature uses `fs.createWriteStream` for `.part` files and saves completed songs. See [downloads.ts](https://github.com/Smanikanta21/ByTune/blob/00fb3c6645510f1372af27f92b216dd176380c9f/electron/downloads.ts#L205) and [the download IPC handler](https://github.com/Smanikanta21/ByTune/blob/00fb3c6645510f1372af27f92b216dd176380c9f/electron/main.ts#L910).

The bounded finding is that the normal network playback path progressively streams and does not perform an application-managed song-file write. It does not prove zero RAM buffering, zero browser/OS cache, or identical behavior in every packaged version.

## What SyncBeats can use

The current SyncBeats resolver can return either a YouTube CDN URL from yt-dlp or a provider CDN URL from RapidAPI. The RapidAPI source tested resolved to `zeta.123tokyo.xyz`, served `audio/mpeg`, supported HTTP 206 range requests, and allowed browser CORS with `Access-Control-Allow-Origin: *`.

That source can feed an HTML audio element directly:

**YouTube ID → SyncBeats URL metadata endpoint → CDN URL → browser audio element.**

No application song file, IndexedDB song entry or full-song download/decode step is required for this online catalog path. Browser buffering and HTTP cache remain platform behavior. A private/native loopback proxy, like ByTune's, is an option for a desktop client when raw Google CDN requests fail; it is not needed for the tested browser-accessible provider URL.

SyncBeats keeps the existing server timeline, NTP clock estimation, readiness, pause/resume and corrective seeks. HTML media playback starts asynchronously, so streaming does not inherit the buffer renderer's sample-scheduled start precision. The existing below-25ms goal must be measured rather than promised for this mode. No sync parameter table was changed.

## Verification boundary

- Source trace: renderer URL load, bridge mapping, URL resolver, proxy range forwarding and explicit download writer.
- Live SyncBeats provider check: browser-accessible HTTPS audio, HTTP 206, CORS `*`.
- Actual controller browser check: a 231.1-second song was ready with approximately 89.8 seconds buffered, before the entire song was buffered. Playback advanced, pause held position, and paused seeking worked.
- Two local controller players started from a common epoch. Their `playing` callbacks differed by 22ms in one run. This is an event-timing observation, not an audible cross-device synchronization measurement.
- The local web integration passes TypeScript checking and all 147 frontend tests. The production build succeeds, and its generated service worker places network-only audio/resolver handling before the old default audio cache. Existing playback-hook lint diagnostics were not increased.
- Packaged ByTune 1.1.1 behavior and synchronized playback across separate physical devices remain unverified.

All SyncBeats implementation changes are confined to the current local branch. No commit, push or deployment was performed for this investigation.
