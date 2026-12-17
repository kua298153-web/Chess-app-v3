import assert from 'node:assert/strict';
import test from 'node:test';
import { Chess } from 'chessops/chess';
import { INITIAL_FEN, parseFen } from 'chessops/fen';
import { makeSanAndPlay } from 'chessops/san';
import { parseUci } from 'chessops/util';

import {
  applyClockMoveCompletion,
  createCustomTimeControl,
  formatClockMs,
  getTurnStartDelayRemainingMs,
  initialClocksForTimeControl,
  PRESET_TIME_CONTROLS,
} from '../src/analysis/timeControls.ts';
import { getDailyPuzzleForDate, VERIFIED_PUZZLES } from '../src/data/puzzles.ts';
import { AshlokUciEngineSession } from '../src/engine/ashlokBotEngine.ts';
import { EVALUATED_ENGINES, getAvailablePlayableEngines } from '../src/engine/engineCatalog.ts';
import { MultiplayerClient } from '../src/multiplayer/MultiplayerClient.ts';
import { MULTIPLAYER_MSG } from '../src/multiplayer/protocol.ts';
import {
  createStarterStudies,
  exportChapterToPgn,
  importPgnToChapters,
} from '../src/storage/studiesStore.ts';

test('17. AshlokUciEngineSession passes UCI handshake, option tuning, and legal moves for Tactician & Positional', () => {
  const outputs: string[] = [];
  const session = new AshlokUciEngineSession((line) => outputs.push(line));

  session.handleCommand('uci');
  assert.ok(outputs.some((l) => l.includes('id name Ashlok-UCI')), 'Expected UCI id name');
  assert.ok(outputs.includes('uciok'), 'Expected uciok');

  session.handleCommand('isready');
  assert.ok(outputs.includes('readyok'), 'Expected readyok');

  // Test Tactician on a position with a free knight capture
  outputs.length = 0;
  session.handleCommand('setoption name Personality value tactician');
  session.handleCommand('setoption name Depth value 2');
  session.handleCommand('position fen 4k3/8/8/3n4/8/3Q4/8/4K3 w - - 0 1');
  session.handleCommand('go depth 2 movetime 300');
  const bestLine = outputs.find((l) => l.startsWith('bestmove '));
  assert.ok(bestLine, 'Expected bestmove output from Tactician');
  const moveUci = bestLine!.split(' ')[1];
  assert.equal(moveUci, 'd3d5', 'Tactician should capture the undefended knight on d5');

  // Test Positional from startpos with move list
  outputs.length = 0;
  session.handleCommand('setoption name Personality value positional');
  session.handleCommand('position startpos moves e2e4 e7e5');
  session.handleCommand('go depth 2 movetime 300');
  const posBest = outputs.find((l) => l.startsWith('bestmove '));
  assert.ok(posBest, 'Expected bestmove from Positional');
  const posUci = posBest!.split(' ')[1];

  const pos = Chess.default();
  pos.play(parseUci('e2e4')!);
  pos.play(parseUci('e7e5')!);
  const parsedMove = parseUci(posUci);
  assert.ok(parsedMove && pos.isLegal(parsedMove), `Returned UCI move ${posUci} must be legal`);
});

test('18. Engine catalog audits all 6 external engines and isolates Analysis exclusively to Stockfish 19.0.2', () => {
  const expectedExternal = ['patricia', 'ethereal', 'plentychess', 'luckychess', 'maia-2', 'lc0'];
  for (const id of expectedExternal) {
    const entry = EVALUATED_ENGINES.find((e) => e.id === id);
    assert.ok(entry, `Engine catalog must document evaluation for ${id}`);
    assert.equal(entry!.availableInPlay, false, `${id} should not be exposed until verified in target runtime`);
    assert.equal(entry!.analysisAllowed, false, `${id} must never affect Stockfish analysis`);
    assert.ok(entry!.compatibilityNotes.length > 20, `${id} must record clear compatibility notes`);
  }

  const analysisAllowed = EVALUATED_ENGINES.filter((e) => e.analysisAllowed);
  assert.deepEqual(
    analysisAllowed.map((e) => e.id),
    ['stockfish-19'],
    'Stockfish 19.0.2 must remain the sole analysis engine'
  );

  const playable = getAvailablePlayableEngines();
  assert.equal(playable[0]?.id, 'stockfish-19', 'Stockfish 19.0.2 must be the default playable opponent');
  assert.ok(playable.some((e) => e.id === 'ashlok-tactician'));
  assert.ok(playable.some((e) => e.id === 'ashlok-positional'));
});

