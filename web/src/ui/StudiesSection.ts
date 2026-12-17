import { Chess } from 'chessops/chess';
import { INITIAL_FEN, parseFen } from 'chessops/fen';
import { backendClient } from '../api/backendClient.ts';
import { playChessSound, playSoundForSan } from '../audio/soundEffects.ts';
import { deleteStudyFromDb, loadStudiesFromDb, saveStudyToDb } from '../storage/db.ts';
import {
  createStarterStudies,
  exportChapterToPgn,
  findStudyNode,
  findStudyPath,
  importPgnToChapters,
} from '../storage/studiesStore.ts';
import type {
  Side,
  StoredGame,
  StudyBoardShape,
  StudyChapter,
  StudyMoveNode,
  StudyRecord,
} from '../types/chess.ts';
import { importPgnText } from '../analysis/pgnService.ts';
import { BoardView, type BoardMoveEvent, type DrawBrush } from './BoardView.ts';

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function nagText(n: number): string {
  switch (n) {
    case 1:
      return '!';
    case 2:
      return '?';
    case 3:
      return '!!';
    case 4:
      return '??';
    case 5:
      return '!?';
    case 6:
      return '?!';
    default:
      return '';
  }
}

export class StudiesSection {
  private root: HTMLElement;
  private onSendToAnalysis: (game: StoredGame) => void;
  private board!: BoardView;

  private studies: StudyRecord[] = [];
  private activeStudyId = '';
  private activeChapterId = '';
  private activeNodeId: string | null = null;
  private activeBrush: DrawBrush | null = null;
  private quizMode = false;
  private quizStatus = '';
  private syncMessage = '';

  private boardOrientation: Side = 'white';

  constructor(root: HTMLElement, onSendToAnalysis: (game: StoredGame) => void) {
    this.root = root;
    this.onSendToAnalysis = onSendToAnalysis;
    this.renderShell();
    void this.initStudies();
  }

  onSectionActivated(): void {
    this.board.redraw();
  }

  openStudyById(studyId: string): void {
    const found = this.studies.find((s) => s.id === studyId);
    if (found) {
      this.activeStudyId = found.id;
      this.activeChapterId = found.chapters[0]?.id ?? '';
      this.activeNodeId = null;
      this.boardOrientation = found.chapters[0]?.orientation ?? 'white';
      this.syncUi();
    }
  }

  importAnalyzedGameAsStudy(game: StoredGame): void {
    const pgn = game.pgn;
    const chapters = importPgnToChapters(pgn);
    const now = Date.now();
    const study: StudyRecord = {
      id: `study-${now.toString(36)}`,
      name: game.title || 'Analyzed Game Study',
      description: `Imported from Analysis (${game.event})`,
      repertoireSide: 'both',
      visibility: 'private',
      chapters:
        chapters.length > 0
          ? chapters
          : [
              {
                id: `ch-${now.toString(36)}`,
                name: 'Main Line',
                initialFen: game.initialFen || INITIAL_FEN,
                orientation: 'white',
                notes: '',
                rootChildren: [],
                updatedAt: now,
              },
            ],
      updatedAt: now,
    };
    this.studies.unshift(study);
    this.activeStudyId = study.id;
    this.activeChapterId = study.chapters[0].id;
    this.activeNodeId = null;
    void saveStudyToDb(study);
    this.syncUi();
  }

  private async initStudies(): Promise<void> {
    try {
      let loaded = await loadStudiesFromDb();
      if (loaded.length === 0) {
        loaded = createStarterStudies();
        for (const s of loaded) {
          await saveStudyToDb(s);
        }
      }
      this.studies = loaded;
    } catch {
      this.studies = createStarterStudies();
    }
    this.activeStudyId = this.studies[0]?.id ?? '';
    this.activeChapterId = this.studies[0]?.chapters[0]?.id ?? '';
    this.boardOrientation = this.getActiveChapter()?.orientation ?? 'white';
    this.syncUi();
  }

  private getActiveStudy(): StudyRecord | undefined {
    return this.studies.find((s) => s.id === this.activeStudyId) ?? this.studies[0];
  }

