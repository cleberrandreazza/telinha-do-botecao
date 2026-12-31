# Repository Guidelines

Guidance for AI assistants working on **Telinha do Botecão** — a free, open-source, no-signup P2P screen-sharing app (WebRTC frontend + Node signaling server + Tauri/Rust desktop). Repo: `cleberrandreazza/telinha-do-botecao`, MIT.

## Agent Workflow

- **Read `docs/agentes.md` before delegating or implementing.** The orchestrator (Claude Opus, `medium`) decides scope and acceptance; code goes to subagents through `delegate_task`, always at `low`.
- If you were started as a subagent, do the task yourself: no further delegation, no commit or push unless the task says so.
- Whoever wrote the code does not review it. At most 3 attempts per task. Clean up everything the task created.
- Merging to `main` and releasing require the user's approval. Reply to the user in Portuguese.
- **Keep the GitHub Projects card updated:** every issue worked on must be in Project 1 (`cleberrandreazza/projects/1`). Move the card to `Fazendo` when work starts, to `Em testes` when the PR is opened/ready for the user to test, to `Aguardando publicação` when merged and waiting for release, to `Publicado` after release, and to `Não vou fazer` if dropped. Add the issue to the project first if it is missing. Never end a task leaving the card in the old column; if `gh` lacks permission, say so explicitly in the delivery. See `docs/agentes.md`.
- **Never open a PR against a release that is being published:** before opening a PR or changing its base, confirm that the target `release/vX.Y.Z` branch is the next open release — not one already merged into `main` or with the `Release desktop` workflow running / tag `vX.Y.Z` already created. If the release is already being published, wait for the next `release/vX.Y.(Z+1)` branch to be created automatically (or create it from updated `main`) and use that as the base.

## Project Overview

- **Purpose**: watch someone's screen without installing anything, without an account, without paying. Video flows peer-to-peer via WebRTC; the signaling server only makes the initial connection — no video passes through it.
- **Mission** (`docs/missao.md`): an open-source, fully free **laboratory** for a multi-person transmission algorithm with no paid infrastructure. Capacity comes from the participants themselves (P2P, relays between desktop apps) — SFU, paid TURN, or a media VPS are out of scope; the server only signals (Render free plan). Every architecture decision must be **measured** (CPU/upload of the sharer, FPS/quality of viewers) before being announced in the README. Render signaling + Open Relay free TURN are provisional.
- **Web and desktop are different platforms.** Desktop (Tauri) is the performance platform: native capture, hardware encode, relay, games. Web is the entry point: compatibility and simplicity, limited presets (`clampWebPreset` in `web/src/lib/desktopPrompt.ts`), no promise of the same performance for the sharer — but viewers on web still need good quality. Separate by `isTauriDesktop()` (`web/src/lib/utils.ts:141`) and measure each platform separately.
- **Deploy**: frontend → Vercel (`web/`), signaling server → Render (`server/`), desktop exe → GitHub Releases (tag `v*`). A plain `git push` on `main` updates web only (Vercel) and must not create tags or trigger a desktop release.

## Architecture & Data Flow

```mermaid
flowchart LR
  S["server/index.mjs :4000\nsignaling only"]
  W["web/ React frontend"]
  D["src-tauri/ Rust desktop"]
  V["viewer"]
  W <-->|WebSocket signaling| S
  D <-->|WebSocket signaling| S
  W -->|WebRTC P2P video+audio| V
  D -->|WebRTC P2P video+audio| V
```

