import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import WebSocket from 'ws';
import { MemoryStore } from '../dist/db/store.js';
import { buildServer } from '../dist/server.js';

interface WsEnvelope {
  type: string;
  gameId?: string;
  payload?: Record<string, unknown>;
}

function createMessageQueue(ws: WebSocket): {
  nextOfType: (type: string, timeoutMs?: number) => Promise<WsEnvelope>;
} {
  const buffer: WsEnvelope[] = [];
  const waiters: Array<{
    type: string;
    resolve: (msg: WsEnvelope) => void;
    reject: (err: Error) => void;
    timer: NodeJS.Timeout;
  }> = [];

  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString()) as WsEnvelope;
    const waiterIdx = waiters.findIndex((w) => w.type === msg.type);
    if (waiterIdx >= 0) {
      const waiter = waiters.splice(waiterIdx, 1)[0];
      clearTimeout(waiter.timer);
      waiter.resolve(msg);
      return;
    }
    buffer.push(msg);
  });

  return {
    nextOfType(type: string, timeoutMs = 4000): Promise<WsEnvelope> {
      const existingIdx = buffer.findIndex((m) => m.type === type);
      if (existingIdx >= 0) {
        return Promise.resolve(buffer.splice(existingIdx, 1)[0]);
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = waiters.findIndex((w) => w.resolve === resolve);
          if (idx >= 0) waiters.splice(idx, 1);
          reject(new Error(`Timed out waiting for WS message "${type}"`));
        }, timeoutMs);
        waiters.push({ type, resolve, reject, timer });
      });
    },
  };
}

async function openWs(url: string): Promise<{ ws: WebSocket; queue: ReturnType<typeof createMessageQueue> }> {
  const ws = new WebSocket(url);
  const queue = createMessageQueue(ws);
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', (err) => reject(err));
  });
  return { ws, queue };
}

