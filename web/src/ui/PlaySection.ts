import { Chess } from 'chessops/chess';
import { INITIAL_FEN, makeFen, parseFen } from 'chessops/fen';
import { makeSan } from 'chessops/san';
import { parseUci } from 'chessops/util';
import { backendClient } from '../api/backendClient.ts';
import { playChessSound, playSoundForSan } from '../audio/soundEffects.ts';
import { EngineAdapterRegistry } from '../engine/EngineAdapter.ts';
import { EVALUATED_ENGINES } from '../engine/engineCatalog.ts';
import type { EngineManager } from '../engine/EngineManager.ts';
import { evalToWhiteBarPercent, formatEvalShort } from '../engine/uciParser.ts';
import { renderCapturedStripHtml } from '../analysis/material.ts';
import { getMainlineNodes, importFenText, importPgnText } from '../analysis/pgnService.ts';
import {
  applyMoveToPlayRecord,
  createPlayGameRecord,
  evaluatePlayOutcome,
  normalizeRepetitionKey,
  undoPlayerMoveInRecord,
} from '../analysis/playRules.ts';
import {
  applyClockMoveCompletion,
  createCustomTimeControl,
  formatClockMs,
  getTurnStartDelayRemainingMs,
  initialClocksForTimeControl,
  PRESET_TIME_CONTROLS,
} from '../analysis/timeControls.ts';
import {
  deletePlayHistoryEntryFromDb,
  loadPlayHistoryFromDb,
  loadPlayStateFromDb,
  savePlayHistoryEntryToDb,
  savePlayStateToDb,
} from '../storage/db.ts';
import {
  PLAY_STRENGTH_PRESETS,
  preferencesStore,
} from '../storage/preferences.ts';
import { MultiplayerClient } from '../multiplayer/MultiplayerClient.ts';
import type { MultiplayerRoomState } from '../multiplayer/protocol.ts';
import type {
  ClockDelayType,
  EngineEval,
  EngineTelemetry,
  PlayGameRecord,
  PlayHistoryEntry,
  PlayOpponentKind,
  PlayStrengthPreset,
  Side,
  StoredGame,
  TimeControlConfig,
} from '../types/chess.ts';
import { BoardEditorModal } from './BoardEditorModal.ts';
import { BoardView, type BoardArrow, type BoardMoveEvent } from './BoardView.ts';

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function formatPlayPgn(
  record: PlayGameRecord,
  whiteName: string,
  blackName: string,
  tcLabel: string
): string {
  const result =
    record.status === 'white_win'
      ? '1-0'
      : record.status === 'black_win'
        ? '0-1'
        : record.status === 'draw'
          ? '1/2-1/2'
          : '*';

  const tokens: string[] = [];
  for (let i = 0; i < record.movesSan.length; i++) {
    if (i % 2 === 0) tokens.push(`${Math.floor(i / 2) + 1}.`);
    tokens.push(record.movesSan[i]);
  }
  tokens.push(result);

  const extraFen =
    record.initialFen !== INITIAL_FEN
      ? `[FEN "${record.initialFen}"]\n[SetUp "1"]\n`
      : '';

  return `[Event "Ashlok Chess — ${tcLabel}"]
[Date "${new Date(record.updatedAt).toISOString().slice(0, 10)}"]
[White "${whiteName}"]
[Black "${blackName}"]
[Result "${result}"]
${extraFen}
${tokens.join(' ')}`;
}

function uciToSan(fen: string, uci: string): string {
  const setup = parseFen(fen);
  if (setup.isErr) return uci;
  const pos = Chess.fromSetup(setup.value);
  if (pos.isErr) return uci;
  const m = parseUci(uci);
  if (!m || !pos.value.isLegal(m)) return uci;
  return makeSan(pos.value, m);
}

export class PlaySection {
  private root: HTMLElement;
  private engine: EngineManager;
  private adapters: EngineAdapterRegistry;
  private onSendToAnalysis: (game: StoredGame) => void;
  private board!: BoardView;
  private boardEditor!: BoardEditorModal;

  private gameState: PlayGameRecord = createPlayGameRecord(
    'white',
    preferencesStore.get().playStrength
  );
  private sessionId = `play-${Date.now().toString(36)}`;
  private opponentKind: PlayOpponentKind = 'stockfish';
  private opponentId = preferencesStore.get().selectedOpponentId || 'stockfish-19';
  private timeControl: TimeControlConfig = PRESET_TIME_CONTROLS[4]; // 3+2 Blitz default

  private whiteClockMs = 180_000;
  private blackClockMs = 180_000;
  private turnStartedAt = Date.now();
  private clockInterval: ReturnType<typeof setInterval> | null = null;
  private lowTimeBeeped: Record<Side, boolean> = { white: false, black: false };

  private boardFlipped = false;
  private showLiveEval = true;
  private liveEval: EngineEval = { type: 'cp', value: 0 };
  private hintArrow: BoardArrow | null = null;
  private hintBannerText = '';

  private engineThinking = false;
  private hintLoading = false;
  private thinkingAbort: AbortController | null = null;
  private multiplayer = new MultiplayerClient();
  private mpState: MultiplayerRoomState = this.multiplayer.getState();
  private savedHistory: PlayHistoryEntry[] = [];
  private blockedIds = new Set<string>();
  private replayPlyIndex: number | null = null;

  private evalBarEl!: HTMLElement;
  private evalFillEl!: HTMLElement;
  private evalScoreEl!: HTMLElement;
  private topStripEl!: HTMLElement;
  private bottomStripEl!: HTMLElement;
  private statusBannerEl!: HTMLElement;
  private telemetryEl!: HTMLElement;
  private specLabelEl!: HTMLElement;
  private movesListEl!: HTMLElement;
  private playWhiteBtn!: HTMLButtonElement;
  private playBlackBtn!: HTMLButtonElement;
  private undoBtn!: HTMLButtonElement;
  private hintBtn!: HTMLButtonElement;
  private resignBtn!: HTMLButtonElement;
  private drawBtn!: HTMLButtonElement;
  private strengthSelectEl!: HTMLSelectElement;
  private botSelectEl!: HTMLSelectElement;
  private tcSelectEl!: HTMLSelectElement;
  private evalToggleEl!: HTMLInputElement;
  private mpStatusEl!: HTMLElement;
  private historyListEl!: HTMLElement;
  private mpDrawBannerEl!: HTMLElement;
  private mpChatLogEl!: HTMLElement;

  constructor(
    root: HTMLElement,
    engine: EngineManager,
    onSendToAnalysis: (game: StoredGame) => void
  ) {
    this.root = root;
    this.engine = engine;
    this.adapters = new EngineAdapterRegistry(engine);
    this.onSendToAnalysis = onSendToAnalysis;
    this.renderShell();
    this.syncUi();
    void this.restoreState();
    this.startClockTicker();
  }

