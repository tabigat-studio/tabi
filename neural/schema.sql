-- Tabi Neural Core metadata schema (EU D1 database).
-- Large audio and model artifacts must live in object storage, not D1.
CREATE TABLE IF NOT EXISTS neural_corpora (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, language TEXT NOT NULL,
  license TEXT NOT NULL, source_description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','approved','rejected','archived')),
  utterance_count INTEGER NOT NULL DEFAULT 0, total_duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS neural_speakers (
  id TEXT PRIMARY KEY, display_label TEXT NOT NULL,
  consent_status TEXT NOT NULL CHECK(consent_status IN ('pending','granted','revoked')),
  consent_scope TEXT NOT NULL, consent_record_ref TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS neural_utterances (
  id TEXT PRIMARY KEY, corpus_id TEXT NOT NULL REFERENCES neural_corpora(id) ON DELETE RESTRICT,
  speaker_id TEXT NOT NULL REFERENCES neural_speakers(id) ON DELETE RESTRICT,
  language TEXT NOT NULL, transcript TEXT NOT NULL, audio_object_key TEXT, audio_sha256 TEXT,
  duration_ms INTEGER, split TEXT NOT NULL DEFAULT 'unassigned'
    CHECK(split IN ('unassigned','train','validation','test')),
  review_status TEXT NOT NULL DEFAULT 'pending'
    CHECK(review_status IN ('pending','approved','rejected')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_neural_utterances_corpus ON neural_utterances(corpus_id);
CREATE INDEX IF NOT EXISTS idx_neural_utterances_split ON neural_utterances(split, review_status);
CREATE TABLE IF NOT EXISTS neural_training_runs (
  id TEXT PRIMARY KEY, model_family TEXT NOT NULL, architecture_version TEXT NOT NULL,
  config_json TEXT NOT NULL, corpus_manifest_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK(status IN ('queued','running','succeeded','failed','cancelled')),
  compute_backend TEXT NOT NULL, started_at TEXT, finished_at TEXT,
  metrics_json TEXT, logs_ref TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS neural_model_versions (
  id TEXT PRIMARY KEY, version_label TEXT NOT NULL UNIQUE,
  parent_version_id TEXT REFERENCES neural_model_versions(id),
  model_family TEXT NOT NULL, architecture_version TEXT NOT NULL,
  tokenizer_artifact_key TEXT, weights_artifact_key TEXT, config_json TEXT NOT NULL,
  training_run_id TEXT REFERENCES neural_training_runs(id),
  status TEXT NOT NULL DEFAULT 'experimental'
    CHECK(status IN ('experimental','evaluating','approved','retired')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS neural_evaluations (
  id TEXT PRIMARY KEY, model_version_id TEXT NOT NULL REFERENCES neural_model_versions(id),
  suite_name TEXT NOT NULL, dataset_version TEXT NOT NULL, metrics_json TEXT NOT NULL,
  evaluator_notes TEXT, passed INTEGER NOT NULL DEFAULT 0 CHECK(passed IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_neural_eval_model ON neural_evaluations(model_version_id, created_at);
CREATE TABLE IF NOT EXISTS neural_tokenizer_versions (
  id TEXT PRIMARY KEY, version_label TEXT NOT NULL UNIQUE, algorithm TEXT NOT NULL,
  vocab_size INTEGER NOT NULL, artifact_key TEXT, training_corpus_version TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'experimental'
    CHECK(status IN ('experimental','approved','retired')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
