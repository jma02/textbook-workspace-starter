CREATE TABLE IF NOT EXISTS github_app_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  owner_user_id TEXT NOT NULL,
  owner_github_id TEXT NOT NULL,
  app_slug TEXT NOT NULL,
  client_id TEXT NOT NULL,
  encrypted_client_secret TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS github_user_connections (
  user_id TEXT PRIMARY KEY,
  github_user_id TEXT NOT NULL,
  github_login TEXT NOT NULL,
  encrypted_access_token TEXT NOT NULL,
  encrypted_refresh_token TEXT,
  access_expires_at INTEGER,
  refresh_expires_at INTEGER,
  selected_repo TEXT,
  selected_branch TEXT,
  autosave_enabled INTEGER NOT NULL DEFAULT 0 CHECK (autosave_enabled IN (0, 1)),
  consented_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS github_oauth_states (
  state_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  flow TEXT NOT NULL CHECK (flow IN ('setup', 'oauth')),
  encrypted_code_verifier TEXT,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_github_oauth_states_expiry
  ON github_oauth_states (expires_at);
