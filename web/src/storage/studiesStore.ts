import { Chess } from 'chessops/chess';
import { INITIAL_FEN, makeFen, parseFen } from 'chessops/fen';
import {
  ChildNode,
  defaultGame,
  makePgn,
  type Node as PgnNode,
  type PgnNodeData,
  PgnParser,
  setStartingPosition,
  startingPosition,
} from 'chessops/pgn';
import { makeSanAndPlay, parseSan } from 'chessops/san';
import { makeUci } from 'chessops/util';
import type {
  Side,
  StudyBoardShape,
  StudyChapter,
  StudyMoveNode,
  StudyRecord,
} from '../types/chess.ts';

function uid(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function buildStudyTreeFromMoves(
  sanMoves: string[],
  initialFen = INITIAL_FEN
): StudyMoveNode[] {
  const setup = parseFen(initialFen);
  if (setup.isErr) return [];
  const posRes = Chess.fromSetup(setup.value);
  if (posRes.isErr) return [];
  const pos = posRes.value;

  const roots: StudyMoveNode[] = [];
  let parentList = roots;
  let parentId: string | null = null;
  let ply = 1;

  for (const sanToken of sanMoves) {
    const move = parseSan(pos, sanToken);
    if (!move) break;
    const fenBefore = makeFen(pos.toSetup());
    const turn: Side = pos.turn;
    const moveNumber = pos.fullmoves;
    const uci = makeUci(move);
    const san = makeSanAndPlay(pos, move);
    const fenAfter = makeFen(pos.toSetup());

    const node: StudyMoveNode = {
      id: uid(),
      ply,
      san,
      uci,
      fenBefore,
      fenAfter,
      turn,
      moveNumber,
      comments: [],
      nags: [],
      shapes: [],
      children: [],
      parentId,
    };
    parentList.push(node);
    parentList = node.children;
    parentId = node.id;
    ply++;
  }

  return roots;
}

export function createStarterStudies(): StudyRecord[] {
  const now = Date.now();
  return [
    {
      id: 'study-white-italian',
      name: 'White Repertoire: Italian Game',
      description: 'Core e4-e5 Italian Game lines with plans against 3...Bc5 and 3...Nf6.',
      repertoireSide: 'white',
      visibility: 'private',
      updatedAt: now,
      chapters: [
        {
          id: 'ch-italian-main',
          name: 'Giuoco Piano (3...Bc5)',
          initialFen: INITIAL_FEN,
          orientation: 'white',
          notes: 'Aim for c3 + d4 central break while keeping an eye on f7.',
          rootChildren: buildStudyTreeFromMoves(['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'c3', 'Nf6', 'd4']),
          updatedAt: now,
        },
        {
          id: 'ch-two-knights',
          name: 'Two Knights Defense (3...Nf6)',
          initialFen: INITIAL_FEN,
          orientation: 'white',
          notes: 'Play d3 for a solid positional build-up or Ng5 for sharp tactics.',
          rootChildren: buildStudyTreeFromMoves(['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6', 'd3', 'Bc5', 'O-O']),
          updatedAt: now,
        },
      ],
    },
    {
      id: 'study-black-sicilian',
      name: 'Black Repertoire: Classical Sicilian',
      description: 'Counterattacking 1...c5 lines against 1.e4.',
      repertoireSide: 'black',
      visibility: 'private',
      updatedAt: now - 1000,
      chapters: [
        {
          id: 'ch-sicilian-open',
          name: 'Open Sicilian Setup',
          initialFen: INITIAL_FEN,
          orientation: 'black',
          notes: 'Trade the c-pawn for White’s d-pawn and fight for the half-open c-file.',
          rootChildren: buildStudyTreeFromMoves(['e4', 'c5', 'Nf3', 'd6', 'd4', 'cxd4', 'Nxd4', 'Nf6', 'Nc3', 'Nc6']),
          updatedAt: now - 1000,
        },
      ],
    },
  ];
}

export function findStudyNode(
  roots: StudyMoveNode[],
  id: string | null
): StudyMoveNode | null {
  if (!id) return null;
  const stack = [...roots];
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (n.id === id) return n;
    for (const c of n.children) stack.push(c);
  }
  return null;
}

export function findStudyPath(
  roots: StudyMoveNode[],
  targetId: string
): StudyMoveNode[] {
  for (const child of roots) {
    if (child.id === targetId) return [child];
    const sub = findStudyPath(child.children, targetId);
    if (sub.length > 0) return [child, ...sub];
  }
  return [];
}

function parseShapesFromComments(comments: string[]): {
  cleanComments: string[];
  shapes: StudyBoardShape[];
} {
  const cleanComments: string[] = [];
  const shapes: StudyBoardShape[] = [];
  const brushMap: Record<string, StudyBoardShape['brush']> = {
    G: 'green',
    R: 'red',
    B: 'blue',
    Y: 'yellow',
  };

  for (const c of comments) {
    let remaining = c;
    remaining = remaining.replace(/\[%cal\s+([^\]]+)\]/g, (_, list: string) => {
      for (const tok of list.split(',')) {
        const t = tok.trim();
        if (t.length >= 5 && brushMap[t[0]]) {
          shapes.push({ from: t.slice(1, 3), to: t.slice(3, 5), brush: brushMap[t[0]] });
        }
      }
      return '';
    });
    remaining = remaining.replace(/\[%csl\s+([^\]]+)\]/g, (_, list: string) => {
      for (const tok of list.split(',')) {
        const t = tok.trim();
        if (t.length >= 3 && brushMap[t[0]]) {
          shapes.push({ from: t.slice(1, 3), brush: brushMap[t[0]] });
        }
      }
      return '';
    });
    const trimmed = remaining.trim();
    if (trimmed) cleanComments.push(trimmed);
  }

  return { cleanComments, shapes };
}

