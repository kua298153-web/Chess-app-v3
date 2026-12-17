import { Chess } from 'chessops/chess';
import { INITIAL_FEN, makeFen, parseFen } from 'chessops/fen';
import { makeUci, parseUci, squareFile, squareRank } from 'chessops/util';
import type { Move, Piece, Role } from 'chessops/types';

export type AshlokBotPersonality = 'tactician' | 'positional';

const PIECE_CP: Record<Role, number> = {
  pawn: 100,
  knight: 320,
  bishop: 330,
  rook: 500,
  queen: 900,
  king: 20000,
};

// Piece-square tables (from White's perspective, rank 0 = 1st rank .. rank 7 = 8th rank)
const PAWN_PST = [
  0, 0, 0, 0, 0, 0, 0, 0,
  5, 10, 10, -20, -20, 10, 10, 5,
  5, -5, -10, 0, 0, -10, -5, 5,
  0, 0, 0, 22, 22, 0, 0, 0,
  5, 5, 10, 26, 26, 10, 5, 5,
  10, 10, 20, 30, 30, 20, 10, 10,
  50, 50, 50, 50, 50, 50, 50, 50,
  0, 0, 0, 0, 0, 0, 0, 0,
];

const KNIGHT_PST = [
  -50, -40, -30, -30, -30, -30, -40, -50,
  -40, -20, 0, 5, 5, 0, -20, -40,
  -30, 5, 12, 16, 16, 12, 5, -30,
  -30, 0, 16, 22, 22, 16, 0, -30,
  -30, 5, 16, 22, 22, 16, 5, -30,
  -30, 0, 12, 16, 16, 12, 0, -30,
  -40, -20, 0, 0, 0, 0, -20, -40,
  -50, -40, -30, -30, -30, -30, -40, -50,
];

const BISHOP_PST = [
  -20, -10, -10, -10, -10, -10, -10, -20,
  -10, 5, 0, 0, 0, 0, 5, -10,
  -10, 10, 10, 10, 10, 10, 10, -10,
  -10, 0, 10, 12, 12, 10, 0, -10,
  -10, 5, 5, 12, 12, 5, 5, -10,
  -10, 0, 5, 10, 10, 5, 0, -10,
  -10, 0, 0, 0, 0, 0, 0, -10,
  -20, -10, -10, -10, -10, -10, -10, -20,
];

const ROOK_PST = [
  0, 0, 5, 10, 10, 5, 0, 0,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  -5, 0, 0, 0, 0, 0, 0, -5,
  10, 15, 15, 15, 15, 15, 15, 10,
  0, 0, 0, 5, 5, 0, 0, 0,
];

const QUEEN_PST = [
  -20, -10, -10, -5, -5, -10, -10, -20,
  -10, 0, 5, 0, 0, 0, 0, -10,
  -10, 5, 5, 5, 5, 5, 0, -10,
  0, 0, 5, 5, 5, 5, 0, -5,
  -5, 0, 5, 5, 5, 5, 0, -5,
  -10, 0, 5, 5, 5, 5, 0, -10,
  -10, 0, 0, 0, 0, 0, 0, -10,
  -20, -10, -10, -5, -5, -10, -10, -20,
];

function pstValue(piece: Piece, sq: number): number {
  const file = squareFile(sq);
  const rank = squareRank(sq);
  const idx = piece.color === 'white' ? rank * 8 + file : (7 - rank) * 8 + file;
  switch (piece.role) {
    case 'pawn':
      return PAWN_PST[idx];
    case 'knight':
      return KNIGHT_PST[idx];
    case 'bishop':
      return BISHOP_PST[idx];
    case 'rook':
      return ROOK_PST[idx];
    case 'queen':
      return QUEEN_PST[idx];
    case 'king':
      return piece.color === 'white' && rank === 0 && (file === 6 || file === 2)
        ? 25
        : piece.color === 'black' && rank === 7 && (file === 6 || file === 2)
          ? 25
          : 0;
  }
}

function evaluatePosition(pos: Chess, personality: AshlokBotPersonality): number {
  if (pos.isCheckmate()) {
    return -99000;
  }
  if (pos.isStalemate() || pos.isInsufficientMaterial()) {
    return 0;
  }

  let whiteScore = 0;
  let blackScore = 0;
  let whiteBishops = 0;
  let blackBishops = 0;

  for (const [sq, piece] of pos.board) {
    const val = PIECE_CP[piece.role] + pstValue(piece, sq);
    if (piece.color === 'white') {
      whiteScore += val;
      if (piece.role === 'bishop') whiteBishops++;
    } else {
      blackScore += val;
      if (piece.role === 'bishop') blackBishops++;
    }
  }

  if (personality === 'positional') {
    if (whiteBishops >= 2) whiteScore += 28;
    if (blackBishops >= 2) blackScore += 28;
  } else {
    // Tactician gives extra weight to check pressure and active queens/knights
    if (pos.isCheck()) {
      if (pos.turn === 'white') blackScore += 24;
      else whiteScore += 24;
    }
  }

  const raw = whiteScore - blackScore;
  return pos.turn === 'white' ? raw : -raw;
}