test('19. All 20 offline tactical puzzles in VERIFIED_PUZZLES are legal, forced, and deterministic', () => {
  assert.equal(VERIFIED_PUZZLES.length, 20);
  const errors: string[] = [];

  for (const puzzle of VERIFIED_PUZZLES) {
    const setupRes = parseFen(puzzle.fen);
    if (setupRes.isErr) {
      errors.push(`${puzzle.id}: invalid FEN ${puzzle.fen}`);
      continue;
    }
    const posRes = Chess.fromSetup(setupRes.value);
    if (posRes.isErr) {
      errors.push(`${puzzle.id}: illegal setup (${posRes.error.message}) ${puzzle.fen}`);
      continue;
    }
    const pos = posRes.value;

    if (puzzle.solutionUci.length < 1) {
      errors.push(`${puzzle.id}: empty solution`);
      continue;
    }
    let legalOk = true;
    for (let i = 0; i < puzzle.solutionUci.length; i++) {
      const uci = puzzle.solutionUci[i];
      const m = parseUci(uci);
      if (!m || !pos.isLegal(m)) {
        errors.push(`${puzzle.id}: illegal move ${uci} at step ${i}`);
        legalOk = false;
        break;
      }
      makeSanAndPlay(pos, m);
    }

    if (legalOk && (puzzle.themes.includes('mate_in_2') || puzzle.themes.includes('mate_in_3')) && !pos.isCheckmate()) {
      errors.push(`${puzzle.id}: expected checkmate at end of solution`);
    }
  }

  assert.deepEqual(errors, []);

  // Verify daily challenge determinism
  const d1 = getDailyPuzzleForDate(new Date('2026-10-15T08:00:00Z'));
  const d2 = getDailyPuzzleForDate(new Date('2026-10-15T22:00:00Z'));
  assert.equal(d1.id, d2.id, 'Daily puzzle must be consistent across the entire UTC day');
});

test('20. Time control presets, custom builder, increment, Bronstein delay, and simple delay math', () => {
  const blitz = PRESET_TIME_CONTROLS.find((t) => t.id === 'blitz_3_2')!;
  assert.ok(blitz);
  assert.deepEqual(initialClocksForTimeControl(blitz), { white: 180_000, black: 180_000 });

  // Simple increment adds full increment after elapsed move time
  const afterMove = applyClockMoveCompletion({ remainingMs: 180_000, elapsedOnMoveMs: 5_000, tc: blitz });
  assert.equal(afterMove, 177_000); // 180 - 5 + 2 = 177s

  // Bronstein delay refunds up to delaySeconds without exceeding pre-move clock
  const bronstein = createCustomTimeControl(5, 0, 5, 'bronstein');
  assert.equal(getTurnStartDelayRemainingMs(bronstein), 0);
  assert.equal(applyClockMoveCompletion({ remainingMs: 300_000, elapsedOnMoveMs: 3_000, tc: bronstein }), 300_000);
  assert.equal(applyClockMoveCompletion({ remainingMs: 300_000, elapsedOnMoveMs: 12_000, tc: bronstein }), 293_000);

  // Simple delay only deducts clock after delaySeconds elapse
  const simple = createCustomTimeControl(5, 0, 5, 'simple');
  assert.equal(getTurnStartDelayRemainingMs(simple), 5_000);
  assert.equal(applyClockMoveCompletion({ remainingMs: 300_000, elapsedOnMoveMs: 3_000, tc: simple }), 300_000);
  assert.equal(applyClockMoveCompletion({ remainingMs: 300_000, elapsedOnMoveMs: 12_000, tc: simple }), 293_000);

  // Zero / flagged clock does not resurrect on completion
  assert.equal(applyClockMoveCompletion({ remainingMs: 1_000, elapsedOnMoveMs: 2_000, tc: blitz }), 0);
  assert.equal(formatClockMs(15_400), '00:15.4');
  assert.equal(formatClockMs(185_000), '03:05');
});

