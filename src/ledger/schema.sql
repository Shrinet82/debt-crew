CREATE TABLE IF NOT EXISTS runs (
  run_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('night', 'chaos', 'test', 'demo')),
  started_utc TEXT NOT NULL,
  ended_utc TEXT
);

CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs (run_id),
  rule_key TEXT NOT NULL,
  file TEXT NOT NULL,
  issue_keys TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'claimed', 'kept', 'rejected', 'window_end')),
  base_sha TEXT,
  severity TEXT,
  bench_of TEXT,
  bench_label TEXT,
  bench_arm TEXT,
  plan_rank INTEGER
);

CREATE TABLE IF NOT EXISTS benchmark_items (
  item_id TEXT PRIMARY KEY,
  reserved_utc TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS benchmark_sets (
  item_id TEXT NOT NULL,
  set_name TEXT NOT NULL,
  reserved_utc TEXT NOT NULL,
  PRIMARY KEY (item_id, set_name)
);

CREATE TABLE IF NOT EXISTS steps (
  item_id TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  step TEXT NOT NULL,
  status TEXT NOT NULL
    CHECK (status IN ('pending', 'running', 'done', 'skipped', 'interrupted')),
  interrupted_count INTEGER NOT NULL DEFAULT 0,
  result TEXT,
  first_started_utc TEXT,
  finished_utc TEXT,
  PRIMARY KEY (item_id, attempt, step)
);

CREATE TABLE IF NOT EXISTS outcomes (
  item_id TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  verdict TEXT NOT NULL,
  reason_code TEXT,
  human_decision TEXT,
  run_id TEXT,
  rule_key TEXT,
  file TEXT,
  lines_changed INTEGER,
  diff TEXT,
  context TEXT,
  issue_messages TEXT,
  pr_number INTEGER,
  created_utc TEXT,
  decided_utc TEXT,
  detail_error TEXT,
  PRIMARY KEY (item_id, attempt)
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  ts_utc TEXT NOT NULL,
  run_id TEXT,
  type TEXT NOT NULL,
  item_id TEXT,
  attempt INTEGER,
  step TEXT,
  detail TEXT
);

CREATE TABLE IF NOT EXISTS lessons (
  id TEXT PRIMARY KEY,
  rule_key TEXT NOT NULL,
  reason_code TEXT NOT NULL,
  text TEXT NOT NULL,
  source_item_ids TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('candidate', 'promoted', 'retired')),
  created_utc TEXT,
  status_utc TEXT,
  status_note TEXT
);

CREATE TABLE IF NOT EXISTS fixer_state (
  run_id TEXT PRIMARY KEY,
  runs_used INTEGER NOT NULL DEFAULT 0,
  stopped_reason TEXT
);
