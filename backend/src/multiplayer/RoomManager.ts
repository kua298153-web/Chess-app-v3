import crypto from 'node:crypto';
import type { WebSocket } from 'ws';
import { Chess } from 'chessops/chess';
import { INITIAL_FEN, makeFen, parseFen } from 'chessops/fen';
import { makeSanAndPlay } from 'chessops/san';
import { parseUci } from 'chessops/util';
import type { AuthService } from '../auth/authService.js';
import type { BackendStore } from '../db/store.js';
import type { ChatMessageItem, Side, StoredOnlineGame, TimeControlConfig } from '../types.js';

interface RoomPlayer {
  id: string;
  name: string;
  rating: number;
  authenticatedUserId: string | null;
  socket: WebSocket | null;
  disconnectedAt: number | null;
}

interface RoomMoveRecord {
  from: string;
  to: string;
  promotion?: 'q' | 'r' | 'b' | 'n';
  san: string;
  after: string;
  seq: number;
}

interface GameRoom {
  id: string;
  roomCode: string;
  isPrivate: boolean;
  rated: boolean;
  timeControl: TimeControlConfig;
  status: 'waiting' | 'active' | 'ended';
  white: RoomPlayer;
  black: RoomPlayer | null;
  initialFen: string;
  currentFen: string;
  moves: RoomMoveRecord[];
  positionCounts: Map<string, number>;
  whiteClockMs: number;
  blackClockMs: number;
  whiteConsumedMs: number;
  blackConsumedMs: number;
  turnStartedAt: number;
  drawOfferedBy: Side | null;
  chatHistory: ChatMessageItem[];
  lastChatByPlayer: Map<string, number>;
  flagTimer: NodeJS.Timeout | null;
  disconnectTimer: NodeJS.Timeout | null;
  result: '1-0' | '0-1' | '1/2-1/2' | '*';
  reason: string;
  createdAt: number;
}

interface SocketSession {
  playerId: string;
  playerName: string;
  authenticatedUserId: string | null;
  ratingByCategory: Record<'bullet' | 'blitz' | 'rapid' | 'classical', number>;
  roomId: string | null;
}

const DEFAULT_TIME_CONTROL: TimeControlConfig = {
  id: 'blitz_3_2',
  label: '3+2 Blitz',
  category: 'blitz',
  baseSeconds: 180,
  incrementSeconds: 2,
  delaySeconds: 0,
  delayType: 'increment',
};

function sanitizeTimeControl(tc?: Partial<TimeControlConfig>): TimeControlConfig {
  const baseSeconds = Math.max(0, Math.min(10800, Number(tc?.baseSeconds ?? DEFAULT_TIME_CONTROL.baseSeconds)));
  const incrementSeconds = Math.max(0, Math.min(120, Number(tc?.incrementSeconds ?? DEFAULT_TIME_CONTROL.incrementSeconds)));
  const delaySeconds = Math.max(0, Math.min(60, Number(tc?.delaySeconds ?? DEFAULT_TIME_CONTROL.delaySeconds)));
  const delayType =
    tc?.delayType === 'bronstein' || tc?.delayType === 'simple' || tc?.delayType === 'increment'
      ? tc.delayType
      : 'increment';
  const category =
    tc?.category === 'bullet' ||
    tc?.category === 'blitz' ||
    tc?.category === 'rapid' ||
    tc?.category === 'classical' ||
    tc?.category === 'unlimited' ||
    tc?.category === 'custom'
      ? tc.category
      : 'blitz';

  return {
    id: String(tc?.id || `${category}_${baseSeconds}_${incrementSeconds}`),
    label: String(tc?.label || `${Math.round(baseSeconds / 60)}+${incrementSeconds}`),
    category,
    baseSeconds,
    incrementSeconds,
    delaySeconds,
    delayType,
  };
}

function ratingCategoryForTc(tc: TimeControlConfig): 'bullet' | 'blitz' | 'rapid' | 'classical' {
  if (tc.category === 'bullet' || tc.category === 'blitz' || tc.category === 'rapid' || tc.category === 'classical') {
    return tc.category;
  }
  const est = tc.baseSeconds + tc.incrementSeconds * 40;
  if (est < 180) return 'bullet';
  if (est < 600) return 'blitz';
  if (est < 1800) return 'rapid';
  return 'classical';
}