function buildStudyTreeFromPgnNode(
  pgnNode: PgnNode<PgnNodeData>,
  pos: Chess,
  ply: number,
  parentId: string | null
): StudyMoveNode[] {
  const out: StudyMoveNode[] = [];
  for (const child of pgnNode.children) {
    const branchPos = pos.clone();
    const move = parseSan(branchPos, child.data.san);
    if (!move) continue;

    const fenBefore = makeFen(branchPos.toSetup());
    const turn: Side = branchPos.turn;
    const moveNumber = branchPos.fullmoves;
    const uci = makeUci(move);
    const san = makeSanAndPlay(branchPos, move);
    const fenAfter = makeFen(branchPos.toSetup());
    const { cleanComments, shapes } = parseShapesFromComments(child.data.comments ?? []);

    const id = uid();
    out.push({
      id,
      ply,
      san,
      uci,
      fenBefore,
      fenAfter,
      turn,
      moveNumber,
      comments: cleanComments,
      nags: child.data.nags ? [...child.data.nags] : [],
      shapes,
      children: buildStudyTreeFromPgnNode(child, branchPos, ply + 1, id),
      parentId,
    });
  }
  return out;
}

export function importPgnToChapters(pgnText: string): StudyChapter[] {
  const chapters: StudyChapter[] = [];
  const parser = new PgnParser((game, err) => {
    if (err) throw err;
    const startRes = startingPosition(game.headers);
    if (startRes.isErr) return;
    const pos = startRes.value;
    if (!(pos instanceof Chess)) return;

    const initialFen = makeFen(pos.toSetup());
    const rootChildren = buildStudyTreeFromPgnNode(game.moves, pos, 1, null);
    const white = game.headers.get('White') || 'Study';
    const black = game.headers.get('Black') || 'Line';
    const event = game.headers.get('Event');
    const name = event && event !== '?' ? event : `${white} vs ${black}`;

    chapters.push({
      id: uid(),
      name,
      initialFen,
      orientation: 'white',
      notes: '',
      rootChildren,
      updatedAt: Date.now(),
    });
  });

  parser.parse(pgnText.trim());
  return chapters;
}

function shapesToCommentTokens(shapes: StudyBoardShape[]): string[] {
  const prefix = (b: StudyBoardShape['brush']) =>
    b === 'green' ? 'G' : b === 'red' ? 'R' : b === 'blue' ? 'B' : 'Y';
  const arrows = shapes.filter((s) => s.to).map((s) => `${prefix(s.brush)}${s.from}${s.to}`);
  const circles = shapes.filter((s) => !s.to).map((s) => `${prefix(s.brush)}${s.from}`);
  const out: string[] = [];
  if (arrows.length > 0) out.push(`[%cal ${arrows.join(',')}]`);
  if (circles.length > 0) out.push(`[%csl ${circles.join(',')}]`);
  return out;
}

function toPgnNodes(nodes: StudyMoveNode[]): ChildNode<PgnNodeData>[] {
  return nodes.map((n) => {
    const comments = [...n.comments, ...shapesToCommentTokens(n.shapes)];
    const child = new ChildNode<PgnNodeData>({
      san: n.san,
      comments: comments.length > 0 ? comments : undefined,
      nags: n.nags.length > 0 ? n.nags : undefined,
    });
    child.children = toPgnNodes(n.children);
    return child;
  });
}

export function exportChapterToPgn(studyName: string, chapter: StudyChapter): string {
  const game = defaultGame<PgnNodeData>();
  game.headers.set('Event', `${studyName}: ${chapter.name}`);
  game.headers.set('Site', 'Ashlok Chess Studies');
  game.headers.set('Result', '*');

  if (chapter.initialFen !== INITIAL_FEN) {
    const setupRes = parseFen(chapter.initialFen);
    if (setupRes.isOk) {
      const posRes = Chess.fromSetup(setupRes.value);
      if (posRes.isOk) setStartingPosition(game.headers, posRes.value);
    }
  }

  game.moves.children = toPgnNodes(chapter.rootChildren);
  return makePgn(game);
}
