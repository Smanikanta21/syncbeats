# Live account data and lazy library loading

Implemented locally in `dev/`; deployment is pending.

Playlist renames, deletions, track changes, imports, profile/settings changes, and device updates publish `account:changed` after successful authenticated writes. Socket subscribers join `account:<verified JWT subject>` through `account:subscribe`; client-supplied user IDs cannot select another account. Reconnecting authenticates again and revalidates account data. Leaving a playback room preserves this account connection.

An open library refreshes playlist metadata and the selected playlist's tracks after a change. Deleted selections close when the authoritative library no longer contains them. Opening the add-to-playlist modal, returning to the tab, regaining focus, and going online revalidate silently. Requests are coalesced, never overlap within a revalidator, and rerun when a write arrives during a fetch. Hidden or unopened views do not fetch. Account switches remount library/device views and stale responses are ignored.

`GET /api/playlists` returns the authenticated user's playlist summaries and track counts without song arrays. Songs are requested through the existing detail endpoint only when a playlist is opened. The search/library component is dynamically imported when its panel opens. Provider playlists remain an explicit YouTube-account fetch; SyncBeats playlists do not require a linked YouTube account to view or add songs. Queueing an entire playlist still uses the existing server behavior.

Profile, settings, and visible device views revalidate through the same notification mechanism. Cloud settings override stale browser snapshots while retaining defaults. Device ambient mode, power consent, and Immersive intensity remain in their separate device-local storage.

Clients must use the same backend, or backend instances connected by the existing Socket.IO Redis adapter. Editing an Apple Music playlist only in the local system library cannot generate a cloud event; the native app must first save/sync that change to SyncBeats. No native source or deployment configuration was changed here.

Validation:

- Frontend tests exercise account isolation, malformed events, burst coalescing, in-flight changes, hidden/closed views, reconnection cleanup, lazy summaries, track identity, and cloud settings precedence.
- `npm run test:account` runs server subscription/session-race checks plus real HTTP requests through the playlist router against an isolated in-memory catalog. Renames/removals update subsequent summaries, failed writes emit nothing, and track removal remains scoped to the owned playlist.
- A real Socket.IO websocket + authenticated HTTP fixture delivered rename/removal notifications to two same-account clients and none to a different account; a forged subscription was rejected.
- Both projects pass TypeScript checks. New account modules pass ESLint; larger existing UI files have pre-existing lint violations.

These checks do not establish native runtime integration or deployment across cloud instances. No production data was modified by the fixtures.