function listLegalMoves(pos: Chess): Move[] {
  const moves: Move[] = [];
  const ctx = pos.ctx();
  for (const [from, dests] of pos.allDests(ctx)) {
    const moving = pos.board.get(from);
    for (const to of dests) {
      const rank = squareRank(to);
      if (moving?.role === 'pawn' && (rank === 0 || rank === 7)) {
        moves.push({ from, to, promotion: 'queen' });
        moves.push({ from, to, promotion: 'knight' });
        moves.push({ from, to, promotion: 'rook' });
        moves.push({ from, to, promotion: 'bishop' });
      } else {
        moves.push({ from, to });
      }
    }
  }
  return moves;
}

function scoreMoveOrdering(pos: Chess, move: Move, personality: AshlokBotPersonality): number {
  let score = 0;
  if ('to' in move) {
    const target = pos.board.get(move.to);
    const mover = 'from' in move ? pos.board.get(move.from) : undefined;
    if (target) {
      score += 1000 + PIECE_CP[target.role] - (mover ? PIECE_CP[mover.role] / 10 : 0);
    }
    if ('promotion' in move && move.promotion === 'queen') {
      score += 900;
    }
    if (personality === 'tactician' && target) {
      score += 80;
    }
  }
  return score;
}

export class AshlokUciEngineSession {
  private pos: Chess;
  private personality: AshlokBotPersonality = 'tactician';
  private defaultDepth = 3;
  private stopRequested = false;
  private emit: (line: string) => void;
  private nodes = 0;

  constructor(emit: (line: string) => void) {
    this.emit = emit;
    const setup = parseFen(INITIAL_FEN).unwrap();
    this.pos = Chess.fromSetup(setup).unwrap();
  }

  handleCommand(rawCommand: string): void {
    const cmd = rawCommand.trim();
    if (!cmd) return;
    const parts = cmd.split(/\s+/);
    const head = parts[0];

    switch (head) {
      case 'uci': {
        this.emit('id name Ashlok-UCI 1.0');
        this.emit('id author Ashlok Chess');
        this.emit('option name Personality type combo default tactician var tactician var positional');
        this.emit('option name Depth type spin default 3 min 1 max 5');
        this.emit('uciok');
        break;
      }
      case 'isready': {
        this.emit('readyok');
        break;
      }
      case 'ucinewgame': {
        const setup = parseFen(INITIAL_FEN).unwrap();
        this.pos = Chess.fromSetup(setup).unwrap();
        break;
      }
      case 'setoption': {
        const nameIdx = parts.indexOf('name');
        const valIdx = parts.indexOf('value');
        if (nameIdx >= 0 && valIdx > nameIdx + 1) {
          const optName = parts.slice(nameIdx + 1, valIdx).join(' ');
          const optVal = parts.slice(valIdx + 1).join(' ');
          if (optName === 'Personality' && (optVal === 'tactician' || optVal === 'positional')) {
            this.personality = optVal;
          } else if (optName === 'Depth') {
            const d = Number(optVal);
            if (Number.isFinite(d)) {
              this.defaultDepth = Math.max(1, Math.min(5, Math.round(d)));
            }
          }
        }
        break;
      }
      case 'position': {
        this.parsePositionCommand(parts.slice(1));
        break;
      }
      case 'go': {
        this.stopRequested = false;
        const depthIdx = parts.indexOf('depth');
        const movetimeIdx = parts.indexOf('movetime');
        let targetDepth = this.defaultDepth;
        let movetimeMs = 900;
        if (depthIdx >= 0 && parts[depthIdx + 1]) {
          targetDepth = Math.max(1, Math.min(5, Number(parts[depthIdx + 1]) || this.defaultDepth));
        }
        if (movetimeIdx >= 0 && parts[movetimeIdx + 1]) {
          movetimeMs = Math.max(80, Math.min(4000, Number(parts[movetimeIdx + 1]) || 900));
        }
        this.searchAndRespond(targetDepth, movetimeMs);
        break;
      }
      case 'stop': {
        this.stopRequested = true;
        break;
      }
      default:
        break;
    }
  }

  private parsePositionCommand(args: string[]): void {
    let idx = 0;
    let basePos: Chess | null = null;
    if (args[idx] === 'startpos') {
      basePos = Chess.fromSetup(parseFen(INITIAL_FEN).unwrap()).unwrap();
      idx++;
    } else if (args[idx] === 'fen') {
      idx++;
      const fenTokens: string[] = [];
      while (idx < args.length && args[idx] !== 'moves') {
        fenTokens.push(args[idx++]);
      }
      const setupRes = parseFen(fenTokens.join(' '));
      if (setupRes.isOk) {
        const posRes = Chess.fromSetup(setupRes.value);
        if (posRes.isOk) basePos = posRes.value;
      }
    }
    if (!basePos) return;

    if (args[idx] === 'moves') {
      idx++;
      while (idx < args.length) {
        const uci = args[idx++];
        let m = parseUci(uci);
        if ((!m || !basePos.isLegal(m)) && uci.startsWith('e')) {
          if (uci === 'e1g1') m = parseUci('e1h1');
          else if (uci === 'e1c1') m = parseUci('e1a1');
          else if (uci === 'e8g8') m = parseUci('e8h8');
          else if (uci === 'e8c8') m = parseUci('e8a8');
        }
        if (m && basePos.isLegal(m)) {
          basePos.play(m);
        }
      }
    }
    this.pos = basePos;
  }

