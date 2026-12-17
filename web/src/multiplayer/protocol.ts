import { Chess } from 'chessops/chess';
import { INITIAL_FEN, makeFen, parseFen } from 'chessops/fen';
import { makeSanAndPlay } from 'chessops/san';
import { parseUci } from 'chessops/util';
import type { ChatMessageItem, Side, TimeControlConfig } from '../types/chess.ts';

/**
 * Strongly-typed multiplayer WebSocket protocol with authoritative server clocks,
 * sequence idempotency, draw offers, resignation, chat, and reconnect state sync.
 */
export const MULTIPLAYER_MSG = {
  INIT_GAME: 'init_game',
  JOIN_ROOM: 'join_room',
  MOVE: 'move',
  GAME_OVER: 'game_over',
  EXIT_GAME: 'exit_game',
  RESIGN: 'resign',
  ABORT: 'abort',
  DRAW_OFFER: 'draw_offer',
  DRAW_ACCEPT: 'draw_accept',
  DRAW_DECLINE: 'draw_decline',
  CHAT: 'chat',
  GAME_ADDED: 'game_added',
  GAME_JOINED: 'game_joined',
  GAME_NOT_FOUND: 'game_not_found',
  GAME_ENDED: 'game_ended',
  GAME_ALERT: 'game_alert',
  GAME_TIME: 'game_time',
  OPPONENT_DISCONNECTED: 'opponent_disconnected',
  OPPONENT_RECONNECTED: 'opponent_reconnected',
  SYNC_STATE: 'sync_state',
} as const;

export interface MultiplayerMovePayload {
  from: string;
  to: string;
  promotion?: 'q' | 'r' | 'b' | 'n';
  san?: string;
  after?: string;
  seq?: number;
}

export type OutgoingMultiplayerMessage =
  | {
      type: typeof MULTIPLAYER_MSG.INIT_GAME;
      payload?: {
        roomCode?: string;
        playerId?: string;
        token?: string | null;
        playerName?: string;
        timeControl?: TimeControlConfig;
        rated?: boolean;
      };
    }
  | {
      type: typeof MULTIPLAYER_MSG.JOIN_ROOM;
      payload: { gameId: string; playerId?: string; token?: string | null; playerName?: string };
    }
  | {
      type: typeof MULTIPLAYER_MSG.MOVE;
      payload: { gameId: string; move: MultiplayerMovePayload; seq?: number };
    }
  | { type: typeof MULTIPLAYER_MSG.RESIGN; payload: { gameId: string } }
  | { type: typeof MULTIPLAYER_MSG.ABORT; payload: { gameId: string } }
  | { type: typeof MULTIPLAYER_MSG.DRAW_OFFER; payload: { gameId: string } }
  | { type: typeof MULTIPLAYER_MSG.DRAW_ACCEPT; payload: { gameId: string } }
  | { type: typeof MULTIPLAYER_MSG.DRAW_DECLINE; payload: { gameId: string } }
  | { type: typeof MULTIPLAYER_MSG.CHAT; payload: { gameId: string; text: string } }
  | { type: typeof MULTIPLAYER_MSG.EXIT_GAME; payload: { gameId: string } };

export interface IncomingMultiplayerMessage {
  type: string;
  gameId?: string;
  payload?: {
    gameId?: string;
    roomCode?: string;
    fen?: string;
    moves?: MultiplayerMovePayload[];
    move?: MultiplayerMovePayload;
    seq?: number;
    rated?: boolean;
    timeControl?: TimeControlConfig;
    whitePlayer?: { id: string; name?: string; rating?: number };
    blackPlayer?: { id: string; name?: string; rating?: number };
    player1TimeConsumed?: number;
    player2TimeConsumed?: number;
    whiteClockMs?: number;
    blackClockMs?: number;
    drawOfferedBy?: Side | null;
    result?: string;
    status?: string;
    reason?: string;
    message?: string;
    chatMessage?: ChatMessageItem;
    chatHistory?: ChatMessageItem[];
  };
}

export type MultiplayerStatus =
  | 'disconnected'
  | 'connecting'
  | 'waiting_for_opponent'
  | 'in_game'
  | 'reconnecting'
  | 'ended'
  | 'error';

export interface MultiplayerRoomState {
  status: MultiplayerStatus;
  serverUrl: string;
  roomId: string | null;
  roomCode: string | null;
  playerId: string;
  playerColor: Side | null;
  whiteName: string;
  blackName: string;
  whiteRating?: number;
  blackRating?: number;
  rated: boolean;
  timeControl: TimeControlConfig | null;
  fen: string;
  movesSan: string[];
  movesUci: string[];
  whiteTimeMs: number;
  blackTimeMs: number;
  whiteClockMs: number;
  blackClockMs: number;
  lastServerSyncAt: number;
  drawOfferedBy: Side | null;
  chatMessages: ChatMessageItem[];
  resultText: string;
  reconnectAttempt: number;
  lastError: string | null;
}

