import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import type {
  FriendRecord,
  LeaderboardEntry,
  RatingCategory,
  StoredOnlineGame,
  SyncedStudyPayload,
  TimeControlConfig,
  TournamentSummary,
  UserRecord,
} from '../types.js';

export interface BackendStore {
  init(): Promise<void>;
  close(): Promise<void>;
  createUser(params: { username: string; email?: string | null; passwordHash: string }): Promise<UserRecord>;
  findUserByUsername(username: string): Promise<UserRecord | null>;
  findUserById(id: string): Promise<UserRecord | null>;
  getLeaderboard(category: RatingCategory, limit?: number): Promise<LeaderboardEntry[]>;
  applyGameResultToRatings(params: {
    whiteId: string;
    blackId: string;
    result: '1-0' | '0-1' | '1/2-1/2';
    category: 'bullet' | 'blitz' | 'rapid' | 'classical';
    rated: boolean;
  }): Promise<void>;
  saveOnlineGame(game: StoredOnlineGame): Promise<void>;
  listUserGames(userId: string, limit?: number): Promise<StoredOnlineGame[]>;
  getFriends(userId: string): Promise<FriendRecord[]>;
  sendFriendRequest(requesterId: string, targetUsername: string): Promise<void>;
  respondFriendRequest(userId: string, friendRowId: string, action: 'accept' | 'decline' | 'block'): Promise<void>;
  isUserBlocked(userId: string, targetIdOrName: string): Promise<boolean>;
  createReport(reporterId: string, targetUsername: string, reason: string, block: boolean): Promise<void>;
  listTournaments(userId: string | null): Promise<TournamentSummary[]>;
  joinTournament(tournamentId: string, userId: string): Promise<void>;
  syncStudies(userId: string, incoming: SyncedStudyPayload[]): Promise<SyncedStudyPayload[]>;
}

function computeEloDelta(ratingA: number, ratingB: number, scoreA: number, k = 24): number {
  const expectedA = 1 / (1 + Math.pow(10, (ratingB - ratingA) / 400));
  return Math.round(k * (scoreA - expectedA));
}

const DEFAULT_TOURNAMENTS: Array<Omit<TournamentSummary, 'playerCount' | 'joined'>> = [
  {
    id: 'tourn-ashlok-blitz-arena',
    name: 'Ashlok Daily Blitz Arena',
    timeControlLabel: '3+2 Blitz',
    category: 'blitz',
    status: 'running',
    startsAt: Date.now(),
  },
  {
    id: 'tourn-ashlok-rapid-swiss',
    name: 'Weekend Rapid Swiss',
    timeControlLabel: '10+0 Rapid',
    category: 'rapid',
    status: 'upcoming',
    startsAt: Date.now() + 86_400_000,
  },
];

export class MemoryStore implements BackendStore {
  private users = new Map<string, UserRecord>();
  private friendships: Array<{
    id: string;
    requesterId: string;
    addresseeId: string;
    status: 'pending' | 'accepted' | 'blocked';
    createdAt: number;
    updatedAt: number;
  }> = [];
  private games: StoredOnlineGame[] = [];
  private studies = new Map<string, Map<string, SyncedStudyPayload>>();
  private tournaments = DEFAULT_TOURNAMENTS.map((t) => ({ ...t }));
  private tournamentMembers = new Map<string, Set<string>>();
  private reports: Array<{
    id: string;
    reporterId: string;
    targetUsername: string;
    reason: string;
    blocked: boolean;
    createdAt: number;
  }> = [];

  async init(): Promise<void> {
    for (const t of this.tournaments) {
      if (!this.tournamentMembers.has(t.id)) {
        this.tournamentMembers.set(t.id, new Set());
      }
    }
  }

  async close(): Promise<void> {
    // no-op
  }

  async createUser(params: {
    username: string;
    email?: string | null;
    passwordHash: string;
  }): Promise<UserRecord> {
    const clean = params.username.trim();
    const lower = clean.toLowerCase();
    for (const u of this.users.values()) {
      if (u.usernameLower === lower) {
        throw new Error('Username already exists.');
      }
    }
    const user: UserRecord = {
      id: `usr_${crypto.randomUUID().slice(0, 12)}`,
      username: clean,
      usernameLower: lower,
      email: params.email ?? null,
      passwordHash: params.passwordHash,
      ratings: { bullet: 1500, blitz: 1500, rapid: 1500, classical: 1500, puzzle: 1200 },
      gamesPlayed: 0,
      wins: 0,
      draws: 0,
      losses: 0,
      createdAt: Date.now(),
    };
    this.users.set(user.id, user);
    return user;
  }