function repetitionKey(fen: string): string {
  return fen.split(' ').slice(0, 4).join(' ');
}

function formatPgn(room: GameRoom): string {
  const headers = [
    `[Event "Ashlok Online ${room.timeControl.label}"]`,
    `[Site "Ashlok Chess"]`,
    `[White "${room.white.name}"]`,
    `[Black "${room.black?.name ?? 'Opponent'}"]`,
    `[Result "${room.result}"]`,
    `[TimeControl "${room.timeControl.baseSeconds}+${room.timeControl.incrementSeconds}"]`,
  ];
  const body: string[] = [];
  for (let i = 0; i < room.moves.length; i += 2) {
    const moveNo = Math.floor(i / 2) + 1;
    const w = room.moves[i]?.san ?? '';
    const b = room.moves[i + 1]?.san;
    body.push(b ? `${moveNo}. ${w} ${b}` : `${moveNo}. ${w}`);
  }
  return `${headers.join('\n')}\n\n${body.join(' ')} ${room.result}`.trim();
}

function generateShortRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += chars[crypto.randomInt(0, chars.length)];
  }
  return out;
}

export class RoomManager {
  private rooms = new Map<string, GameRoom>();
  private codeIndex = new Map<string, string>();
  private sessions = new Map<WebSocket, SocketSession>();

  constructor(
    private readonly store: BackendStore,
    private readonly authService: AuthService
  ) {}

  handleConnection(socket: WebSocket): void {
    this.sessions.set(socket, {
      playerId: `guest-${crypto.randomUUID().slice(0, 8)}`,
      playerName: 'Guest',
      authenticatedUserId: null,
      ratingByCategory: { bullet: 1500, blitz: 1500, rapid: 1500, classical: 1500 },
      roomId: null,
    });

    socket.on('message', (raw) => {
      void this.onRawMessage(socket, raw.toString());
    });

    socket.on('close', () => {
      this.onDisconnect(socket);
    });
  }

  closeAll(): void {
    for (const room of this.rooms.values()) {
      if (room.flagTimer) clearTimeout(room.flagTimer);
      if (room.disconnectTimer) clearTimeout(room.disconnectTimer);
    }
    this.rooms.clear();
    this.codeIndex.clear();
    this.sessions.clear();
  }

  private send(socket: WebSocket | null | undefined, msg: Record<string, unknown>): void {
    if (!socket || socket.readyState !== 1) return;
    socket.send(JSON.stringify(msg));
  }

  private broadcast(room: GameRoom, msg: Record<string, unknown>): void {
    this.send(room.white.socket, msg);
    if (room.black) this.send(room.black.socket, msg);
  }

  private async resolveIdentity(
    socket: WebSocket,
    payload: { playerId?: string; token?: string | null; playerName?: string } | undefined
  ): Promise<SocketSession> {
    const session = this.sessions.get(socket)!;
    if (payload?.token) {
      const claims = this.authService.verifyToken(payload.token);
      if (claims) {
        const dbUser = await this.store.findUserById(claims.sub);
        session.authenticatedUserId = claims.sub;
        session.playerId = payload.playerId?.trim() || claims.sub;
        session.playerName = dbUser?.username ?? claims.username;
        if (dbUser) {
          session.ratingByCategory = {
            bullet: dbUser.ratings.bullet,
            blitz: dbUser.ratings.blitz,
            rapid: dbUser.ratings.rapid,
            classical: dbUser.ratings.classical,
          };
        }
        return session;
      }
    }

    if (payload?.playerId?.trim()) {
      session.playerId = payload.playerId.trim().slice(0, 64);
    }
    if (payload?.playerName?.trim()) {
      session.playerName = payload.playerName.trim().slice(0, 32);
    }
    return session;
  }