- **Signaling**: sharer ↔ server ↔ viewer over WebSocket (`server/index.mjs`, port 4000). A client connects and sends `hello` → `create-room`/`join-room`; the server assigns a `peerId` and broadcasts `room-state`/`peer-joined`/`peer-left`. `start-sharing` makes the server relay `offer`/`answer`/`ice-candidate` between peers, then media flows P2P. Rooms live **in server memory** and vanish on restart — no DB, no accounts; the 6-char code is the invite. Empty rooms wait `ROOM_EMPTY_GRACE_MS` (30 s default, env-adjustable) before removal.
- **Web frontend**: `App.tsx` holds global state → `Room`/`Home`/`WatchPartyStage`. `lib/webrtc.ts` (`WebRTCManager`) owns `RTCPeerConnection`s, ABR and the monitor; `lib/signaling.ts` is the WS client; `lib/roomComms.ts` is the isolated room voice chat (PTT, ducking, voice/live volume 0–200%); `lib/diagnostics/` builds a `ConnectionMonitor` per connection (always-on light collection at 1 s `getStats()` + recording only while a `StatsPanel` is mounted).
- **Desktop (Rust)**: `native_stream/` is the native transmission core — WGC source enumeration → D3D11 texture → NVENC-direct or Media Foundation encode (no FFmpeg on the default path) → Opus audio → WebRTC via `str0m`, WASAPI loopback audio, TURN RFC 5766 with clean fallback, bitrate policy with `JOIN_GRACE`. Plus `capture.rs` (WGC enumerators), `pet_overlay.rs` (pet + pet-tool windows, main window show/hide/mode), `updater.rs` (portable auto-update), `party_guard.rs`/`party_local.rs` (watch-party gateway + local playback), `ai_router.rs` (peer telemetry → routing plan), `packet_buffer.rs` (P2P packet fragmentation/reassembly), `deep_link.rs` (`telinha://` handler), `discord_rpc.rs`, `desktop_prefs.rs` (autostart, close-to-tray).
- **Server modules**: `index.mjs` (HTTP + WS signaling, rooms/peers/chat/party/voice) imports ~12 siblings — `relay-protocol.mjs` (peer serialization/telemetry), `room-presence.mjs` (nickname/avatar/presence), `voice-channels.mjs` (voice channel CRUD, holds, claims), `party.mjs` (watch-party constants/limits), `discord-*.mjs` (OAuth + pg store, AES-256-GCM), `moderation.mjs` (kick/ban), `client-version.mjs` (`MIN_CLIENT_VERSION`), `release-note.mjs`, `youtube-storyboard.mjs`, `link-preview.mjs` (SSRF-guarded URL preview), `chat-attachments.mjs` (attachment validation), `native-host.mjs` (encoder selection).
- **Version flow**: `tauri.conf.json.version` → read at Vite build time → `__DESKTOP_VERSION__` define → sent in the signaling `hello` message (`web/src/lib/signaling.ts`) → server compares against `MIN_CLIENT_VERSION` (`server/client-version.mjs`). Separately `__APP_VERSION__` (build ISO timestamp) powers `version.json` and the web update banner (`useVersionCheck`).
- **Desktop window state bridge**: the `main` window is the **single source of truth** for room/calls/transmissions/Watch Party. Pop-out `WebviewWindow`s are reactive mirrors via `@tauri-apps/api/event` (`emitTo`/`emit`/`listen`); `MediaStream` is not serializable, so sync via frames or native/loopback WebRTC. Every pop-out emits `telinha-pet-tool-ready` on mount and `main` replies with a full snapshot.
- **Watch Party**: the player stays a `<video>`; a room clock drives play/pause/seek (`expectedPosition`/`planCorrection` in `web/src/lib/party/partyClock.ts`, jump from 1.5 s). Signaling: `party-start` → `party-control` (play/pause/seek) → `party-queue-*` (add/remove/move/clear) → `party-join`/`party-leave` → `party-end`. Sources: single files via the Rust gateway on `127.0.0.1` (Range + up to 5 GB cache), HLS VOD via `hls.js`, BitTorrent BTIH via `librqbit` (desktop only), YouTube via IFrame Player API, Vimeo, and Stremio addons. Queue max 50 items, host-only reorder.

## Key Directories