  async findUserByUsername(username: string): Promise<UserRecord | null> {
    const lower = username.trim().toLowerCase();
    for (const u of this.users.values()) {
      if (u.usernameLower === lower) return u;
    }
    return null;
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    return this.users.get(id) ?? null;
  }

  async getLeaderboard(category: RatingCategory, limit = 25): Promise<LeaderboardEntry[]> {
    return Array.from(this.users.values())
      .sort((a, b) => b.ratings[category] - a.ratings[category])
      .slice(0, limit)
      .map((u) => ({
        userId: u.id,
        username: u.username,
        rating: u.ratings[category],
        gamesPlayed: u.gamesPlayed,
        wins: u.wins,
      }));
  }

  async applyGameResultToRatings(params: {
    whiteId: string;
    blackId: string;
    result: '1-0' | '0-1' | '1/2-1/2';
    category: 'bullet' | 'blitz' | 'rapid' | 'classical';
    rated: boolean;
  }): Promise<void> {
    const w = this.users.get(params.whiteId);
    const b = this.users.get(params.blackId);
    if (!w || !b || w.id === b.id) return;

    w.gamesPlayed += 1;
    b.gamesPlayed += 1;
    if (params.result === '1-0') {
      w.wins += 1;
      b.losses += 1;
    } else if (params.result === '0-1') {
      b.wins += 1;
      w.losses += 1;
    } else {
      w.draws += 1;
      b.draws += 1;
    }

    if (params.rated) {
      const scoreW = params.result === '1-0' ? 1 : params.result === '0-1' ? 0 : 0.5;
      const rw = w.ratings[params.category];
      const rb = b.ratings[params.category];
      const dw = computeEloDelta(rw, rb, scoreW);
      w.ratings[params.category] = Math.max(400, rw + dw);
      b.ratings[params.category] = Math.max(400, rb - dw);
    }
  }

  async saveOnlineGame(game: StoredOnlineGame): Promise<void> {
    this.games.unshift(game);
  }

  async listUserGames(userId: string, limit = 30): Promise<StoredOnlineGame[]> {
    return this.games
      .filter((g) => g.whiteId === userId || g.blackId === userId)
      .slice(0, limit);
  }

  async getFriends(userId: string): Promise<FriendRecord[]> {
    const out: FriendRecord[] = [];
    for (const f of this.friendships) {
      if (f.requesterId !== userId && f.addresseeId !== userId) continue;
      const otherId = f.requesterId === userId ? f.addresseeId : f.requesterId;
      const other = this.users.get(otherId);
      if (!other) continue;
      let status: FriendRecord['status'] = 'accepted';
      if (f.status === 'blocked') status = 'blocked';
      else if (f.status === 'pending') {
        status = f.requesterId === userId ? 'pending_outgoing' : 'pending_incoming';
      }
      out.push({
        id: f.id,
        userId: other.id,
        username: other.username,
        status,
        blitzRating: other.ratings.blitz,
        updatedAt: f.updatedAt,
      });
    }
    return out;
  }

  async sendFriendRequest(requesterId: string, targetUsername: string): Promise<void> {
    const target = await this.findUserByUsername(targetUsername);
    if (!target) throw new Error('User not found.');
    if (target.id === requesterId) throw new Error('Cannot add yourself as a friend.');

    const existing = this.friendships.find(
      (f) =>
        (f.requesterId === requesterId && f.addresseeId === target.id) ||
        (f.requesterId === target.id && f.addresseeId === requesterId)
    );
    if (existing) {
      if (existing.status === 'blocked') throw new Error('Cannot add blocked user.');
      return;
    }
    const now = Date.now();
    this.friendships.push({
      id: `fr_${crypto.randomUUID().slice(0, 10)}`,
      requesterId,
      addresseeId: target.id,
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    });
  }

  async respondFriendRequest(
    userId: string,
    friendRowId: string,
    action: 'accept' | 'decline' | 'block'
  ): Promise<void> {
    const idx = this.friendships.findIndex(
      (f) => f.id === friendRowId && (f.addresseeId === userId || f.requesterId === userId)
    );
    if (idx === -1) throw new Error('Friend request not found.');
    if (action === 'decline') {
      this.friendships.splice(idx, 1);
      return;
    }
    this.friendships[idx].status = action === 'accept' ? 'accepted' : 'blocked';
    this.friendships[idx].updatedAt = Date.now();
  }