  private async onRawMessage(socket: WebSocket, raw: string): Promise<void> {
    let parsed: { type?: string; payload?: Record<string, unknown> };
    try {
      parsed = JSON.parse(raw) as { type?: string; payload?: Record<string, unknown> };
    } catch {
      this.send(socket, { type: 'game_alert', payload: { message: 'Malformed JSON payload.' } });
      return;
    }

    const type = parsed.type;
    const payload = (parsed.payload ?? {}) as Record<string, unknown>;

    switch (type) {
      case 'init_game':
        await this.handleInitGame(socket, payload);
        break;
      case 'join_room':
        await this.handleJoinRoom(socket, payload);
        break;
      case 'move':
        await this.handleMove(socket, payload);
        break;
      case 'resign':
        await this.handleResign(socket, payload);
        break;
      case 'abort':
        await this.handleAbort(socket, payload);
        break;
      case 'draw_offer':
        this.handleDrawOffer(socket, payload);
        break;
      case 'draw_accept':
        await this.handleDrawAccept(socket, payload);
        break;
      case 'draw_decline':
        this.handleDrawDecline(socket, payload);
        break;
      case 'chat':
        await this.handleChat(socket, payload);
        break;
      case 'exit_game':
        this.handleExitGame(socket, payload);
        break;
      default:
        this.send(socket, { type: 'game_alert', payload: { message: `Unsupported message type: ${String(type)}` } });
        break;
    }
  }

  private async handleInitGame(socket: WebSocket, payload: Record<string, unknown>): Promise<void> {
    const session = await this.resolveIdentity(socket, payload as {
      playerId?: string;
      token?: string | null;
      playerName?: string;
    });

    const requestedCode = typeof payload.roomCode === 'string' && payload.roomCode.trim()
      ? payload.roomCode.trim()
      : null;

    if (requestedCode) {
      const existing = this.findRoomByIdOrCode(requestedCode);
      if (existing) {
        await this.joinExistingRoom(socket, session, existing);
        return;
      }
      const room = this.createWaitingRoom(socket, session, {
        roomCode: requestedCode,
        isPrivate: true,
        rated: Boolean(payload.rated),
        timeControl: sanitizeTimeControl(payload.timeControl as Partial<TimeControlConfig> | undefined),
      });
      this.send(socket, {
        type: 'game_added',
        gameId: room.id,
        payload: { gameId: room.id, roomCode: room.roomCode },
      });
      return;
    }

    const tc = sanitizeTimeControl(payload.timeControl as Partial<TimeControlConfig> | undefined);
    const rated = Boolean(payload.rated);

    // Try public matchmaking queue first
    for (const candidate of this.rooms.values()) {
      if (candidate.status !== 'waiting' || candidate.isPrivate) continue;
      if (candidate.rated !== rated) continue;
      if (candidate.timeControl.baseSeconds !== tc.baseSeconds || candidate.timeControl.incrementSeconds !== tc.incrementSeconds) {
        continue;
      }
      if (candidate.white.id === session.playerId) continue;
      if (session.authenticatedUserId && candidate.white.authenticatedUserId) {
        const blockedA = await this.store.isUserBlocked(session.authenticatedUserId, candidate.white.name);
        const blockedB = await this.store.isUserBlocked(candidate.white.authenticatedUserId, session.playerName);
        if (blockedA || blockedB) continue;
      }
      await this.joinExistingRoom(socket, session, candidate);
      return;
    }

    const room = this.createWaitingRoom(socket, session, {
      roomCode: generateShortRoomCode(),
      isPrivate: false,
      rated,
      timeControl: tc,
    });
    this.send(socket, {
      type: 'game_added',
      gameId: room.id,
      payload: { gameId: room.id, roomCode: room.roomCode },
    });
  }

  private async handleJoinRoom(socket: WebSocket, payload: Record<string, unknown>): Promise<void> {
    const session = await this.resolveIdentity(socket, payload as {
      playerId?: string;
      token?: string | null;
      playerName?: string;
    });

    const targetKey = typeof payload.gameId === 'string' ? payload.gameId.trim() : '';
    if (!targetKey) {
      this.send(socket, { type: 'game_not_found', payload: { message: 'Missing room code or game ID.' } });
      return;
    }

    const room = this.findRoomByIdOrCode(targetKey);
    if (!room) {
      if (targetKey.startsWith('chal-')) {
        const created = this.createWaitingRoom(socket, session, {
          roomCode: targetKey,
          isPrivate: true,
          rated: false,
          timeControl: DEFAULT_TIME_CONTROL,
        });
        this.send(socket, {
          type: 'game_added',
          gameId: created.id,
          payload: { gameId: created.id, roomCode: created.roomCode },
        });
        return;
      }
      this.send(socket, { type: 'game_not_found', payload: { gameId: targetKey } });
      return;
    }

    await this.joinExistingRoom(socket, session, room);
  }

