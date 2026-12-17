# Ashlok Chess Backend

Authoritative multiplayer WebSocket and REST server built with **Node.js**, **TypeScript**, **Fastify**, **`@fastify/websocket`**, **`chessops`**, and **PostgreSQL**.

## Capabilities

- **Authentication**: Scrypt salted password hashing + HMAC-SHA256 JWT tokens (`/api/auth/register`, `/api/auth/login`, `/api/auth/me`), with optional **Supabase Auth JWT verification** (`SUPABASE_JWT_SECRET`).
- **Server-Authoritative Multiplayer (`/ws`)**:
  - Public matchmaking queue and private invite room codes / friend challenge rooms (`chal-...`).
  - Server-side `chessops` legal-move, promotion, castling, en passant, threefold repetition, 50-move rule, insufficient material, stalemate, and checkmate validation.
  - Server-authoritative clocks supporting Increment, Bronstein delay, Simple delay, and automatic flag timeout enforcement.
  - Sequence (`seq`) idempotency for duplicate packets, turn locking, draw offers/declines, abort/resignation, blocked-player-aware chat, and full `sync_state` reconnection recovery.
- **Ratings, Friends, Tournaments, Study Sync & Moderation**:
  - Category Elo leaderboards (`bullet`, `blitz`, `rapid`, `classical`, `puzzle`), online game history persistence, friends system, daily/weekend tournaments, non-destructive study merge (`/api/studies/sync`), and abuse reporting/blocking (`/api/reports`).

## Local Setup

1. Install dependencies:
   ```bash
   npm --prefix backend install
   ```
2. Configure environment variables (never commit `.env`):
   ```bash
   cp backend/.env.example backend/.env
   # Set DATABASE_URL and a strong JWT_SECRET
   ```
3. Run PostgreSQL migrations:
   ```bash
   npm --prefix backend run migrate
   ```
   *(If `DATABASE_URL` is omitted during local testing or `ASHLOK_USE_MEMORY_DB=1` is set, the server falls back to an in-memory store for development/CI.)*
4. Build and run:
   ```bash
   npm --prefix backend run build
   npm --prefix backend start
   ```
5. Run backend test suite:
   ```bash
   npm --prefix backend test
   ```

## Deployment Notes

- Deploy to Render, Fly.io, Railway, or Google Cloud Run with `PORT`, `DATABASE_URL`, `JWT_SECRET`, and optional `SUPABASE_JWT_SECRET`.
- In the Android / Web app **Profile -> Backend & Cloud Sync**, set the deployed HTTPS origin (e.g. `https://chess-api.example.com`). Local Android emulator development can target `http://10.0.2.2:3000`.
