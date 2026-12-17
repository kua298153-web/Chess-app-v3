import { Chess } from 'chessops/chess';
import { INITIAL_FEN, makeFen, parseFen } from 'chessops/fen';
import type { Color, Role } from 'chessops/types';
import { Board } from 'chessops/board';
import { parseSquare, makeSquare } from 'chessops/util';
import type { Side } from '../types/chess.ts';

export interface BoardEditorCallbacks {
  onApplyToPlay: (fen: string) => void;
  onSendToAnalysis: (fen: string) => void;
}

type BrushTool =
  | { kind: 'piece'; color: Color; role: Role }
  | { kind: 'erase' };

const PALETTE: Array<{ label: string; glyph: string; color: Color; role: Role }> = [
  { label: 'WK', glyph: '♔', color: 'white', role: 'king' },
  { label: 'WQ', glyph: '♕', color: 'white', role: 'queen' },
  { label: 'WR', glyph: '♖', color: 'white', role: 'rook' },
  { label: 'WB', glyph: '♗', color: 'white', role: 'bishop' },
  { label: 'WN', glyph: '♘', color: 'white', role: 'knight' },
  { label: 'WP', glyph: '♙', color: 'white', role: 'pawn' },
  { label: 'BK', glyph: '♚', color: 'black', role: 'king' },
  { label: 'BQ', glyph: '♛', color: 'black', role: 'queen' },
  { label: 'BR', glyph: '♜', color: 'black', role: 'rook' },
  { label: 'BB', glyph: '♝', color: 'black', role: 'bishop' },
  { label: 'BN', glyph: '♞', color: 'black', role: 'knight' },
  { label: 'BP', glyph: '♟', color: 'black', role: 'pawn' },
];

function glyphFor(color: Color, role: Role): string {
  return PALETTE.find((p) => p.color === color && p.role === role)?.glyph ?? '';
}

export class BoardEditorModal {
  private modalEl: HTMLElement;
  private callbacks: BoardEditorCallbacks;
  private board: Board = Board.default();
  private turn: Side = 'white';
  private castling = { K: true, Q: true, k: true, q: true };
  private flipped = false;
  private tool: BrushTool = { kind: 'piece', color: 'white', role: 'queen' };
  private errorMsg = '';

  constructor(hostRoot: HTMLElement, callbacks: BoardEditorCallbacks) {
    this.callbacks = callbacks;
    this.modalEl = document.createElement('div');
    this.modalEl.className = 'modal-backdrop hidden';
    this.modalEl.id = 'board-editor-modal';
    hostRoot.appendChild(this.modalEl);
  }

  open(fen: string): void {
    this.loadFenIntoEditor(fen);
    this.modalEl.classList.remove('hidden');
    this.render();
  }

  close(): void {
    this.modalEl.classList.add('hidden');
  }

  isOpen(): boolean {
    return !this.modalEl.classList.contains('hidden');
  }

  private loadFenIntoEditor(fen: string): void {
    const setupRes = parseFen(fen);
    if (setupRes.isOk) {
      const s = setupRes.value;
      this.board = s.board.clone();
      this.turn = s.turn;
      this.castling = {
        K: s.castlingRights.has(parseSquare('h1')!),
        Q: s.castlingRights.has(parseSquare('a1')!),
        k: s.castlingRights.has(parseSquare('h8')!),
        q: s.castlingRights.has(parseSquare('a8')!),
      };
      this.errorMsg = '';
    } else {
      this.errorMsg = 'Could not parse FEN; loaded starting board.';
      this.loadFenIntoEditor(INITIAL_FEN);
    }
  }