  private createWaitingRoom(
    socket: WebSocket,
    session: SocketSession,
    opts: { roomCode: string; isPrivate: boolean; rated: boolean; timeControl: TimeControlConfig }
  ): GameRoom {
    const id = `gm_${crypto.randomUUID().slice(0, 12)}`;
    const cat = ratingCategoryForTc(opts.timeControl);
    const initialMs = opts.timeControl.baseSeconds > 0 ? opts.timeControl.baseSeconds * 1000 : 0;

    const posCounts = new Map<string, number>();
    posCounts.set(repetitionKey(INITIAL_FEN), 1);

    const room: GameRoom = {
      id,
      roomCode: opts.roomCode,
      isPrivate: opts.isPrivate,
      rated: opts.rated,
      timeControl: opts.timeControl,
      status: 'waiting',
      white: {
        id: session.playerId,
        name: session.playerName,
        rating: session.ratingByCategory[cat],
        authenticatedUserId: session.authenticatedUserId,
        socket,
        disconnectedAt: null,
      },
      black: null,
      initialFen: INITIAL_FEN,
      currentFen: INITIAL_FEN,
      moves: [],
      positionCounts: posCounts,
      whiteClockMs: initialMs,
      blackClockMs: initialMs,
      whiteConsumedMs: 0,
      blackConsumedMs: 0,
      turnStartedAt: Date.now(),
      drawOfferedBy: null,
      chatHistory: [],
      lastChatByPlayer: new Map(),
      flagTimer: null,
      disconnectTimer: null,
      result: '*',
      reason: '',
      createdAt: Date.now(),
    };

    session.roomId = room.id;
    this.rooms.set(room.id, room);
    this.codeIndex.set(room.roomCode.toUpperCase(), room.id);
    return room;
  }

  private findRoomByIdOrCode(key: string): GameRoom | null {
    const byId = this.rooms.get(key);
    if (byId) return byId;
    const mappedId = this.codeIndex.get(key.toUpperCase());
    return mappedId ? this.rooms.get(mappedId) ?? null : null;
  }

  private async joinExistingRoom(socket: WebSocket, session: SocketSession, room: GameRoom): Promise<void> {
    // Case 1: Reconnecting existing participant
    if (room.white.id === session.playerId || room.black?.id === session.playerId) {
      const side: Side = room.white.id === session.playerId ? 'white' : 'black';
      const participant = side === 'white' ? room.white : room.black!;
      participant.socket = socket;
      participant.disconnectedAt = null;
      session.roomId = room.id;

      if (room.disconnectTimer) {
        clearTimeout(room.disconnectTimer);
        room.disconnectTimer = null;
      }

      if (room.status === 'waiting') {
        this.send(socket, {
          type: 'game_added',
          gameId: room.id,
          payload: { gameId: room.id, roomCode: room.roomCode },
        });
        return;
      }

      this.syncLiveClocksBeforeRead(room);
      this.send(socket, {
        type: 'sync_state',
        gameId: room.id,
        payload: this.buildRoomStatePayload(room),
      });

      const opponent = side === 'white' ? room.black : room.white;
      if (opponent?.socket) {
        this.send(opponent.socket, {
          type: 'opponent_reconnected',
          gameId: room.id,
          payload: { gameId: room.id },
        });
      }
      return;
    }

    // Case 2: Second player joins waiting room
    if (room.status === 'waiting' && !room.black) {
      const cat = ratingCategoryForTc(room.timeControl);
      room.black = {
        id: session.playerId,
        name: session.playerName,
        rating: session.ratingByCategory[cat],
        authenticatedUserId: session.authenticatedUserId,
        socket,
        disconnectedAt: null,
      };
      room.status = 'active';
      room.turnStartedAt = Date.now();
      session.roomId = room.id;
      this.scheduleFlagTimer(room);

      this.broadcast(room, {
        type: 'game_joined',
        gameId: room.id,
        payload: this.buildRoomStatePayload(room),
      });
      return;
    }

    this.send(socket, {
      type: 'game_alert',
      payload: { message: 'Room is already full or has finished.' },
    });
  }

