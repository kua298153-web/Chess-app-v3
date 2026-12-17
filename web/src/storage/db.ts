import type {
  CachedPositionAnalysis,
  PlayGameRecord,
  PlayHistoryEntry,
  PuzzleProgressRecord,
  StoredGame,
  StudyRecord,
} from '../types/chess.ts';

const DB_NAME = 'ashlok_chess_db';
const DB_VERSION = 3;
const GAMES_STORE = 'games';
const PLAY_STORE = 'play_state';
const ANALYSIS_CACHE_STORE = 'analysis_cache';
const PLAY_HISTORY_STORE = 'play_history';
const PUZZLES_STORE = 'puzzles_progress';
const STUDIES_STORE = 'studies';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(GAMES_STORE)) {
        const store = db.createObjectStore(GAMES_STORE, { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(PLAY_STORE)) {
        db.createObjectStore(PLAY_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(ANALYSIS_CACHE_STORE)) {
        const cacheStore = db.createObjectStore(ANALYSIS_CACHE_STORE, { keyPath: 'cacheKey' });
        cacheStore.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(PLAY_HISTORY_STORE)) {
        const histStore = db.createObjectStore(PLAY_HISTORY_STORE, { keyPath: 'id' });
        histStore.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(PUZZLES_STORE)) {
        db.createObjectStore(PUZZLES_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STUDIES_STORE)) {
        const studyStore = db.createObjectStore(STUDIES_STORE, { keyPath: 'id' });
        studyStore.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveGameToDb(game: StoredGame): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(GAMES_STORE, 'readwrite');
    tx.objectStore(GAMES_STORE).put(game);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadAllGamesFromDb(): Promise<StoredGame[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(GAMES_STORE, 'readonly');
    const req = tx.objectStore(GAMES_STORE).getAll();
    req.onsuccess = () => {
      const games = (req.result as StoredGame[]) ?? [];
      games.sort((a, b) => b.updatedAt - a.updatedAt);
      resolve(games);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteGameFromDb(id: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(GAMES_STORE, 'readwrite');
    tx.objectStore(GAMES_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function savePlayStateToDb(record: PlayGameRecord): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(PLAY_STORE, 'readwrite');
    tx.objectStore(PLAY_STORE).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadPlayStateFromDb(): Promise<PlayGameRecord | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(PLAY_STORE, 'readonly');
    const req = tx.objectStore(PLAY_STORE).get('current_play_game');
    req.onsuccess = () => resolve((req.result as PlayGameRecord) ?? null);
    req.onerror = () => reject(req.error);
  });
}

export async function savePlayHistoryEntryToDb(entry: PlayHistoryEntry): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(PLAY_HISTORY_STORE, 'readwrite');
    tx.objectStore(PLAY_HISTORY_STORE).put(entry);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadPlayHistoryFromDb(): Promise<PlayHistoryEntry[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(PLAY_HISTORY_STORE, 'readonly');
    const req = tx.objectStore(PLAY_HISTORY_STORE).getAll();
    req.onsuccess = () => {
      const items = (req.result as PlayHistoryEntry[]) ?? [];
      items.sort((a, b) => b.updatedAt - a.updatedAt);
      resolve(items);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deletePlayHistoryEntryFromDb(id: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(PLAY_HISTORY_STORE, 'readwrite');
    tx.objectStore(PLAY_HISTORY_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadPuzzleProgressFromDb(): Promise<PuzzleProgressRecord | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(PUZZLES_STORE, 'readonly');
    const req = tx.objectStore(PUZZLES_STORE).get('puzzle_progress');
    req.onsuccess = () => resolve((req.result as PuzzleProgressRecord) ?? null);
    req.onerror = () => reject(req.error);
  });
}

export async function savePuzzleProgressToDb(progress: PuzzleProgressRecord): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(PUZZLES_STORE, 'readwrite');
    tx.objectStore(PUZZLES_STORE).put(progress);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadStudiesFromDb(): Promise<StudyRecord[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STUDIES_STORE, 'readonly');
    const req = tx.objectStore(STUDIES_STORE).getAll();
    req.onsuccess = () => {
      const items = (req.result as StudyRecord[]) ?? [];
      items.sort((a, b) => b.updatedAt - a.updatedAt);
      resolve(items);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function saveStudyToDb(study: StudyRecord): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STUDIES_STORE, 'readwrite');
    tx.objectStore(STUDIES_STORE).put(study);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteStudyFromDb(id: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STUDIES_STORE, 'readwrite');
    tx.objectStore(STUDIES_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadAnalysisCacheEntries(): Promise<CachedPositionAnalysis[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(ANALYSIS_CACHE_STORE, 'readonly');
    const req = tx.objectStore(ANALYSIS_CACHE_STORE).getAll();
    req.onsuccess = () => resolve((req.result as CachedPositionAnalysis[]) ?? []);
    req.onerror = () => reject(req.error);
  });
}

export async function putAnalysisCacheEntry(entry: CachedPositionAnalysis): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(ANALYSIS_CACHE_STORE, 'readwrite');
    tx.objectStore(ANALYSIS_CACHE_STORE).put(entry);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearAnalysisCacheDb(): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(ANALYSIS_CACHE_STORE, 'readwrite');
    tx.objectStore(ANALYSIS_CACHE_STORE).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
