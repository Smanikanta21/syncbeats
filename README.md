# SyncBeats

Listen together, on your own devices. SyncBeats is an open-source, self-hostable music app that lets a group join one room, build a shared queue, and control synchronized playback from their browsers.

[Try SyncBeats](https://www.syncbeats.in) · [Join the Mac beta list](https://www.syncbeats.in/mac-beta) · [Get started locally](dev/LOCAL_DEVELOPMENT.md) · [Contribute](CONTRIBUTING.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/Smanikanta21/syncbeats/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Smanikanta21/syncbeats/actions/workflows/ci.yml)

## What you can do

- Create or join a room and invite people with a room code or QR code.
- Build a shared queue, share local audio you have the rights to use, and play, pause, or seek together.
- Let any participant control playback, with host-managed private rooms and join approval.
- Adjust participant volume and use the room's audio and visualizer controls.
- Explore music search and playlist integrations when the relevant providers are configured.

The landing page includes an interactive demo with original synthesized audio. Its device tiles are simulated. Try a real room on two devices to evaluate synchronization.

## How synchronization works

The server owns room state and broadcasts a shared playback timeline. Each browser estimates its clock offset with NTP-style round trips, schedules playback against server time, and corrects excessive drift with a short crossfade seek. Network quality determines adaptive synchronization thresholds.

**Less than 25 ms is a design target, not a guarantee.** Network jitter, browser behavior, device audio latency, and the first seconds after joining affect results. See the [architecture diagrams](docs/SYSTEM_DESIGN_DIAGRAMS.md) and [global sync design](docs/GLOBAL_SYNC_DESIGN.md).

## Mac app and beta testing

The native Swift Mac app is in development. [Request a beta invitation](https://www.syncbeats.in/mac-beta) with your email and consent; you can optionally share your Mac chip, macOS version, and testing interests. Joining the list does not create an account or provide an app download. Invitations will be sent when a test build is available.

Follow the [roadmap](docs/ROADMAP.md) for contribution areas and planned work. Native playback and local relay features still need their own device testing.

## Run it locally

Use Node.js 24 LTS and npm. PostgreSQL is needed for rooms and accounts; Docker Compose can provide a disposable local database.

These commands are for a fresh clone. Keep any existing environment files if you already have local configuration.

```bash
git clone https://github.com/Smanikanta21/syncbeats.git
cd syncbeats

cp .env.example .env
cp dev/frontend/.env.example dev/frontend/.env
# Edit .env and replace JWT_SECRET with your own random value.

docker compose -f docker-compose.dev.yml up -d postgres

cd dev/syncbeats-server
export DOTENV_CONFIG_PATH=../../.env
npm ci
npm run prisma:generate
npx prisma migrate deploy
npm run dev
```

In another terminal:

```bash
cd dev/frontend
npm ci
npm run dev
```

Open **http://localhost:3000**. The backend runs at **http://localhost:4000** and exposes `/health`. Use a fresh local database for the migration command above.

The landing-page demo works without provider accounts. See the [full setup and verification guide](dev/LOCAL_DEVELOPMENT.md) for authenticated rooms and integrations.

## Which services do I need?

| Goal | Dependencies |
| --- | --- |
| Run the web app and backend | Node.js 24, npm, PostgreSQL with `pg_trgm`, a local `JWT_SECRET` and the two environment files above. Docker is one way to run PostgreSQL. |
| Sign in | Configure Resend and a verified sender for email verification, or your own Google OAuth app. |
| Search saved metadata | PostgreSQL and the Node process. A new database has no songs. The [benchmark fixture](docs/PERFORMANCE.md) works without a provider account. |
| Play online tracks | Set server-side `RAPID_API_KEY` or `RAPID_API_KEYS` for the YouTube MP3 provider. Browsers [stream directly from the CDN](docs/AUDIO_DELIVERY.md). |
| Import playlists | Configure the provider integration used by the import flow. Saved playlist search itself queries PostgreSQL. |
| Inspect or monitor | The private database visualizer, separate telemetry database and Sentry are optional. Sentry requires your own DSN. |

A single Node process owns live room state. **Redis is optional** and its Socket.IO adapter only distributes broadcasts. Keep one authority per room. S3, CloudFront, a server audio cache, a separate search cluster and a standalone sync service are unnecessary for current web playback. See [system design](docs/SYSTEM_DESIGN_DIAGRAMS.md) and [audio delivery](docs/AUDIO_DELIVERY.md).

## Measure performance

From `dev/frontend`, run `npm run probe:latency -- https://api.syncbeats.in` to [measure the live connection](docs/PERFORMANCE.md#measure-a-production-connection) without joining a room. Omit the URL to test localhost. For an end-to-end check, [preview the local player against production](docs/PERFORMANCE.md#preview-the-web-player-against-the-live-api) in a dedicated test room. This uses live data. To restrict the diagnostic page and its player links to one verified account, configure the [private playback test](docs/PERFORMANCE.md#private-playback-test).

Saved songs appear as soon as the database responds. Search results use short-lived metadata caching and PostgreSQL trigram indexes. The [performance guide](docs/PERFORMANCE.md) includes before-and-after timings, a disposable 100,000-song fixture, a three-client network probe and instructions for reading `Server-Timing`. Report browser, devices and network conditions with results. Ping time alone cannot demonstrate speaker alignment.

## Repository layout

| Directory | Purpose |
| --- | --- |
| `dev/frontend/` | Next.js 16, React 19, Tailwind CSS 4 web client |
| `dev/syncbeats-server/` | Express, Socket.IO, Prisma and PostgreSQL backend |
| `dev/db-visualizer/` | Optional database inspection app; keep it on a trusted network |
| `Syncbeats(apple)/` | Native Swift client in development |
| `docs/` | Architecture, roadmap, release checks and investigation notes |

## Branches and releases

| Branch | Purpose |
| --- | --- |
| `main` | Production web release at [syncbeats.in](https://www.syncbeats.in) |
| `nodejs-dev` | Web development and staging at [dev.syncbeats.in](https://dev.syncbeats.in) |
| `macos-dev` | Native Apple client development |

Start web contributions from `nodejs-dev` in your fork and open a focused pull request against that branch. Production changes reach `main` after review and staging checks. Routine Dependabot version-update PRs are paused; dependency upgrades should be proposed and tested deliberately.

## Help improve SyncBeats

Start with a reproducible bug report, a documentation fix, or an accessibility improvement. The [contribution guide](CONTRIBUTING.md) explains branches, package checks, and multi-device verification. Use the GitHub issue templates for bugs and feature ideas. Maintainers will mark suitable issues `good first issue` or `help wanted` as they are scoped.

Want to introduce the project to a developer group? Use the [demo and contributor outreach guide](docs/OPEN_SOURCE_PLAN.md#show-the-project-to-developers).

Please follow the [code of conduct](CODE_OF_CONDUCT.md). Report vulnerabilities privately using the [security policy](SECURITY.md).

## Privacy and service terms

The hosted service publishes its [privacy policy](https://www.syncbeats.in/privacy-policy), [terms of service](https://www.syncbeats.in/terms-of-service), and [cookie settings](https://www.syncbeats.in/cookie-settings). Optional usage analytics require opt-in. Mac beta requests are saved only with consent and retained for up to 180 days. Self-hosters are responsible for their own deployment's policies and configuration.

## License

Original SyncBeats code is licensed under [MIT](LICENSE). It permits personal and commercial reuse, modification, and distribution with the license and copyright notice retained. Dependencies and third-party content keep their own terms; see [third-party notices](THIRD_PARTY_NOTICES.md). The license does not grant rights to music supplied by users or external services.