  private buildRoomStatePayload(room: GameRoom): Record<string, unknown> {
    return {
      gameId: room.id,
      roomCode: room.roomCode,
      status: room.status,
      fen: room.currentFen,
      moves: room.moves,
      rated: room.rated,
      timeControl: room.timeControl,
      whitePlayer: {
        id: room.white.id,
        name: room.white.name,
        rating: room.white.rating,
      },
      blackPlayer: room.black
        ? {
            id: room.black.id,
            name: room.black.name,
            rating: room.black.rating,
          }
        : undefined,
      whiteClockMs: room.whiteClockMs,
      blackClockMs: room.blackClockMs,
      player1TimeConsumed: room.whiteConsumedMs,
      player2TimeConsumed: room.blackConsumedMs,
      drawOfferedBy: room.drawOfferedBy,
      chatHistory: room.chatHistory,
      result: room.result !== '*' ? `${room.result} · ${room.reason}` : undefined,
    };
  }

  private syncLiveClocksBeforeRead(room: GameRoom): void {
    if (room.status !== 'active' || room.timeControl.baseSeconds <= 0) return;
    const setup = parseFen(room.currentFen);
    if (setup.isErr) return;
    const now = Date.now();
    const elapsed = Math.max(0, now - room.turnStartedAt);
    const delayMs = room.timeControl.delaySeconds * 1000;
    const chargeable =
      room.timeControl.delayType === 'simple' ? Math.max(0, elapsed - delayMs) : elapsed;
    if (setup.value.turn === 'white') {
      room.whiteClockMs = Math.max(0, room.whiteClockMs - chargeable);
      room.whiteConsumedMs += elapsed;
    } else {
      room.blackClockMs = Math.max(0, room.blackClockMs - chargeable);
      room.blackConsumedMs += elapsed;
    }
    room.turnStartedAt = now;
  }

  private scheduleFlagTimer(room: GameRoom): void {
    if (room.flagTimer) {
      clearTimeout(room.flagTimer);
      room.flagTimer = null;
    }
    if (room.status !== 'active' || room.timeControl.baseSeconds <= 0) return;
    const setup = parseFen(room.currentFen);
    if (setup.isErr) return;
    const turn = setup.value.turn;
    const remaining = turn === 'white' ? room.whiteClockMs : room.blackClockMs;
    const delayBuffer = room.timeControl.delayType === 'simple' ? room.timeControl.delaySeconds * 1000 : 0;
    const timeoutMs = Math.max(25, remaining + delayBuffer);

    room.flagTimer = setTimeout(() => {
      if (room.status !== 'active') return;
      if (turn === 'white') {
        room.whiteClockMs = 0;
        void this.endRoom(room, '0-1', 'White flagged on time');
      } else {
        room.blackClockMs = 0;
        void this.endRoom(room, '1-0', 'Black flagged on time');
      }
    }, timeoutMs);
  }

