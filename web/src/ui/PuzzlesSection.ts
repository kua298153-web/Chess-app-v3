import { Chess } from 'chessops/chess';
import { makeFen, parseFen } from 'chessops/fen';
import { makeSanAndPlay } from 'chessops/san';
import { parseUci } from 'chessops/util';
import { playChessSound, playSoundForSan } from '../audio/soundEffects.ts';
import {
  createDefaultPuzzleProgress,
  getDailyPuzzleForDate,
  PUZZLE_THEME_LABELS,
  VERIFIED_PUZZLES,
} from '../data/puzzles.ts';
import { importFenText } from '../analysis/pgnService.ts';
import { loadPuzzleProgressFromDb, savePuzzleProgressToDb } from '../storage/db.ts';
import type {
  PuzzleItem,
  PuzzleProgressRecord,
  PuzzleThemeId,
  Side,
  StoredGame,
} from '../types/chess.ts';
import { BoardView, type BoardArrow, type BoardMoveEvent } from './BoardView.ts';

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export class PuzzlesSection {
  private root: HTMLElement;
  private onAnalyzePosition: (game: StoredGame) => void;
  private board!: BoardView;

  private progress: PuzzleProgressRecord = createDefaultPuzzleProgress();
  private selectedTheme: PuzzleThemeId | 'all' = 'all';
  private activePuzzle: PuzzleItem = VERIFIED_PUZZLES[0];
  private currentFen = VERIFIED_PUZZLES[0].fen;
  private playerColor: Side = 'white';
  private stepIndex = 0;
  private lastMoveUci: string | undefined;
  private status: 'solving' | 'wrong' | 'solved' | 'revealed' = 'solving';
  private failedOnThisPuzzle = false;
  private hintArrow: BoardArrow | null = null;
  private feedbackText = '';
  private isDailyMode = false;

  private boardTitleEl!: HTMLElement;
  private statusBannerEl!: HTMLElement;
  private statsBarEl!: HTMLElement;
  private themesRowEl!: HTMLElement;
  private feedbackCardEl!: HTMLElement;

  constructor(root: HTMLElement, onAnalyzePosition: (game: StoredGame) => void) {
    this.root = root;
    this.onAnalyzePosition = onAnalyzePosition;
    this.renderShell();
    void this.initProgress();
  }

  onSectionActivated(): void {
    this.board.redraw();
  }

  openDailyChallenge(): void {
    this.isDailyMode = true;
    this.loadPuzzle(getDailyPuzzleForDate());
  }

  private async initProgress(): Promise<void> {
    try {
      const saved = await loadPuzzleProgressFromDb();
      if (saved) this.progress = saved;
    } catch {
      // keep default
    }
    this.loadPuzzle(this.pickNextPuzzle());
  }

  private renderShell(): void {
    const themeOptions = Object.entries(PUZZLE_THEME_LABELS)
      .map(([id, label]) => `<option value="${id}">${label}</option>`)
      .join('');

    this.root.innerHTML = `
      <div class="play-layout">
        <div class="board-column">
          <div class="play-opponent-bar">
            <div class="opponent-identity">
              <span class="sf-badge">PZ</span>
              <div>
                <div class="opponent-name" id="pz-title">Tactical Puzzle</div>
                <div class="opponent-spec" id="pz-meta">Rating 1200</div>
              </div>
            </div>
            <div class="play-telemetry" id="pz-rating-pill">Rating 1200</div>
          </div>

          <div class="board-stage">
            <div class="board-frame" id="pz-board-container"></div>
          </div>

          <div class="play-status-banner" id="pz-status-banner">Find the best move</div>

          <div class="play-controls-grid">
            <button type="button" class="ctrl-btn" id="pz-hint-btn">Hint</button>
            <button type="button" class="ctrl-btn" id="pz-retry-btn">Retry</button>
            <button type="button" class="ctrl-btn" id="pz-solution-btn">Solution</button>
            <button type="button" class="ctrl-btn gold" id="pz-next-btn">Next Puzzle</button>
            <button type="button" class="ctrl-btn" id="pz-daily-btn">Daily</button>
            <button type="button" class="ctrl-btn" id="pz-analyze-btn">Analyze SF19</button>
          </div>
        </div>

        <div class="inspector-column">
          <div class="play-info-card">
            <div class="section-label">Puzzle Rating &amp; Progress</div>
            <div class="pz-stats-grid" id="pz-stats-bar"></div>
            <div class="play-settings-row" style="margin-top: 8px;">
              <label class="play-field-label" for="pz-theme-filter">Tactical Theme</label>
              <select id="pz-theme-filter" class="ashlok-select">
                <option value="all">All Tactical Themes</option>
                ${themeOptions}
              </select>
            </div>
          </div>

          <div class="play-info-card" id="pz-feedback-card"></div>

          <div class="moves-tree-card">
            <div class="section-label">Offline Puzzle Bank (${VERIFIED_PUZZLES.length} Verified)</div>
            <div class="pz-themes-list" id="pz-puzzle-list"></div>
          </div>
        </div>
      </div>
    `;

    const boardHost = this.root.querySelector<HTMLElement>('#pz-board-container')!;
    this.board = new BoardView(boardHost, (ev) => this.handleMove(ev));
    this.boardTitleEl = this.root.querySelector('#pz-title')!;
    this.statusBannerEl = this.root.querySelector('#pz-status-banner')!;
    this.statsBarEl = this.root.querySelector('#pz-stats-bar')!;
    this.themesRowEl = this.root.querySelector('#pz-puzzle-list')!;
    this.feedbackCardEl = this.root.querySelector('#pz-feedback-card')!;

    this.root.querySelector('#pz-hint-btn')?.addEventListener('click', () => this.showHint());
    this.root.querySelector('#pz-retry-btn')?.addEventListener('click', () => this.loadPuzzle(this.activePuzzle));
    this.root.querySelector('#pz-solution-btn')?.addEventListener('click', () => this.revealSolution());
    this.root.querySelector('#pz-next-btn')?.addEventListener('click', () => {
      this.isDailyMode = false;
      this.loadPuzzle(this.pickNextPuzzle());
    });
    this.root.querySelector('#pz-daily-btn')?.addEventListener('click', () => this.openDailyChallenge());
    this.root.querySelector('#pz-analyze-btn')?.addEventListener('click', () => {
      try {
        const game = importFenText(this.currentFen, `Puzzle: ${this.activePuzzle.title}`);
        this.onAnalyzePosition(game);
      } catch {
        // ignore
      }
    });

    this.root.querySelector<HTMLSelectElement>('#pz-theme-filter')?.addEventListener('change', (ev) => {
      this.selectedTheme = (ev.target as HTMLSelectElement).value as PuzzleThemeId | 'all';
      this.isDailyMode = false;
      this.loadPuzzle(this.pickNextPuzzle());
    });
  }

  private getFilteredPool(): PuzzleItem[] {
    if (this.selectedTheme === 'all') return VERIFIED_PUZZLES;
    return VERIFIED_PUZZLES.filter((p) => p.themes.includes(this.selectedTheme as PuzzleThemeId));
  }

  private pickNextPuzzle(): PuzzleItem {
    const pool = this.getFilteredPool();
    const unsolved = pool.filter(
      (p) => !this.progress.solvedIds.includes(p.id) && p.id !== this.activePuzzle.id
    );
    if (unsolved.length > 0) return unsolved[0];
    const idx = pool.findIndex((p) => p.id === this.activePuzzle.id);
    return pool[(idx + 1) % pool.length] ?? VERIFIED_PUZZLES[0];
  }

  private loadPuzzle(puzzle: PuzzleItem): void {
    this.activePuzzle = puzzle;
    this.stepIndex = 0;
    this.status = 'solving';
    this.failedOnThisPuzzle = false;
    this.hintArrow = null;
    this.feedbackText = `Find the winning tactic for ${
      puzzle.fen.split(' ')[1] === 'w' ? 'White' : 'Black'
    }.`;

    const setupRes = parseFen(puzzle.fen);
    if (setupRes.isOk) {
      const posRes = Chess.fromSetup(setupRes.value);
      if (posRes.isOk) {
        const pos = posRes.value;
        let lastMove: string | undefined;
        if (puzzle.setupMoveUci) {
          const m = parseUci(puzzle.setupMoveUci);
          if (m && pos.isLegal(m)) {
            makeSanAndPlay(pos, m);
            lastMove = puzzle.setupMoveUci;
          }
        }
        this.currentFen = makeFen(pos.toSetup());
        this.playerColor = pos.turn;
        this.lastMoveUci = lastMove;
      }
    }

    this.syncUi();
  }

  private handleMove(ev: BoardMoveEvent): void {
    if (this.status === 'solved' || this.status === 'revealed') {
      this.syncUi();
      return;
    }

    const expectedUci = this.activePuzzle.solutionUci[this.stepIndex];
    if (ev.uci === expectedUci) {
      playSoundForSan(ev.san);
      this.currentFen = ev.fenAfter;
      this.lastMoveUci = ev.uci;
      this.hintArrow = null;
      this.stepIndex++;

      if (this.stepIndex >= this.activePuzzle.solutionUci.length) {
        this.completePuzzleSuccess();
        return;
      }

      this.status = 'solving';
      this.feedbackText = 'Best move! Keep going…';
      this.syncUi();

      // Auto-play opponent forced reply
      window.setTimeout(() => {
        const oppUci = this.activePuzzle.solutionUci[this.stepIndex];
        if (!oppUci) return;
        const setup = parseFen(this.currentFen);
        if (setup.isErr) return;
        const posRes = Chess.fromSetup(setup.value);
        if (posRes.isErr) return;
        const oppMove = parseUci(oppUci);
        if (oppMove && posRes.value.isLegal(oppMove)) {
          const san = makeSanAndPlay(posRes.value, oppMove);
          playSoundForSan(san);
          this.currentFen = makeFen(posRes.value.toSetup());
          this.lastMoveUci = oppUci;
          this.stepIndex++;
          if (this.stepIndex >= this.activePuzzle.solutionUci.length) {
            this.completePuzzleSuccess();
          } else {
            this.syncUi();
          }
        }
      }, 260);
    } else {
      playChessSound('illegal');
      this.status = 'wrong';
      this.feedbackText = `Not ${ev.san}. Try another continuation or tap Hint.`;
      if (!this.failedOnThisPuzzle) {
        this.failedOnThisPuzzle = true;
        this.recordPuzzleOutcome(false);
      }
      // Reset board back to pre-mistake position
      this.syncUi();
    }
  }

  private completePuzzleSuccess(): void {
    this.status = 'solved';
    this.feedbackText = this.activePuzzle.explanation;
    playChessSound('gameEnd');
    if (!this.failedOnThisPuzzle) {
      this.recordPuzzleOutcome(true);
    }
    if (this.isDailyMode) {
      const today = new Date().toISOString().slice(0, 10);
      if (!this.progress.dailyCompletedDates.includes(today)) {
        this.progress.dailyCompletedDates.push(today);
        void savePuzzleProgressToDb(this.progress);
      }
    }
    this.syncUi();
  }

  private recordPuzzleOutcome(won: boolean): void {
    const expected = 1 / (1 + Math.pow(10, (this.activePuzzle.rating - this.progress.rating) / 400));
    const delta = Math.round(28 * ((won ? 1 : 0) - expected));
    this.progress.rating = Math.max(400, Math.min(2800, this.progress.rating + delta));
    this.progress.attempts += 1;
    if (won) {
      this.progress.correctCount += 1;
      this.progress.currentStreak += 1;
      this.progress.bestStreak = Math.max(this.progress.bestStreak, this.progress.currentStreak);
      if (!this.progress.solvedIds.includes(this.activePuzzle.id)) {
        this.progress.solvedIds.push(this.activePuzzle.id);
      }
    } else {
      this.progress.currentStreak = 0;
      if (!this.progress.failedIds.includes(this.activePuzzle.id)) {
        this.progress.failedIds.push(this.activePuzzle.id);
      }
    }
    this.progress.updatedAt = Date.now();
    void savePuzzleProgressToDb(this.progress);
  }

  private showHint(): void {
    const nextUci = this.activePuzzle.solutionUci[this.stepIndex];
    if (nextUci && nextUci.length >= 2) {
      this.hintArrow = { from: nextUci.slice(0, 2), brush: 'yellow' };
    }
    this.feedbackText = `Hint: ${this.activePuzzle.hint}`;
    this.syncUi();
  }

  private revealSolution(): void {
    const setup = parseFen(this.currentFen);
    if (setup.isErr) return;
    const posRes = Chess.fromSetup(setup.value);
    if (posRes.isErr) return;
    const pos = posRes.value;

    const remaining = this.activePuzzle.solutionUci.slice(this.stepIndex);
    const sans: string[] = [];
    let last = this.lastMoveUci;
    for (const uci of remaining) {
      const m = parseUci(uci);
      if (!m || !pos.isLegal(m)) break;
      sans.push(makeSanAndPlay(pos, m));
      last = uci;
    }
    this.currentFen = makeFen(pos.toSetup());
    this.lastMoveUci = last;
    this.stepIndex = this.activePuzzle.solutionUci.length;
    this.status = 'revealed';
    this.feedbackText = `Solution: ${sans.join(' ')} — ${this.activePuzzle.explanation}`;
    this.syncUi();
  }

  private syncUi(): void {
    const interactive = this.status === 'solving' || this.status === 'wrong' ? this.playerColor : 'none';
    this.board.setPosition({
      fen: this.currentFen,
      lastMoveUci: this.lastMoveUci,
      orientation: this.playerColor,
      interactiveColor: interactive,
      arrows: this.hintArrow ? [this.hintArrow] : [],
    });

    this.boardTitleEl.textContent = `${this.isDailyMode ? 'Daily · ' : ''}${this.activePuzzle.title}`;
    const metaEl = this.root.querySelector<HTMLElement>('#pz-meta');
    if (metaEl) {
      metaEl.textContent = `${this.activePuzzle.rating} Elo · ${this.activePuzzle.themes
        .map((t) => PUZZLE_THEME_LABELS[t])
        .join(', ')}`;
    }
    const ratingPill = this.root.querySelector<HTMLElement>('#pz-rating-pill');
    if (ratingPill) ratingPill.textContent = `Rating ${this.progress.rating}`;

    this.statusBannerEl.textContent = this.feedbackText;
    this.statusBannerEl.className = `play-status-banner ${
      this.status === 'solved' ? 'finished' : this.status === 'wrong' ? 'hint-active' : ''
    }`;

    const acc =
      this.progress.attempts > 0
        ? Math.round((this.progress.correctCount / this.progress.attempts) * 100)
        : 0;
    this.statsBarEl.innerHTML = `
      <div class="pz-stat"><span>Rating</span><strong>${this.progress.rating}</strong></div>
      <div class="pz-stat"><span>Streak</span><strong>${this.progress.currentStreak}</strong></div>
      <div class="pz-stat"><span>Solved</span><strong>${this.progress.solvedIds.length}/${VERIFIED_PUZZLES.length}</strong></div>
      <div class="pz-stat"><span>Accuracy</span><strong>${acc}%</strong></div>
    `;

    this.feedbackCardEl.innerHTML = `
      <div class="section-label">Active Puzzle Details</div>
      <div class="pz-theme-tags">
        ${this.activePuzzle.themes
          .map((t) => `<span class="theme-chip">${escapeHtml(PUZZLE_THEME_LABELS[t])}</span>`)
          .join('')}
      </div>
      <p class="muted-note" style="margin-top: 8px;">${escapeHtml(this.feedbackText)}</p>
    `;

    const pool = this.getFilteredPool();
    this.themesRowEl.innerHTML = pool
      .map((p) => {
        const solved = this.progress.solvedIds.includes(p.id);
        const active = p.id === this.activePuzzle.id;
        return `
          <button type="button" class="saved-game-item ${active ? 'active' : ''}" data-pz-id="${escapeHtml(p.id)}">
            <div>
              <strong>${escapeHtml(p.title)}</strong>
              <div class="muted-note">${p.rating} Elo · ${p.themes.map((t) => PUZZLE_THEME_LABELS[t]).join(' · ')}</div>
            </div>
            <span class="badge-pill">${solved ? '✓ Solved' : 'Play'}</span>
          </button>`;
      })
      .join('');

    this.themesRowEl.querySelectorAll<HTMLButtonElement>('[data-pz-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = VERIFIED_PUZZLES.find((item) => item.id === btn.dataset.pzId);
        if (p) {
          this.isDailyMode = false;
          this.loadPuzzle(p);
        }
      });
    });
  }
}
