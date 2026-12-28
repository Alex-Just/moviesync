CREATE TABLE accounts (
  user_id TEXT PRIMARY KEY,
  active_upload_id TEXT,
  criteria TEXT NOT NULL DEFAULT '',
  criteria_updated_at TEXT,
  last_sync_at TEXT,
  sync_consent_at TEXT,
  consent_version INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE uploads (
  user_id TEXT NOT NULL,
  upload_id TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  expected_recommendations INTEGER NOT NULL,
  expected_ratings INTEGER NOT NULL,
  expected_skips INTEGER NOT NULL,
  generated_at TEXT NOT NULL,
  meta_json TEXT NOT NULL,
  profile_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  committed_at TEXT,
  PRIMARY KEY (user_id, upload_id)
);

CREATE TABLE user_titles (
  user_id TEXT NOT NULL,
  upload_id TEXT NOT NULL,
  id TEXT NOT NULL,
  imdb_id TEXT,
  title TEXT NOT NULL,
  original_title TEXT,
  year INTEGER,
  kind TEXT NOT NULL,
  genres TEXT NOT NULL,
  plot TEXT NOT NULL,
  poster_url TEXT,
  runtime INTEGER,
  PRIMARY KEY (user_id, upload_id, id),
  FOREIGN KEY (user_id, upload_id) REFERENCES uploads(user_id, upload_id) ON DELETE CASCADE
);

CREATE TABLE user_ratings (
  user_id TEXT NOT NULL,
  upload_id TEXT NOT NULL,
  title_id TEXT NOT NULL,
  site TEXT NOT NULL,
  raw_value TEXT NOT NULL,
  normalized REAL NOT NULL,
  observed_at TEXT NOT NULL,
  PRIMARY KEY (user_id, upload_id, title_id, site),
  FOREIGN KEY (user_id, upload_id) REFERENCES uploads(user_id, upload_id) ON DELETE CASCADE
);

CREATE TABLE user_recommendations (
  user_id TEXT NOT NULL,
  upload_id TEXT NOT NULL,
  title_id TEXT NOT NULL,
  rank_score REAL NOT NULL,
  score REAL NOT NULL,
  base_score REAL NOT NULL,
  quality REAL,
  source_count INTEGER NOT NULL,
  site_mask INTEGER NOT NULL,
  genres_text TEXT NOT NULL,
  signals TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, upload_id, title_id),
  FOREIGN KEY (user_id, upload_id) REFERENCES uploads(user_id, upload_id) ON DELETE CASCADE
);

CREATE TABLE upload_skips (
  user_id TEXT NOT NULL,
  upload_id TEXT NOT NULL,
  title_id TEXT NOT NULL,
  skipped_at TEXT NOT NULL,
  PRIMARY KEY (user_id, upload_id, title_id),
  FOREIGN KEY (user_id, upload_id) REFERENCES uploads(user_id, upload_id) ON DELETE CASCADE
);

CREATE TABLE user_skips (
  user_id TEXT NOT NULL,
  title_id TEXT NOT NULL,
  skipped_at TEXT NOT NULL,
  PRIMARY KEY (user_id, title_id)
);

CREATE TABLE sync_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,
  label TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT
);

CREATE INDEX idx_user_recs_rank
  ON user_recommendations(user_id, upload_id, rank_score DESC);

CREATE INDEX idx_sync_tokens_user
  ON sync_tokens(user_id);
