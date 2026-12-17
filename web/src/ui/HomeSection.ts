import { getDailyPuzzleForDate, PUZZLE_THEME_LABELS } from '../data/puzzles.ts';
import {
  loadAllGamesFromDb,
  loadPlayHistoryFromDb,
  loadPuzzleProgressFromDb,
  loadStudiesFromDb,
} from '../storage/db.ts';
import { preferencesStore } from '../storage/preferences.ts';
import type {
  EngineTelemetry,
  PlayHistoryEntry,
  PuzzleProgressRecord,
  StoredGame,
  StudyRecord,
} from '../types/chess.ts';

export type AppSectionId = 'home' | 'play' | 'analysis' | 'puzzles' | 'studies' | 'profile';

export interface HomeNavigationActions {
  goToSection: (section: AppSectionId) => void;
  startQuickPlay: (opts: {
    mode: 'stockfish' | 'pass_and_play' | 'online';
    timeControlId?: string;
    strength?: 'max' | 'club_1800' | 'casual_1400';
  }) => void;
  openDailyPuzzle: () => void;
  openAnalysisGame: (game: StoredGame) => void;
  resumePlayEntry: (entry: PlayHistoryEntry) => void;
  openStudy: (studyId: string) => void;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export class HomeSection {
  private root: HTMLElement;
  private actions: HomeNavigationActions;
  private recentAnalysis: StoredGame[] = [];
  private recentPlay: PlayHistoryEntry[] = [];
  private studies: StudyRecord[] = [];
  private puzzleProgress: PuzzleProgressRecord | null = null;
  private telemetryText = 'Stockfish 19.0.2 · Offline WASM';

  constructor(root: HTMLElement, actions: HomeNavigationActions) {
    this.root = root;
    this.actions = actions;
    this.render();
    void this.refreshData();
  }

  onSectionActivated(): void {
    void this.refreshData();
  }

  updateEngineTelemetry(t: EngineTelemetry): void {
    if (t.status === 'ready') {
      this.telemetryText = `Stockfish 19.0.2 Ready · ${t.cachedOffline ? 'Offline Bundled' : 'Loaded'}`;
    } else if (t.status === 'downloading') {
      this.telemetryText = `Loading Stockfish 19.0.2 (${Math.round(t.downloadProgress * 100)}%)`;
    } else if (t.status === 'error') {
      this.telemetryText = `Engine Error: ${t.errorMessage || 'Unavailable'}`;
    } else if (t.status === 'analyzing') {
      this.telemetryText = `Analyzing d${t.depth} · ${t.nps} nps`;
    }
    const badge = this.root.querySelector<HTMLElement>('#home-engine-badge');
    if (badge) badge.textContent = this.telemetryText;
  }

  async refreshData(): Promise<void> {
    try {
      const [games, playHist, studies, pz] = await Promise.all([
        loadAllGamesFromDb(),
        loadPlayHistoryFromDb(),
        loadStudiesFromDb(),
        loadPuzzleProgressFromDb(),
      ]);
      this.recentAnalysis = games.slice(0, 4);
      this.recentPlay = playHist.slice(0, 4);
      this.studies = studies.slice(0, 4);
      this.puzzleProgress = pz;
    } catch {
      // Keep graceful defaults if IndexedDB unavailable
    }
    this.render();
  }

  private render(): void {
    const prefs = preferencesStore.get();
    const daily = getDailyPuzzleForDate();
    const todayIso = new Date().toISOString().slice(0, 10);
    const dailySolved = Boolean(this.puzzleProgress?.dailyCompletedDates.includes(todayIso));
    const userLabel = prefs.authUser ? prefs.authUser.username : 'Offline Player';
    const puzzleRating = this.puzzleProgress?.rating ?? 1200;

    this.root.innerHTML = `
      <div class="home-layout">
        <section class="home-hero-card">
          <div class="home-hero-top">
            <div>
              <div class="home-eyebrow">OFFLINE-FIRST CHESS PLATFORM</div>
              <h1 class="home-title">Welcome back, ${escapeHtml(userLabel)}</h1>
              <p class="home-subtitle">
                Play Stockfish 19.0.2 or tactical bots, analyze games with WDL accuracy, solve offline puzzles, build repertoire studies, or challenge friends online.
              </p>
            </div>
            <div class="home-engine-pill" id="home-engine-badge">${escapeHtml(this.telemetryText)}</div>
          </div>

          <div class="home-quick-grid">
            <button type="button" class="quick-action-card primary" data-quick="sf-blitz">
              <span class="qa-icon">⚡</span>
              <span class="qa-title">Blitz 3+2 vs SF19</span>
              <span class="qa-sub">Stockfish 19.0.2 · Instant</span>
            </button>
            <button type="button" class="quick-action-card" data-quick="sf-rapid">
              <span class="qa-icon">⏱</span>
              <span class="qa-title">Rapid 10+0</span>
              <span class="qa-sub">Club Master (~1800 Elo)</span>
            </button>
            <button type="button" class="quick-action-card" data-quick="pass-play">
              <span class="qa-icon">♟</span>
              <span class="qa-title">Pass &amp; Play (2P)</span>
              <span class="qa-sub">Over-the-board offline</span>
            </button>
            <button type="button" class="quick-action-card" data-quick="online">
              <span class="qa-icon">🌐</span>
              <span class="qa-title">Online Match</span>
              <span class="qa-sub">${prefs.backendUrl ? 'Server configured' : 'Configure in Profile'}</span>
            </button>
          </div>
        </section>

        <div class="home-columns">
          <div class="home-col">
            <section class="home-card">
              <div class="home-card-header">
                <div>
                  <div class="section-label">Daily Tactical Challenge</div>
                  <div class="home-card-title">${escapeHtml(daily.title)}</div>
                </div>
                <span class="rating-pill">${daily.rating} Elo</span>
              </div>
              <div class="home-theme-chips">
                ${daily.themes
                  .map((t) => `<span class="theme-chip">${escapeHtml(PUZZLE_THEME_LABELS[t])}</span>`)
                  .join('')}
                <span class="theme-chip ${dailySolved ? 'solved' : ''}">
                  ${dailySolved ? 'Solved Today ✓' : 'Unsolved'}
                </span>
              </div>
              <div class="home-card-footer">
                <span class="muted-note">Your Puzzle Rating: <strong>${puzzleRating}</strong> · Streak: <strong>${this.puzzleProgress?.currentStreak ?? 0}</strong></span>
                <button type="button" class="pill-btn gold" id="home-open-daily-puzzle">
                  ${dailySolved ? 'Review Daily' : 'Solve Daily'}
                </button>
              </div>
            </section>

            <section class="home-card">
              <div class="home-card-header">
                <div class="section-label">Recent Play Games</div>
                <button type="button" class="pill-btn ghost compact-btn" id="home-go-play">Open Play</button>
              </div>
              <div class="home-list">
                ${
                  this.recentPlay.length === 0
                    ? '<div class="empty-hint">No saved Play games yet. Start a timed match or Pass &amp; Play game.</div>'
                    : this.recentPlay
                        .map(
                          (g) => `
                      <button type="button" class="home-list-item" data-resume-play="${escapeHtml(g.id)}">
                        <div class="hli-main">
                          <strong>${escapeHtml(g.title)}</strong>
                          <span>${escapeHtml(g.timeControlLabel)} · ${g.movesSan.length} plies · ${escapeHtml(g.status === 'active' ? 'In Progress' : g.result)}</span>
                        </div>
                        <span class="hli-action">${g.status === 'active' ? 'Resume' : 'View'}</span>
                      </button>`
                        )
                        .join('')
                }
              </div>
            </section>
          </div>

          <div class="home-col">
            <section class="home-card">
              <div class="home-card-header">
                <div class="section-label">Game Analysis Archive</div>
                <button type="button" class="pill-btn ghost compact-btn" id="home-go-analysis">Analyze</button>
              </div>
              <div class="home-list">
                ${
                  this.recentAnalysis.length === 0
                    ? '<div class="empty-hint">Open Analysis to evaluate games with Stockfish 19.0.2 &amp; Ashlok Accuracy.</div>'
                    : this.recentAnalysis
                        .map(
                          (g) => `
                      <button type="button" class="home-list-item" data-open-analysis="${escapeHtml(g.id)}">
                        <div class="hli-main">
                          <strong>${escapeHtml(g.title)}</strong>
                          <span>${g.totalMainlinePlies} plies${
                            g.accuracySummary
                              ? ` · Acc ${g.accuracySummary.overall.toFixed(1)}% (d${g.analysisTargetDepth})`
                              : ''
                          }</span>
                        </div>
                        <span class="hli-action">Analyze</span>
                      </button>`
                        )
                        .join('')
                }
              </div>
            </section>

            <section class="home-card">
              <div class="home-card-header">
                <div class="section-label">Opening Studies &amp; Repertoires</div>
                <button type="button" class="pill-btn ghost compact-btn" id="home-go-studies">Studies</button>
              </div>
              <div class="home-list">
                ${
                  this.studies.length === 0
                    ? '<div class="empty-hint">Create White and Black opening repertoires, chapters, and PGN annotations.</div>'
                    : this.studies
                        .map(
                          (s) => `
                      <button type="button" class="home-list-item" data-open-study="${escapeHtml(s.id)}">
                        <div class="hli-main">
                          <strong>${escapeHtml(s.name)}</strong>
                          <span>${s.chapters.length} chapters · Repertoire: ${escapeHtml(s.repertoireSide)}</span>
                        </div>
                        <span class="hli-action">Study</span>
                      </button>`
                        )
                        .join('')
                }
              </div>
            </section>
          </div>
        </div>
      </div>
    `;

    this.root.querySelector('[data-quick="sf-blitz"]')?.addEventListener('click', () => {
      this.actions.startQuickPlay({ mode: 'stockfish', timeControlId: 'blitz_3_2', strength: 'max' });
    });
    this.root.querySelector('[data-quick="sf-rapid"]')?.addEventListener('click', () => {
      this.actions.startQuickPlay({ mode: 'stockfish', timeControlId: 'rapid_10_0', strength: 'club_1800' });
    });
    this.root.querySelector('[data-quick="pass-play"]')?.addEventListener('click', () => {
      this.actions.startQuickPlay({ mode: 'pass_and_play', timeControlId: 'rapid_10_0' });
    });
    this.root.querySelector('[data-quick="online"]')?.addEventListener('click', () => {
      this.actions.startQuickPlay({ mode: 'online', timeControlId: 'blitz_3_2' });
    });

    this.root.querySelector('#home-open-daily-puzzle')?.addEventListener('click', () => {
      this.actions.openDailyPuzzle();
    });
    this.root.querySelector('#home-go-play')?.addEventListener('click', () => {
      this.actions.goToSection('play');
    });
    this.root.querySelector('#home-go-analysis')?.addEventListener('click', () => {
      this.actions.goToSection('analysis');
    });
    this.root.querySelector('#home-go-studies')?.addEventListener('click', () => {
      this.actions.goToSection('studies');
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-open-analysis]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const game = this.recentAnalysis.find((g) => g.id === btn.dataset.openAnalysis);
        if (game) this.actions.openAnalysisGame(game);
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-resume-play]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const entry = this.recentPlay.find((g) => g.id === btn.dataset.resumePlay);
        if (entry) this.actions.resumePlayEntry(entry);
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-open-study]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.openStudy) this.actions.openStudy(btn.dataset.openStudy);
      });
    });
  }
}