  private renderShell(): void {
    const presetOptions = Object.values(PLAY_STRENGTH_PRESETS)
      .map(
        (p) =>
          `<option value="${p.id}" ${
            p.id === this.gameState.strengthPreset ? 'selected' : ''
          }>${p.label}</option>`
      )
      .join('');

    const availableOpponents = this.adapters.getAvailableOpponents();
    const botOptions = availableOpponents
      .map(
        (o) =>
          `<option value="${escapeHtml(o.id)}" ${
            o.id === this.opponentId ? 'selected' : ''
          }>${escapeHtml(o.name)} (${o.estimatedElo ?? 'UCI'})</option>`
      )
      .join('');

    const tcOptions = PRESET_TIME_CONTROLS.map(
      (tc) =>
        `<option value="${tc.id}" ${tc.id === this.timeControl.id ? 'selected' : ''}>${escapeHtml(
          tc.label
        )}</option>`
    ).join('');

    const defaultServerUrl = backendClient.getWebSocketUrl();

    this.root.innerHTML = `
      <div class="play-layout">
        <div class="board-column">
          <div class="play-opponent-bar">
            <div class="opponent-identity">
              <span class="sf-badge" id="play-opp-badge">SF19</span>
              <div>
                <div class="opponent-name" id="play-opp-name">Stockfish 19 Engine</div>
                <div class="opponent-spec" id="play-engine-spec"></div>
              </div>
            </div>
            <div class="play-telemetry" id="play-telemetry">Ready</div>
          </div>

          <div class="player-strip top" id="play-top-strip"></div>

          <div class="board-stage play-stage">
            <div class="eval-bar" id="play-eval-bar" aria-label="Live game evaluation bar">
              <div class="eval-bar-white" id="play-eval-fill" style="height: 50%"></div>
              <span class="eval-bar-score" id="play-eval-score">0.00</span>
            </div>
            <div class="board-frame" id="play-board-container"></div>
          </div>

          <div class="player-strip bottom" id="play-bottom-strip"></div>

          <div class="notice-bar hidden" id="mp-draw-banner"></div>
          <div class="play-status-banner" id="play-status-banner">Your move (White)</div>

          <div class="play-controls-grid">
            <button type="button" class="ctrl-btn" id="play-as-white">Play White</button>
            <button type="button" class="ctrl-btn" id="play-as-black">Play Black</button>
            <button type="button" class="ctrl-btn" id="play-undo">Undo</button>
            <button type="button" class="ctrl-btn" id="play-hint">Hint</button>
            <button type="button" class="ctrl-btn" id="play-flip">Flip</button>
            <button type="button" class="ctrl-btn" id="play-restart">Restart</button>
            <button type="button" class="ctrl-btn" id="play-draw">Draw</button>
            <button type="button" class="ctrl-btn" id="play-resign">Resign</button>
            <button type="button" class="ctrl-btn" id="play-setup-board">Setup</button>
            <button type="button" class="ctrl-btn" id="play-save-game">Save</button>
            <button type="button" class="ctrl-btn" id="play-export-pgn">PGN/FEN</button>
            <button type="button" class="ctrl-btn gold" id="play-send-analysis">Analyze</button>
          </div>
        </div>

        <div class="inspector-column">
          <div class="play-info-card">
            <div class="section-label">Game Mode &amp; Opponent</div>
            <div class="mode-pill-row" role="tablist">
              <button type="button" class="mode-pill active" data-opp-kind="stockfish">Stockfish 19</button>
              <button type="button" class="mode-pill" data-opp-kind="bot">Bots</button>
              <button type="button" class="mode-pill" data-opp-kind="pass_and_play">Pass &amp; Play</button>
              <button type="button" class="mode-pill" data-opp-kind="online">Online</button>
            </div>

            <div class="play-settings-row" id="play-bot-row">
              <label class="play-field-label" for="play-bot-select">Verified UCI Opponent</label>
              <select id="play-bot-select" class="ashlok-select">${botOptions}</select>
            </div>

            <div class="play-settings-row" id="play-strength-row">
              <label class="play-field-label" for="play-strength-select">Engine Strength</label>
              <select id="play-strength-select" class="ashlok-select">${presetOptions}</select>
            </div>

            <div class="play-settings-row">
              <label class="play-field-label" for="play-tc-select">Time Control</label>
              <select id="play-tc-select" class="ashlok-select">${tcOptions}<option value="custom">Custom…</option></select>
            </div>

            <div class="custom-tc-grid hidden" id="play-custom-tc-panel">
              <input type="number" id="tc-custom-min" class="ashlok-input" min="1" max="180" value="5" placeholder="Min" />
              <input type="number" id="tc-custom-inc" class="ashlok-input" min="0" max="60" value="3" placeholder="Inc/Del s" />
              <select id="tc-custom-type" class="ashlok-select">
                <option value="increment">Increment</option>
                <option value="bronstein">Bronstein Delay</option>
                <option value="simple">Simple Delay</option>
              </select>
              <button type="button" class="pill-btn accent compact-btn" id="tc-custom-apply">Apply</button>
            </div>

            <label class="play-toggle-row">
              <input type="checkbox" id="play-eval-toggle" checked />
              <span>Show live Stockfish evaluation bar</span>
            </label>
          </div>

          <div class="play-info-card mp-details-card" id="play-online-card">
            <div class="section-label">Online Multiplayer (Server-Authoritative)</div>
            <div class="mp-status-line" id="mp-status-line">Offline mode · Local Stockfish active</div>
            <div class="mp-input-grid">
              <input type="url" id="mp-server-url" class="ashlok-input" value="${escapeHtml(defaultServerUrl)}" placeholder="wss://your-chess-server.example/ws" />
              <input type="text" id="mp-room-id" class="ashlok-input" placeholder="Room Code (leave blank to matchmake)" />
            </div>
            <label class="play-toggle-row" style="margin: 6px 0;">
              <input type="checkbox" id="mp-rated-toggle" />
              <span>Rated Game (requires account sign-in in Profile)</span>
            </label>
            <div class="pgn-actions-row">
              <button type="button" class="pill-btn accent" id="mp-connect-btn">Match / Join</button>
              <button type="button" class="pill-btn ghost" id="mp-abort-btn">Abort</button>
              <button type="button" class="pill-btn ghost" id="mp-disconnect-btn">Leave</button>
            </div>
            <div class="mp-chat-box hidden" id="mp-chat-section">
              <div class="mp-chat-log" id="mp-chat-log"></div>
              <div class="mp-chat-input-row">
                <input type="text" id="mp-chat-input" class="ashlok-input" maxlength="200" placeholder="Message opponent…" />
                <button type="button" class="pill-btn accent compact-btn" id="mp-chat-send">Send</button>
                <button type="button" class="pill-btn danger-outline compact-btn" id="mp-block-btn">Block</button>
              </div>
            </div>
          </div>

          <div class="moves-tree-card">
            <div class="moves-header-row">
              <div class="section-label">Game Notation &amp; Replay</div>
              <div class="replay-mini-btns">
                <button type="button" class="pill-btn ghost compact-btn" id="play-rep-prev">&lt;</button>
                <button type="button" class="pill-btn ghost compact-btn" id="play-rep-next">&gt;</button>
                <button type="button" class="pill-btn ghost compact-btn" id="play-rep-live">Live</button>
              </div>
            </div>
            <div class="play-moves-list" id="play-moves-list"></div>
          </div>

          <div class="play-info-card">
            <div class="section-label">Saved Play Games &amp; Unfinished Matches</div>
            <div class="saved-games-list" id="play-history-list"></div>
          </div>
        </div>

        <div class="modal-backdrop hidden" id="play-pgn-modal">
          <div class="modal-card">
            <div class="modal-title">Play PGN / FEN Import &amp; Export</div>
            <textarea id="play-pgn-textarea" class="ashlok-textarea" rows="6" placeholder="Paste FEN or PGN to import into Play…"></textarea>
            <div class="muted-note" id="play-pgn-feedback"></div>
            <div class="modal-actions">
              <button type="button" class="pill-btn gold" id="play-import-apply">Load Position / Game</button>
              <button type="button" class="pill-btn accent" id="play-copy-pgn">Copy PGN</button>
              <button type="button" class="pill-btn ghost" id="play-copy-fen">Copy FEN</button>
              <button type="button" class="pill-btn ghost" id="play-close-pgn-modal">Close</button>
            </div>
          </div>
        </div>
      </div>
    `;

    const boardHost = this.root.querySelector<HTMLElement>('#play-board-container')!;
    this.board = new BoardView(boardHost, (ev) => void this.handlePlayerMove(ev));
    this.boardEditor = new BoardEditorModal(this.root, {
      onApplyToPlay: (fen) => void this.startFromCustomFen(fen),
      onSendToAnalysis: (fen) => {
        try {
          const g = importFenText(fen, 'Custom Position');
          this.onSendToAnalysis(g);
        } catch {
          // ignore
        }
      },
    });

    this.evalBarEl = this.root.querySelector('#play-eval-bar')!;
    this.evalFillEl = this.root.querySelector('#play-eval-fill')!;
    this.evalScoreEl = this.root.querySelector('#play-eval-score')!;
    this.topStripEl = this.root.querySelector('#play-top-strip')!;
    this.bottomStripEl = this.root.querySelector('#play-bottom-strip')!;
    this.statusBannerEl = this.root.querySelector('#play-status-banner')!;
    this.telemetryEl = this.root.querySelector('#play-telemetry')!;
    this.specLabelEl = this.root.querySelector('#play-engine-spec')!;
    this.movesListEl = this.root.querySelector('#play-moves-list')!;
    this.playWhiteBtn = this.root.querySelector('#play-as-white')!;
    this.playBlackBtn = this.root.querySelector('#play-as-black')!;
    this.undoBtn = this.root.querySelector('#play-undo')!;
    this.hintBtn = this.root.querySelector('#play-hint')!;
    this.resignBtn = this.root.querySelector('#play-resign')!;
    this.drawBtn = this.root.querySelector('#play-draw')!;
    this.strengthSelectEl = this.root.querySelector('#play-strength-select')!;
    this.botSelectEl = this.root.querySelector('#play-bot-select')!;
    this.tcSelectEl = this.root.querySelector('#play-tc-select')!;
    this.evalToggleEl = this.root.querySelector('#play-eval-toggle')!;
    this.mpStatusEl = this.root.querySelector('#mp-status-line')!;
    this.historyListEl = this.root.querySelector('#play-history-list')!;
    this.mpDrawBannerEl = this.root.querySelector('#mp-draw-banner')!;
    this.mpChatLogEl = this.root.querySelector('#mp-chat-log')!;

    this.wireEvents();
  }