test('21. Studies preserve White/Black repertoires, nested PGN variations, NAGs, and [%cal]/[%csl] board shapes', () => {
  const starters = createStarterStudies();
  assert.ok(starters.some((s) => s.repertoireSide === 'white'));
  assert.ok(starters.some((s) => s.repertoireSide === 'black'));

  const pgnWithShapes = `[Event "Sicilian Najdorf Prep"]
[White "White"]
[Black "Black"]
[Result "*"]

1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6 { Mainline Najdorf [%cal Gc1e3,Rf1e2] [%csl Ya6] } (5... Nc6 6. Bg5 $1 { Sharp Richter-Rauzer }) *`;

  const chapters = importPgnToChapters(pgnWithShapes);
  assert.equal(chapters.length, 1);
  const ch = chapters[0];
  assert.equal(ch.initialFen, INITIAL_FEN);

  // Walk to move 5 (a6)
  let cur = ch.rootChildren[0];
  while (cur && cur.san !== 'a6') cur = cur.children[0];
  assert.ok(cur, 'Expected 5...a6 node');
  assert.equal(cur!.comments[0], 'Mainline Najdorf');
  assert.equal(cur!.shapes.length, 3);
  assert.deepEqual(cur!.shapes[0], { from: 'c1', to: 'e3', brush: 'green' });
  assert.deepEqual(cur!.shapes[2], { from: 'a6', brush: 'yellow' });

  // Export and round-trip re-import
  const exported = exportChapterToPgn('Najdorf Repertoire', ch);
  assert.ok(exported.includes('[%cal Gc1e3,Rf1e2]'));
  assert.ok(exported.includes('[%csl Ya6]'));
  const reimported = importPgnToChapters(exported);
  assert.equal(reimported.length, 1);
  assert.equal(reimported[0].rootChildren[0].san, 'e4');
});

test('22. MultiplayerClient tracks server clocks, sequence idempotency, draw offers, and chat', async () => {
  const sentMessages: string[] = [];
  let socketRef: MockWs | null = null;

  class MockWs {
    static OPEN = 1;
    readyState = 1;
    url: string;
    onopen: (() => void) | null = null;
    onmessage: ((ev: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(url: string) {
      this.url = url;
      socketRef = this;
      queueMicrotask(() => this.onopen?.());
    }
    send(data: string) {
      sentMessages.push(data);
    }
    close() {
      this.readyState = 3;
      this.onclose?.();
    }
  }

  const origWs = (globalThis as Record<string, unknown>).WebSocket;
  (globalThis as Record<string, unknown>).WebSocket = MockWs;

  try {
    const client = new MultiplayerClient();
    client.connect({ serverUrl: 'ws://localhost:8080/ws' });
    await new Promise((r) => setTimeout(r, 15));

    socketRef!.onmessage?.({
      data: JSON.stringify({
        type: MULTIPLAYER_MSG.INIT_GAME,
        payload: {
          gameId: 'room-xyz',
          roomCode: 'XYZ123',
          fen: INITIAL_FEN,
          whitePlayer: { id: 'p-w', name: 'Ashlok', rating: 1510 },
          blackPlayer: { id: 'p-b', name: 'Opponent', rating: 1490 },
          whiteClockMs: 180_000,
          blackClockMs: 180_000,
        },
      }),
    });

    // Simulate incoming move with seq 1, then duplicate seq 1
    const moveMsg = JSON.stringify({
      type: MULTIPLAYER_MSG.MOVE,
      payload: {
        move: { from: 'e2', to: 'e4', san: 'e4', seq: 1 },
        seq: 1,
        whiteClockMs: 179_000,
        blackClockMs: 180_000,
      },
    });
    socketRef!.onmessage?.({ data: moveMsg });
    socketRef!.onmessage?.({ data: moveMsg });

    assert.equal(client.getState().movesUci.length, 1, 'Duplicate seq=1 move must be ignored');
    assert.equal(client.getState().whiteClockMs, 179_000);

    // Draw offer + chat
    socketRef!.onmessage?.({
      data: JSON.stringify({
        type: MULTIPLAYER_MSG.DRAW_OFFER,
        payload: { drawOfferedBy: 'black' },
      }),
    });
    assert.equal(client.getState().drawOfferedBy, 'black');

    client.sendChat('Good game!');
    assert.ok(sentMessages.some((m) => m.includes('"type":"chat"') && m.includes('Good game!')));

    client.exitRoom();
  } finally {
    (globalThis as Record<string, unknown>).WebSocket = origWs;
  }
});