  private buildFenString(): string {
    const castlingParts: string[] = [];
    if (this.castling.K) castlingParts.push('K');
    if (this.castling.Q) castlingParts.push('Q');
    if (this.castling.k) castlingParts.push('k');
    if (this.castling.q) castlingParts.push('q');
    const castlingStr = castlingParts.length > 0 ? castlingParts.join('') : '-';

    const ranks: string[] = [];
    for (let r = 7; r >= 0; r--) {
      let row = '';
      let empty = 0;
      for (let f = 0; f < 8; f++) {
        const sq = r * 8 + f;
        const piece = this.board.get(sq);
        if (!piece) {
          empty++;
        } else {
          if (empty > 0) {
            row += String(empty);
            empty = 0;
          }
          const ch =
            piece.role === 'knight'
              ? 'n'
              : piece.role[0];
          row += piece.color === 'white' ? ch.toUpperCase() : ch.toLowerCase();
        }
      }
      if (empty > 0) row += String(empty);
      ranks.push(row);
    }

    return `${ranks.join('/')} ${this.turn === 'white' ? 'w' : 'b'} ${castlingStr} - 0 1`;
  }

  private validateCurrentFen(): { valid: boolean; fen: string; reason?: string } {
    const rawFen = this.buildFenString();
    const setupRes = parseFen(rawFen);
    if (setupRes.isErr) {
      return { valid: false, fen: rawFen, reason: 'Invalid board FEN structure.' };
    }
    const posRes = Chess.fromSetup(setupRes.value);
    if (posRes.isErr) {
      return { valid: false, fen: rawFen, reason: posRes.error.message };
    }
    return { valid: true, fen: makeFen(posRes.value.toSetup()) };
  }

  private render(): void {
    const validation = this.validateCurrentFen();
    const rankIndices = this.flipped ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0];
    const fileIndices = this.flipped ? [7, 6, 5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5, 6, 7];

    const squaresHtml: string[] = [];
    for (const r of rankIndices) {
      for (const f of fileIndices) {
        const sq = r * 8 + f;
        const sqName = makeSquare(sq);
        const isLight = (r + f) % 2 === 1;
        const piece = this.board.get(sq);
        const glyph = piece ? glyphFor(piece.color, piece.role) : '';
        const colorCls = piece ? (piece.color === 'white' ? 'w-piece' : 'b-piece') : '';
        squaresHtml.push(
          `<button type="button" class="editor-sq ${isLight ? 'light' : 'dark'} ${colorCls}" data-sq="${sq}" aria-label="Square ${sqName}">${glyph}</button>`
        );
      }
    }

    this.modalEl.innerHTML = `
      <div class="modal-card editor-modal-card">
        <div class="modal-title">Position Editor (Board Setup)</div>
        <div class="editor-palette">
          ${PALETTE.map((p) => {
            const active =
              this.tool.kind === 'piece' &&
              this.tool.color === p.color &&
              this.tool.role === p.role;
            return `<button type="button" class="editor-tool-btn ${active ? 'active' : ''}" data-tool-color="${p.color}" data-tool-role="${p.role}" aria-label="Place ${p.label}">${p.glyph}</button>`;
          }).join('')}
          <button type="button" class="editor-tool-btn erase ${this.tool.kind === 'erase' ? 'active' : ''}" id="editor-erase-btn" aria-label="Erase square">✕</button>
        </div>

        <div class="editor-board-grid">${squaresHtml.join('')}</div>

        <div class="editor-controls-row">
          <select id="editor-turn-select" class="ashlok-select compact">
            <option value="white" ${this.turn === 'white' ? 'selected' : ''}>White to move</option>
            <option value="black" ${this.turn === 'black' ? 'selected' : ''}>Black to move</option>
          </select>
          <label class="editor-chk"><input type="checkbox" id="ed-ck" ${this.castling.K ? 'checked' : ''} />K</label>
          <label class="editor-chk"><input type="checkbox" id="ed-cq" ${this.castling.Q ? 'checked' : ''} />Q</label>
          <label class="editor-chk"><input type="checkbox" id="ed-cbk" ${this.castling.k ? 'checked' : ''} />k</label>
          <label class="editor-chk"><input type="checkbox" id="ed-cbq" ${this.castling.q ? 'checked' : ''} />q</label>
          <button type="button" class="pill-btn ghost compact-btn" id="editor-flip-btn">Flip</button>
        </div>

        <div class="editor-presets-row">
          <button type="button" class="pill-btn ghost compact-btn" id="editor-startpos-btn">Start Pos</button>
          <button type="button" class="pill-btn ghost compact-btn" id="editor-clear-btn">Kings Only</button>
        </div>

        <div class="editor-fen-row">
          <input type="text" id="editor-fen-input" class="ashlok-input" value="${validation.fen}" />
          <button type="button" class="pill-btn accent compact-btn" id="editor-apply-fen-btn">Load</button>
        </div>

        ${
          this.errorMsg || !validation.valid
            ? `<div class="notice-bar">${this.errorMsg || validation.reason}</div>`
            : ''
        }

        <div class="modal-actions">
          <button type="button" class="pill-btn gold" id="editor-play-btn" ${!validation.valid ? 'disabled' : ''}>Play Position</button>
          <button type="button" class="pill-btn accent" id="editor-analyze-btn" ${!validation.valid ? 'disabled' : ''}>Analyze</button>
          <button type="button" class="pill-btn ghost" id="editor-close-btn">Close</button>
        </div>
      </div>
    `;