test('REST API auth, friends, tournaments, non-destructive study sync, and reports', async () => {
  const supabaseSecret = 'test-supabase-hs256-secret';
  const ctx = await buildServer({
    store: new MemoryStore(),
    jwtSecret: 'test-ashlok-secret',
    supabaseJwtSecret: supabaseSecret,
    logger: false,
  });

  const addr = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
  try {
    // 1. Register two users
    const regA = await fetch(`${addr}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'GrandAlice', password: 'password123', email: 'alice@ashlok.dev' }),
    });
    assert.equal(regA.status, 201);
    const alice = (await regA.json()) as { token: string; user: { id: string; username: string } };
    assert.equal(alice.user.username, 'GrandAlice');

    const dup = await fetch(`${addr}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'grandalice', password: 'password123' }),
    });
    assert.equal(dup.status, 409);

    const regB = await fetch(`${addr}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'MasterBob', password: 'password456' }),
    });
    assert.equal(regB.status, 201);
    const bob = (await regB.json()) as { token: string; user: { id: string; username: string } };

    // 2. Login + wrong password rejection + /me
    const badLogin = await fetch(`${addr}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'GrandAlice', password: 'wrong' }),
    });
    assert.equal(badLogin.status, 401);

    const meRes = await fetch(`${addr}/api/auth/me`, {
      headers: { Authorization: `Bearer ${alice.token}` },
    });
    assert.equal(meRes.status, 200);

    // 3. Friends request & accept
    const frReq = await fetch(`${addr}/api/friends/request`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${alice.token}`,
      },
      body: JSON.stringify({ username: 'MasterBob' }),
    });
    assert.equal(frReq.status, 200);

    const bobFriendsRes = await fetch(`${addr}/api/friends`, {
      headers: { Authorization: `Bearer ${bob.token}` },
    });
    const bobFriendsJson = (await bobFriendsRes.json()) as {
      friends: Array<{ id: string; username: string; status: string }>;
    };
    assert.equal(bobFriendsJson.friends.length, 1);
    assert.equal(bobFriendsJson.friends[0].status, 'pending_incoming');

    const acceptRes = await fetch(`${addr}/api/friends/respond`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bob.token}`,
      },
      body: JSON.stringify({ friendId: bobFriendsJson.friends[0].id, action: 'accept' }),
    });
    assert.equal(acceptRes.status, 200);

    // 4. Tournaments list & join
    const tRes = await fetch(`${addr}/api/tournaments`, {
      headers: { Authorization: `Bearer ${alice.token}` },
    });
    const tJson = (await tRes.json()) as { tournaments: Array<{ id: string; joined: boolean }> };
    assert.ok(tJson.tournaments.length >= 2);
    const joinRes = await fetch(`${addr}/api/tournaments/${tJson.tournaments[0].id}/join`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${alice.token}` },
    });
    assert.equal(joinRes.status, 200);

    // 5. Non-destructive study sync
    const sync1 = await fetch(`${addr}/api/studies/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${alice.token}`,
      },
      body: JSON.stringify({ studies: [{ id: 'st_1', title: 'Ruy Lopez', updatedAt: 100 }] }),
    });
    assert.equal(sync1.status, 200);

    const sync2 = await fetch(`${addr}/api/studies/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${alice.token}`,
      },
      body: JSON.stringify({ studies: [{ id: 'st_2', title: 'Sicilian', updatedAt: 200 }] }),
    });
    const sync2Json = (await sync2.json()) as { studies: Array<{ id: string }> };
    assert.equal(sync2Json.studies.length, 2, 'Syncing new study must preserve earlier cloud studies');

    // 6. Verify Supabase HS256 JWT support
    const b64 = (s: string) =>
      Buffer.from(s, 'utf8').toString('base64').replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
    const h = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const p = b64(
      JSON.stringify({
        sub: alice.user.id,
        email: 'alice@ashlok.dev',
        exp: Math.floor(Date.now() / 1000) + 600,
      })
    );
    const sig = b64(crypto.createHmac('sha256', supabaseSecret).update(`${h}.${p}`).digest() as unknown as string);
    // Recompute sig with Buffer directly:
    const sigB64 = crypto
      .createHmac('sha256', supabaseSecret)
      .update(`${h}.${p}`)
      .digest()
      .toString('base64')
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replaceAll('=', '');
    void sig;
    const supaMe = await fetch(`${addr}/api/auth/me`, {
      headers: { Authorization: `Bearer ${h}.${p}.${sigB64}` },
    });
    assert.equal(supaMe.status, 200);
  } finally {
    await ctx.app.close();
  }
});

test('Authoritative WebSocket multiplayer: moves, illegal rejection, clocks, seq idempotency, reconnect, Elo & history', async () => {
  const ctx = await buildServer({
    store: new MemoryStore(),
    jwtSecret: 'test-ws-secret',
    logger: false,
  });
  const addr = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
  const wsUrl = `${addr.replace('http://', 'ws://')}/ws`;

  try {
    const regW = await fetch(`${addr}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'WhiteHero', password: 'password123' }),
    });
    const white = (await regW.json()) as { token: string; user: { id: string; username: string } };

    const regB = await fetch(`${addr}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'BlackChallenger', password: 'password123' }),
    });
    const black = (await regB.json()) as { token: string; user: { id: string; username: string } };

    const clientW = await openWs(wsUrl);
    const clientB = await openWs(wsUrl);

    const tc = {
      id: 'blitz_3_2',
      label: '3+2 Blitz',
      category: 'blitz',
      baseSeconds: 180,
      incrementSeconds: 2,
      delaySeconds: 0,
      delayType: 'increment',
    };

    // White creates private room
    clientW.ws.send(
      JSON.stringify({
        type: 'init_game',
        payload: {
          roomCode: 'ASHLOK1',
          playerId: white.user.id,
          token: white.token,
          playerName: white.user.username,
          rated: true,
          timeControl: tc,
        },
      })
    );
    const added = await clientW.queue.nextOfType('game_added');
    assert.equal(added.payload?.roomCode, 'ASHLOK1');
    const gameId = String(added.gameId);

    // Black joins via roomCode
    clientB.ws.send(
      JSON.stringify({
        type: 'join_room',
        payload: {
          gameId: 'ASHLOK1',
          playerId: black.user.id,
          token: black.token,
          playerName: black.user.username,
        },
      })
    );

    const joinedW = await clientW.queue.nextOfType('game_joined');
    const joinedB = await clientB.queue.nextOfType('game_joined');
    assert.equal(joinedW.payload?.gameId, gameId);
    assert.equal(joinedB.payload?.gameId, gameId);

    // Reject illegal move from White (e2e5)
    clientW.ws.send(
      JSON.stringify({
        type: 'move',
        payload: { gameId, move: { from: 'e2', to: 'e5' }, seq: 1 },
      })
    );
    const illegalAlert = await clientW.queue.nextOfType('game_alert');
    assert.match(String(illegalAlert.payload?.message), /Illegal/i);

    // Reject out-of-turn move from Black
    clientB.ws.send(
      JSON.stringify({
        type: 'move',
        payload: { gameId, move: { from: 'e7', to: 'e5' }, seq: 1 },
      })
    );
    const turnAlert = await clientB.queue.nextOfType('game_alert');
    assert.match(String(turnAlert.payload?.message), /turn/i);

    // Play Scholar's Mate with small delay to test authoritative server clock deduction
    await new Promise((r) => setTimeout(r, 60));
    clientW.ws.send(JSON.stringify({ type: 'move', payload: { gameId, move: { from: 'e2', to: 'e4' }, seq: 1 } }));
    const m1W = await clientW.queue.nextOfType('move');
    await clientB.queue.nextOfType('move');
    assert.equal(m1W.payload?.seq, 1);

    // Re-send duplicate seq=1 -> server ignores cleanly without mutating moves
    clientW.ws.send(JSON.stringify({ type: 'move', payload: { gameId, move: { from: 'e2', to: 'e4' }, seq: 1 } }));
    const dupAck = await clientW.queue.nextOfType('game_time');
    assert.ok(typeof dupAck.payload?.whiteClockMs === 'number');

    await new Promise((r) => setTimeout(r, 60));
    clientB.ws.send(JSON.stringify({ type: 'move', payload: { gameId, move: { from: 'e7', to: 'e5' }, seq: 2 } }));
    const m2B = await clientB.queue.nextOfType('move');
    await clientW.queue.nextOfType('move');
    assert.ok(Number(m2B.payload?.blackClockMs) > 179_000, 'Black received increment after think');

    // Test Black disconnect + reconnect sync_state recovery
    clientB.ws.close();
    await clientW.queue.nextOfType('opponent_disconnected');

    const clientB2 = await openWs(wsUrl);
    clientB2.ws.send(
      JSON.stringify({
        type: 'join_room',
        payload: {
          gameId,
          playerId: black.user.id,
          token: black.token,
          playerName: black.user.username,
        },
      })
    );
    const synced = await clientB2.queue.nextOfType('sync_state');
    await clientW.queue.nextOfType('opponent_reconnected');
    assert.equal((synced.payload?.moves as unknown[]).length, 2);

    // Continue Scholar's Mate: 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7#
    clientW.ws.send(JSON.stringify({ type: 'move', payload: { gameId, move: { from: 'd1', to: 'h5' }, seq: 3 } }));
    await clientW.queue.nextOfType('move');
    await clientB2.queue.nextOfType('move');

    clientB2.ws.send(JSON.stringify({ type: 'move', payload: { gameId, move: { from: 'b8', to: 'c6' }, seq: 4 } }));
    await clientW.queue.nextOfType('move');
    await clientB2.queue.nextOfType('move');

    clientW.ws.send(JSON.stringify({ type: 'move', payload: { gameId, move: { from: 'f1', to: 'c4' }, seq: 5 } }));
    await clientW.queue.nextOfType('move');
    await clientB2.queue.nextOfType('move');

    clientB2.ws.send(JSON.stringify({ type: 'move', payload: { gameId, move: { from: 'g8', to: 'f6' }, seq: 6 } }));
    await clientW.queue.nextOfType('move');
    await clientB2.queue.nextOfType('move');

    clientW.ws.send(JSON.stringify({ type: 'move', payload: { gameId, move: { from: 'h5', to: 'f7' }, seq: 7 } }));
    await clientW.queue.nextOfType('move');
    await clientB2.queue.nextOfType('move');

    const endedW = await clientW.queue.nextOfType('game_ended');
    const endedB = await clientB2.queue.nextOfType('game_ended');
    assert.match(String(endedW.payload?.result), /1-0 · Checkmate/);
    assert.match(String(endedB.payload?.result), /1-0 · Checkmate/);

    // Verify rated Elo updated and game persisted in /api/games & /api/leaderboard
    const lbRes = await fetch(`${addr}/api/leaderboard?category=blitz`);
    const lbJson = (await lbRes.json()) as {
      entries: Array<{ username: string; rating: number; wins: number }>;
    };
    const wEntry = lbJson.entries.find((e) => e.username === 'WhiteHero');
    const bEntry = lbJson.entries.find((e) => e.username === 'BlackChallenger');
    assert.ok(wEntry && wEntry.rating > 1500 && wEntry.wins === 1);
    assert.ok(bEntry && bEntry.rating < 1500);

    const gamesRes = await fetch(`${addr}/api/games`, {
      headers: { Authorization: `Bearer ${white.token}` },
    });
    const gamesJson = (await gamesRes.json()) as {
      games: Array<{ id: string; result: string; status: string; movesSan: string[] }>;
    };
    assert.equal(gamesJson.games.length, 1);
    assert.equal(gamesJson.games[0].status, 'white_win');
    assert.equal(gamesJson.games[0].movesSan[6], 'Qxf7#');

    clientW.ws.close();
    clientB2.ws.close();
  } finally {
    await ctx.app.close();
  }
});

test('WebSocket matchmaking, draw offer/accept, and chat', async () => {
  const ctx = await buildServer({ store: new MemoryStore(), logger: false });
  const addr = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
  const wsUrl = `${addr.replace('http://', 'ws://')}/ws`;

  try {
    const p1 = await openWs(wsUrl);
    const p2 = await openWs(wsUrl);

    p1.ws.send(JSON.stringify({ type: 'init_game', payload: { playerId: 'g1', playerName: 'GuestOne', rated: false } }));
    await p1.queue.nextOfType('game_added');

    p2.ws.send(JSON.stringify({ type: 'init_game', payload: { playerId: 'g2', playerName: 'GuestTwo', rated: false } }));
    const j1 = await p1.queue.nextOfType('game_joined');
    await p2.queue.nextOfType('game_joined');
    const gameId = String(j1.gameId);

    p1.ws.send(JSON.stringify({ type: 'chat', payload: { gameId, text: 'Good luck!' } }));
    const chat2 = await p2.queue.nextOfType('chat');
    assert.equal((chat2.payload?.chatMessage as { text: string }).text, 'Good luck!');

    p1.ws.send(JSON.stringify({ type: 'draw_offer', payload: { gameId } }));
    await p2.queue.nextOfType('draw_offer');

    p2.ws.send(JSON.stringify({ type: 'draw_accept', payload: { gameId } }));
    const end1 = await p1.queue.nextOfType('game_ended');
    assert.match(String(end1.payload?.result), /1\/2-1\/2/);

    p1.ws.close();
    p2.ws.close();
  } finally {
    await ctx.app.close();
  }
});
