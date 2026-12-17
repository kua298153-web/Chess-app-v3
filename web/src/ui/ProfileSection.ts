import { backendClient } from '../api/backendClient.ts';
import { EVALUATED_ENGINES } from '../engine/engineCatalog.ts';
import {
  loadAllGamesFromDb,
  loadPlayHistoryFromDb,
  loadPuzzleProgressFromDb,
} from '../storage/db.ts';
import {
  BOARD_THEMES,
  PIECE_THEMES,
  preferencesStore,
} from '../storage/preferences.ts';
import type {
  BoardThemeId,
  FriendRecord,
  LeaderboardEntry,
  PieceThemeId,
  PlayHistoryEntry,
  StoredGame,
  TournamentSummary,
} from '../types/chess.ts';

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

type ProfileTab = 'overview' | 'history' | 'social' | 'settings';

export class ProfileSection {
  private root: HTMLElement;
  private onOpenAnalysisGame: (g: StoredGame) => void;
  private onResumePlayGame: (e: PlayHistoryEntry) => void;
  private onJoinChallengeRoom: (roomCode: string) => void;

  private activeTab: ProfileTab = 'overview';
  private statusMsg = '';
  private leaderboardCategory = 'blitz';
  private leaderboard: LeaderboardEntry[] = [];
  private friends: FriendRecord[] = [];
  private tournaments: TournamentSummary[] = [];
  private playHistory: PlayHistoryEntry[] = [];
  private analysisGames: StoredGame[] = [];
  private puzzleRating = 1200;
  private puzzleSolved = 0;

  constructor(
    root: HTMLElement,
    callbacks: {
      onOpenAnalysisGame: (g: StoredGame) => void;
      onResumePlayGame: (e: PlayHistoryEntry) => void;
      onJoinChallengeRoom: (roomCode: string) => void;
    }
  ) {
    this.root = root;
    this.onOpenAnalysisGame = callbacks.onOpenAnalysisGame;
    this.onResumePlayGame = callbacks.onResumePlayGame;
    this.onJoinChallengeRoom = callbacks.onJoinChallengeRoom;
    this.render();
    void this.refreshLocalAndRemote();
  }

  onSectionActivated(): void {
    void this.refreshLocalAndRemote();
  }

  async refreshLocalAndRemote(): Promise<void> {
    try {
      const [playHist, analysis, pz] = await Promise.all([
        loadPlayHistoryFromDb(),
        loadAllGamesFromDb(),
        loadPuzzleProgressFromDb(),
      ]);
      this.playHistory = playHist;
      this.analysisGames = analysis;
      this.puzzleRating = pz?.rating ?? 1200;
      this.puzzleSolved = pz?.solvedIds.length ?? 0;
    } catch {
      // ignore
    }

    if (backendClient.isConfigured()) {
      try {
        if (preferencesStore.get().authToken) {
          await backendClient.refreshMe().catch(() => {});
          this.friends = await backendClient.getFriends().catch(() => []);
        }
        this.leaderboard = await backendClient.getLeaderboard(this.leaderboardCategory).catch(() => []);
        this.tournaments = await backendClient.getTournaments().catch(() => []);
      } catch {
        // ignore network errors offline
      }
    }
    this.render();
  }

