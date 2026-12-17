CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  username_lower TEXT NOT NULL UNIQUE,
  email TEXT,
  password_hash TEXT NOT NULL,
  bullet_rating INTEGER NOT NULL DEFAULT 1500,
  blitz_rating INTEGER NOT NULL DEFAULT 1500,
  rapid_rating INTEGER NOT NULL DEFAULT 1500,
  classical_rating INTEGER NOT NULL DEFAULT 1500,
  puzzle_rating INTEGER NOT NULL DEFAULT 1200,
  games_played INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0,
  draws INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS friendships (
  id TEXT PRIMARY KEY,
  requester_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  addressee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'blocked')),
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  UNIQUE(requester_id, addressee_id)
);

CREATE TABLE IF NOT EXISTS online_games (
  id TEXT PRIMARY KEY,
  room_code TEXT NOT NULL,
  white_id TEXT NOT NULL,
  white_name TEXT NOT NULL,
  black_id TEXT NOT NULL,
  black_name TEXT NOT NULL,
  rated BOOLEAN NOT NULL DEFAULT FALSE,
  time_control_json TEXT NOT NULL,
  initial_fen TEXT NOT NULL,
  final_fen TEXT NOT NULL,
  moves_json TEXT NOT NULL,
  pgn TEXT NOT NULL,
  result TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  ended_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_studies (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  study_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, study_id)
);

CREATE TABLE IF NOT EXISTS tournaments (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  time_control_label TEXT NOT NULL,
  category TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('upcoming', 'running', 'finished')),
  starts_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS tournament_participants (
  tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at BIGINT NOT NULL,
  PRIMARY KEY (tournament_id, user_id)
);

CREATE TABLE IF NOT EXISTS user_reports (
  id TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_username TEXT NOT NULL,
  reason TEXT NOT NULL,
  blocked BOOLEAN NOT NULL DEFAULT FALSE,
  created_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_online_games_players ON online_games(white_id, black_id);
CREATE INDEX IF NOT EXISTS idx_users_blitz ON users(blitz_rating DESC);
