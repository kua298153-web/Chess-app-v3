# ASHLOK CHESS — Roadmap

## Completed Foundations (Current Release)
- [x] Offline-first Android WebView architecture with Stockfish 19.0.2 WASM bundled cleanly (`99,169,054` bytes uncompressed).
- [x] Six complete application sections: Home, Play, Analysis, Puzzles, Studies, Profile.
- [x] Modular UCI Engine Adapter system keeping Stockfish 19.0.2 isolated as the sole analysis engine.
- [x] Custom Time Control & Delay engine (Increment, Bronstein, Simple) + Interactive Board Editor.
- [x] Full-game Stockfish WDL Accuracy & Phase/Piece Reports + Move Explanations.
- [x] 20 verified offline tactical puzzles (`chessops`-validated) + Repertoire Studies with PGN variations & `[%cal]`/`[%csl]` annotations.
- [x] Authoritative Fastify + WebSocket + PostgreSQL + `chessops` multiplayer backend with auth, friends, leaderboards, tournaments, and non-destructive cloud study sync.

## Next Milestones
1. **Large Offline Puzzle Pack Expansion**
   - Import and shard CC0 Lichess puzzle subsets (5,000–25,000 puzzles) into compact gzipped JSON chunks bundled or lazily cached into IndexedDB by rating band & tactical theme.
2. **Native ARM64 Engine Device Verification**
   - Compile/test **PlentyChess 8.0.0** (`android-neon` ARM64) inside a dedicated JNI/Executable wrapper on physical ARM64 Android 14/15/16 (`targetSdk 36` W^X compliance) before enabling it in the Play opponent picker.
3. **Swiss & Arena Live Tournament Pairings**
   - Add automated round pairing, score tables, and tiebreak calculation (Buchholz / Sonneborn-Berger) inside `backend/src/multiplayer/TournamentScheduler.ts`.
4. **Cloud Game & Analysis Sync**
   - Add incremental background sync for local Analysis Report snapshots (`IndexedDB` <-> `PostgreSQL`) without blocking offline play or deleting local games on failure.
