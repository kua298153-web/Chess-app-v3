export type RatingCategory = 'bullet' | 'blitz' | 'rapid' | 'classical' | 'puzzle';
export type Side = 'white' | 'black';

export interface TimeControlConfig {
  id: string;
  label: string;
  category: 'bullet' | 'blitz' | 'rapid' | 'classical' | 'unlimited' | 'custom';
  baseSeconds: number;
  incrementSeconds: number;
  delaySeconds: number;
  delayType: 'increment' | 'bronstein' | 'simple';
}

export interface UserRecord {
  id: string;
  username: string;
  usernameLower: string;
  email: string | null;
  passwordHash: string;
  ratings: {
    bullet: number;
    blitz: number;
    rapid: number;
    classical: number;
    puzzle: number;
  };
  gamesPlayed: number;
  wins: number;
  draws: number;
  losses: number;
  createdAt: number;
}

export interface PublicAuthUser {
  id: string;
  username: string;
  email?: string;
  ratings: {
    bullet: number;
    blitz: number;
    rapid: number;
    classical: number;
    puzzle: number;
  };
  gamesPlayed: number;
  wins: number;
  draws: number;
  losses: number;
}

export interface FriendRecord {
  id: string;
  userId: string;
  username: string;
  status: 'pending_incoming' | 'pending_outgoing' | 'accepted' | 'blocked';
  blitzRating: number;
  updatedAt: number;
}

export interface LeaderboardEntry {
  userId: string;
  username: string;
  rating: number;
  gamesPlayed: number;
  wins: number;
}

export interface TournamentSummary {
  id: string;
  name: string;
  timeControlLabel: string;
  category: 'bullet' | 'blitz' | 'rapid' | 'classical';
  status: 'upcoming' | 'running' | 'finished';
  startsAt: number;
  playerCount: number;
  joined: boolean;
}

export interface StoredOnlineGame {
  id: string;
  roomCode: string;
  whiteId: string;
  whiteName: string;
  blackId: string;
  blackName: string;
  rated: boolean;
  timeControl: TimeControlConfig;
  initialFen: string;
  finalFen: string;
  moves: Array<{ from: string; to: string; promotion?: 'q' | 'r' | 'b' | 'n'; san: string; seq: number }>;
  pgn: string;
  result: '1-0' | '0-1' | '1/2-1/2' | '*';
  reason: string;
  createdAt: number;
  endedAt: number;
}

export interface SyncedStudyPayload {
  id: string;
  updatedAt: number;
  [key: string]: unknown;
}

export interface ChatMessageItem {
  id: string;
  senderId: string;
  senderName: string;
  text: string;
  timestamp: number;
}