```
telinha-do-botecao/
├── web/                    # React 18 frontend (telinha-web)
│   ├── src/
│   │   ├── App.tsx         # global app state (~4900 lines)
│   │   ├── main.tsx        # entry; pet-tool-main.tsx / pet-tool-chat.tsx for pop-outs
│   │   ├── components/     # ~70 UI components (Room, StreamViewer, Party*, Pet*, ui/ primitives)
│   │   ├── hooks/          # useDesktopUpdate.ts, useVersionCheck.ts
│   │   └── lib/            # business logic + 93 *.test.ts (webrtc, signaling, roomComms, diagnostics/, party/)
│   ├── vite.config.ts      # 4 rollup inputs (index + 3 pet-tool html), version.json manifest
│   └── tailwind.config.js  # MD3 design tokens
├── server/                 # Node ESM signaling server (telinha-server), flat .mjs + colocated tests
├── src-tauri/              # Rust/Tauri 2 desktop (native_stream/, capture, pet_overlay, updater)
├── scripts/                # load-test.mjs, viewer-bot/, post-release-note.mjs, check-exe-dlls.ps1, chrome probes
├── docs/                   # Portuguese technical docs (diagnostics, audio, media-engine, rooms, desktop, …)
├── .github/workflows/      # ci, release-desktop, relay-validation, stress-desktop, viewer-bot, release-note-discord
└── reports/                # bot output dir (gitignored)
```

## Development Commands

**Root** (`package.json`):

| Command | Does |
|---|---|
| `npm run install:all` | installs `server/` + `web/` deps |
| `npm run dev` | concurrently: `dev:server` (`node index.mjs`, :4000) + `dev:web` (Vite, :3000) |
| `npm test` | **web tests only** (`npm test --prefix web`) |
| `npm run test:load` | `node scripts/load-test.mjs` (signaling load) |
| `npm run test:relay` | `node scripts/viewer-bot/relay-bot.mjs` (phase 3b E2E) |
| `npm run tauri:dev` / `tauri:build` | `tauri dev` / `tauri build --no-bundle` (portable exe) |

**`web/`**: `npm run dev` (Vite :3000, host `0.0.0.0`) · `npm run build` (`tsc -b && vite build`) · `npm test` (Node test runner over 90 explicit `.test.ts` files) · `npm run preview`.

**`server/`**: `npm start`/`dev` (`node index.mjs`) · `npm test` (`node --test` over 12 explicit `.test.mjs`) · `npm run build` (`node --check` syntax check only).

**Rust** (run in `src-tauri/`): `cargo test --lib --locked` · release validation `cargo check --manifest-path src-tauri/Cargo.toml`. CI runs `-- --skip three_viewers_drain` then the drain test alone with `-- --test-threads=1` (it measures 12 Mbps × 3 viewers in real time).

**Desktop dev**: `npm run dev:server` in one terminal + `npm run tauri:dev` in another (`tauri dev` does NOT start the signaling server; Vite must be running).

**Mock mode** (no real transmission needed): `http://localhost:3000/?mock` (fake room: 3 broadcasters, 4 viewers, voice channels, watch-party snapshot) · `?mock&share` (simulates you streaming) · `?mock&discord` (Discord voice-channel room) · `?mock&cancel` (share-selector cancellation notice).

## Code Conventions & Common Patterns

