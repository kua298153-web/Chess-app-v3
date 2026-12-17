import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { hashPassword, verifyPassword, type AuthService } from '../auth/authService.js';
import type { BackendStore } from '../db/store.js';
import type { RatingCategory, StoredOnlineGame, SyncedStudyPayload } from '../types.js';

function extractBearerToken(req: FastifyRequest): string | null {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return null;
  return auth.slice(7).trim() || null;
}

function mapStoredGameToHistoryEntry(game: StoredOnlineGame, viewerUserId: string) {
  const isWhite = game.whiteId === viewerUserId;
  const status =
    game.result === '1-0'
      ? 'white_win'
      : game.result === '0-1'
        ? 'black_win'
        : game.result === '1/2-1/2'
          ? 'draw'
          : 'active';

  return {
    id: game.id,
    title: `${game.whiteName} vs ${game.blackName}`,
    white: game.whiteName,
    black: game.blackName,
    opponentKind: 'online',
    opponentName: isWhite ? game.blackName : game.whiteName,
    timeControlLabel: game.timeControl?.label ?? '3+2 Blitz',
    result: game.result,
    reason: game.reason,
    fen: game.finalFen,
    initialFen: game.initialFen,
    movesUci: game.moves.map((m) => `${m.from}${m.to}${m.promotion ?? ''}`),
    movesSan: game.moves.map((m) => m.san),
    pgn: game.pgn,
    status,
    playerColor: isWhite ? 'white' : 'black',
    updatedAt: game.endedAt,
  };
}

export function registerApiRoutes(
  app: FastifyInstance,
  store: BackendStore,
  authService: AuthService
): void {
  const requireUser = async (req: FastifyRequest, reply: FastifyReply): Promise<string | null> => {
    const token = extractBearerToken(req);
    if (!token) {
      await reply.code(401).send({ error: 'Authentication required.' });
      return null;
    }
    const claims = authService.verifyToken(token);
    if (!claims) {
      await reply.code(401).send({ error: 'Invalid or expired auth token.' });
      return null;
    }
    return claims.sub;
  };

  app.get('/health', async () => {
    return { status: 'ok', service: 'ashlok-chess-backend', timestamp: Date.now() };
  });

  app.post('/api/auth/register', async (req, reply) => {
    const body = (req.body ?? {}) as { username?: string; password?: string; email?: string };
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const email = typeof body.email === 'string' && body.email.trim() ? body.email.trim() : null;

    if (!/^[a-zA-Z0-9_.-]{3,24}$/.test(username)) {
      return reply.code(400).send({
        error: 'Username must be 3-24 characters (letters, numbers, _, ., -).',
      });
    }
    if (password.length < 6) {
      return reply.code(400).send({ error: 'Password must be at least 6 characters.' });
    }

    try {
      const user = await store.createUser({
        username,
        email,
        passwordHash: hashPassword(password),
      });
      const token = authService.signToken(user);
      return reply.code(201).send({ token, user: authService.toPublicUser(user) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Registration failed.';
      return reply.code(msg.includes('exists') ? 409 : 400).send({ error: msg });
    }
  });

  app.post('/api/auth/login', async (req, reply) => {
    const body = (req.body ?? {}) as { username?: string; password?: string };
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!username || !password) {
      return reply.code(400).send({ error: 'Username and password are required.' });
    }

    const user = await store.findUserByUsername(username);
    if (!user || !verifyPassword(password, user.passwordHash)) {
      return reply.code(401).send({ error: 'Invalid username or password.' });
    }

    const token = authService.signToken(user);
    return { token, user: authService.toPublicUser(user) };
  });

  app.get('/api/auth/me', async (req, reply) => {
    const userId = await requireUser(req, reply);
    if (!userId) return;
    const user = await store.findUserById(userId);
    if (!user) return reply.code(404).send({ error: 'User account not found.' });
    return { user: authService.toPublicUser(user) };
  });

  app.get('/api/leaderboard', async (req) => {
    const query = (req.query ?? {}) as { category?: string };
    const rawCat = String(query.category || 'blitz').toLowerCase();
    const category: RatingCategory =
      rawCat === 'bullet' || rawCat === 'blitz' || rawCat === 'rapid' || rawCat === 'classical' || rawCat === 'puzzle'
        ? rawCat
        : 'blitz';
    const entries = await store.getLeaderboard(category, 25);
    return { entries };
  });

  app.get('/api/friends', async (req, reply) => {
    const userId = await requireUser(req, reply);
    if (!userId) return;
    const friends = await store.getFriends(userId);
    return { friends };
  });

  app.post('/api/friends/request', async (req, reply) => {
    const userId = await requireUser(req, reply);
    if (!userId) return;
    const body = (req.body ?? {}) as { username?: string };
    if (!body.username?.trim()) {
      return reply.code(400).send({ error: 'Target username is required.' });
    }
    try {
      await store.sendFriendRequest(userId, body.username.trim());
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Unable to send request.' });
    }
  });

  app.post('/api/friends/respond', async (req, reply) => {
    const userId = await requireUser(req, reply);
    if (!userId) return;
    const body = (req.body ?? {}) as { friendId?: string; action?: 'accept' | 'decline' | 'block' };
    if (!body.friendId || !['accept', 'decline', 'block'].includes(String(body.action))) {
      return reply.code(400).send({ error: 'Invalid friend request response payload.' });
    }
    try {
      await store.respondFriendRequest(userId, body.friendId, body.action!);
      return { ok: true };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Unable to update friend status.' });
    }
  });

  app.get('/api/tournaments', async (req) => {
    const token = extractBearerToken(req);
    const claims = token ? authService.verifyToken(token) : null;
    const tournaments = await store.listTournaments(claims?.sub ?? null);
    return { tournaments };
  });

  app.post('/api/tournaments/:id/join', async (req, reply) => {
    const userId = await requireUser(req, reply);
    if (!userId) return;
    const params = req.params as { id: string };
    try {
      await store.joinTournament(params.id, userId);
      return { ok: true };
    } catch (err) {
      return reply.code(404).send({ error: err instanceof Error ? err.message : 'Tournament not found.' });
    }
  });

  app.get('/api/games', async (req, reply) => {
    const userId = await requireUser(req, reply);
    if (!userId) return;
    const rows = await store.listUserGames(userId, 30);
    return { games: rows.map((g) => mapStoredGameToHistoryEntry(g, userId)) };
  });

  app.post('/api/studies/sync', async (req, reply) => {
    const userId = await requireUser(req, reply);
    if (!userId) return;
    const body = (req.body ?? {}) as { studies?: SyncedStudyPayload[] };
    const incoming = Array.isArray(body.studies) ? body.studies : [];
    const merged = await store.syncStudies(userId, incoming);
    return { studies: merged };
  });

  app.post('/api/reports', async (req, reply) => {
    const userId = await requireUser(req, reply);
    if (!userId) return;
    const body = (req.body ?? {}) as { targetUsername?: string; reason?: string; block?: boolean };
    if (!body.targetUsername?.trim()) {
      return reply.code(400).send({ error: 'Target username is required.' });
    }
    await store.createReport(
      userId,
      body.targetUsername.trim(),
      body.reason?.trim() || 'Unsportsmanlike conduct',
      Boolean(body.block ?? true)
    );
    return { ok: true };
  });
}
