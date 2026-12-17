import { preferencesStore } from '../storage/preferences.ts';
import type {
  AuthUser,
  FriendRecord,
  LeaderboardEntry,
  PlayHistoryEntry,
  StudyRecord,
  TournamentSummary,
} from '../types/chess.ts';

export class BackendClient {
  private getBaseUrl(): string {
    return preferencesStore.get().backendUrl.trim().replace(/\/+$/, '');
  }

  private getToken(): string | null {
    return preferencesStore.get().authToken;
  }

  isConfigured(): boolean {
    const base = this.getBaseUrl();
    return base.startsWith('https://') || base.startsWith('http://');
  }

  getWebSocketUrl(): string {
    const base = this.getBaseUrl();
    if (!base) return '';
    if (base.startsWith('https://')) return `${base.replace('https://', 'wss://')}/ws`;
    if (base.startsWith('http://')) return `${base.replace('http://', 'ws://')}/ws`;
    return '';
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const base = this.getBaseUrl();
    if (!base) {
      throw new Error('Backend server URL is not configured in Profile settings.');
    }
    const headers = new Headers(init.headers);
    if (init.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    const token = this.getToken();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }

    const resp = await fetch(`${base}${path}`, {
      ...init,
      headers,
      signal: AbortSignal.timeout(10000),
    });

    const text = await resp.text();
    let json: unknown = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      // keep raw
    }
    if (!resp.ok) {
      const msg =
        typeof json === 'object' && json && 'error' in json
          ? String((json as { error: unknown }).error)
          : `HTTP ${resp.status}`;
      throw new Error(msg);
    }
    return json as T;
  }

  async register(username: string, password: string, email?: string): Promise<AuthUser> {
    const res = await this.request<{ token: string; user: AuthUser }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username, password, email }),
    });
    preferencesStore.update({ authToken: res.token, authUser: res.user });
    return res.user;
  }

  async login(username: string, password: string): Promise<AuthUser> {
    const res = await this.request<{ token: string; user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    preferencesStore.update({ authToken: res.token, authUser: res.user });
    return res.user;
  }

  async refreshMe(): Promise<AuthUser> {
    const res = await this.request<{ user: AuthUser }>('/api/auth/me');
    preferencesStore.update({ authUser: res.user });
    return res.user;
  }

  logout(): void {
    preferencesStore.update({ authToken: null, authUser: null });
  }

  async getLeaderboard(category = 'blitz'): Promise<LeaderboardEntry[]> {
    const res = await this.request<{ entries: LeaderboardEntry[] }>(
      `/api/leaderboard?category=${encodeURIComponent(category)}`
    );
    return res.entries;
  }

  async getFriends(): Promise<FriendRecord[]> {
    const res = await this.request<{ friends: FriendRecord[] }>('/api/friends');
    return res.friends;
  }

  async sendFriendRequest(username: string): Promise<void> {
    await this.request('/api/friends/request', {
      method: 'POST',
      body: JSON.stringify({ username }),
    });
  }

  async respondFriendRequest(friendId: string, action: 'accept' | 'decline' | 'block'): Promise<void> {
    await this.request('/api/friends/respond', {
      method: 'POST',
      body: JSON.stringify({ friendId, action }),
    });
  }

  async getTournaments(): Promise<TournamentSummary[]> {
    const res = await this.request<{ tournaments: TournamentSummary[] }>('/api/tournaments');
    return res.tournaments;
  }

  async joinTournament(id: string): Promise<void> {
    await this.request(`/api/tournaments/${encodeURIComponent(id)}/join`, {
      method: 'POST',
    });
  }

  async getRemoteGames(): Promise<PlayHistoryEntry[]> {
    const res = await this.request<{ games: PlayHistoryEntry[] }>('/api/games');
    return res.games;
  }

  async syncStudiesSafely(localStudies: StudyRecord[]): Promise<{
    syncedCount: number;
    merged: StudyRecord[];
  }> {
    // Non-destructive sync: uploads local studies and merges remote studies by newest updatedAt
    const res = await this.request<{ studies: StudyRecord[] }>('/api/studies/sync', {
      method: 'POST',
      body: JSON.stringify({ studies: localStudies }),
    });
    return { syncedCount: res.studies.length, merged: res.studies };
  }

  async reportOrBlockUser(targetUsername: string, reason: string, block = true): Promise<void> {
    await this.request('/api/reports', {
      method: 'POST',
      body: JSON.stringify({ targetUsername, reason, block }),
    });
  }
}

export const backendClient = new BackendClient();