- **Language**: ESM everywhere (`"type": "module"` in web + server). TypeScript strict in `web/` (`tsc -b`; `strict`, `moduleResolution: bundler`, `allowImportingTsExtensions`, `noFallthroughCasesInSwitch`, `forceConsistentCasingInFileNames`; `noUnusedLocals`/`noUnusedParameters` off). Server is plain `.mjs`. Rust edition 2021.
- **Portuguese comments/docs/test names**: comments, docs and test titles are PT-BR (web test names unaccented, server accented).
- **Tests colocated**: `<module>.test.ts` / `.test.mjs` beside the source; no `__tests__` dirs. **Explicit file lists** in the `test` script — a new test file must be appended to `scripts.test` in `web/package.json` and `server/package.json` (no globbing). Web tests import source with an explicit `.ts` extension (works via `allowImportingTsExtensions` + `--experimental-strip-types`).
- **Test framework**: `node:test` + `node:assert/strict`; no mocking library — hand-rolled `deferred()` promise helpers and `setTimeout(resolve, 0)` flushes.
- **Platform split**: `isTauriDesktop()` / `isDesktopProduction()` (`web/src/lib/utils.ts`); desktop changes must not break web; web presets clamped by `clampWebPreset`.
- **Design tokens / UI**: MD3 color roles read from `--c-*` CSS variables (`web/src/index.css`, mirroring `tailwind.config.js`) for live theme switching; fonts Plus Jakarta Sans (headlines) / Geist (body) / JetBrains Mono (code); `components/ui/Button.tsx` exposes `ButtonVariant = 'primary'|'secondary'|'ghost'|'danger'` and `ButtonSize = 'sm'|'md'|'lg'` via a `buttonClasses()` helper.
- **Diagnostics rules** (`docs/diagnostics.md`, `docs/audio.md`): a missing value stays **empty** — `null` in JSON means "the browser didn't expose it" and shows as **n/d**; never fill a missing metric from another metric (requested FPS ≠ measured; 1080p label ≠ track size ≠ encoder size ≠ received size). Zero is a real measurement and stays zero. Valid interval 200 ms–5 s; counter reset → `countersReset` (interval discarded, not a spike).
- **Audio rules** (`docs/audio.md`): `maxaveragebitrate=192000`/`usedtx=0` are receive preferences, not sent-bitrate config; `windowAudio` never omitted when audio present; the processing trio (`echoCancellation/noiseSuppression/autoGainControl: false`) is applied on the returned track, never inside `getDisplayMedia`; `track.label` never used for policy; `NotAllowedError` (cancel) never retried.
- **Animation** (`docs/animacoes.md`): strictly `motion/react` (the `motion` package, ^15) — never mix with `framer-motion` or manual CSS `@keyframes`. Never animate `width/height: "auto"` (use ResizeObserver px measurement or `layout`). Never rewrite existing variants/springs/delays unless asked — point diffs only. `initial={false}` on state-controlled inner elements. Pet-opened screens use `PetWindowTransition` as the only animation layer.
- **Pop-out windows** (`docs/janelas-desktop.md`): a pop-out reuses the **exact same React component** with a boolean mode prop (`fillWindow?`/`standalone?`) — drop card/modal styles (`rounded-xl`, `border`, `shadow-modal`, `bg-black/85`, `backdrop-blur-*`), root becomes `h-full w-full` + `bg-background`. All pop-outs use `decorations: false` and `<AppTitlebar>`/`<AppWindowControls>` from `web/src/components/ui/AppWindowControls.tsx` (drag and double-click handled in `web/src/lib/windowDrag.ts`; never add `data-tauri-drag-region`). Capabilities need `core:window:allow-start-dragging/close/minimize/maximize/toggle-maximize/is-maximized` + `os:allow-platform`.
- **Pet actions** (`telinha-pet-action`): `watch`, `party`, `join-party`, `live-preview` open **directly in the final screen**, never in an intermediate lobby/list.
- **State management**: no Redux/Zustand — pure React state (`useState`/`useRef` in `App.tsx` and components) + the signaling messages (`ClientMessage`/`ServerMessage` unions in `lib/types.ts`) as the event bus + `emitTo`/`listen` for the pet-window bridge. `main` window is the source of truth for desktop windows; `sessionStorage` for room session (`telinha-room-session`, 12 h TTL) + chat identity (`telinha-client-id`); `localStorage` for `audioMode`, addon config, desktop prefs.
- **Naming**: components PascalCase `.tsx`, one per file; lib modules camelCase `.ts`; types PascalCase in `lib/types.ts`; server modules kebab/camel `.mjs`; tests `*.test.*`.
- **Dependency injection**: Tauri uses `tauri::State<'_, T>` for managed state (`RouterState`, `PacketHub`, `PendingJoin`, `PartyGateway`); the server uses module-level `Map`/`Set` for rooms/peers/invites and a `createDiscordStore(databaseUrl)` factory.
- **Error handling**: Rust commands return `Result<T, String>` (`eprintln!` for setup errors); the server uses `.catch(() => null)` for optional operations and JSON `{ error: string }` responses; TS uses try/catch in async functions.
- **Bots/scripts**: ESM `.mjs` with header comment blocks documenting usage; env-var-driven config in CI (room codes never on the CLI in Actions, masked via `::add-mask::`); `FORBIDDEN` sets reject password flags; `shuttingDown` flag tolerates deliberate child kills.