  private searchAndRespond(maxDepth: number, movetimeMs: number): void {
    const start = Date.now();
    const deadline = start + movetimeMs;
    this.nodes = 0;

    const legal = listLegalMoves(this.pos);
    if (legal.length === 0) {
      this.emit('bestmove (none)');
      return;
    }

    legal.sort(
      (a, b) =>
        scoreMoveOrdering(this.pos, b, this.personality) -
        scoreMoveOrdering(this.pos, a, this.personality)
    );

    let bestMove = legal[0];
    let bestScore = -100000;

    for (let depth = 1; depth <= maxDepth; depth++) {
      if (this.stopRequested || (depth > 1 && Date.now() >= deadline)) break;
      let iterBestMove = bestMove;
      let iterBestScore = -100000;
      let alpha = -100000;
      const beta = 100000;

      for (const mv of legal) {
        if (this.stopRequested || (depth > 1 && Date.now() >= deadline)) break;
        const child = this.pos.clone();
        child.play(mv);
        const score = -this.negamax(child, depth - 1, -beta, -alpha, deadline);
        if (score > iterBestScore) {
          iterBestScore = score;
          iterBestMove = mv;
        }
        if (score > alpha) alpha = score;
      }

      if (!this.stopRequested) {
        bestMove = iterBestMove;
        bestScore = iterBestScore;
        const elapsed = Math.max(1, Date.now() - start);
        const nps = Math.round((this.nodes * 1000) / elapsed);
        const uciStr = this.normalizeMoveUci(this.pos, bestMove);
        this.emit(
          `info depth ${depth} seldepth ${depth} multipv 1 score cp ${Math.round(
            bestScore
          )} nodes ${this.nodes} nps ${nps} time ${elapsed} pv ${uciStr}`
        );
      }
    }

    this.emit(`bestmove ${this.normalizeMoveUci(this.pos, bestMove)}`);
  }

  private normalizeMoveUci(pos: Chess, move: Move): string {
    const raw = makeUci(move);
    if ('from' in move) {
      const piece = pos.board.get(move.from);
      if (piece?.role === 'king') {
        if (raw === 'e1h1') return 'e1g1';
        if (raw === 'e1a1') return 'e1c1';
        if (raw === 'e8h8') return 'e8g8';
        if (raw === 'e8a8') return 'e8c8';
      }
    }
    return raw;
  }

  private negamax(pos: Chess, depth: number, alpha: number, beta: number, deadline: number): number {
    this.nodes++;
    if (this.stopRequested || (this.nodes % 256 === 0 && Date.now() >= deadline)) {
      return evaluatePosition(pos, this.personality);
    }

    if (pos.isEnd()) {
      if (pos.isCheckmate()) return -99000 - depth * 10;
      return 0;
    }
    if (depth <= 0) {
      return this.quiescence(pos, alpha, beta, 2);
    }

    const moves = listLegalMoves(pos);
    moves.sort(
      (a, b) =>
        scoreMoveOrdering(pos, b, this.personality) -
        scoreMoveOrdering(pos, a, this.personality)
    );

    let best = -100000;
    for (const mv of moves) {
      const child = pos.clone();
      child.play(mv);
      const val = -this.negamax(child, depth - 1, -beta, -alpha, deadline);
      if (val > best) best = val;
      if (val > alpha) alpha = val;
      if (alpha >= beta) break;
    }
    return best;
  }

  private quiescence(pos: Chess, alpha: number, beta: number, qDepth: number): number {
    this.nodes++;
    const standPat = evaluatePosition(pos, this.personality);
    if (qDepth <= 0 || pos.isEnd()) return standPat;
    if (standPat >= beta) return beta;
    let a = Math.max(alpha, standPat);

    const captures = listLegalMoves(pos).filter((m) => 'to' in m && pos.board.get(m.to) !== undefined);
    captures.sort(
      (aMove, bMove) =>
        scoreMoveOrdering(pos, bMove, this.personality) -
        scoreMoveOrdering(pos, aMove, this.personality)
    );

    for (const mv of captures.slice(0, 8)) {
      const child = pos.clone();
      child.play(mv);
      const score = -this.quiescence(child, -beta, -a, qDepth - 1);
      if (score >= beta) return beta;
      if (score > a) a = score;
    }
    return a;
  }
}

export function getFenFromSession(fen: string): string {
  const setup = parseFen(fen);
  if (setup.isErr) return INITIAL_FEN;
  const pos = Chess.fromSetup(setup.value);
  return pos.isOk ? makeFen(pos.value.toSetup()) : INITIAL_FEN;
}
