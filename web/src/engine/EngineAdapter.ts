import type { EngineLine, PlayStrengthPreset, Side } from '../types/chess.ts';
import { PLAY_STRENGTH_PRESETS } from '../storage/preferences.ts';
import type { EngineManager, FixedSearchResult } from './EngineManager.ts';
import { parseUciInfoLine, toEngineLine } from './uciParser.ts';
import { pvUciToSan } from './EngineManager.ts';
import { getAvailablePlayableEngines } from './engineCatalog.ts';

export interface PlayableMoveRequest {
  fen: string;
  preset: PlayStrengthPreset;
  signal?: AbortSignal;
}

export interface PlayableEngineAdapter {
  readonly id: string;
  readonly name: string;
  ensureReady(): Promise<void>;
  requestMove(req: PlayableMoveRequest): Promise<FixedSearchResult>;
  newGame(): Promise<void>;
  stop(): Promise<void>;
}

/**
 * Default Play opponent backed by Stockfish 19.0.2 WASM.
 * AnalysisSection always talks directly to EngineManager (Stockfish 19.0.2 only).
 */
export class StockfishPlayAdapter implements PlayableEngineAdapter {
  readonly id = 'stockfish-19';
  readonly name = 'Stockfish 19.0.2';
  private engine: EngineManager;

  constructor(engine: EngineManager) {
    this.engine = engine;
  }

  async ensureReady(): Promise<void> {
    await this.engine.ensureReady(false);
  }

  async requestMove(req: PlayableMoveRequest): Promise<FixedSearchResult> {
    const presetCfg = PLAY_STRENGTH_PRESETS[req.preset] ?? PLAY_STRENGTH_PRESETS.max;
    return this.engine.requestEngineMove(req.fen, {
      movetimeMs: presetCfg.movetimeMs,
      skillLevel: presetCfg.skillLevel,
      limitStrength: presetCfg.limitStrength,
      elo: presetCfg.elo,
      signal: req.signal,
    });
  }

  async newGame(): Promise<void> {
    await this.engine.newGame();
  }

  async stop(): Promise<void> {
    await this.engine.stopActiveSearch();
  }
}

/**
 * Modular UCI Web Worker adapter for verified compatible non-Stockfish Play bots.
 */
export class AshlokWorkerUciAdapter implements PlayableEngineAdapter {
  readonly id: string;
  readonly name: string;
  private personality: 'tactician' | 'positional';
  private worker: Worker | null = null;
  private listeners = new Set<(line: string) => void>();
  private initPromise: Promise<void> | null = null;

  constructor(id: string, name: string, personality: 'tactician' | 'positional') {
    this.id = id;
    this.name = name;
    this.personality = personality;
  }

  async ensureReady(): Promise<void> {
    if (this.worker) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      if (typeof Worker === 'undefined') {
        throw new Error('Web Workers unavailable for bot engine.');
      }
      const worker = new Worker(new URL('./ashlokBotWorker.ts', import.meta.url), {
        type: 'module',
      });
      worker.onmessage = (ev: MessageEvent) => {
        const text = typeof ev.data === 'string' ? ev.data : String(ev.data ?? '');
        for (const raw of text.split(/\r?\n/)) {
          const line = raw.trim();
          if (line) {
            for (const l of this.listeners) l(line);
          }
        }
      };
      this.worker = worker;
      await this.sendAndWait('uci', (l) => l === 'uciok');
      this.post(`setoption name Personality value ${this.personality}`);
      this.post('setoption name Depth value 3');
      await this.sendAndWait('isready', (l) => l === 'readyok');
    })();

    try {
      await this.initPromise;
    } catch (err) {
      this.initPromise = null;
      throw err;
    }
  }

  private post(cmd: string): void {
    this.worker?.postMessage(cmd);
  }

  private sendAndWait(cmd: string, pred: (line: string) => boolean, timeoutMs = 8000): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        this.listeners.delete(handler);
        reject(new Error(`Bot ${this.name} timed out on "${cmd}"`));
      }, timeoutMs);
      const handler = (line: string) => {
        if (pred(line)) {
          window.clearTimeout(timer);
          this.listeners.delete(handler);
          resolve();
        }
      };
      this.listeners.add(handler);
      this.post(cmd);
    });
  }

  async requestMove(req: PlayableMoveRequest): Promise<FixedSearchResult> {
    if (req.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    await this.ensureReady();
    if (req.signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    const side: Side = req.fen.trim().split(/\s+/)[1] === 'b' ? 'black' : 'white';
    const depth = req.preset === 'beginner_1000' ? 2 : req.preset === 'max' ? 4 : 3;
    const movetime = req.preset === 'beginner_1000' ? 350 : 850;
    const linesMap = new Map<number, EngineLine>();

    return await new Promise<FixedSearchResult>((resolve, reject) => {
      let done = false;
      const onAbort = () => {
        if (done) return;
        done = true;
        this.listeners.delete(handler);
        this.post('stop');
        reject(new DOMException('Aborted', 'AbortError'));
      };
      req.signal?.addEventListener('abort', onAbort, { once: true });

      const handler = (line: string) => {
        if (done) return;
        if (line.startsWith('info ')) {
          const parsed = parseUciInfoLine(line, side);
          if (parsed) {
            linesMap.set(parsed.multipv, toEngineLine(parsed, pvUciToSan(req.fen, parsed.pv, 6)));
          }
        } else if (line.startsWith('bestmove ')) {
          done = true;
          req.signal?.removeEventListener('abort', onAbort);
          this.listeners.delete(handler);
          const bestmove = line.split(/\s+/)[1] ?? '';
          const lines = Array.from(linesMap.values()).sort((a, b) => a.multipv - b.multipv);
          resolve({ bestmove, lines });
        }
      };

      this.listeners.add(handler);
      this.post(`setoption name Depth value ${depth}`);
      this.post(`position fen ${req.fen}`);
      this.post(`go depth ${depth} movetime ${movetime}`);
    });
  }

  async newGame(): Promise<void> {
    if (!this.worker) return;
    this.post('ucinewgame');
    await this.sendAndWait('isready', (l) => l === 'readyok');
  }

  async stop(): Promise<void> {
    if (!this.worker) return;
    this.post('stop');
  }
}

export class EngineAdapterRegistry {
  private adapters = new Map<string, PlayableEngineAdapter>();

  constructor(stockfishEngine: EngineManager) {
    this.adapters.set('stockfish-19', new StockfishPlayAdapter(stockfishEngine));
    this.adapters.set(
      'ashlok-tactician',
      new AshlokWorkerUciAdapter('ashlok-tactician', 'Ashlok Tactician (UCI)', 'tactician')
    );
    this.adapters.set(
      'ashlok-positional',
      new AshlokWorkerUciAdapter('ashlok-positional', 'Ashlok Club Positional (UCI)', 'positional')
    );
  }

  getAvailableOpponents() {
    return getAvailablePlayableEngines().filter((e) => this.adapters.has(e.id));
  }

  getAdapter(id: string): PlayableEngineAdapter {
    return this.adapters.get(id) ?? this.adapters.get('stockfish-19')!;
  }
}
