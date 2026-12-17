# ASHLOK CHESS — Project Status

**Branch:** `feat/ashlok-complete-platform`  
**Package / Application ID:** `com.aistudio.ashlokchess.k7m2vx` (Android namespace `com.example`)  
**Engine:** Stockfish 19.0.2 Single-Threaded WASM (`99,169,054` bytes, embedded NNUE)

## Implemented Architecture & Sections

1. **Android & WebView Host (`app/src/main/java/com/example/MainActivity.kt`)**
   - Edge-to-edge Jetpack Compose shell wrapping `WebView` via `appassets.androidplatform.net` (zero-network local asset + Service Worker interception).
   - Lifecycle pause/resume hooks (`window.__ashlokOnLifecycle`) and system Back handling (`window.__ashlokHandleBack`).
   - System bar theme synchronization (`setSystemUiTheme`), clipboard copy (`copyToClipboard`), and native share sheet (`shareText`).
   - Hardened `network_security_config.xml` (HTTPS-only by default, loopback/emulator dev hosts `localhost` / `10.0.2.2` allowed for local backend testing).
   - Watchdog & explicit startup diagnostics screen with retry recovery (prevents silent blank startup).

2. **Home (`web/src/ui/HomeSection.ts`)**
   - Daily tactical puzzle quick card, quick-start pairings (vs Stockfish, Blitz, Rapid, Pass & Play), recent game resume, and engine readiness badge.

3. **Play (`web/src/ui/PlaySection.ts`)**
   - Modes: Human vs Stockfish 19.0.2, Human vs verified UCI Web Worker bots (`Ashlok Tactician`, `Ashlok Club Positional`), Offline 2-Player Pass & Play, and Online Multiplayer.
   - Time Controls: Bullet (`1+0`, `2+1`), Blitz (`3+0`, `3+2`, `5+0`, `5+3`), Rapid (`10+0`, `15+10`), Classical (`30+0`), Unlimited, and Custom Builder supporting Increment, Bronstein Delay, and Simple Delay.
   - Legal rules via `chessops`, promotion chooser, castling, en passant, 3-fold repetition & 50-move draws, undo/takeback, FEN/PGN import & export, Board Editor, saved games & replay, and Stockfish tactical hints.

4. **Analysis (`web/src/ui/AnalysisSection.ts`)**
   - Stockfish 19.0.2 is the **sole** analysis engine (`Skill Level 20`, `LimitStrength=false`, `UCI_ShowWDL=true`).
   - Multi-game PGN & FEN import/export, nested variations, depth/MultiPV configuration, Pause/Resume/Stop, interactive Eval Bar & SVG Eval Graph, ECO Opening classification, per-side Accuracy & Phase/Piece Reports, move explanations, and IndexedDB analysis caching.

5. **Puzzles (`web/src/ui/PuzzlesSection.ts`)**
   - 20 `VERIFIED_PUZZLES` checked end-to-end with `chessops` (covering forks, pins, skewers, back-rank mates, deflections, decoy sacrifices, underpromotions, smothered mate).
   - Daily challenge deterministic rotation, theme filtering, hints, Elo rating tracker (`1200+`), and streak persistence.

6. **Studies (`web/src/ui/StudiesSection.ts`)**
   - Multiple studies & chapters, White/Black repertoire tagging, nested PGN variations & NAGs (`!`, `?`, `!!`, `??`, `!?`, `?!`), interactive board arrows (`[%cal]`) and square highlights (`[%csl]`), chapter notes, and PGN import/export.

7. **Profile (`web/src/ui/ProfileSection.ts`)**
   - Dark / Light theme, 5 board themes & piece sets, sound toggle, backend server configuration, Registration / Login, Friends & Challenge links, Leaderboards, Tournaments, Non-destructive Study Cloud Sync, and Player Reports/Blocking.

8. **Multiplayer & Cloud Backend (`/backend/`)**
   - Node.js + TypeScript + Fastify + `@fastify/websocket` + `chessops` + PostgreSQL (`pg`).
   - Authoritative server-side move validation, server clocks/increments/delays, duplicate `seq` idempotency, reconnect `sync_state`, draw offers/declines, blocked-player-aware chat, Elo updates, and SQL migrations (`backend/migrations/001_initial.sql`).

## Verification Baseline

- **Web Build & Unit Tests:** `npm --prefix web run build` (`tsc --noEmit`, Vite bundle, Stockfish asset verification) and `npm --prefix web test` (**22/22 tests passing**).
- **Backend Build & Integration Tests:** `npm --prefix backend run build` and `npm --prefix backend test` (**3/3 suites passing**, covering REST auth, Supabase JWT, friends, tournaments, non-destructive study sync, and real two-client WebSocket games).
- **Android Tests & APK Build:** `./gradlew :app:testDebugUnitTest` and `./gradlew :app:assembleDebug` verified with uncompressed `stockfish-19-single.wasm` inside APK.