  async isUserBlocked(userId: string, targetIdOrName: string): Promise<boolean> {
    const targetLower = targetIdOrName.toLowerCase();
    return this.reports.some(
      (r) => r.reporterId === userId && r.blocked && r.targetUsername.toLowerCase() === targetLower
    );
  }

  async createReport(reporterId: string, targetUsername: string, reason: string, block: boolean): Promise<void> {
    this.reports.push({
      id: `rep_${crypto.randomUUID().slice(0, 10)}`,
      reporterId,
      targetUsername: targetUsername.trim(),
      reason: reason.trim().slice(0, 500),
      blocked: block,
      createdAt: Date.now(),
    });
  }

  async listTournaments(userId: string | null): Promise<TournamentSummary[]> {
    return this.tournaments.map((t) => {
      const members = this.tournamentMembers.get(t.id) ?? new Set<string>();
      return {
        ...t,
        playerCount: members.size,
        joined: userId ? members.has(userId) : false,
      };
    });
  }

  async joinTournament(tournamentId: string, userId: string): Promise<void> {
    const set = this.tournamentMembers.get(tournamentId);
    if (!set) throw new Error('Tournament not found.');
    set.add(userId);
  }

  async syncStudies(userId: string, incoming: SyncedStudyPayload[]): Promise<SyncedStudyPayload[]> {
    let userMap = this.studies.get(userId);
    if (!userMap) {
      userMap = new Map();
      this.studies.set(userId, userMap);
    }
    for (const s of incoming) {
      if (!s?.id) continue;
      const prev = userMap.get(s.id);
      if (!prev || (s.updatedAt ?? 0) >= (prev.updatedAt ?? 0)) {
        userMap.set(s.id, s);
      }
    }
    return Array.from(userMap.values()).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  }
}

export class PostgresStore implements BackendStore {
  private pool: Pool;

  constructor(connectionString: string) {
    this.pool = new Pool({ connectionString });
  }

  async init(): Promise<void> {
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const sqlPath = path.resolve(__dirname, '../../migrations/001_initial.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');
    await this.pool.query(sql);

    for (const t of DEFAULT_TOURNAMENTS) {
      await this.pool.query(
        `INSERT INTO tournaments (id, name, time_control_label, category, status, starts_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (id) DO NOTHING`,
        [t.id, t.name, t.timeControlLabel, t.category, t.status, t.startsAt]
      );
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  private rowToUser(row: Record<string, unknown>): UserRecord {
    return {
      id: String(row.id),
      username: String(row.username),
      usernameLower: String(row.username_lower),
      email: row.email ? String(row.email) : null,
      passwordHash: String(row.password_hash),
      ratings: {
        bullet: Number(row.bullet_rating),
        blitz: Number(row.blitz_rating),
        rapid: Number(row.rapid_rating),
        classical: Number(row.classical_rating),
        puzzle: Number(row.puzzle_rating),
      },
      gamesPlayed: Number(row.games_played),
      wins: Number(row.wins),
      draws: Number(row.draws),
      losses: Number(row.losses),
      createdAt: Number(row.created_at),
    };
  }

  async createUser(params: {
    username: string;
    email?: string | null;
    passwordHash: string;
  }): Promise<UserRecord> {
    const clean = params.username.trim();
    const id = `usr_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();
    try {
      const res = await this.pool.query(
        `INSERT INTO users (id, username, username_lower, email, password_hash, created_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [id, clean, clean.toLowerCase(), params.email ?? null, params.passwordHash, now]
      );
      return this.rowToUser(res.rows[0]);
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        throw new Error('Username already exists.');
      }
      throw err;
    }
  }

  async findUserByUsername(username: string): Promise<UserRecord | null> {
    const res = await this.pool.query('SELECT * FROM users WHERE username_lower = $1 LIMIT 1', [
      username.trim().toLowerCase(),
    ]);
    return res.rows[0] ? this.rowToUser(res.rows[0]) : null;
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    const res = await this.pool.query('SELECT * FROM users WHERE id = $1 LIMIT 1', [id]);
    return res.rows[0] ? this.rowToUser(res.rows[0]) : null;
  }