    this.modalEl.querySelectorAll<HTMLButtonElement>('[data-tool-role]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.tool = {
          kind: 'piece',
          color: btn.dataset.toolColor as Color,
          role: btn.dataset.toolRole as Role,
        };
        this.render();
      });
    });

    this.modalEl.querySelector('#editor-erase-btn')?.addEventListener('click', () => {
      this.tool = { kind: 'erase' };
      this.render();
    });

    this.modalEl.querySelectorAll<HTMLButtonElement>('[data-sq]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sq = Number(btn.dataset.sq);
        this.errorMsg = '';
        if (this.tool.kind === 'erase') {
          this.board.take(sq);
        } else {
          const existing = this.board.get(sq);
          if (existing && existing.color === this.tool.color && existing.role === this.tool.role) {
            this.board.take(sq);
          } else {
            this.board.set(sq, { color: this.tool.color, role: this.tool.role });
          }
        }
        this.render();
      });
    });

    this.modalEl.querySelector<HTMLSelectElement>('#editor-turn-select')?.addEventListener('change', (ev) => {
      this.turn = (ev.target as HTMLSelectElement).value as Side;
      this.render();
    });

    (['ed-ck', 'ed-cq', 'ed-cbk', 'ed-cbq'] as const).forEach((id, idx) => {
      const keys = ['K', 'Q', 'k', 'q'] as const;
      this.modalEl.querySelector<HTMLInputElement>(`#${id}`)?.addEventListener('change', (ev) => {
        this.castling[keys[idx]] = (ev.target as HTMLInputElement).checked;
        this.render();
      });
    });

    this.modalEl.querySelector('#editor-flip-btn')?.addEventListener('click', () => {
      this.flipped = !this.flipped;
      this.render();
    });

    this.modalEl.querySelector('#editor-startpos-btn')?.addEventListener('click', () => {
      this.loadFenIntoEditor(INITIAL_FEN);
      this.render();
    });

    this.modalEl.querySelector('#editor-clear-btn')?.addEventListener('click', () => {
      this.loadFenIntoEditor('4k3/8/8/8/8/8/8/4K3 w - - 0 1');
      this.render();
    });

    this.modalEl.querySelector('#editor-apply-fen-btn')?.addEventListener('click', () => {
      const val = this.modalEl.querySelector<HTMLInputElement>('#editor-fen-input')?.value ?? '';
      this.loadFenIntoEditor(val.trim());
      this.render();
    });

    this.modalEl.querySelector('#editor-play-btn')?.addEventListener('click', () => {
      const v = this.validateCurrentFen();
      if (v.valid) {
        this.close();
        this.callbacks.onApplyToPlay(v.fen);
      }
    });

    this.modalEl.querySelector('#editor-analyze-btn')?.addEventListener('click', () => {
      const v = this.validateCurrentFen();
      if (v.valid) {
        this.close();
        this.callbacks.onSendToAnalysis(v.fen);
      }
    });

    this.modalEl.querySelector('#editor-close-btn')?.addEventListener('click', () => this.close());
  }
}