  private async handleMove(socket: WebSocket, payload: Record<string, unknown>): Promise<void> {
    const session = this.sessions.get(socket);
    const gameId = typeof payload.gameId === 'string' ? payload.gameId : session?.roomId ?? '';
    const room = this.findRoomByIdOrCode(gameId);
    if (!room || !session) {
      this.send(socket, { type: 'game_not_found', payload: { gameId } });
      return;
    }
    if (room.status !== 'active') {
      this.send(socket, { type: 'game_alert', payload: { message: 'Game is not currently active.' } });
      return;
    }

    if (room.white.id !== session.playerId && room.black?.id !== session.playerId) {
      this.send(socket, { type: 'game_alert', payload: { message: 'You are not a player in this game.' } });
      return;
    }

    const seq = typeof payload.seq === 'number' ? payload.seq : undefined;
    if (seq !== undefined && seq <= room.moves.length) {
      // Idempotent duplicate frame: re-acknowledge clock without mutating state
      this.send(socket, {
        type: 'game_time',
        gameId: room.id,
        payload: {
          whiteClockMs: room.whiteClockMs,
          blackClockMs: room.blackClockMs,
          player1TimeConsumed: room.whiteConsumedMs,
          player2TimeConsumed: room.blackConsumedMs,
        },
      });
      return;
    }

    const setup = parseFen(room.currentFen);
    if (setup.isErr) return;
    const posRes = Chess.fromSetup(setup.value);
    if (posRes.isErr) return;
    const pos = posRes.value;

    const side = pos.turn;
    const activePlayer = side === 'white' ? room.white : room.black;
    if (!activePlayer || activePlayer.id !== session.playerId) {
      this.send(socket, { type: 'game_alert', payload: { message: 'Not your turn.' } });
      return;
    }

    const rawMove = (payload.move ?? {}) as { from?: string; to?: string; promotion?: 'q' | 'r' | 'b' | 'n' };
    const uci = `${rawMove.from ?? ''}${rawMove.to ?? ''}${rawMove.promotion ?? ''}`;
    const parsedMove = parseUci(uci);
    if (!parsedMove || !pos.isLegal(parsedMove)) {
      this.send(socket, { type: 'game_alert', payload: { message: `Illegal move rejected: ${uci}` } });
      return;
    }

    const now = Date.now();
    const elapsedMs = Math.max(0, now - room.turnStartedAt);
    const tc = room.timeControl;

    if (tc.baseSeconds > 0) {
      const delayMs = tc.delaySeconds * 1000;
      const incMs = tc.incrementSeconds * 1000;
      const currentClock = side === 'white' ? room.whiteClockMs : room.blackClockMs;
      let nextClock = currentClock;

      if (tc.delayType === 'simple') {
        const chargeable = Math.max(0, elapsedMs - delayMs);
        nextClock = currentClock - chargeable;
      } else if (tc.delayType === 'bronstein') {
        const afterThink = currentClock - elapsedMs;
        if (afterThink <= 0) {
          nextClock = 0;
        } else {
          nextClock = afterThink + Math.min(elapsedMs, delayMs);
        }
      } else {
        const afterThink = currentClock - elapsedMs;
        nextClock = afterThink <= 0 ? 0 : afterThink + incMs;
      }

      if (nextClock <= 0) {
        if (side === 'white') {
          room.whiteClockMs = 0;
          await this.endRoom(room, '0-1', 'White flagged on time');
        } else {
          room.blackClockMs = 0;
          await this.endRoom(room, '1-0', 'Black flagged on time');
        }
        return;
      }

      if (side === 'white') {
        room.whiteClockMs = Math.round(nextClock);
        room.whiteConsumedMs += elapsedMs;
      } else {
        room.blackClockMs = Math.round(nextClock);
        room.blackConsumedMs += elapsedMs;
      }
    }

    const san = makeSanAndPlay(pos, parsedMove);
    const fenAfter = makeFen(pos.toSetup());
    const nextSeq = room.moves.length + 1;
    const moveRecord: RoomMoveRecord = {
      from: String(rawMove.from),
      to: String(rawMove.to),
      promotion: rawMove.promotion,
      san,
      after: fenAfter,
      seq: nextSeq,
    };

    room.moves.push(moveRecord);
    room.currentFen = fenAfter;
    room.turnStartedAt = now;
    room.drawOfferedBy = null;

    const repKey = repetitionKey(fenAfter);
    const repCount = (room.positionCounts.get(repKey) ?? 0) + 1;
    room.positionCounts.set(repKey, repCount);

    this.broadcast(room, {
      type: 'move',
      gameId: room.id,
      payload: {
        gameId: room.id,
        move: moveRecord,
        seq: nextSeq,
        whiteClockMs: room.whiteClockMs,
        blackClockMs: room.blackClockMs,
        player1TimeConsumed: room.whiteConsumedMs,
        player2TimeConsumed: room.blackConsumedMs,
      },
    });

    if (pos.isCheckmate()) {
      await this.endRoom(room, side === 'white' ? '1-0' : '0-1', 'Checkmate');
    } else if (pos.isStalemate()) {
      await this.endRoom(room, '1/2-1/2', 'Stalemate');
    } else if (pos.isInsufficientMaterial()) {
      await this.endRoom(room, '1/2-1/2', 'Insufficient material');
    } else if (repCount >= 3) {
      await this.endRoom(room, '1/2-1/2', 'Threefold repetition');
    } else if (pos.halfmoves >= 100) {
      await this.endRoom(room, '1/2-1/2', 'Fifty-move rule');
    } else {
      this.scheduleFlagTimer(room);
    }
  }