  async getLeaderboard(category: RatingCategory, limit = 25): Promise<LeaderboardEntry[]> {
    const colMap: Record<RatingCategory, string> = {
      bullet: 'bullet_rating',
      blitz: 'blitz_rating',
      rapid: 'rapid_rating',
      classical: 'classical_rating',
      puzzle: 'puzzle_rating',
    };
    const col = colMap[category] ?? 'blitz_rating';
    const res = await this.pool.query(
      `SELECT id, username, ${col} AS rating, games_played, wins
       FROM users ORDER BY ${col} DESC LIMIT $1`,
      [limit]
    );
    return res.rows.map((r) => ({
      userId: String(r.id),
      username: String(r.username),
      rating: Number(r.rating),
      gamesPlayed: Number(r.games_played),
      wins: Number(r.wins),
    }));
  }

  async applyGameResultToRatings(params: {
    whiteId: string;
    blackId: string;
    result: '1-0' | '0-1' | '1/2-1/2';
    category: 'bullet' | 'blitz' | 'rapid' | 'classical';
    rated: boolean;
  }): Promise<void> {
    const w = await this.findUserById(params.whiteId);
    const b = await this.findUserById(params.blackId);
    if (!w || !b || w.id === b.id) return;

    const colMap = {
      bullet: 'bullet_rating',
      blitz: 'blitz_rating',
      rapid: 'rapid_rating',
      classical: 'classical_rating',
    } as const;
    const col = colMap[params.category] ?? 'blitz_rating';

    const scoreW = params.result === '1-0' ? 1 : params.result === '0-1' ? 0 : 0.5;
    const delta = params.rated ? computeEloDelta(w.ratings[params.category], b.ratings[params.category], scoreW) : 0;

    await this.pool.query(
      `UPDATE users SET
        games_played = games_played + 1,
        wins = wins + $2,
        draws = draws + $3,
        losses = losses + $4,
        ${col} = GREATEST(400, ${col} + $5)
       WHERE id = $1`,
      [w.id, params.result === '1-0' ? 1 : 0, params.result === '1/2-1/2' ? 1 : 0, params.result === '0-1' ? 1 : 0, delta]
    );

    await this.pool.query(
      `UPDATE users SET
        games_played = games_played + 1,
        wins = wins + $2,
        draws = draws + $3,
        losses = losses + $4,
        ${col} = GREATEST(400, ${col} - $5)
       WHERE id = $1`,
      [b.id, params.result === '0-1' ? 1 : 0, params.result === '1/2-1/2' ? 1 : 0, params.result === '1-0' ? 1 : 0, delta]
    );
  }

  async saveOnlineGame(game: StoredOnlineGame): Promise<void> {
    await this.pool.query(
      `INSERT INTO online_games (
         id, room_code, white_id, white_name, black_id, black_name, rated,
         time_control_json, initial_fen, final_fen, moves_json, pgn, result, reason, created_at, ended_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
       ON CONFLICT (id) DO NOTHING`,
      [
        game.id,
        game.roomCode,
        game.whiteId,
        game.whiteName,
        game.blackId,
        game.blackName,
        game.rated,
        JSON.stringify(game.timeControl),
        game.initialFen,
        game.finalFen,
        JSON.stringify(game.moves),
        game.pgn,
        game.result,
        game.reason,
        game.createdAt,
        game.endedAt,
      ]
    );
  }