export function createInitialMultiplayerState(playerId: string): MultiplayerRoomState {
  return {
    status: 'disconnected',
    serverUrl: '',
    roomId: null,
    roomCode: null,
    playerId,
    playerColor: null,
    whiteName: 'White',
    blackName: 'Black',
    rated: false,
    timeControl: null,
    fen: INITIAL_FEN,
    movesSan: [],
    movesUci: [],
    whiteTimeMs: 0,
    blackTimeMs: 0,
    whiteClockMs: 0,
    blackClockMs: 0,
    lastServerSyncAt: Date.now(),
    drawOfferedBy: null,
    chatMessages: [],
    resultText: '',
    reconnectAttempt: 0,
    lastError: null,
  };
}

export function uciToMultiplayerMove(uci: string): MultiplayerMovePayload | null {
  if (!uci || uci.length < 4) return null;
  const from = uci.slice(0, 2);
  const to = uci.slice(2, 4);
  const promo = uci.length > 4 ? (uci[4] as 'q' | 'r' | 'b' | 'n') : undefined;
  return promo ? { from, to, promotion: promo } : { from, to };
}

export function validateAndApplyMultiplayerMove(
  fen: string,
  move: MultiplayerMovePayload
): { fenAfter: string; san: string; uci: string } | null {
  const setup = parseFen(fen);
  if (setup.isErr) return null;
  const posRes = Chess.fromSetup(setup.value);
  if (posRes.isErr) return null;

  const uci = `${move.from}${move.to}${move.promotion ?? ''}`;
  const parsed = parseUci(uci);
  if (!parsed || !posRes.value.isLegal(parsed)) {
    return null;
  }

  const san = makeSanAndPlay(posRes.value, parsed);
  return {
    fenAfter: makeFen(posRes.value.toSetup()),
    san,
    uci,
  };
}

export function computeReconnectDelayMs(attempt: number): number {
  const clamped = Math.max(0, Math.min(attempt, 5));
  return Math.min(16_000, 1_000 * Math.pow(2, clamped));
}