  private async handleResign(socket: WebSocket, payload: Record<string, unknown>): Promise<void> {
    const session = this.sessions.get(socket);
    const room = this.findRoomByIdOrCode(typeof payload.gameId === 'string' ? payload.gameId : session?.roomId ?? '');
    if (!room || !session || room.status !== 'active') return;
    if (room.white.id === session.playerId) {
      await this.endRoom(room, '0-1', 'White resigned');
    } else if (room.black?.id === session.playerId) {
      await this.endRoom(room, '1-0', 'Black resigned');
    }
  }

  private async handleAbort(socket: WebSocket, payload: Record<string, unknown>): Promise<void> {
    const session = this.sessions.get(socket);
    const room = this.findRoomByIdOrCode(typeof payload.gameId === 'string' ? payload.gameId : session?.roomId ?? '');
    if (!room || !session) return;
    if (room.white.id !== session.playerId && room.black?.id !== session.playerId) return;
    if (room.moves.length >= 2 && room.status === 'active') {
      this.send(socket, { type: 'game_alert', payload: { message: 'Cannot abort after both sides moved; resign instead.' } });
      return;
    }
    if (room.flagTimer) clearTimeout(room.flagTimer);
    if (room.disconnectTimer) clearTimeout(room.disconnectTimer);
    room.status = 'ended';
    room.result = '*';
    room.reason = 'Game aborted';
    this.broadcast(room, {
      type: 'game_ended',
      gameId: room.id,
      payload: {
        gameId: room.id,
        status: 'aborted',
        result: 'Aborted',
        reason: 'Game aborted',
        whiteClockMs: room.whiteClockMs,
        blackClockMs: room.blackClockMs,
      },
    });
  }

  private handleDrawOffer(socket: WebSocket, payload: Record<string, unknown>): void {
    const session = this.sessions.get(socket);
    const room = this.findRoomByIdOrCode(typeof payload.gameId === 'string' ? payload.gameId : session?.roomId ?? '');
    if (!room || !session || room.status !== 'active') return;
    const side: Side | null =
      room.white.id === session.playerId ? 'white' : room.black?.id === session.playerId ? 'black' : null;
    if (!side) return;
    room.drawOfferedBy = side;
    this.broadcast(room, {
      type: 'draw_offer',
      gameId: room.id,
      payload: { drawOfferedBy: side },
    });
  }

  private async handleDrawAccept(socket: WebSocket, payload: Record<string, unknown>): Promise<void> {
    const session = this.sessions.get(socket);
    const room = this.findRoomByIdOrCode(typeof payload.gameId === 'string' ? payload.gameId : session?.roomId ?? '');
    if (!room || !session || room.status !== 'active' || !room.drawOfferedBy) return;
    const side: Side | null =
      room.white.id === session.playerId ? 'white' : room.black?.id === session.playerId ? 'black' : null;
    if (!side || side === room.drawOfferedBy) return;
    await this.endRoom(room, '1/2-1/2', 'Draw by mutual agreement');
  }

  private handleDrawDecline(socket: WebSocket, payload: Record<string, unknown>): void {
    const session = this.sessions.get(socket);
    const room = this.findRoomByIdOrCode(typeof payload.gameId === 'string' ? payload.gameId : session?.roomId ?? '');
    if (!room || !session || room.status !== 'active') return;
    room.drawOfferedBy = null;
    this.broadcast(room, {
      type: 'draw_decline',
      gameId: room.id,
      payload: {},
    });
  }

  private async handleChat(socket: WebSocket, payload: Record<string, unknown>): Promise<void> {
    const session = this.sessions.get(socket);
    const room = this.findRoomByIdOrCode(typeof payload.gameId === 'string' ? payload.gameId : session?.roomId ?? '');
    if (!room || !session) return;
    if (room.white.id !== session.playerId && room.black?.id !== session.playerId) return;

    const rawText = typeof payload.text === 'string' ? payload.text.trim().slice(0, 240) : '';
    if (!rawText) return;

    const now = Date.now();
    const lastAt = room.lastChatByPlayer.get(session.playerId) ?? 0;
    if (now - lastAt < 400) return;
    room.lastChatByPlayer.set(session.playerId, now);

    const recipient = room.white.id === session.playerId ? room.black : room.white;
    if (recipient?.authenticatedUserId) {
      const isBlocked = await this.store.isUserBlocked(recipient.authenticatedUserId, session.playerName);
      if (isBlocked) return;
    }

    const chatMessage: ChatMessageItem = {
      id: `msg_${crypto.randomUUID().slice(0, 8)}`,
      senderId: session.playerId,
      senderName: session.playerName,
      text: rawText,
      timestamp: now,
    };
    room.chatHistory = [...room.chatHistory.slice(-49), chatMessage];
    this.broadcast(room, {
      type: 'chat',
      gameId: room.id,
      payload: { chatMessage },
    });
  }