  private getActiveChapter(): StudyChapter | undefined {
    const study = this.getActiveStudy();
    if (!study) return undefined;
    return study.chapters.find((c) => c.id === this.activeChapterId) ?? study.chapters[0];
  }

  private getActiveNode(): StudyMoveNode | null {
    const ch = this.getActiveChapter();
    if (!ch || !this.activeNodeId) return null;
    return findStudyNode(ch.rootChildren, this.activeNodeId);
  }

  private renderShell(): void {
    this.root.innerHTML = `
      <div class="analysis-layout">
        <div class="board-column">
          <div class="board-stage">
            <div class="board-frame" id="study-board-container"></div>
          </div>

          <div class="board-controls">
            <button type="button" class="ctrl-btn" id="st-nav-start">|&lt;</button>
            <button type="button" class="ctrl-btn" id="st-nav-prev">&lt;</button>
            <button type="button" class="ctrl-btn" id="st-nav-next">&gt;</button>
            <button type="button" class="ctrl-btn" id="st-nav-end">&gt;|</button>
            <button type="button" class="ctrl-btn" id="st-nav-flip">Flip</button>
          </div>

          <div class="annotation-bar">
            <span class="anno-label">Shape:</span>
            <button type="button" class="anno-brush green" data-st-brush="green">G</button>
            <button type="button" class="anno-brush red" data-st-brush="red">R</button>
            <button type="button" class="anno-brush blue" data-st-brush="blue">B</button>
            <button type="button" class="anno-brush yellow" data-st-brush="yellow">Y</button>
            <button type="button" class="anno-clear" id="st-save-shapes">Save Shapes</button>
            <button type="button" class="anno-clear" id="st-clear-shapes">Clear</button>
          </div>

          <div class="play-status-banner" id="st-status-banner">Browse or play moves to add variations.</div>
        </div>

        <div class="inspector-column">
          <div class="play-info-card">
            <div class="section-label">Studies &amp; Opening Repertoires</div>
            <div class="st-top-controls">
              <select id="st-study-select" class="ashlok-select"></select>
              <button type="button" class="pill-btn gold compact-btn" id="st-new-study-btn">+ Study</button>
              <button type="button" class="pill-btn accent compact-btn" id="st-sync-btn">Sync</button>
              <button type="button" class="pill-btn danger-outline compact-btn" id="st-del-study-btn">Delete</button>
            </div>
            <div class="st-chapter-bar" id="st-chapter-tabs"></div>
            <div class="st-chapter-actions">
              <button type="button" class="pill-btn ghost compact-btn" id="st-new-chapter-btn">+ Chapter</button>
              <button type="button" class="pill-btn accent compact-btn" id="st-quiz-toggle-btn">Repertoire Drill</button>
              <button type="button" class="pill-btn ghost compact-btn" id="st-export-pgn-btn">Export PGN</button>
              <button type="button" class="pill-btn ghost compact-btn" id="st-analyze-sf-btn">Analyze SF19</button>
            </div>
            <div class="muted-note" id="st-sync-msg"></div>
          </div>

          <div class="moves-tree-card">
            <div class="section-label">Variations &amp; Move Tree</div>
            <div class="st-moves-tree" id="st-moves-tree"></div>
          </div>

          <div class="play-info-card">
            <div class="section-label">Move Annotation &amp; Chapter Notes</div>
            <div class="st-nag-row" id="st-nag-row">
              ${[
                [1, '!'],
                [3, '!!'],
                [2, '?'],
                [4, '??'],
                [5, '!?'],
                [6, '?!'],
              ]
                .map(
                  ([code, label]) =>
                    `<button type="button" class="pill-btn ghost compact-btn" data-nag="${code}">${label}</button>`
                )
                .join('')}
            </div>
            <textarea id="st-node-comment" class="ashlok-textarea" rows="2" placeholder="Comment on selected move (or chapter notes if at start)…"></textarea>
            <div class="pgn-actions-row">
              <button type="button" class="pill-btn accent compact-btn" id="st-save-comment-btn">Save Note</button>
              <button type="button" class="pill-btn ghost compact-btn" id="st-promote-var-btn">Promote Line</button>
              <button type="button" class="pill-btn danger-outline compact-btn" id="st-trim-var-btn">Delete Here</button>
            </div>

            <details style="margin-top: 8px;">
              <summary class="section-label" style="cursor: pointer;">Import PGN into Study</summary>
              <textarea id="st-pgn-import-box" class="ashlok-textarea" rows="3" placeholder="Paste PGN with variations and comments…"></textarea>
              <button type="button" class="pill-btn gold compact-btn" id="st-import-pgn-btn" style="margin-top: 6px;">Import as Chapters</button>
            </details>
          </div>
        </div>
      </div>
    `;

    const boardHost = this.root.querySelector<HTMLElement>('#study-board-container')!;
    this.board = new BoardView(boardHost, (ev) => this.handleBoardMove(ev));

    this.root.querySelector('#st-nav-start')?.addEventListener('click', () => {
      this.activeNodeId = null;
      this.syncUi();
    });
    this.root.querySelector('#st-nav-prev')?.addEventListener('click', () => {
      const node = this.getActiveNode();
      this.activeNodeId = node?.parentId ?? null;
      this.syncUi();
    });
    this.root.querySelector('#st-nav-next')?.addEventListener('click', () => {
      const ch = this.getActiveChapter();
      if (!ch) return;
      const node = this.getActiveNode();
      const next = node ? node.children[0] : ch.rootChildren[0];
      if (next) {
        this.activeNodeId = next.id;
        this.syncUi();
      }
    });
    this.root.querySelector('#st-nav-end')?.addEventListener('click', () => {
      const ch = this.getActiveChapter();
      if (!ch) return;
      let cur = this.getActiveNode() ?? ch.rootChildren[0];
      while (cur && cur.children[0]) cur = cur.children[0];
      if (cur) {
        this.activeNodeId = cur.id;
        this.syncUi();
      }
    });
    this.root.querySelector('#st-nav-flip')?.addEventListener('click', () => {
      this.boardOrientation = this.boardOrientation === 'white' ? 'black' : 'white';
      this.syncUi();
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-st-brush]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const b = btn.dataset.stBrush as DrawBrush;
        this.activeBrush = this.activeBrush === b ? null : b;
        this.board.setAnnotationBrush(this.activeBrush);
        this.root.querySelectorAll<HTMLButtonElement>('[data-st-brush]').forEach((el) => {
          el.classList.toggle('active', el.dataset.stBrush === this.activeBrush);
        });
      });
    });

    this.root.querySelector('#st-save-shapes')?.addEventListener('click', () => {
      this.saveCurrentBoardShapes();
    });
    this.root.querySelector('#st-clear-shapes')?.addEventListener('click', () => {
      this.board.clearDrawings();
      const node = this.getActiveNode();
      const study = this.getActiveStudy();
      if (node && study) {
        node.shapes = [];
        study.updatedAt = Date.now();
        void saveStudyToDb(study);
        this.syncUi();
      }
    });

    this.root.querySelector<HTMLSelectElement>('#st-study-select')?.addEventListener('change', (ev) => {
      const id = (ev.target as HTMLSelectElement).value;
      this.openStudyById(id);
    });

    this.root.querySelector('#st-new-study-btn')?.addEventListener('click', () => this.createNewStudy());
    this.root.querySelector('#st-del-study-btn')?.addEventListener('click', () => this.deleteCurrentStudy());
    this.root.querySelector('#st-new-chapter-btn')?.addEventListener('click', () => this.createNewChapter());
    this.root.querySelector('#st-sync-btn')?.addEventListener('click', () => void this.syncStudiesWithCloud());
    this.root.querySelector('#st-quiz-toggle-btn')?.addEventListener('click', () => {
      this.quizMode = !this.quizMode;
      this.activeNodeId = null;
      this.quizStatus = this.quizMode
        ? 'Repertoire Drill Active: play the next move from your repertoire.'
        : '';
      this.syncUi();
      if (this.quizMode) this.maybeAutoPlayOpponentInQuiz();
    });

    this.root.querySelector('#st-export-pgn-btn')?.addEventListener('click', () => {
      const study = this.getActiveStudy();
      const ch = this.getActiveChapter();
      if (!study || !ch) return;
      const pgn = exportChapterToPgn(study.name, ch);
      this.copyText(pgn, 'Chapter PGN');
    });

    this.root.querySelector('#st-analyze-sf-btn')?.addEventListener('click', () => {
      const study = this.getActiveStudy();
      const ch = this.getActiveChapter();
      if (!study || !ch) return;
      const pgn = exportChapterToPgn(study.name, ch);
      const games = importPgnText(pgn);
      if (games[0]) this.onSendToAnalysis(games[0]);
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-nag]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nag = Number(btn.dataset.nag);
        const node = this.getActiveNode();
        const study = this.getActiveStudy();
        if (!node || !study) return;
        if (node.nags.includes(nag)) {
          node.nags = node.nags.filter((n) => n !== nag);
        } else {
          node.nags = [nag];
        }
        study.updatedAt = Date.now();
        void saveStudyToDb(study);
        this.syncUi();
      });
    });

    this.root.querySelector('#st-save-comment-btn')?.addEventListener('click', () => {
      const text = this.root.querySelector<HTMLTextAreaElement>('#st-node-comment')?.value.trim() ?? '';
      const study = this.getActiveStudy();
      const ch = this.getActiveChapter();
      if (!study || !ch) return;
      const node = this.getActiveNode();
      if (node) {
        node.comments = text ? [text] : [];
      } else {
        ch.notes = text;
      }
      study.updatedAt = Date.now();
      ch.updatedAt = Date.now();
      void saveStudyToDb(study);
      this.syncMessage = 'Saved annotation locally.';
      this.syncUi();
    });

    this.root.querySelector('#st-promote-var-btn')?.addEventListener('click', () => this.promoteActiveVariation());
    this.root.querySelector('#st-trim-var-btn')?.addEventListener('click', () => this.deleteActiveNode());
    this.root.querySelector('#st-import-pgn-btn')?.addEventListener('click', () => this.importPgnIntoStudy());
  }

  private copyText(text: string, label: string): void {
    const win = window as unknown as {
      AshlokAndroidBridge?: { copyToClipboard?: (l: string, t: string) => boolean };
    };
    if (win.AshlokAndroidBridge?.copyToClipboard?.(label, text)) {
      this.syncMessage = `${label} copied to clipboard.`;
    } else if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).then(() => {
        this.syncMessage = `${label} copied to clipboard.`;
        this.syncUi();
      });
    } else {
      this.syncMessage = `PGN ready (${text.length} chars).`;
    }
    this.syncUi();
  }

  private saveCurrentBoardShapes(): void {
    const node = this.getActiveNode();
    const study = this.getActiveStudy();
    if (!node || !study) {
      this.syncMessage = 'Select a move node first to attach arrows/circles.';
      this.syncUi();
      return;
    }
    const shapes = this.board.getUserShapes();
    node.shapes = shapes.map((s) => ({
      from: s.orig,
      to: s.dest,
      brush: (s.brush as StudyBoardShape['brush']) || 'green',
    }));
    study.updatedAt = Date.now();
    void saveStudyToDb(study);
    this.syncMessage = `Saved ${node.shapes.length} board shape(s) on ${node.san}.`;
    this.syncUi();
  }

  private handleBoardMove(ev: BoardMoveEvent): void {
    const study = this.getActiveStudy();
    const ch = this.getActiveChapter();
    if (!study || !ch) return;

    const currentNode = this.getActiveNode();
    const siblingList = currentNode ? currentNode.children : ch.rootChildren;

    if (this.quizMode) {
      const match = siblingList.find((n) => n.uci === ev.uci);
      if (match) {
        playSoundForSan(ev.san);
        this.activeNodeId = match.id;
        this.quizStatus = `Correct: ${ev.san}!`;
        this.syncUi();
        this.maybeAutoPlayOpponentInQuiz();
      } else {
        playChessSound('illegal');
        this.quizStatus = `Not in repertoire (${ev.san}). Expected: ${siblingList.map((n) => n.san).join(' / ') || 'End of line'}.`;
        this.syncUi();
      }
      return;
    }

    const existing = siblingList.find((n) => n.uci === ev.uci);
    if (existing) {
      playSoundForSan(ev.san);
      this.activeNodeId = existing.id;
      this.syncUi();
      return;
    }

    const setup = parseFen(ev.fenBefore);
    if (setup.isErr) return;
    const posRes = Chess.fromSetup(setup.value);
    if (posRes.isErr) return;

    const newNode: StudyMoveNode = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      ply: currentNode ? currentNode.ply + 1 : 1,
      san: ev.san,
      uci: ev.uci,
      fenBefore: ev.fenBefore,
      fenAfter: ev.fenAfter,
      turn: posRes.value.turn,
      moveNumber: posRes.value.fullmoves,
      comments: [],
      nags: [],
      shapes: [],
      children: [],
      parentId: currentNode ? currentNode.id : null,
    };

    siblingList.push(newNode);
    playSoundForSan(ev.san);
    this.activeNodeId = newNode.id;
    study.updatedAt = Date.now();
    ch.updatedAt = Date.now();
    void saveStudyToDb(study);
    this.syncUi();
  }

  private maybeAutoPlayOpponentInQuiz(): void {
    const study = this.getActiveStudy();
    const ch = this.getActiveChapter();
    if (!study || !ch || !this.quizMode) return;
    const repSide = study.repertoireSide === 'none' || study.repertoireSide === 'both' ? ch.orientation : study.repertoireSide;
    const curNode = this.getActiveNode();
    const fen = curNode ? curNode.fenAfter : ch.initialFen;
    const turn: Side = fen.split(' ')[1] === 'b' ? 'black' : 'white';
    if (turn === repSide) return;

    const nextCandidates = curNode ? curNode.children : ch.rootChildren;
    if (nextCandidates.length === 0) {
      this.quizStatus = 'End of repertoire line reached!';
      this.syncUi();
      return;
    }
    const chosen = nextCandidates[0];
    window.setTimeout(() => {
      if (!this.quizMode) return;
      playSoundForSan(chosen.san);
      this.activeNodeId = chosen.id;
      this.syncUi();
    }, 320);
  }

  private createNewStudy(): void {
    const now = Date.now();
    const sideChoice: Side = this.studies.length % 2 === 0 ? 'white' : 'black';
    const study: StudyRecord = {
      id: `study-${now.toString(36)}`,
      name: `New ${sideChoice === 'white' ? 'White' : 'Black'} Study ${this.studies.length + 1}`,
      description: 'Custom opening study & annotations',
      repertoireSide: sideChoice,
      visibility: 'private',
      chapters: [
        {
          id: `ch-${now.toString(36)}`,
          name: 'Chapter 1',
          initialFen: INITIAL_FEN,
          orientation: sideChoice,
          notes: '',
          rootChildren: [],
          updatedAt: now,
        },
      ],
      updatedAt: now,
    };
    this.studies.unshift(study);
    this.activeStudyId = study.id;
    this.activeChapterId = study.chapters[0].id;
    this.activeNodeId = null;
    this.boardOrientation = sideChoice;
    void saveStudyToDb(study);
    this.syncUi();
  }

  private deleteCurrentStudy(): void {
    if (this.studies.length <= 1) {
      this.syncMessage = 'Keep at least one study.';
      this.syncUi();
      return;
    }
    const id = this.activeStudyId;
    this.studies = this.studies.filter((s) => s.id !== id);
    void deleteStudyFromDb(id);
    this.openStudyById(this.studies[0].id);
  }

  private createNewChapter(): void {
    const study = this.getActiveStudy();
    if (!study) return;
    const now = Date.now();
    const ch: StudyChapter = {
      id: `ch-${now.toString(36)}`,
      name: `Chapter ${study.chapters.length + 1}`,
      initialFen: INITIAL_FEN,
      orientation: study.repertoireSide === 'black' ? 'black' : 'white',
      notes: '',
      rootChildren: [],
      updatedAt: now,
    };
    study.chapters.push(ch);
    study.updatedAt = now;
    this.activeChapterId = ch.id;
    this.activeNodeId = null;
    void saveStudyToDb(study);
    this.syncUi();
  }

  private promoteActiveVariation(): void {
    const study = this.getActiveStudy();
    const ch = this.getActiveChapter();
    const node = this.getActiveNode();
    if (!study || !ch || !node) return;
    const parent = node.parentId ? findStudyNode(ch.rootChildren, node.parentId) : null;
    const list = parent ? parent.children : ch.rootChildren;
    const idx = list.findIndex((n) => n.id === node.id);
    if (idx > 0) {
      list.splice(idx, 1);
      list.unshift(node);
      study.updatedAt = Date.now();
      void saveStudyToDb(study);
      this.syncUi();
    }
  }

  private deleteActiveNode(): void {
    const study = this.getActiveStudy();
    const ch = this.getActiveChapter();
    const node = this.getActiveNode();
    if (!study || !ch || !node) return;
    const parent = node.parentId ? findStudyNode(ch.rootChildren, node.parentId) : null;
    const list = parent ? parent.children : ch.rootChildren;
    const idx = list.findIndex((n) => n.id === node.id);
    if (idx >= 0) {
      list.splice(idx, 1);
      this.activeNodeId = parent ? parent.id : null;
      study.updatedAt = Date.now();
      void saveStudyToDb(study);
      this.syncUi();
    }
  }

  private importPgnIntoStudy(): void {
    const study = this.getActiveStudy();
    const box = this.root.querySelector<HTMLTextAreaElement>('#st-pgn-import-box');
    if (!study || !box) return;
    const raw = box.value.trim();
    if (!raw) return;
    try {
      const chapters = importPgnToChapters(raw);
      if (chapters.length === 0) {
        this.syncMessage = 'No valid chapters parsed from PGN.';
      } else {
        study.chapters.push(...chapters);
        study.updatedAt = Date.now();
        this.activeChapterId = chapters[0].id;
        this.activeNodeId = null;
        box.value = '';
        void saveStudyToDb(study);
        this.syncMessage = `Imported ${chapters.length} chapter(s).`;
      }
    } catch (err) {
      this.syncMessage = err instanceof Error ? err.message : 'PGN import failed.';
    }
    this.syncUi();
  }

  private async syncStudiesWithCloud(): Promise<void> {
    if (!backendClient.isConfigured()) {
      this.syncMessage = 'Offline mode: studies saved locally. Configure server in Profile to sync.';
      this.syncUi();
      return;
    }
    try {
      const res = await backendClient.syncStudiesSafely(this.studies);
      if (res.merged.length > 0) {
        this.studies = res.merged;
        for (const s of res.merged) {
          await saveStudyToDb(s);
        }
      }
      this.syncMessage = `Synced ${res.syncedCount} study record(s) safely.`;
    } catch (err) {
      this.syncMessage = `Cloud sync failed (local data preserved): ${
        err instanceof Error ? err.message : 'offline'
      }`;
    }
    this.syncUi();
  }

  private renderMoveTreeHtml(nodes: StudyMoveNode[], isVariation = false): string {
    if (nodes.length === 0) return '';
    const out: string[] = [];
    const main = nodes[0];
    const alts = nodes.slice(1);
    const active = main.id === this.activeNodeId;
    const prefix =
      main.turn === 'white'
        ? `${main.moveNumber}. `
        : isVariation || !main.parentId
          ? `${main.moveNumber}... `
          : '';
    const nags = main.nags.map(nagText).join('');
    const hasComment = main.comments.length > 0 || main.shapes.length > 0;

    out.push(
      `<button type="button" class="st-move-pill ${active ? 'active' : ''}" data-st-node="${escapeHtml(main.id)}">${prefix}${escapeHtml(main.san)}${nags}${hasComment ? ' 📝' : ''}</button>`
    );

    if (alts.length > 0) {
      for (const alt of alts) {
        const altActive = alt.id === this.activeNodeId;
        const altPrefix = alt.turn === 'white' ? `${alt.moveNumber}. ` : `${alt.moveNumber}... `;
        out.push(
          `<span class="st-var-branch">(<button type="button" class="st-move-pill var ${altActive ? 'active' : ''}" data-st-node="${escapeHtml(alt.id)}">${altPrefix}${escapeHtml(alt.san)}${alt.nags.map(nagText).join('')}</button>${this.renderMoveTreeHtml(alt.children, false)})</span>`
        );
      }
    }

    out.push(this.renderMoveTreeHtml(main.children, false));
    return out.join(' ');
  }

  private syncUi(): void {
    const study = this.getActiveStudy();
    const ch = this.getActiveChapter();
    const node = this.getActiveNode();
    const fen = node ? node.fenAfter : (ch?.initialFen ?? INITIAL_FEN);
    const arrows = (node?.shapes ?? []).map((s) => ({
      from: s.from,
      to: s.to,
      brush: s.brush,
    }));

    this.board.setPosition({
      fen,
      lastMoveUci: node?.uci,
      orientation: this.boardOrientation,
      interactiveColor: 'both',
      arrows,
    });

    const studySelect = this.root.querySelector<HTMLSelectElement>('#st-study-select');
    if (studySelect) {
      studySelect.innerHTML = this.studies
        .map(
          (s) =>
            `<option value="${escapeHtml(s.id)}" ${s.id === study?.id ? 'selected' : ''}>${escapeHtml(
              s.name
            )} (${s.repertoireSide})</option>`
        )
        .join('');
    }

    const chTabs = this.root.querySelector<HTMLElement>('#st-chapter-tabs');
    if (chTabs && study) {
      chTabs.innerHTML = study.chapters
        .map(
          (c) =>
            `<button type="button" class="st-chapter-chip ${
              c.id === ch?.id ? 'active' : ''
            }" data-st-ch="${escapeHtml(c.id)}">${escapeHtml(c.name)}</button>`
        )
        .join('');
      chTabs.querySelectorAll<HTMLButtonElement>('[data-st-ch]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.activeChapterId = btn.dataset.stCh!;
          this.activeNodeId = null;
          this.boardOrientation = this.getActiveChapter()?.orientation ?? 'white';
          this.syncUi();
        });
      });
    }

    const treeEl = this.root.querySelector<HTMLElement>('#st-moves-tree');
    if (treeEl && ch) {
      treeEl.innerHTML =
        ch.rootChildren.length === 0
          ? '<div class="empty-hint">Play moves on the board to build lines and variations.</div>'
          : this.renderMoveTreeHtml(ch.rootChildren);
      treeEl.querySelectorAll<HTMLButtonElement>('[data-st-node]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.activeNodeId = btn.dataset.stNode ?? null;
          this.syncUi();
        });
      });
    }

    const commentBox = this.root.querySelector<HTMLTextAreaElement>('#st-node-comment');
    if (commentBox) {
      commentBox.value = node ? node.comments.join('\n') : (ch?.notes ?? '');
    }

    const statusBanner = this.root.querySelector<HTMLElement>('#st-status-banner');
    if (statusBanner) {
      if (this.quizMode) {
        statusBanner.textContent = this.quizStatus || 'Repertoire Drill Active';
        statusBanner.className = 'play-status-banner hint-active';
      } else {
        const path = ch && this.activeNodeId ? findStudyPath(ch.rootChildren, this.activeNodeId) : [];
        statusBanner.textContent =
          path.length > 0
            ? `${ch?.name} · ${path.map((n) => n.san).slice(-4).join(' ')}`
            : `${ch?.name || 'Study'} · Starting Position`;
        statusBanner.className = 'play-status-banner';
      }
    }

    const quizBtn = this.root.querySelector<HTMLButtonElement>('#st-quiz-toggle-btn');
    if (quizBtn) {
      quizBtn.textContent = this.quizMode ? 'Exit Drill' : 'Repertoire Drill';
    }

    const syncEl = this.root.querySelector<HTMLElement>('#st-sync-msg');
    if (syncEl) syncEl.textContent = this.syncMessage;
  }
}