export function reduceMultiplayerServerMessage(
  state: MultiplayerRoomState,
  msg: IncomingMultiplayerMessage
): MultiplayerRoomState {
  const p = msg.payload ?? {};

  switch (msg.type) {
    case MULTIPLAYER_MSG.GAME_ADDED: {
      return {
        ...state,
        status: 'waiting_for_opponent',
        roomId: msg.gameId ?? p.gameId ?? state.roomId,
        roomCode: p.roomCode ?? msg.gameId ?? p.gameId ?? state.roomCode,
        lastError: null,
        reconnectAttempt: 0,
      };
    }

    case MULTIPLAYER_MSG.INIT_GAME:
    case MULTIPLAYER_MSG.GAME_JOINED:
    case MULTIPLAYER_MSG.SYNC_STATE: {
      const fen = p.fen || INITIAL_FEN;
      const whiteId = p.whitePlayer?.id;
      const blackId = p.blackPlayer?.id;
      const color: Side | null =
        whiteId === state.playerId ? 'white' : blackId === state.playerId ? 'black' : state.playerColor;

      const movesSan: string[] = [];
      const movesUci: string[] = [];
      let replayPos: Chess | null = null;
      const startSetup = parseFen(INITIAL_FEN);
      if (startSetup.isOk) {
        const res = Chess.fromSetup(startSetup.value);
        if (res.isOk) replayPos = res.value;
      }

      for (const mv of p.moves ?? []) {
        const uci = `${mv.from}${mv.to}${mv.promotion ?? ''}`;
        movesUci.push(uci);
        if (mv.san) {
          movesSan.push(mv.san);
          if (replayPos) {
            const parsed = parseUci(uci);
            if (parsed && replayPos.isLegal(parsed)) replayPos.play(parsed);
          }
        } else if (replayPos) {
          const parsed = parseUci(uci);
          if (parsed && replayPos.isLegal(parsed)) {
            movesSan.push(makeSanAndPlay(replayPos, parsed));
          } else {
            movesSan.push(uci);
          }
        }
      }

      return {
        ...state,
        status: p.status === 'ended' ? 'ended' : 'in_game',
        roomId: p.gameId ?? msg.gameId ?? state.roomId,
        roomCode: p.roomCode ?? state.roomCode,
        playerColor: color,
        whiteName: p.whitePlayer?.name || 'White',
        blackName: p.blackPlayer?.name || 'Black',
        whiteRating: p.whitePlayer?.rating,
        blackRating: p.blackPlayer?.rating,
        rated: Boolean(p.rated ?? state.rated),
        timeControl: p.timeControl ?? state.timeControl,
        fen,
        movesSan,
        movesUci,
        whiteTimeMs: p.player1TimeConsumed ?? state.whiteTimeMs,
        blackTimeMs: p.player2TimeConsumed ?? state.blackTimeMs,
        whiteClockMs: p.whiteClockMs ?? state.whiteClockMs,
        blackClockMs: p.blackClockMs ?? state.blackClockMs,
        lastServerSyncAt: Date.now(),
        drawOfferedBy: p.drawOfferedBy ?? null,
        chatMessages: p.chatHistory ?? state.chatMessages,
        resultText: p.result || state.resultText,
        reconnectAttempt: 0,
        lastError: null,
      };
    }

    case MULTIPLAYER_MSG.MOVE: {
      if (!p.move) return state;
      const incomingSeq = p.seq ?? p.move.seq;
      if (incomingSeq !== undefined && incomingSeq <= state.movesUci.length) {
        // Idempotent duplicate move frame ignored cleanly
        return {
          ...state,
          whiteTimeMs: p.player1TimeConsumed ?? state.whiteTimeMs,
          blackTimeMs: p.player2TimeConsumed ?? state.blackTimeMs,
          whiteClockMs: p.whiteClockMs ?? state.whiteClockMs,
          blackClockMs: p.blackClockMs ?? state.blackClockMs,
          lastServerSyncAt: Date.now(),
        };
      }

      const applied = validateAndApplyMultiplayerMove(state.fen, p.move);
      const nextFen = applied?.fenAfter ?? p.move.after ?? state.fen;
      const nextSan = applied?.san ?? p.move.san ?? `${p.move.from}${p.move.to}`;
      const nextUci = applied?.uci ?? `${p.move.from}${p.move.to}${p.move.promotion ?? ''}`;
      return {
        ...state,
        fen: nextFen,
        movesSan: [...state.movesSan, nextSan],
        movesUci: [...state.movesUci, nextUci],
        whiteTimeMs: p.player1TimeConsumed ?? state.whiteTimeMs,
        blackTimeMs: p.player2TimeConsumed ?? state.blackTimeMs,
        whiteClockMs: p.whiteClockMs ?? state.whiteClockMs,
        blackClockMs: p.blackClockMs ?? state.blackClockMs,
        lastServerSyncAt: Date.now(),
        drawOfferedBy: null,
        lastError: null,
      };
    }

    case MULTIPLAYER_MSG.GAME_TIME: {
      return {
        ...state,
        whiteTimeMs: p.player1TimeConsumed ?? state.whiteTimeMs,
        blackTimeMs: p.player2TimeConsumed ?? state.blackTimeMs,
        whiteClockMs: p.whiteClockMs ?? state.whiteClockMs,
        blackClockMs: p.blackClockMs ?? state.blackClockMs,
        lastServerSyncAt: Date.now(),
      };
    }

    case MULTIPLAYER_MSG.DRAW_OFFER: {
      return {
        ...state,
        drawOfferedBy: p.drawOfferedBy ?? null,
      };
    }

    case MULTIPLAYER_MSG.DRAW_DECLINE: {
      return {
        ...state,
        drawOfferedBy: null,
      };
    }

    case MULTIPLAYER_MSG.CHAT: {
      if (!p.chatMessage) return state;
      return {
        ...state,
        chatMessages: [...state.chatMessages.slice(-49), p.chatMessage],
      };
    }

    case MULTIPLAYER_MSG.OPPONENT_DISCONNECTED: {
      return {
        ...state,
        lastError: 'Opponent disconnected — awaiting reconnect window.',
      };
    }

    case MULTIPLAYER_MSG.OPPONENT_RECONNECTED: {
      return {
        ...state,
        lastError: null,
      };
    }

    case MULTIPLAYER_MSG.GAME_OVER:
    case MULTIPLAYER_MSG.GAME_ENDED: {
      return {
        ...state,
        status: 'ended',
        whiteClockMs: p.whiteClockMs ?? state.whiteClockMs,
        blackClockMs: p.blackClockMs ?? state.blackClockMs,
        resultText: p.result || p.status || 'Game Ended',
        drawOfferedBy: null,
      };
    }

    case MULTIPLAYER_MSG.GAME_NOT_FOUND: {
      return {
        ...state,
        status: 'error',
        lastError: 'Room not found on server.',
      };
    }

    case MULTIPLAYER_MSG.GAME_ALERT: {
      return {
        ...state,
        lastError: p.message || 'Server alert',
      };
    }

    default:
      return state;
  }
}