  private handleExitGame(socket: WebSocket, payload: Record<string, unknown>): void {
    const session = this.sessions.get(socket);
    if (!session) return;
    const room = this.findRoomByIdOrCode(typeof payload.gameId === 'string' ? payload.gameId : session.roomId ?? '');
    session.roomId = null;
    if (room && room.status === 'waiting' && room.white.id === session.playerId) {
      this.rooms.delete(room.id);
      this.codeIndex.delete(room.roomCode.toUpperCase());
    }
  }

  private onDisconnect(socket: WebSocket): void {
    const session = this.sessions.get(socket);
    this.sessions.delete(socket);
    if (!session?.roomId) return;
    const room = this.rooms.get(session.roomId);
    if (!room) return;

    const isWhite = room.white.id === session.playerId;
    const isBlack = room.black?.id === session.playerId;
    if (!isWhite && !isBlack) return;

    const player = isWhite ? room.white : room.black!;
    player.socket = null;
    player.disconnectedAt = Date.now();

    if (room.status === 'waiting') {
      this.rooms.delete(room.id);
      this.codeIndex.delete(room.roomCode.toUpperCase());
      return;
    }

    if (room.status === 'active') {
      const opponent = isWhite ? room.black : room.white;
      if (opponent?.socket) {
        this.send(opponent.socket, {
          type: 'opponent_disconnected',
          gameId: room.id,
          payload: { gameId: room.id },
        });
      }

      if (room.disconnectTimer) clearTimeout(room.disconnectTimer);
      room.disconnectTimer = setTimeout(() => {
        if (room.status !== 'active') return;
        const stillGone = player.socket === null;
        if (stillGone) {
          void this.endRoom(room, isWhite ? '0-1' : '1-0', 'Abandoned after disconnect');
        }
      }, 45_000);
    }
  }

  private async endRoom(
    room: GameRoom,
    result: '1-0' | '0-1' | '1/2-1/2',
    reason: string
  ): Promise<void> {
    if (room.status === 'ended') return;
    if (room.flagTimer) {
      clearTimeout(room.flagTimer);
      room.flagTimer = null;
    }
    if (room.disconnectTimer) {
      clearTimeout(room.disconnectTimer);
      room.disconnectTimer = null;
    }

    room.status = 'ended';
    room.result = result;
    room.reason = reason;
    room.drawOfferedBy = null;

    this.broadcast(room, {
      type: 'game_ended',
      gameId: room.id,
      payload: {
        gameId: room.id,
        status: 'ended',
        result: `${result} · ${reason}`,
        reason,
        whiteClockMs: room.whiteClockMs,
        blackClockMs: room.blackClockMs,
      },
    });

    if (room.black) {
      const stored: StoredOnlineGame = {
        id: room.id,
        roomCode: room.roomCode,
        whiteId: room.white.authenticatedUserId ?? room.white.id,
        whiteName: room.white.name,
        blackId: room.black.authenticatedUserId ?? room.black.id,
        blackName: room.black.name,
        rated: room.rated,
        timeControl: room.timeControl,
        initialFen: room.initialFen,
        finalFen: room.currentFen,
        moves: room.moves.map((m) => ({
          from: m.from,
          to: m.to,
          promotion: m.promotion,
          san: m.san,
          seq: m.seq,
        })),
        pgn: formatPgn(room),
        result,
        reason,
        createdAt: room.createdAt,
        endedAt: Date.now(),
      };
      await this.store.saveOnlineGame(stored);

      if (room.white.authenticatedUserId && room.black.authenticatedUserId) {
        await this.store.applyGameResultToRatings({
          whiteId: room.white.authenticatedUserId,
          blackId: room.black.authenticatedUserId,
          result,
          category: ratingCategoryForTc(room.timeControl),
          rated: room.rated,
        });
      }
    }
  }
}
