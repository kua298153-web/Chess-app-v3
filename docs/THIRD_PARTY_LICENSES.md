# Third-Party Licenses & Attributions

Ashlok Chess builds upon the following open-source libraries, engines, artwork, and frameworks:

| Component | Version | License | Usage in Ashlok Chess |
|---|---|---|---|
| **Stockfish** (`stockfish.js` WASM) | 19.0.2 | GPL-3.0-or-later | Sole offline chess analysis engine & default Play opponent (`app/src/main/assets/www/engine/`). |
| **Chessground** | 10.5.0 | GPL-3.0-or-later | Interactive chess board UI, drag/drop, move highlights, and variation/study SVG shapes (`[cal]`/`[csl]`). |
| **chessops** | 0.15.2 | GPL-3.0-or-later | Move legality, FEN/PGN parsing & serialization, SAN conversion, and backend server-authoritative move validation. |
| **Chessnut Pro SVG Piece Set** | — | Apache-2.0 | Offline SVG chess piece artwork (`web/src/assets/pieces/`). |
| **Fastify & `@fastify/websocket` / `@fastify/cors`** | 5.x / 11.x | MIT | Backend HTTP REST & WebSocket multiplayer server (`/backend/`). |
| **node-postgres (`pg`)** | 8.x | MIT | PostgreSQL connection pool and schema migrations for accounts, games, friends, tournaments, and study sync. |
| **Jetpack Compose & AndroidX WebView** | BOM 2025.x | Apache-2.0 | Native Android UI shell, Edge-to-Edge insets, ServiceWorker asset interception, and system integrations. |
| **Ashlok Tactician / Club Positional Bots** | 1.0 | GPL-3.0-or-later | Original UCI Web Worker opponents using `chessops`. |
| **Tactical Puzzles (`VERIFIED_PUZZLES`)** | 1.0 | CC0 / Public Domain | Classic mate patterns & original curated tactical training positions verified with `chessops`. |