  private render(): void {
    const prefs = preferencesStore.get();
    const user = prefs.authUser;

    this.root.innerHTML = `
      <div class="profile-layout">
        <div class="subtabs" role="tablist">
          <button type="button" class="subtab ${this.activeTab === 'overview' ? 'active' : ''}" data-prof-tab="overview">Account</button>
          <button type="button" class="subtab ${this.activeTab === 'history' ? 'active' : ''}" data-prof-tab="history">Games</button>
          <button type="button" class="subtab ${this.activeTab === 'social' ? 'active' : ''}" data-prof-tab="social">Arena &amp; Friends</button>
          <button type="button" class="subtab ${this.activeTab === 'settings' ? 'active' : ''}" data-prof-tab="settings">Settings &amp; Engines</button>
        </div>

        ${this.statusMsg ? `<div class="notice-bar" style="margin-bottom: 10px;">${escapeHtml(this.statusMsg)}</div>` : ''}

        <div id="prof-body">
          ${this.activeTab === 'overview' ? this.renderOverviewTab(user) : ''}
          ${this.activeTab === 'history' ? this.renderHistoryTab() : ''}
          ${this.activeTab === 'social' ? this.renderSocialTab() : ''}
          ${this.activeTab === 'settings' ? this.renderSettingsTab() : ''}
        </div>
      </div>
    `;

    this.root.querySelectorAll<HTMLButtonElement>('[data-prof-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeTab = btn.dataset.profTab as ProfileTab;
        this.render();
      });
    });

    this.wireTabEvents();
  }

  private renderOverviewTab(user: ReturnType<typeof preferencesStore.get>['authUser']): string {
    return `
      <div class="home-columns">
        <div class="home-col">
          <section class="home-card">
            <div class="section-label">Player Profile</div>
            ${
              user
                ? `
              <div class="home-card-title">${escapeHtml(user.username)}</div>
              <div class="muted-note">${escapeHtml(user.email || 'Online Account Active')} · ${user.gamesPlayed} games (${user.wins}W / ${user.draws}D / ${user.losses}L)</div>
              <div class="pz-stats-grid" style="margin-top: 10px;">
                <div class="pz-stat"><span>Bullet</span><strong>${user.ratings.bullet}</strong></div>
                <div class="pz-stat"><span>Blitz</span><strong>${user.ratings.blitz}</strong></div>
                <div class="pz-stat"><span>Rapid</span><strong>${user.ratings.rapid}</strong></div>
                <div class="pz-stat"><span>Classical</span><strong>${user.ratings.classical}</strong></div>
              </div>
              <button type="button" class="pill-btn danger-outline" id="prof-logout-btn" style="margin-top: 12px;">Sign Out</button>
            `
                : `
              <div class="home-card-title">Offline Guest Profile</div>
              <p class="muted-note">All local Stockfish analysis, puzzles, studies, and Play games work without an account. Sign in to sync studies and play rated online games.</p>
              <div class="pz-stats-grid" style="margin-top: 10px;">
                <div class="pz-stat"><span>Puzzle Elo</span><strong>${this.puzzleRating}</strong></div>
                <div class="pz-stat"><span>Solved</span><strong>${this.puzzleSolved}</strong></div>
                <div class="pz-stat"><span>Play Saved</span><strong>${this.playHistory.length}</strong></div>
                <div class="pz-stat"><span>Analyzed</span><strong>${this.analysisGames.length}</strong></div>
              </div>
            `
            }
          </section>
        </div>

        <div class="home-col">
          <section class="home-card">
            <div class="section-label">Online Account Authentication</div>
            <div class="mp-input-grid" style="margin-top: 6px;">
              <input type="text" id="auth-username" class="ashlok-input" placeholder="Username" />
              <input type="password" id="auth-password" class="ashlok-input" placeholder="Password (min 6 chars)" />
              <input type="email" id="auth-email" class="ashlok-input" placeholder="Email (optional for registration)" />
            </div>
            <div class="pgn-actions-row" style="margin-top: 8px;">
              <button type="button" class="pill-btn gold" id="prof-login-btn">Login</button>
              <button type="button" class="pill-btn accent" id="prof-register-btn">Register</button>
            </div>
            <p class="fixed-spec-note" style="margin-top: 6px;">
              Backend URL: ${escapeHtml(preferencesStore.get().backendUrl || 'Not configured (set in Settings tab)')}
            </p>
          </section>
        </div>
      </div>
    `;
  }

  private renderHistoryTab(): string {
    return `
      <div class="home-columns">
        <div class="home-col">
          <section class="home-card">
            <div class="section-label">Saved Play Games (${this.playHistory.length})</div>
            <div class="home-list">
              ${
                this.playHistory.length === 0
                  ? '<div class="empty-hint">No Play games saved yet.</div>'
                  : this.playHistory
                      .map(
                        (g) => `
                  <div class="saved-game-item">
                    <div>
                      <strong>${escapeHtml(g.title)}</strong>
                      <div class="muted-note">${escapeHtml(g.timeControlLabel)} · ${escapeHtml(g.result)} (${escapeHtml(g.reason)})</div>
                    </div>
                    <button type="button" class="pill-btn accent compact-btn" data-prof-resume="${escapeHtml(g.id)}">Open</button>
                  </div>`
                      )
                      .join('')
              }
            </div>
          </section>
        </div>
        <div class="home-col">
          <section class="home-card">
            <div class="section-label">Analyzed Games (${this.analysisGames.length})</div>
            <div class="home-list">
              ${
                this.analysisGames.length === 0
                  ? '<div class="empty-hint">No analyzed games stored yet.</div>'
                  : this.analysisGames
                      .map(
                        (g) => `
                  <div class="saved-game-item">
                    <div>
                      <strong>${escapeHtml(g.title)}</strong>
                      <div class="muted-note">${g.totalMainlinePlies} plies${
                        g.accuracySummary ? ` · Acc ${g.accuracySummary.overall.toFixed(1)}%` : ''
                      }</div>
                    </div>
                    <button type="button" class="pill-btn gold compact-btn" data-prof-analyze="${escapeHtml(g.id)}">Analyze</button>
                  </div>`
                      )
                      .join('')
              }
            </div>
          </section>
        </div>
      </div>
    `;
  }

  private renderSocialTab(): string {
    return `
      <div class="home-columns">
        <div class="home-col">
          <section class="home-card">
            <div class="section-label">Friends &amp; Direct Challenges</div>
            <div class="mp-chat-input-row" style="margin-bottom: 8px;">
              <input type="text" id="friend-add-input" class="ashlok-input" placeholder="Add friend by username…" />
              <button type="button" class="pill-btn accent compact-btn" id="friend-add-btn">Add</button>
            </div>
            <div class="home-list">
              ${
                this.friends.length === 0
                  ? '<div class="empty-hint">Sign in with a configured backend to manage friends and direct challenges.</div>'
                  : this.friends
                      .map(
                        (f) => `
                  <div class="saved-game-item">
                    <div>
                      <strong>${escapeHtml(f.username)}</strong>
                      <div class="muted-note">${escapeHtml(f.status)} · Blitz ${f.blitzRating}</div>
                    </div>
                    <div class="saved-game-actions">
                      ${
                        f.status === 'pending_incoming'
                          ? `<button type="button" class="pill-btn gold compact-btn" data-fr-accept="${escapeHtml(f.id)}">Accept</button>`
                          : f.status === 'accepted'
                            ? `<button type="button" class="pill-btn accent compact-btn" data-fr-challenge="${escapeHtml(f.username)}">Challenge</button>`
                            : ''
                      }
                    </div>
                  </div>`
                      )
                      .join('')
              }
            </div>
          </section>

          <section class="home-card" style="margin-top: 10px;">
            <div class="section-label">Tournaments</div>
            <div class="home-list">
              ${
                this.tournaments.length === 0
                  ? '<div class="empty-hint">No active tournaments loaded (connect backend to view/join).</div>'
                  : this.tournaments
                      .map(
                        (t) => `
                  <div class="saved-game-item">
                    <div>
                      <strong>${escapeHtml(t.name)}</strong>
                      <div class="muted-note">${escapeHtml(t.timeControlLabel)} · ${t.playerCount} players · ${escapeHtml(t.status)}</div>
                    </div>
                    <button type="button" class="pill-btn ${t.joined ? 'ghost' : 'gold'} compact-btn" data-join-tourn="${escapeHtml(t.id)}" ${t.joined ? 'disabled' : ''}>
                      ${t.joined ? 'Joined ✓' : 'Join'}
                    </button>
                  </div>`
                      )
                      .join('')
              }
            </div>
          </section>
        </div>

        <div class="home-col">
          <section class="home-card">
            <div class="home-card-header">
              <div class="section-label">Leaderboard</div>
              <select id="lb-category-select" class="ashlok-select compact">
                ${['bullet', 'blitz', 'rapid', 'classical', 'puzzle']
                  .map(
                    (c) =>
                      `<option value="${c}" ${c === this.leaderboardCategory ? 'selected' : ''}>${c.toUpperCase()}</option>`
                  )
                  .join('')}
              </select>
            </div>
            <div class="home-list">
              ${
                this.leaderboard.length === 0
                  ? '<div class="empty-hint">Connect a backend server to load live leaderboards.</div>'
                  : this.leaderboard
                      .map(
                        (row, idx) => `
                  <div class="saved-game-item">
                    <span><strong>#${idx + 1} ${escapeHtml(row.username)}</strong> (${row.wins}W / ${row.gamesPlayed}G)</span>
                    <span class="badge-pill">${row.rating}</span>
                  </div>`
                      )
                      .join('')
              }
            </div>
          </section>
        </div>
      </div>
    `;
  }

  private renderSettingsTab(): string {
    const prefs = preferencesStore.get();
    return `
      <div class="home-columns">
        <div class="home-col">
          <section class="home-card">
            <div class="section-label">App Theme &amp; Preferences</div>
            <div class="mode-pill-row" style="margin-bottom: 10px;">
              <button type="button" class="mode-pill ${prefs.themeMode === 'dark' ? 'active' : ''}" data-theme-mode="dark">Dark Theme</button>
              <button type="button" class="mode-pill ${prefs.themeMode === 'light' ? 'active' : ''}" data-theme-mode="light">Light Theme</button>
            </div>

            <div class="section-label">Board Theme</div>
            <div class="theme-grid" style="margin-bottom: 10px;">
              ${BOARD_THEMES.map(
                (t) => `
                <button type="button" class="theme-choice ${prefs.boardTheme === t.id ? 'active' : ''}" data-prof-board="${t.id}">
                  <span class="theme-swatch"><span style="background:${t.lightHex}"></span><span style="background:${t.darkHex}"></span></span>
                  <span>${escapeHtml(t.label)}</span>
                </button>`
              ).join('')}
            </div>

            <div class="section-label">Piece Style</div>
            <div class="theme-grid two-col" style="margin-bottom: 10px;">
              ${PIECE_THEMES.map(
                (p) => `
                <button type="button" class="theme-choice ${prefs.pieceTheme === p.id ? 'active' : ''}" data-prof-piece="${p.id}">
                  <span>${escapeHtml(p.label)}</span>
                </button>`
              ).join('')}
            </div>

            <label class="play-toggle-row">
              <input type="checkbox" id="set-coords" ${prefs.showCoordinates ? 'checked' : ''} />
              <span>Show board coordinates (a–h, 1–8)</span>
            </label>
            <label class="play-toggle-row">
              <input type="checkbox" id="set-sound" ${prefs.soundEnabled ? 'checked' : ''} />
              <span>Enable offline chess sound effects</span>
            </label>
            <label class="play-toggle-row">
              <input type="checkbox" id="set-autoflip" ${prefs.autoFlipPassAndPlay ? 'checked' : ''} />
              <span>Auto-flip board in 2P Pass &amp; Play</span>
            </label>

            <div class="section-label" style="margin-top: 10px;">Multiplayer Backend Server URL</div>
            <div class="mp-chat-input-row">
              <input type="url" id="set-backend-url" class="ashlok-input" value="${escapeHtml(prefs.backendUrl)}" placeholder="https://api.your-ashlok-server.example" />
              <button type="button" class="pill-btn gold compact-btn" id="set-save-backend">Save &amp; Test</button>
            </div>
          </section>
        </div>

        <div class="home-col">
          <section class="home-card">
            <div class="section-label">Chess Engine Compatibility Audit</div>
            <p class="fixed-spec-note" style="margin-bottom: 8px;">
              Stockfish 19.0.2 WASM is the sole analysis engine. Only verified, tested engines appear in Play.
            </p>
            <div class="engine-audit-list">
              ${EVALUATED_ENGINES.map(
                (e) => `
                <div class="engine-audit-item">
                  <div class="eai-top">
                    <strong>${escapeHtml(e.name)} (${escapeHtml(e.version)})</strong>
                    <span class="eai-badge ${e.status}">${e.availableInPlay ? 'Available' : e.status.toUpperCase()}</span>
                  </div>
                  <div class="muted-note">${escapeHtml(e.license)} · ${escapeHtml(e.language)} · ~${e.estimatedMemoryMb} MB RAM</div>
                  <div class="muted-note">${escapeHtml(e.compatibilityNotes)}</div>
                </div>`
              ).join('')}
            </div>
          </section>
        </div>
      </div>
    `;
  }

  private wireTabEvents(): void {
    this.root.querySelector('#prof-login-btn')?.addEventListener('click', () => {
      const u = this.root.querySelector<HTMLInputElement>('#auth-username')?.value.trim() ?? '';
      const p = this.root.querySelector<HTMLInputElement>('#auth-password')?.value ?? '';
      if (!u || !p) return;
      void backendClient
        .login(u, p)
        .then(() => {
          this.statusMsg = `Signed in as ${u}.`;
          return this.refreshLocalAndRemote();
        })
        .catch((err) => {
          this.statusMsg = err instanceof Error ? err.message : 'Login failed';
          this.render();
        });
    });

    this.root.querySelector('#prof-register-btn')?.addEventListener('click', () => {
      const u = this.root.querySelector<HTMLInputElement>('#auth-username')?.value.trim() ?? '';
      const p = this.root.querySelector<HTMLInputElement>('#auth-password')?.value ?? '';
      const email = this.root.querySelector<HTMLInputElement>('#auth-email')?.value.trim() || undefined;
      if (!u || p.length < 6) {
        this.statusMsg = 'Enter a username and password (min 6 characters).';
        this.render();
        return;
      }
      void backendClient
        .register(u, p, email)
        .then(() => {
          this.statusMsg = `Account created for ${u}.`;
          return this.refreshLocalAndRemote();
        })
        .catch((err) => {
          this.statusMsg = err instanceof Error ? err.message : 'Registration failed';
          this.render();
        });
    });

    this.root.querySelector('#prof-logout-btn')?.addEventListener('click', () => {
      backendClient.logout();
      this.statusMsg = 'Signed out.';
      this.render();
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-prof-resume]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const entry = this.playHistory.find((g) => g.id === btn.dataset.profResume);
        if (entry) this.onResumePlayGame(entry);
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-prof-analyze]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const game = this.analysisGames.find((g) => g.id === btn.dataset.profAnalyze);
        if (game) this.onOpenAnalysisGame(game);
      });
    });

    this.root.querySelector('#friend-add-btn')?.addEventListener('click', () => {
      const target = this.root.querySelector<HTMLInputElement>('#friend-add-input')?.value.trim() ?? '';
      if (!target) return;
      void backendClient
        .sendFriendRequest(target)
        .then(() => {
          this.statusMsg = `Friend request sent to ${target}.`;
          return this.refreshLocalAndRemote();
        })
        .catch((err) => {
          this.statusMsg = err instanceof Error ? err.message : 'Request failed';
          this.render();
        });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-fr-accept]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.frAccept!;
        void backendClient.respondFriendRequest(id, 'accept').then(() => this.refreshLocalAndRemote());
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-fr-challenge]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const username = btn.dataset.frChallenge!;
        const roomCode = `chal-${(preferencesStore.get().authUser?.username || 'p1').slice(0, 6)}-${username.slice(0, 6)}`;
        this.onJoinChallengeRoom(roomCode);
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-join-tourn]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.joinTourn!;
        void backendClient
          .joinTournament(id)
          .then(() => {
            this.statusMsg = 'Joined tournament!';
            return this.refreshLocalAndRemote();
          })
          .catch((err) => {
            this.statusMsg = err instanceof Error ? err.message : 'Failed to join tournament';
            this.render();
          });
      });
    });

    this.root.querySelector<HTMLSelectElement>('#lb-category-select')?.addEventListener('change', (ev) => {
      this.leaderboardCategory = (ev.target as HTMLSelectElement).value;
      void this.refreshLocalAndRemote();
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-theme-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.themeMode as 'dark' | 'light';
        preferencesStore.update({ themeMode: mode });
        this.render();
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-prof-board]').forEach((btn) => {
      btn.addEventListener('click', () => {
        preferencesStore.update({ boardTheme: btn.dataset.profBoard as BoardThemeId });
        this.render();
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-prof-piece]').forEach((btn) => {
      btn.addEventListener('click', () => {
        preferencesStore.update({ pieceTheme: btn.dataset.profPiece as PieceThemeId });
        this.render();
      });
    });

    this.root.querySelector<HTMLInputElement>('#set-coords')?.addEventListener('change', (ev) => {
      preferencesStore.update({ showCoordinates: (ev.target as HTMLInputElement).checked });
    });
    this.root.querySelector<HTMLInputElement>('#set-sound')?.addEventListener('change', (ev) => {
      preferencesStore.update({ soundEnabled: (ev.target as HTMLInputElement).checked });
    });
    this.root.querySelector<HTMLInputElement>('#set-autoflip')?.addEventListener('change', (ev) => {
      preferencesStore.update({ autoFlipPassAndPlay: (ev.target as HTMLInputElement).checked });
    });

    this.root.querySelector('#set-save-backend')?.addEventListener('click', () => {
      const url = this.root.querySelector<HTMLInputElement>('#set-backend-url')?.value.trim() ?? '';
      preferencesStore.update({ backendUrl: url });
      if (!url) {
        this.statusMsg = 'Cleared backend URL (offline mode).';
        this.render();
        return;
      }
      void fetch(`${url.replace(/\/+$/, '')}/health`, { signal: AbortSignal.timeout(6000) })
        .then(async (r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          this.statusMsg = 'Backend server reachable and healthy!';
          await this.refreshLocalAndRemote();
        })
        .catch((err) => {
          this.statusMsg = `Saved URL, but health check failed: ${
            err instanceof Error ? err.message : 'unreachable'
          }`;
          this.render();
        });
    });
  }
}