## Important Files

- **Entry points**: `server/index.mjs` (signaling, :4000, `/health`) · `web/src/main.tsx` + `App.tsx` · `src-tauri/src/main.rs` + `lib.rs` · `web/src/pet-tool-main.tsx` / `pet-tool-chat.tsx` (+ `pet-tool-*.html` entries).
- **Config**: `package.json` (root, v0.1.27) · `web/package.json` · `server/package.json` (v0.1.7) · `web/vite.config.ts` · `web/tailwind.config.js` · `web/tsconfig.json` · `src-tauri/tauri.conf.json` (v0.1.27) · `src-tauri/Cargo.toml` · `src-tauri/capabilities/default.json` · `render.yaml` · `web/vercel.json` · `web/.env.example`.
- **Key modules**: `web/src/lib/types.ts` (`ClientMessage`/`ServerMessage` unions, `PeerInfo`, `ChatMessage`) · `webrtc.ts` · `signaling.ts` · `roomComms.ts` · `diagnostics/` · `party/partyClock.ts` · `server/relay-protocol.mjs` · `src-tauri/src/native_stream/webrtc.rs` (str0m) · `capture.rs` · `party_guard.rs`.
- **Workflows**: `ci.yml` (web tests+build on ubuntu Node 22; rust `cargo test` on windows) · `release-desktop.yml` (tag `v*` → exe) · `relay-validation.yml`, `stress-desktop.yml`, `viewer-bot.yml` (manual E2E/stress) · `release-note-discord.yml`.

## Runtime/Tooling Preferences

- **Node 22** (CI pins `node-version: 22`; web tests need ≥ 22.6 for `--experimental-strip-types`). README says 18+; release workflow uses Node 20. No `engines` field, no `.nvmrc`.
- **npm only** — lockfiles in root, `web/`, `server/`, `scripts/viewer-bot/`. CI uses `npm ci` / `npm ci --prefix web`. No yarn/bun/pnpm.
- **Rust**: stable via rustup, edition 2021, `rust-version = "1.77"`; MSVC Build Tools (C++ desktop workload) + WebView2 on Windows. Vendored patched crate via `[patch.crates-io] windows-capture`.
- **Key versions**: TypeScript ^5.6.3 · Vite ^6.0.0 · React 18.3.1 · Tailwind CSS ^3.4.15 (v3, not v4) · motion ^15.0.1 · video.js ^8.24.2 · lucide-react ^1.86.0 · tauri-controls ^0.4.0 · `ws` ^8.18.0 · `pg` ^8.16.3 · playwright ^1.49.1 · Tauri v2 (CLI ^2.12.6, api ^2.12.5).
- **Version sync rule**: `src-tauri/Cargo.toml` + `src-tauri/tauri.conf.json` + root `package.json` all carry the same version (0.1.27); the release workflow validates the tag against Cargo.toml + tauri.conf.json. `server/package.json` (0.1.7) is an independent floor (`MIN_CLIENT_VERSION` default); `web/package.json` (1.0.0) is independent.
- **Env vars — web** (`web/.env.example`, all optional): `VITE_SIGNAL_HOST` (host only, no scheme/port; set on Vercel to the Render host; fallback `${hostname}:4000`) · `VITE_SIGNALING_URL` (full ws URL, packaged desktop in production; fallback `wss://telinha-do-botecao.onrender.com`) · `VITE_GIPHY_API_KEY` (baked at build) · `VITE_TURN_*` (read in `web/src/lib/icePolicy.ts`).
- **Env vars — server** (`server/.env`, custom parser fills only *unset* vars so the Render panel wins): `DISCORD_CLIENT_ID/SECRET`, `DISCORD_BOT_TOKEN`, `DISCORD_REDIRECT_URI`, `DISCORD_TOKEN_ENCRYPTION_KEY`, `DATABASE_URL` (pg, gates the Discord store), `PUBLIC_WEB_URL`, `PUBLIC_APP_REDIRECT_URL`. Runtime: `PORT` (default 4000; Render sets 10000), `MIN_CLIENT_VERSION`, `ROOM_EMPTY_GRACE_MS`, `MAX_WEB_VIEWERS_PER_STREAM` (2).

