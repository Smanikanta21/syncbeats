# Room ambient modes and island expansion

Implemented locally; deployment is pending.

The room and Room visuals settings expose the same **Background on this device** control:

- **Off:** plain background; no room ambient nodes or GPU canvas.
- **Normal** (default): the existing custom light palette, with gentler music-reactive motion.
- **Auto:** the same lighter light effect, colored from the album cover. Missing artwork uses the normal palette.
- **Immersive:** optional GPU fluid simulation. Enabling it requires acknowledging the instruction to plug in this device because the effect can drain a lot of battery.

Mode and warning acknowledgement use `syncbeats_device_ambient_v1` in local browser storage, independently of cloud-synced appearance settings. Existing disabled backgrounds stay disabled; old enabled backgrounds become Normal. Account settings cannot enable the intensive effect on another device.

Only one room background runs at a time. The app-wide drifting background is omitted on room routes. Normal/Auto use broad, overlapping elliptical color fields with a gradual falloff and gentler beat pulses. A single shared 48px blur blends the fields instead of applying blur and blend filters to every light. They render at 30 fps and stop their loops while paused or hidden. EQ rendering and shared FFT sampling are also capped at 30 fps and suspend when unused or hidden. Immersive is loaded only when selected, uses a capped output resolution and frame rate, retains quality downgrade/fallback behavior, and releases GPU resources when disabled or hidden.

Immersive now drives the fluid continuously: bass produces broad waves, midrange rotates color currents, and treble adds finer ripples. The album palette blends between tracks without resetting the solver. On pause, currents gradually settle and rendering sleeps while retaining the final field; resuming wakes the same solver. An **Intensity** slider appears below either background selector in Immersive mode, defaults to 65%, and persists on this device (20–100%, in 5% steps). Both selectors synchronize, including across tabs. Storage failures retain the choice for the session.

The fluid renders at no more than 30 fps, with DPR capped at 1 and its longest output edge capped at 1440 pixels. Sustained slow frames lower simulation quality while preserving the existing field, then fall back to lighter ambience if necessary. Hidden tabs, Off, and reduced motion stop rendering and release the solver. Live system reduced-motion changes can stop and restart the effect without refreshing; hardware classification is kept separate from this live preference.

Artwork extraction groups nearby shades by their area in the image, retaining muted and monochrome artwork. It no longer favors small saturated logos or invents complementary colors. Thumbnail letterboxing is downweighted; the second color must represent a substantial region, otherwise the primary tone is reused. Auto and Immersive select album colors directly, so the hidden legacy `dynamicBackgroundColors` flag cannot bypass Immersive extraction. Failed proxy/CORS loads return no album palette, use the configured fallback, and are evicted from the cache so later loads can retry.

The pill and extended island both open directly. Incoming and outgoing content keep fixed dimensions while the shell expands, avoiding narrow-layout reflow and an intermediate closing step. Hover cleanup cannot close deliberate expansion. Outside click and Escape still close the panel. The outer outline, glow, and rotating search border are removed, along with the unused glow setting. The expanded player has no profile shortcut, title row, or X.

Validation used the actual components in a temporary local fixture, removed afterward:

- Normal is the default; both selectors update together.
- Before Immersive confirmation, no GPU canvas mounts; cancellation preserves the mode.
- Auto extracted both colors from a two-color cover fixture without a GPU canvas.
- Off removed all room and app-wide ambient layers; no horizontal overflow at 390 px.
- Unsupported GPU rendering retained the lighter fallback.
- Extended-to-expanded geometry grew monotonically in sampled browser frames; removed profile/header/close controls stayed absent.
- Island/state, ambient preference checks and the existing fluid math checks cover the corresponding state and fallback rules.

The Immersive extension was checked with actual components in a second temporary fixture, also removed afterward:

- WebGL shaders compiled and drew nonzero pixels; changing artwork changed sampled output colors.
- Both intensity sliders synchronized to 100%; both fit at 390px without horizontal overflow.
- Paused rendering settled and the draw counter stayed unchanged over a 1.5-second sample; resume restarted drawing.
- Off and live reduced motion stopped drawing; enabling Immersive again and clearing reduced motion restarted successfully on the same canvas.
- A 3200×1800 viewport used a 1440×810 drawing buffer.
- All 66 frontend tests passed, including music envelopes, preference persistence, resource cleanup, resolution caps, visibility subscriptions, and reduced-motion recovery. Targeted ESLint and TypeScript checks passed.

The palette correction added 11 regression tests covering dominant muted colors, real secondary regions, monochrome artwork, letterboxing, transparent pixels, CORS/load recovery, proxy reuse, shared requests, and track-change races. The last valid palette stays visible until new artwork is ready, avoiding a custom-color flash between tracks. All 77 frontend tests, targeted ESLint, and TypeScript checks passed. A temporary browser fixture loaded the official Lauv “I Like Me Better” artwork through the actual image proxy and canvas; its palette was `#f0f0f1, #f0f0f1`, matching the dominant pale artwork. The previous extractor chose `#115cbe, #aab088`. The fixture was removed afterward.

The fixture does not establish multi-device playback correctness or measured GPU/battery savings. Hardware profiling remains needed for those measurements.