  private wireEvents(): void {
    this.root.querySelectorAll<HTMLButtonElement>('[data-opp-kind]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const kind = btn.dataset.oppKind as PlayOpponentKind;
        this.setOpponentKind(kind);
      });
    });

    this.botSelectEl.addEventListener('change', () => {
      this.opponentId = this.botSelectEl.value;
      preferencesStore.update({ selectedOpponentId: this.opponentId });
      if (this.opponentId === 'stockfish-19') {
        this.opponentKind = 'stockfish';
      } else {
        this.opponentKind = 'bot';
      }
      this.syncModeControls();
      this.syncUi();
    });

    this.tcSelectEl.addEventListener('change', () => {
      const val = this.tcSelectEl.value;
      const customPanel = this.root.querySelector<HTMLElement>('#play-custom-tc-panel')!;
      if (val === 'custom') {
        customPanel.classList.remove('hidden');
        return;
      }
      customPanel.classList.add('hidden');
      const found = PRESET_TIME_CONTROLS.find((t) => t.id === val);
      if (found) {
        this.timeControl = found;
        void this.startNewGame(this.gameState.playerColor);
      }
    });

    this.root.querySelector('#tc-custom-apply')?.addEventListener('click', () => {
      const mins = Number(this.root.querySelector<HTMLInputElement>('#tc-custom-min')?.value || 5);
      const inc = Number(this.root.querySelector<HTMLInputElement>('#tc-custom-inc')?.value || 0);
      const dtype = (this.root.querySelector<HTMLSelectElement>('#tc-custom-type')?.value ||
        'increment') as ClockDelayType;
      this.timeControl = createCustomTimeControl(mins, inc, inc, dtype);
      void this.startNewGame(this.gameState.playerColor);
    });

    this.root.querySelector('#mp-connect-btn')?.addEventListener('click', () => {
      const url = this.root.querySelector<HTMLInputElement>('#mp-server-url')?.value ?? '';
      const room = this.root.querySelector<HTMLInputElement>('#mp-room-id')?.value ?? '';
      const rated = Boolean(this.root.querySelector<HTMLInputElement>('#mp-rated-toggle')?.checked);
      this.setOpponentKind('online');
      this.multiplayer.connect({
        serverUrl: url,
        joinRoomId: room || undefined,
        timeControl: this.timeControl,
        rated,
      });
    });

    this.root.querySelector('#mp-abort-btn')?.addEventListener('click', () => {
      this.multiplayer.abort();
    });

    this.root.querySelector('#mp-disconnect-btn')?.addEventListener('click', () => {
      this.multiplayer.exitRoom();
    });

    this.root.querySelector('#mp-chat-send')?.addEventListener('click', () => {
      const input = this.root.querySelector<HTMLInputElement>('#mp-chat-input');
      if (!input || !input.value.trim()) return;
      this.multiplayer.sendChat(input.value);
      input.value = '';
    });

    this.root.querySelector('#mp-block-btn')?.addEventListener('click', () => {
      const oppName =
        this.mpState.playerColor === 'white' ? this.mpState.blackName : this.mpState.whiteName;
      if (!oppName) return;
      this.blockedIds.add(oppName);
      if (backendClient.isConfigured() && preferencesStore.get().authToken) {
        void backendClient.reportOrBlockUser(oppName, 'In-game user block', true).catch(() => {});
      }
      this.renderMpChat();
    });

    this.multiplayer.subscribe((state) => {
      const prevLen = this.mpState.movesSan.length;
      this.mpState = state;
      if (state.movesSan.length > prevLen && state.movesSan.length > 0) {
        playSoundForSan(state.movesSan[state.movesSan.length - 1]);
      }
      if (this.mpStatusEl) {
        this.mpStatusEl.textContent = state.lastError
          ? `${state.status.toUpperCase()} · ${state.lastError}`
          : state.roomId
            ? `${state.status.toUpperCase()} · Room ${state.roomCode || state.roomId} (${state.playerColor ?? 'spectator'})`
            : 'Offline mode · Local Stockfish active';
      }
      const chatSection = this.root.querySelector<HTMLElement>('#mp-chat-section');
      if (chatSection) {
        chatSection.classList.toggle('hidden', state.status !== 'in_game' && state.status !== 'ended');
      }
      this.renderMpChat();
      if (state.status === 'in_game' || state.status === 'ended' || state.status === 'waiting_for_opponent') {
        this.syncUi();
      }
    });

    this.playWhiteBtn.addEventListener('click', () => void this.startNewGame('white'));
    this.playBlackBtn.addEventListener('click', () => void this.startNewGame('black'));
    this.root.querySelector('#play-restart')?.addEventListener('click', () => {
      void this.startNewGame(this.gameState.playerColor);
    });
    this.undoBtn.addEventListener('click', () => void this.undoLastMove());
    this.hintBtn.addEventListener('click', () => void this.requestHint());
    this.root.querySelector('#play-flip')?.addEventListener('click', () => {
      this.boardFlipped = !this.boardFlipped;
      this.syncUi();
    });
    this.resignBtn.addEventListener('click', () => void this.resignGame());
    this.drawBtn.addEventListener('click', () => void this.handleDrawAction());

    this.root.querySelector('#play-setup-board')?.addEventListener('click', () => {
      this.boardEditor.open(this.gameState.fen);
    });

    this.root.querySelector('#play-save-game')?.addEventListener('click', () => {
      void this.saveCurrentGameToHistory(true);
    });

    this.root.querySelector('#play-send-analysis')?.addEventListener('click', () => {
      const { whiteName, blackName } = this.getPlayerLabels();
      const pgn =
        this.opponentKind === 'online' && this.mpState.movesSan.length > 0
          ? `[Event "Ashlok Online"]\n[White "${this.mpState.whiteName}"]\n[Black "${this.mpState.blackName}"]\n\n${this.mpState.movesSan
              .map((s, idx) => (idx % 2 === 0 ? `${Math.floor(idx / 2) + 1}. ${s}` : s))
              .join(' ')}`
          : formatPlayPgn(this.gameState, whiteName, blackName, this.timeControl.label);
      const games = importPgnText(pgn);
      if (games[0]) {
        this.onSendToAnalysis(games[0]);
      }
    });

    // PGN / FEN Modal
    const pgnModal = this.root.querySelector<HTMLElement>('#play-pgn-modal')!;
    const pgnText = this.root.querySelector<HTMLTextAreaElement>('#play-pgn-textarea')!;
    const pgnFb = this.root.querySelector<HTMLElement>('#play-pgn-feedback')!;

    this.root.querySelector('#play-export-pgn')?.addEventListener('click', () => {
      const { whiteName, blackName } = this.getPlayerLabels();
      pgnText.value = formatPlayPgn(this.gameState, whiteName, blackName, this.timeControl.label);
      pgnFb.textContent = `Current FEN: ${this.gameState.fen}`;
      pgnModal.classList.remove('hidden');
    });
    this.root.querySelector('#play-close-pgn-modal')?.addEventListener('click', () => {
      pgnModal.classList.add('hidden');
    });
    this.root.querySelector('#play-copy-pgn')?.addEventListener('click', () => {
      this.copyToClipboard(pgnText.value, 'Play PGN');
      pgnFb.textContent = 'PGN copied.';
    });
    this.root.querySelector('#play-copy-fen')?.addEventListener('click', () => {
      this.copyToClipboard(this.gameState.fen, 'FEN');
      pgnFb.textContent = 'FEN copied.';
    });
    this.root.querySelector('#play-import-apply')?.addEventListener('click', () => {
      const raw = pgnText.value.trim();
      if (!raw) return;
      try {
        if (raw.split(' ').length >= 4 && raw.includes('/') && !raw.includes('[Event')) {
          const g = importFenText(raw);
          void this.startFromCustomFen(g.initialFen);
          pgnModal.classList.add('hidden');
          return;
        }
        const parsed = importPgnText(raw);
        if (parsed[0]) {
          const g = parsed[0];
          const nodes = getMainlineNodes(g.rootChildren);
          const last = nodes[nodes.length - 1];
          this.gameState = {
            id: 'current_play_game',
            playerColor: 'white',
            fen: last ? last.fenAfter : g.initialFen,
            initialFen: g.initialFen,
            movesUci: nodes.map((n) => n.uci),
            movesSan: nodes.map((n) => n.san),
            positionHistory: [
              normalizeRepetitionKey(g.initialFen),
              ...nodes.map((n) => normalizeRepetitionKey(n.fenAfter)),
            ],
            strengthPreset: this.gameState.strengthPreset,
            status: 'active',
            reason: '',
            updatedAt: Date.now(),
          };
          this.replayPlyIndex = null;
          void savePlayStateToDb(this.gameState);
          pgnModal.classList.add('hidden');
          this.syncUi();
          return;
        }
        pgnFb.textContent = 'Could not parse FEN or PGN.';
      } catch (err) {
        pgnFb.textContent = err instanceof Error ? err.message : 'Invalid input';
      }
    });

    this.root.querySelector('#play-rep-prev')?.addEventListener('click', () => {
      const max = this.gameState.movesUci.length;
      if (max === 0) return;
      this.replayPlyIndex =
        this.replayPlyIndex === null ? max - 1 : Math.max(0, this.replayPlyIndex - 1);
      this.syncUi();
    });
    this.root.querySelector('#play-rep-next')?.addEventListener('click', () => {
      if (this.replayPlyIndex === null) return;
      const next = this.replayPlyIndex + 1;
      this.replayPlyIndex = next >= this.gameState.movesUci.length ? null : next;
      this.syncUi();
    });
    this.root.querySelector('#play-rep-live')?.addEventListener('click', () => {
      this.replayPlyIndex = null;
      this.syncUi();
    });

    this.strengthSelectEl.addEventListener('change', () => {
      const nextPreset = this.strengthSelectEl.value as PlayStrengthPreset;
      this.gameState.strengthPreset = nextPreset;
      preferencesStore.update({ playStrength: nextPreset });
      void savePlayStateToDb(this.gameState);
      this.syncUi();
    });

    this.evalToggleEl.addEventListener('change', () => {
      this.showLiveEval = this.evalToggleEl.checked;
      this.evalBarEl.classList.toggle('hidden', !this.showLiveEval);
    });

    this.engine.subscribe((t) => this.onTelemetry(t));
    this.syncModeControls();
  }

  applyQuickStart(opts: {
    mode: 'stockfish' | 'pass_and_play' | 'online';
    timeControlId?: string;
    strength?: PlayStrengthPreset;
  }): void {
    this.setOpponentKind(opts.mode);
    if (opts.timeControlId) {
      const tc = PRESET_TIME_CONTROLS.find((t) => t.id === opts.timeControlId);
      if (tc) {
        this.timeControl = tc;
        this.tcSelectEl.value = tc.id;
      }
    }
    if (opts.strength) {
      this.gameState.strengthPreset = opts.strength;
      this.strengthSelectEl.value = opts.strength;
      preferencesStore.update({ playStrength: opts.strength });
    }
    if (opts.mode !== 'online') {
      void this.startNewGame('white');
    } else {
      const urlInput = this.root.querySelector<HTMLInputElement>('#mp-server-url');
      if (urlInput && !urlInput.value) {
        urlInput.value = backendClient.getWebSocketUrl();
      }
      this.syncUi();
    }
  }

  resumeSavedEntry(entry: PlayHistoryEntry): void {
    this.sessionId = entry.id;
    this.opponentKind = entry.opponentKind;
    this.replayPlyIndex = null;
    const history: string[] = [normalizeRepetitionKey(entry.initialFen)];
    const setup = parseFen(entry.initialFen);
    if (setup.isOk) {
      const posRes = Chess.fromSetup(setup.value);
      if (posRes.isOk) {
        const pos = posRes.value;
        for (const uci of entry.movesUci) {
          const m = parseUci(uci);
          if (m && pos.isLegal(m)) {
            pos.play(m);
            history.push(normalizeRepetitionKey(makeFen(pos.toSetup())));
          }
        }
      }
    }
    this.gameState = {
      id: 'current_play_game',
      playerColor: entry.playerColor,
      fen: entry.fen,
      initialFen: entry.initialFen,
      movesUci: [...entry.movesUci],
      movesSan: [...entry.movesSan],
      positionHistory: history,
      strengthPreset: preferencesStore.get().playStrength,
      status: entry.status,
      reason: entry.reason,
      updatedAt: Date.now(),
    };
    this.syncModeControls();
    void savePlayStateToDb(this.gameState);
    this.syncUi();
    this.maybeTriggerEngineTurn();
  }

  joinChallengeRoom(roomCode: string): void {
    this.setOpponentKind('online');
    const urlInput = this.root.querySelector<HTMLInputElement>('#mp-server-url');
    const roomInput = this.root.querySelector<HTMLInputElement>('#mp-room-id');
    const serverUrl = urlInput?.value.trim() || backendClient.getWebSocketUrl();
    if (roomInput) roomInput.value = roomCode;
    if (serverUrl) {
      this.multiplayer.connect({
        serverUrl,
        joinRoomId: roomCode,
        timeControl: this.timeControl,
        rated: false,
      });
    }
    this.syncUi();
  }

  closeOpenModals(): boolean {
    let closed = false;
    if (this.boardEditor?.isOpen()) {
      this.boardEditor.close();
      closed = true;
    }
    const pgnModal = this.root.querySelector<HTMLElement>('#play-pgn-modal');
    if (pgnModal && !pgnModal.classList.contains('hidden')) {
      pgnModal.classList.add('hidden');
      closed = true;
    }
    return closed;
  }

  private setOpponentKind(kind: PlayOpponentKind): void {
    this.opponentKind = kind;
    if (kind === 'stockfish') {
      this.opponentId = 'stockfish-19';
      this.botSelectEl.value = 'stockfish-19';
    } else if (kind === 'bot' && this.opponentId === 'stockfish-19') {
      this.opponentId = 'ashlok-tactician';
      this.botSelectEl.value = 'ashlok-tactician';
    }
    this.syncModeControls();
    this.syncUi();
  }

  private syncModeControls(): void {
    this.root.querySelectorAll<HTMLButtonElement>('[data-opp-kind]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.oppKind === this.opponentKind);
    });
    const botRow = this.root.querySelector<HTMLElement>('#play-bot-row');
    const strengthRow = this.root.querySelector<HTMLElement>('#play-strength-row');
    if (botRow) botRow.classList.toggle('hidden', this.opponentKind !== 'bot');
    if (strengthRow) {
      strengthRow.classList.toggle(
        'hidden',
        this.opponentKind === 'pass_and_play' || this.opponentKind === 'online'
      );
    }
    const urlInput = this.root.querySelector<HTMLInputElement>('#mp-server-url');
    if (urlInput && !urlInput.value) {
      urlInput.value = backendClient.getWebSocketUrl();
    }
  }

  private startClockTicker(): void {
    if (this.clockInterval) clearInterval(this.clockInterval);
    this.clockInterval = setInterval(() => {
      if (this.opponentKind === 'online' && this.mpState.status === 'in_game') {
        this.updateLiveClockDom();
        return;
      }
      if (
        this.gameState.status !== 'active' ||
        this.timeControl.category === 'unlimited' ||
        this.gameState.movesUci.length === 0
      ) {
        return;
      }
      const setup = parseFen(this.gameState.fen);
      if (setup.isErr) return;
      const turn: Side = setup.value.turn;
      const elapsed = Date.now() - this.turnStartedAt;
      const delayMs = getTurnStartDelayRemainingMs(this.timeControl);
      const billable = Math.max(0, elapsed - delayMs);
      const base = turn === 'white' ? this.whiteClockMs : this.blackClockMs;
      const liveRem = Math.max(0, base - billable);

      if (liveRem > 0 && liveRem <= 10_000 && !this.lowTimeBeeped[turn]) {
        this.lowTimeBeeped[turn] = true;
        playChessSound('lowTime');
      }

      if (liveRem <= 0) {
        if (turn === 'white') this.whiteClockMs = 0;
        else this.blackClockMs = 0;
        this.gameState.status = turn === 'white' ? 'black_win' : 'white_win';
        this.gameState.reason = 'Time Flag';
        this.gameState.updatedAt = Date.now();
        playChessSound('gameEnd');
        void savePlayStateToDb(this.gameState);
        void this.saveCurrentGameToHistory(false);
        this.syncUi();
        return;
      }

      this.updateLiveClockDom();
    }, 150);
  }

  private getDisplayedClockMs(side: Side): number {
    if (this.opponentKind === 'online' && this.mpState.status === 'in_game') {
      const setup = parseFen(this.mpState.fen);
      const turn: Side = setup.isOk ? setup.value.turn : 'white';
      const base = side === 'white' ? this.mpState.whiteClockMs : this.mpState.blackClockMs;
      if (this.mpState.movesUci.length > 0 && turn === side && base > 0) {
        const elapsed = Math.max(0, Date.now() - this.mpState.lastServerSyncAt);
        return Math.max(0, base - elapsed);
      }
      return base;
    }
    if (this.timeControl.category === 'unlimited') return 0;
    const base = side === 'white' ? this.whiteClockMs : this.blackClockMs;
    if (this.gameState.status !== 'active' || this.gameState.movesUci.length === 0) {
      return base;
    }
    const setup = parseFen(this.gameState.fen);
    if (setup.isErr || setup.value.turn !== side) return base;
    const elapsed = Date.now() - this.turnStartedAt;
    const billable = Math.max(0, elapsed - getTurnStartDelayRemainingMs(this.timeControl));
    return Math.max(0, base - billable);
  }

  private updateLiveClockDom(): void {
    const wEl = this.root.querySelector<HTMLElement>('[data-clock-side="white"]');
    const bEl = this.root.querySelector<HTMLElement>('[data-clock-side="black"]');
    if (wEl) wEl.textContent = formatClockMs(this.getDisplayedClockMs('white'));
    if (bEl) bEl.textContent = formatClockMs(this.getDisplayedClockMs('black'));
  }

  private copyToClipboard(text: string, label: string): void {
    const win = window as unknown as {
      AshlokAndroidBridge?: { copyToClipboard?: (l: string, t: string) => boolean };
    };
    if (win.AshlokAndroidBridge?.copyToClipboard?.(label, text)) return;
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).catch(() => {});
    }
  }

  private async restoreState(): Promise<void> {
    try {
      const [saved, history] = await Promise.all([
        loadPlayStateFromDb(),
        loadPlayHistoryFromDb(),
      ]);
      this.savedHistory = history;
      if (saved) {
        this.gameState = {
          ...saved,
          positionHistory:
            saved.positionHistory && saved.positionHistory.length > 0
              ? saved.positionHistory
              : [normalizeRepetitionKey(saved.initialFen || INITIAL_FEN)],
          strengthPreset:
            saved.strengthPreset && saved.strengthPreset in PLAY_STRENGTH_PRESETS
              ? saved.strengthPreset
              : preferencesStore.get().playStrength,
        };
        this.strengthSelectEl.value = this.gameState.strengthPreset;
      }
      const clocks = initialClocksForTimeControl(this.timeControl);
      this.whiteClockMs = clocks.white;
      this.blackClockMs = clocks.black;
      this.syncUi();
    } catch (err) {
      console.warn('[PlaySection] IndexedDB unavailable, using in-memory play state:', err);
    }
    this.maybeTriggerEngineTurn();
  }

  onSectionActivated(): void {
    this.board.redraw();
    void this.refreshHistoryList();
    this.maybeTriggerEngineTurn();
  }

  async onSectionDeactivated(): Promise<void> {
    if (this.thinkingAbort) {
      this.thinkingAbort.abort();
      this.thinkingAbort = null;
      this.engineThinking = false;
      this.hintLoading = false;
      await this.adapters.getAdapter(this.opponentId).stop();
    }
  }

  private async refreshHistoryList(): Promise<void> {
    try {
      this.savedHistory = await loadPlayHistoryFromDb();
      this.renderHistoryList();
    } catch {
      // ignore
    }
  }

  private async saveCurrentGameToHistory(notifyUser: boolean): Promise<void> {
    const { whiteName, blackName } = this.getPlayerLabels();
    const result =
      this.gameState.status === 'white_win'
        ? '1-0'
        : this.gameState.status === 'black_win'
          ? '0-1'
          : this.gameState.status === 'draw'
            ? '1/2-1/2'
            : '*';
    const entry: PlayHistoryEntry = {
      id: this.sessionId,
      title: `${whiteName} vs ${blackName}`,
      white: whiteName,
      black: blackName,
      opponentKind: this.opponentKind,
      opponentName: blackName === 'You' ? whiteName : blackName,
      timeControlLabel: this.timeControl.label,
      result,
      reason: this.gameState.reason || (this.gameState.status === 'active' ? 'In Progress' : ''),
      fen: this.gameState.fen,
      initialFen: this.gameState.initialFen,
      movesUci: [...this.gameState.movesUci],
      movesSan: [...this.gameState.movesSan],
      pgn: formatPlayPgn(this.gameState, whiteName, blackName, this.timeControl.label),
      status: this.gameState.status,
      playerColor: this.gameState.playerColor,
      updatedAt: Date.now(),
    };
    try {
      await savePlayHistoryEntryToDb(entry);
      this.savedHistory = await loadPlayHistoryFromDb();
      if (notifyUser) {
        this.hintBannerText = `Saved "${entry.title}" to Game History.`;
      }
      this.syncUi();
    } catch {
      // ignore
    }
  }

  private async startFromCustomFen(fen: string): Promise<void> {
    await this.onSectionDeactivated();
    this.sessionId = `play-${Date.now().toString(36)}`;
    this.replayPlyIndex = null;
    this.hintArrow = null;
    this.hintBannerText = 'Loaded custom position.';
    const setup = parseFen(fen);
    const turn: Side = setup.isOk ? setup.value.turn : 'white';
    const clocks = initialClocksForTimeControl(this.timeControl);
    this.whiteClockMs = clocks.white;
    this.blackClockMs = clocks.black;
    this.turnStartedAt = Date.now();
    this.lowTimeBeeped = { white: false, black: false };

    this.gameState = {
      id: 'current_play_game',
      playerColor: turn,
      fen,
      initialFen: fen,
      movesUci: [],
      movesSan: [],
      positionHistory: [normalizeRepetitionKey(fen)],
      strengthPreset:
        (this.strengthSelectEl?.value as PlayStrengthPreset) || preferencesStore.get().playStrength,
      status: 'active',
      reason: '',
      updatedAt: Date.now(),
    };
    await savePlayStateToDb(this.gameState);
    this.syncUi();
  }

  private async startNewGame(playerColor: Side): Promise<void> {
    if (this.thinkingAbort) {
      this.thinkingAbort.abort();
      this.thinkingAbort = null;
      this.engineThinking = false;
      this.hintLoading = false;
    }
    try {
      await this.adapters.getAdapter(this.opponentId).newGame();
    } catch (err) {
      this.telemetryEl.textContent = err instanceof Error ? err.message : 'Engine unavailable';
    }

    this.sessionId = `play-${Date.now().toString(36)}`;
    this.replayPlyIndex = null;
    this.boardFlipped = false;
    this.hintArrow = null;
    this.hintBannerText = '';
    this.liveEval = { type: 'cp', value: 0 };

    const clocks = initialClocksForTimeControl(this.timeControl);
    this.whiteClockMs = clocks.white;
    this.blackClockMs = clocks.black;
    this.turnStartedAt = Date.now();
    this.lowTimeBeeped = { white: false, black: false };

    const preset =
      (this.strengthSelectEl?.value as PlayStrengthPreset) || preferencesStore.get().playStrength;
    this.gameState = createPlayGameRecord(playerColor, preset);
    await savePlayStateToDb(this.gameState);
    this.syncUi();
    this.maybeTriggerEngineTurn();
  }

  private async undoLastMove(): Promise<void> {
    if (this.opponentKind === 'online') return;
    if (this.gameState.movesUci.length === 0) return;

    if (this.thinkingAbort) {
      this.thinkingAbort.abort();
      this.thinkingAbort = null;
      this.engineThinking = false;
      this.hintLoading = false;
      await this.adapters.getAdapter(this.opponentId).stop();
    }

    this.hintArrow = null;
    this.hintBannerText = '';
    this.replayPlyIndex = null;

    if (this.opponentKind === 'pass_and_play') {
      // Pop 1 ply in 2-player pass-and-play
      const kept = this.gameState.movesUci.slice(0, -1);
      const setup = parseFen(this.gameState.initialFen);
      if (setup.isOk) {
        const pos = Chess.fromSetup(setup.value).unwrap();
        const sans: string[] = [];
        const hist = [normalizeRepetitionKey(this.gameState.initialFen)];
        for (const u of kept) {
          const m = parseUci(u);
          if (m && pos.isLegal(m)) {
            sans.push(uciToSan(makeFen(pos.toSetup()), u));
            pos.play(m);
            hist.push(normalizeRepetitionKey(makeFen(pos.toSetup())));
          }
        }
        this.gameState = {
          ...this.gameState,
          fen: makeFen(pos.toSetup()),
          movesUci: kept,
          movesSan: sans,
          positionHistory: hist,
          status: 'active',
          reason: '',
          updatedAt: Date.now(),
        };
      }
    } else {
      this.gameState = undoPlayerMoveInRecord(this.gameState);
    }

    this.turnStartedAt = Date.now();
    await savePlayStateToDb(this.gameState);
    this.syncUi();
  }

  private async requestHint(): Promise<void> {
    if (
      this.opponentKind === 'online' ||
      this.gameState.status !== 'active' ||
      this.engineThinking ||
      this.hintLoading
    ) {
      return;
    }
    this.hintLoading = true;
    this.hintBannerText = 'Calculating Stockfish 19 hint…';
    this.syncUi();

    const abort = new AbortController();
    this.thinkingAbort = abort;
    try {
      const res = await this.engine.searchFixed(this.gameState.fen, {
        movetime: 900,
        multiPv: 1,
        skillLevel: 20,
        limitStrength: false,
        signal: abort.signal,
      });
      const uci = res.bestmove;
      if (uci && uci.length >= 4 && uci !== '(none)') {
        const san = uciToSan(this.gameState.fen, uci);
        if (res.lines[0]?.eval) {
          this.liveEval = res.lines[0].eval;
        }
        this.hintArrow = {
          from: uci.slice(0, 2),
          to: uci.slice(2, 4),
          brush: 'green',
        };
        this.hintBannerText = `Hint (SF19): ${san} (${formatEvalShort(this.liveEval)})`;
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        this.hintBannerText = `Hint failed: ${err instanceof Error ? err.message : 'engine error'}`;
      }
    } finally {
      this.hintLoading = false;
      this.thinkingAbort = null;
      this.syncUi();
    }
  }

  private async handleDrawAction(): Promise<void> {
    if (this.opponentKind === 'online' && this.mpState.status === 'in_game') {
      if (this.mpState.drawOfferedBy && this.mpState.drawOfferedBy !== this.mpState.playerColor) {
        this.multiplayer.acceptDraw();
      } else {
        this.multiplayer.offerDraw();
      }
      return;
    }
    if (this.gameState.status !== 'active') return;
    if (this.opponentKind === 'pass_and_play') {
      this.gameState.status = 'draw';
      this.gameState.reason = 'Mutual Agreement';
      this.gameState.updatedAt = Date.now();
      playChessSound('gameEnd');
      await savePlayStateToDb(this.gameState);
      await this.saveCurrentGameToHistory(false);
      this.syncUi();
    } else {
      // Check threefold or 50-move claim
      const setup = parseFen(this.gameState.fen);
      if (setup.isOk) {
        const pos = Chess.fromSetup(setup.value).unwrap();
        const check = evaluatePlayOutcome(pos, this.gameState.positionHistory);
        if (check.status === 'draw') {
          this.gameState.status = 'draw';
          this.gameState.reason = check.reason;
          playChessSound('gameEnd');
          await savePlayStateToDb(this.gameState);
          await this.saveCurrentGameToHistory(false);
        } else {
          this.hintBannerText = 'Draw by agreement is available in Pass & Play or Online mode.';
        }
        this.syncUi();
      }
    }
  }

  private async resignGame(): Promise<void> {
    if (this.opponentKind === 'online' && this.mpState.status === 'in_game') {
      this.multiplayer.resign();
      return;
    }
    if (this.gameState.status !== 'active') return;
    if (this.thinkingAbort) {
      this.thinkingAbort.abort();
      this.thinkingAbort = null;
      this.engineThinking = false;
      await this.adapters.getAdapter(this.opponentId).stop();
    }
    this.hintArrow = null;
    this.hintBannerText = '';
    const setup = parseFen(this.gameState.fen);
    const turn: Side = setup.isOk ? setup.value.turn : this.gameState.playerColor;
    const loser = this.opponentKind === 'pass_and_play' ? turn : this.gameState.playerColor;
    this.gameState.status = loser === 'white' ? 'black_win' : 'white_win';
    this.gameState.reason = 'Resignation';
    this.gameState.updatedAt = Date.now();
    playChessSound('gameEnd');
    await savePlayStateToDb(this.gameState);
    await this.saveCurrentGameToHistory(false);
    this.syncUi();
  }

  private async handlePlayerMove(ev: BoardMoveEvent): Promise<void> {
    if (this.replayPlyIndex !== null) {
      this.replayPlyIndex = null;
    }

    if (this.opponentKind === 'online' || this.mpState.status === 'in_game') {
      this.multiplayer.sendMove(ev.uci);
      this.syncUi();
      return;
    }

    if (this.gameState.status !== 'active' || this.engineThinking) return;

    const setupBefore = parseFen(this.gameState.fen);
    const moverSide: Side = setupBefore.isOk ? setupBefore.value.turn : 'white';
    const updated = applyMoveToPlayRecord(this.gameState, ev.uci);
    if (!updated) {
      playChessSound('illegal');
      this.syncUi();
      return;
    }

    if (this.timeControl.category !== 'unlimited' && this.gameState.movesUci.length > 0) {
      const elapsed = Date.now() - this.turnStartedAt;
      if (moverSide === 'white') {
        this.whiteClockMs = applyClockMoveCompletion({
          remainingMs: this.whiteClockMs,
          elapsedOnMoveMs: elapsed,
          tc: this.timeControl,
        });
      } else {
        this.blackClockMs = applyClockMoveCompletion({
          remainingMs: this.blackClockMs,
          elapsedOnMoveMs: elapsed,
          tc: this.timeControl,
        });
      }
    }
    this.turnStartedAt = Date.now();

    playSoundForSan(ev.san);
    this.hintArrow = null;
    this.hintBannerText = '';
    this.gameState = updated;
    await savePlayStateToDb(this.gameState);

    if (this.gameState.status !== 'active') {
      playChessSound('gameEnd');
      await this.saveCurrentGameToHistory(false);
    }

    this.syncUi();
    this.maybeTriggerEngineTurn();
  }

  private maybeTriggerEngineTurn(): void {
    if (
      this.opponentKind === 'pass_and_play' ||
      this.opponentKind === 'online' ||
      this.mpState.status === 'in_game'
    ) {
      return;
    }
    if (this.gameState.status !== 'active' || this.engineThinking) return;
    const setup = parseFen(this.gameState.fen);
    if (setup.isErr) return;
    if (setup.value.turn === this.gameState.playerColor) return;

    void this.runEngineTurn();
  }

  private async runEngineTurn(): Promise<void> {
    this.engineThinking = true;
    this.thinkingAbort = new AbortController();
    this.syncUi();

    try {
      const adapter = this.adapters.getAdapter(
        this.opponentKind === 'stockfish' ? 'stockfish-19' : this.opponentId
      );
      const res = await adapter.requestMove({
        fen: this.gameState.fen,
        preset: this.gameState.strengthPreset,
        signal: this.thinkingAbort.signal,
      });

      if (res.lines[0]?.eval) {
        this.liveEval = res.lines[0].eval;
      }

      if (!res.bestmove || res.bestmove === '(none)') {
        return;
      }

      const setupBefore = parseFen(this.gameState.fen);
      const engineSide: Side = setupBefore.isOk ? setupBefore.value.turn : 'black';
      const next = applyMoveToPlayRecord(this.gameState, res.bestmove);
      if (!next) return;

      if (this.timeControl.category !== 'unlimited' && this.gameState.movesUci.length > 0) {
        const elapsed = Date.now() - this.turnStartedAt;
        if (engineSide === 'white') {
          this.whiteClockMs = applyClockMoveCompletion({
            remainingMs: this.whiteClockMs,
            elapsedOnMoveMs: elapsed,
            tc: this.timeControl,
          });
        } else {
          this.blackClockMs = applyClockMoveCompletion({
            remainingMs: this.blackClockMs,
            elapsedOnMoveMs: elapsed,
            tc: this.timeControl,
          });
        }
      }
      this.turnStartedAt = Date.now();

      const lastSan = next.movesSan[next.movesSan.length - 1] ?? '';
      if (lastSan) playSoundForSan(lastSan);

      this.gameState = next;
      await savePlayStateToDb(this.gameState);
      if (this.gameState.status !== 'active') {
        playChessSound('gameEnd');
        await this.saveCurrentGameToHistory(false);
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        this.telemetryEl.textContent = err instanceof Error ? err.message : 'Engine error';
      }
    } finally {
      this.engineThinking = false;
      this.thinkingAbort = null;
      this.syncUi();
    }
  }

  private onTelemetry(t: EngineTelemetry): void {
    if (this.engineThinking) {
      this.telemetryEl.textContent = `Thinking · d${t.depth}`;
    } else if (this.hintLoading) {
      this.telemetryEl.textContent = `Hint · d${t.depth}`;
    } else if (t.status === 'ready') {
      this.telemetryEl.textContent = t.depth > 0 ? `d${t.depth} · ${t.nps} nps` : 'Ready';
    }
  }

  private getEffectiveOrientation(): Side {
    if (this.opponentKind === 'online' && this.mpState.playerColor) {
      return this.boardFlipped
        ? this.mpState.playerColor === 'white'
          ? 'black'
          : 'white'
        : this.mpState.playerColor;
    }
    if (this.opponentKind === 'pass_and_play') {
      const base: Side = preferencesStore.get().autoFlipPassAndPlay
        ? parseFen(this.gameState.fen).isOk
          ? parseFen(this.gameState.fen).unwrap().turn
          : 'white'
        : 'white';
      return this.boardFlipped ? (base === 'white' ? 'black' : 'white') : base;
    }
    if (!this.boardFlipped) return this.gameState.playerColor;
    return this.gameState.playerColor === 'white' ? 'black' : 'white';
  }

  private getPlayerLabels(): { whiteName: string; blackName: string } {
    if (this.opponentKind === 'pass_and_play') {
      return { whiteName: 'Player 1 (White)', blackName: 'Player 2 (Black)' };
    }
    if (this.opponentKind === 'online' && this.mpState.roomId) {
      return { whiteName: this.mpState.whiteName, blackName: this.mpState.blackName };
    }
    const preset = PLAY_STRENGTH_PRESETS[this.gameState.strengthPreset] ?? PLAY_STRENGTH_PRESETS.max;
    const engineMeta = EVALUATED_ENGINES.find((e) => e.id === this.opponentId);
    const botLabel =
      this.opponentKind === 'stockfish'
        ? `Stockfish 19 (${preset.shortLabel})`
        : `${engineMeta?.name ?? 'Ashlok Bot'}`;
    return {
      whiteName: this.gameState.playerColor === 'white' ? 'You' : botLabel,
      blackName: this.gameState.playerColor === 'black' ? 'You' : botLabel,
    };
  }

  private computeDisplayPosition(): { fen: string; lastMove?: string } {
    if (this.opponentKind === 'online' && this.mpState.roomId) {
      const len = this.mpState.movesUci.length;
      return { fen: this.mpState.fen, lastMove: len > 0 ? this.mpState.movesUci[len - 1] : undefined };
    }
    if (this.replayPlyIndex === null || this.replayPlyIndex >= this.gameState.movesUci.length) {
      return {
        fen: this.gameState.fen,
        lastMove: this.gameState.movesUci[this.gameState.movesUci.length - 1],
      };
    }
    const setup = parseFen(this.gameState.initialFen);
    if (setup.isErr) return { fen: this.gameState.fen };
    const pos = Chess.fromSetup(setup.value).unwrap();
    let last: string | undefined;
    for (let i = 0; i < this.replayPlyIndex; i++) {
      const u = this.gameState.movesUci[i];
      const m = parseUci(u);
      if (m && pos.isLegal(m)) {
        pos.play(m);
        last = u;
      }
    }
    return { fen: makeFen(pos.toSetup()), lastMove: last };
  }

  private renderMpChat(): void {
    if (!this.mpChatLogEl) return;
    const visible = this.mpState.chatMessages.filter((m) => !this.blockedIds.has(m.senderName));
    this.mpChatLogEl.innerHTML =
      visible.length === 0
        ? '<div class="muted-note">No messages yet.</div>'
        : visible
            .map(
              (m) =>
                `<div class="mp-chat-line"><strong>${escapeHtml(m.senderName)}:</strong> ${escapeHtml(m.text)}</div>`
            )
            .join('');
    this.mpChatLogEl.scrollTop = this.mpChatLogEl.scrollHeight;
  }

  private renderHistoryList(): void {
    if (!this.historyListEl) return;
    if (this.savedHistory.length === 0) {
      this.historyListEl.innerHTML =
        '<div class="empty-hint">No saved Play games yet. Tap Save during or after a game.</div>';
      return;
    }
    this.historyListEl.innerHTML = this.savedHistory
      .slice(0, 10)
      .map(
        (h) => `
        <div class="saved-game-item">
          <div>
            <strong>${escapeHtml(h.title)}</strong>
            <div class="muted-note">${escapeHtml(h.timeControlLabel)} · ${h.movesSan.length} plies · ${escapeHtml(h.result)} (${escapeHtml(h.reason)})</div>
          </div>
          <div class="saved-game-actions">
            <button type="button" class="pill-btn accent compact-btn" data-hist-resume="${escapeHtml(h.id)}">Load</button>
            <button type="button" class="pill-btn danger-outline compact-btn" data-hist-del="${escapeHtml(h.id)}">✕</button>
          </div>
        </div>`
      )
      .join('');

    this.historyListEl.querySelectorAll<HTMLButtonElement>('[data-hist-resume]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = this.savedHistory.find((i) => i.id === btn.dataset.histResume);
        if (item) this.resumeSavedEntry(item);
      });
    });
    this.historyListEl.querySelectorAll<HTMLButtonElement>('[data-hist-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.histDel;
        if (id) {
          void deletePlayHistoryEntryFromDb(id).then(() => this.refreshHistoryList());
        }
      });
    });
  }

  private syncUi(): void {
    const orientation = this.getEffectiveOrientation();
    const { fen: displayFen, lastMove } = this.computeDisplayPosition();
    const isOnline = this.opponentKind === 'online' || this.mpState.status === 'in_game';

    let interactiveColor: Side | 'both' | 'none' = 'none';
    if (this.replayPlyIndex === null) {
      if (isOnline) {
        interactiveColor =
          this.mpState.status === 'in_game' && this.mpState.playerColor
            ? this.mpState.playerColor
            : 'none';
      } else if (this.opponentKind === 'pass_and_play') {
        interactiveColor = this.gameState.status === 'active' ? 'both' : 'none';
      } else {
        interactiveColor =
          this.gameState.status === 'active' && !this.engineThinking
            ? this.gameState.playerColor
            : 'none';
      }
    }

    const arrows = this.hintArrow ? [this.hintArrow] : [];
    this.board.setPosition({
      fen: displayFen,
      lastMoveUci: lastMove,
      orientation,
      interactiveColor,
      arrows,
    });

    this.evalBarEl.classList.toggle('flipped', orientation === 'black');
    this.evalBarEl.classList.toggle('hidden', !this.showLiveEval || isOnline);
    const pct = evalToWhiteBarPercent(this.liveEval);
    this.evalFillEl.style.height = `${pct}%`;
    this.evalScoreEl.textContent = formatEvalShort(this.liveEval);

    const preset = PLAY_STRENGTH_PRESETS[this.gameState.strengthPreset] ?? PLAY_STRENGTH_PRESETS.max;
    const engineMeta = EVALUATED_ENGINES.find((e) => e.id === this.opponentId);
    const oppBadge = this.root.querySelector<HTMLElement>('#play-opp-badge');
    const oppNameEl = this.root.querySelector<HTMLElement>('#play-opp-name');
    if (this.opponentKind === 'pass_and_play') {
      if (oppBadge) oppBadge.textContent = '2P';
      if (oppNameEl) oppNameEl.textContent = 'Pass & Play (Offline 2P)';
      this.specLabelEl.textContent = `${this.timeControl.label} · Over-the-board`;
    } else if (isOnline) {
      if (oppBadge) oppBadge.textContent = 'WS';
      if (oppNameEl) oppNameEl.textContent = 'Online Multiplayer';
      this.specLabelEl.textContent = `${this.timeControl.label} · ${this.mpState.rated ? 'Rated' : 'Casual'}`;
    } else if (this.opponentKind === 'bot') {
      if (oppBadge) oppBadge.textContent = 'BOT';
      if (oppNameEl) oppNameEl.textContent = engineMeta?.name ?? 'UCI Bot';
      this.specLabelEl.textContent = `${this.timeControl.label} · ${engineMeta?.estimatedElo ?? 1500} Elo UCI`;
    } else {
      if (oppBadge) oppBadge.textContent = 'SF19';
      if (oppNameEl) oppNameEl.textContent = 'Stockfish 19 Engine';
      this.specLabelEl.textContent = `${this.timeControl.label} · ${preset.specText}`;
    }

    const topSide: Side = orientation === 'white' ? 'black' : 'white';
    const bottomSide: Side = orientation;
    const setup = parseFen(displayFen);
    const turn: Side = setup.isOk ? setup.value.turn : 'white';
    const { whiteName, blackName } = this.getPlayerLabels();
    const labelForSide = (s: Side) => (s === 'white' ? whiteName : blackName);
    const showClock = this.timeControl.category !== 'unlimited' || isOnline;

    this.topStripEl.innerHTML = `
      <div class="strip-player">
        <span class="side-piece-dot ${topSide}"></span>
        <span class="strip-name">${escapeHtml(labelForSide(topSide))}</span>
        ${turn === topSide ? '<span class="turn-dot"></span>' : ''}
      </div>
      <div class="strip-right-group">
        <div class="strip-material">${renderCapturedStripHtml(displayFen, topSide)}</div>
        ${showClock ? `<span class="clock-pill ${turn === topSide ? 'active' : ''}" data-clock-side="${topSide}">${formatClockMs(this.getDisplayedClockMs(topSide))}</span>` : ''}
      </div>
    `;

    this.bottomStripEl.innerHTML = `
      <div class="strip-player">
        <span class="side-piece-dot ${bottomSide}"></span>
        <span class="strip-name">${escapeHtml(labelForSide(bottomSide))}</span>
        ${turn === bottomSide ? '<span class="turn-dot"></span>' : ''}
      </div>
      <div class="strip-right-group">
        <div class="strip-material">${renderCapturedStripHtml(displayFen, bottomSide)}</div>
        ${showClock ? `<span class="clock-pill ${turn === bottomSide ? 'active' : ''}" data-clock-side="${bottomSide}">${formatClockMs(this.getDisplayedClockMs(bottomSide))}</span>` : ''}
      </div>
    `;

    // Online draw offer banner
    if (
      isOnline &&
      this.mpState.status === 'in_game' &&
      this.mpState.drawOfferedBy &&
      this.mpState.drawOfferedBy !== this.mpState.playerColor
    ) {
      this.mpDrawBannerEl.classList.remove('hidden');
      this.mpDrawBannerEl.innerHTML = `
        <span>Opponent offered a draw.</span>
        <button type="button" class="pill-btn gold compact-btn" id="mp-accept-draw-btn">Accept</button>
        <button type="button" class="pill-btn ghost compact-btn" id="mp-decline-draw-btn">Decline</button>
      `;
      this.mpDrawBannerEl
        .querySelector('#mp-accept-draw-btn')
        ?.addEventListener('click', () => this.multiplayer.acceptDraw());
      this.mpDrawBannerEl
        .querySelector('#mp-decline-draw-btn')
        ?.addEventListener('click', () => this.multiplayer.declineDraw());
    } else {
      this.mpDrawBannerEl.classList.add('hidden');
    }

    this.playWhiteBtn.classList.toggle('gold', this.gameState.playerColor === 'white');
    this.playBlackBtn.classList.toggle('gold', this.gameState.playerColor === 'black');
    this.undoBtn.disabled = isOnline || this.gameState.movesUci.length === 0;
    this.hintBtn.disabled =
      isOnline || this.gameState.status !== 'active' || this.engineThinking || this.hintLoading;
    this.resignBtn.disabled = isOnline
      ? this.mpState.status !== 'in_game'
      : this.gameState.status !== 'active';
    this.drawBtn.disabled = isOnline
      ? this.mpState.status !== 'in_game'
      : this.gameState.status !== 'active';

    if (isOnline) {
      if (this.mpState.status === 'ended') {
        this.statusBannerEl.textContent = `Online Game Ended — ${this.mpState.resultText}`;
        this.statusBannerEl.className = 'play-status-banner finished';
      } else if (this.mpState.status === 'in_game') {
        const myTurn = turn === this.mpState.playerColor;
        this.statusBannerEl.textContent = myTurn
          ? `Your move (${this.mpState.playerColor})`
          : `Waiting for ${turn === 'white' ? this.mpState.whiteName : this.mpState.blackName}…`;
        this.statusBannerEl.className = 'play-status-banner';
      } else {
        this.statusBannerEl.textContent = this.mpState.lastError || `Online status: ${this.mpState.status}`;
        this.statusBannerEl.className = 'play-status-banner thinking';
      }
    } else if (this.gameState.status !== 'active') {
      const winner =
        this.gameState.status === 'white_win'
          ? 'White wins'
          : this.gameState.status === 'black_win'
            ? 'Black wins'
            : 'Draw';
      this.statusBannerEl.textContent = `${winner} — ${this.gameState.reason}`;
      this.statusBannerEl.className = 'play-status-banner finished';
    } else if (this.replayPlyIndex !== null) {
      this.statusBannerEl.textContent = `Replaying move ${this.replayPlyIndex}/${this.gameState.movesSan.length} (tap Live to resume)`;
      this.statusBannerEl.className = 'play-status-banner hint-active';
    } else if (this.hintBannerText) {
      this.statusBannerEl.textContent = this.hintBannerText;
      this.statusBannerEl.className = 'play-status-banner hint-active';
    } else if (this.engineThinking) {
      this.statusBannerEl.textContent = `${oppNameEl?.textContent || 'Engine'} is thinking…`;
      this.statusBannerEl.className = 'play-status-banner thinking';
    } else {
      this.statusBannerEl.textContent =
        this.opponentKind === 'pass_and_play'
          ? `${turn === 'white' ? 'White' : 'Black'} to move (Pass & Play)`
          : `Your move (${this.gameState.playerColor === 'white' ? 'White' : 'Black'})`;
      this.statusBannerEl.className = 'play-status-banner';
    }

    const movesSource = isOnline ? this.mpState.movesSan : this.gameState.movesSan;
    if (movesSource.length === 0) {
      this.movesListEl.innerHTML =
        '<div class="empty-hint">Make a move on the board to begin playing.</div>';
    } else {
      const activeIdx = this.replayPlyIndex !== null ? this.replayPlyIndex - 1 : movesSource.length - 1;
      const pairs: string[] = [];
      for (let i = 0; i < movesSource.length; i += 2) {
        const num = Math.floor(i / 2) + 1;
        const w = movesSource[i];
        const b = movesSource[i + 1] ?? '';
        pairs.push(
          `<div class="play-move-pair">
             <span class="mv-num">${num}.</span>
             <span class="${i === activeIdx ? 'play-last-mv' : ''}" data-jump-ply="${i + 1}">${escapeHtml(w)}</span>
             <span class="${i + 1 === activeIdx ? 'play-last-mv' : ''}" data-jump-ply="${i + 2}">${escapeHtml(b)}</span>
           </div>`
        );
      }
      this.movesListEl.innerHTML = pairs.join('');
      if (!isOnline) {
        this.movesListEl.querySelectorAll<HTMLElement>('[data-jump-ply]').forEach((el) => {
          el.addEventListener('click', () => {
            const p = Number(el.dataset.jumpPly);
            if (p > 0 && p <= this.gameState.movesSan.length) {
              this.replayPlyIndex = p === this.gameState.movesSan.length ? null : p;
              this.syncUi();
            }
          });
        });
      }
    }

    this.renderHistoryList();
  }
}
