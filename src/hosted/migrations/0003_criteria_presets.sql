ALTER TABLE accounts ADD COLUMN active_preset_id TEXT;

CREATE TABLE criteria_presets (
  user_id TEXT NOT NULL,
  preset_id TEXT NOT NULL,
  name TEXT NOT NULL,
  criteria TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, preset_id)
);

CREATE UNIQUE INDEX idx_criteria_presets_name
  ON criteria_presets(user_id, name COLLATE NOCASE);

CREATE INDEX idx_criteria_presets_user
  ON criteria_presets(user_id, created_at, preset_id);