  async listUserGames(userId: string, limit = 30): Promise<StoredOnlineGame[]> {
    const res = await this.pool.query(
      `SELECT * FROM online_games WHERE white_id = $1 OR black_id = $1 ORDER BY ended_at DESC LIMIT $2`,
      [userId, limit]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      roomCode: String(r.room_code),
      whiteId: String(r.white_id),
      whiteName: String(r.white_name),
      blackId: String(r.black_id),
      blackName: String(r.black_name),
      rated: Boolean(r.rated),
      timeControl: JSON.parse(String(r.time_control_json)) as TimeControlConfig,
      initialFen: String(r.initial_fen),
      finalFen: String(r.final_fen),
      moves: JSON.parse(String(r.moves_json)),
      pgn: String(r.pgn),
      result: String(r.result) as StoredOnlineGame['result'],
      reason: String(r.reason),
      createdAt: Number(r.created_at),
      endedAt: Number(r.ended_at),
    }));
  }

  async getFriends(userId: string): Promise<FriendRecord[]> {
    const res = await this.pool.query(
      `SELECT f.id, f.requester_id, f.addressee_id, f.status, f.updated_at,
              u.id AS other_id, u.username, u.blitz_rating
       FROM friendships f
       JOIN users u ON u.id = CASE WHEN f.requester_id = $1 THEN f.addressee_id ELSE f.requester_id END
       WHERE f.requester_id = $1 OR f.addressee_id = $1`,
      [userId]
    );
    return res.rows.map((r) => {
      const rawStatus = String(r.status);
      let status: FriendRecord['status'] = 'accepted';
      if (rawStatus === 'blocked') status = 'blocked';
      else if (rawStatus === 'pending') {
        status = String(r.requester_id) === userId ? 'pending_outgoing' : 'pending_incoming';
      }
      return {
        id: String(r.id),
        userId: String(r.other_id),
        username: String(r.username),
        status,
        blitzRating: Number(r.blitz_rating),
        updatedAt: Number(r.updated_at),
      };
    });
  }

  async sendFriendRequest(requesterId: string, targetUsername: string): Promise<void> {
    const target = await this.findUserByUsername(targetUsername);
    if (!target) throw new Error('User not found.');
    if (target.id === requesterId) throw new Error('Cannot add yourself.');
    const now = Date.now();
    await this.pool.query(
      `INSERT INTO friendships (id, requester_id, addressee_id, status, created_at, updated_at)
       VALUES ($1, $2, $3, 'pending', $4, $4)
       ON CONFLICT (requester_id, addressee_id) DO NOTHING`,
      [`fr_${crypto.randomUUID().slice(0, 10)}`, requesterId, target.id, now]
    );
  }

  async respondFriendRequest(
    userId: string,
    friendRowId: string,
    action: 'accept' | 'decline' | 'block'
  ): Promise<void> {
    if (action === 'decline') {
      await this.pool.query(
        'DELETE FROM friendships WHERE id = $1 AND (addressee_id = $2 OR requester_id = $2)',
        [friendRowId, userId]
      );
      return;
    }
    const status = action === 'accept' ? 'accepted' : 'blocked';
    await this.pool.query(
      'UPDATE friendships SET status = $3, updated_at = $4 WHERE id = $1 AND (addressee_id = $2 OR requester_id = $2)',
      [friendRowId, userId, status, Date.now()]
    );
  }

  async isUserBlocked(userId: string, targetIdOrName: string): Promise<boolean> {
    const res = await this.pool.query(
      'SELECT 1 FROM user_reports WHERE reporter_id = $1 AND blocked = TRUE AND LOWER(target_username) = LOWER($2) LIMIT 1',
      [userId, targetIdOrName]
    );
    return res.rows.length > 0;
  }

  async createReport(reporterId: string, targetUsername: string, reason: string, block: boolean): Promise<void> {
    await this.pool.query(
      `INSERT INTO user_reports (id, reporter_id, target_username, reason, blocked, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [`rep_${crypto.randomUUID().slice(0, 10)}`, reporterId, targetUsername.trim(), reason.trim().slice(0, 500), block, Date.now()]
    );
  }

  async listTournaments(userId: string | null): Promise<TournamentSummary[]> {
    const res = await this.pool.query(
      `SELECT t.*,
         (SELECT COUNT(*) FROM tournament_participants tp WHERE tp.tournament_id = t.id) AS player_count,
         EXISTS(SELECT 1 FROM tournament_participants tp2 WHERE tp2.tournament_id = t.id AND tp2.user_id = $1) AS joined
       FROM tournaments t ORDER BY t.starts_at ASC`,
      [userId ?? '']
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      timeControlLabel: String(r.time_control_label),
      category: String(r.category) as TournamentSummary['category'],
      status: String(r.status) as TournamentSummary['status'],
      startsAt: Number(r.starts_at),
      playerCount: Number(r.player_count),
      joined: Boolean(r.joined),
    }));
  }

  async joinTournament(tournamentId: string, userId: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO tournament_participants (tournament_id, user_id, joined_at)
       VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [tournamentId, userId, Date.now()]
    );
  }

  async syncStudies(userId: string, incoming: SyncedStudyPayload[]): Promise<SyncedStudyPayload[]> {
    for (const study of incoming) {
      if (!study?.id) continue;
      await this.pool.query(
        `INSERT INTO user_studies (user_id, study_id, payload_json, updated_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id, study_id) DO UPDATE
           SET payload_json = EXCLUDED.payload_json, updated_at = EXCLUDED.updated_at
           WHERE EXCLUDED.updated_at >= user_studies.updated_at`,
        [userId, study.id, JSON.stringify(study), study.updatedAt ?? Date.now()]
      );
    }
    const res = await this.pool.query(
      'SELECT payload_json FROM user_studies WHERE user_id = $1 ORDER BY updated_at DESC',
      [userId]
    );
    return res.rows.map((r) => JSON.parse(String(r.payload_json)) as SyncedStudyPayload);
  }
}