## Testing & QA

- **Frameworks**: `node:test` (web + server) and `cargo test` (Rust). **No vitest/jest, no coverage tooling.**
- **Web**: `npm test --prefix web` → `node --experimental-strip-types --test` over 90 explicit `.test.ts` files under `web/src/lib/**` (incl. `party/`, `diagnostics/` subdirs); 625 `test()` calls. Lib-level only — no component tests.
- **Server**: `npm test --prefix server` → `node --test` over 12 explicit `.test.mjs` files; 92 tests. Untested: `index.mjs` and `chat-attachments.mjs`. **Not wired into root `npm test`.**
- **Rust**: `cargo test --lib --locked` in `src-tauri/` (290 `#[test]` across 34 files + 1 `#[tokio::test]`); the `three_viewers_drain_*` throughput test runs alone with `--test-threads=1`. Requires `web/dist` to exist (`tauri::generate_context!`).
- **The `@QA` rule**: every frontend change must pass `npm test` **and** `npm run build` inside `web/`. Use `http://localhost:3000/?mock` to visually validate player states without a real transmission.
- **CI** (`ci.yml`, PRs touching `src-tauri/**`, `web/**`): job `web` (ubuntu, Node 22: `npm ci --prefix web` → `npm test` → `npm run build`) + job `rust` (windows-latest, builds web dist first, then `cargo test`).
- **Manual QA docs**: `docs/diagnostics.md` § Testes (10-step Chrome/Edge walkthrough) · `docs/audio.md` tests A–E (A–D require human listening) · `docs/media-engine.md` phase-validation checklists · `docs/estresse-desktop.md` (stress workflow).
- **E2E/bot QA**: `viewer-bot` (headless Playwright viewers, diagnostics export every 5 min) · `relay-bot` (phase 3b, 3 desktop instances) · `stress-desktop` (cloud stress, runners × clients) · chrome probes (str0m late-join paint). All use disposable no-password rooms, masked codes, 7-day artifacts in `reports/`.
- **Release QA gate** (`docs/missao.md`): validate `npm --prefix web test` + `cargo check --manifest-path src-tauri/Cargo.toml` before tagging. `ROADMAP.md` gate: no phase may be marked `[x]` without real-execution evidence.
- **Release process** (`docs/desktop.md`): features go by PR into the open `release/vX.Y.Z` branch (created automatically, versions already bumped) → fill `docs/release-notes/X.Y.Z.md` → merging its PR into `main` tags the version, builds the exe, publishes the Release, posts the note to Discord, opens the next release branch and deletes the used one. Merge it only when the user asks to release.
