-- Prospect schema v33 - immutable application approval queue and browser handoff ledger.
-- No historical rows are backfilled. Existing package, claim, listing and stage history is
-- untouched; application execution has its own append-only history.

CREATE TABLE application_answer_revisions (
  id INTEGER PRIMARY KEY,
  question_key TEXT NOT NULL,
  question_text TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('personal','preference','qualification')),
  answer_value TEXT NOT NULL,
  review_status TEXT NOT NULL CHECK (review_status IN ('unreviewed','reviewed')),
  provenance_json TEXT NOT NULL,
  canonical_claim_id TEXT,
  canonical_safe_language TEXT,
  supersedes_revision_id INTEGER REFERENCES application_answer_revisions(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  reviewed_at TEXT
);
CREATE INDEX idx_application_answer_revisions_key
  ON application_answer_revisions(question_key, id DESC);

CREATE TABLE application_drafts (
  id INTEGER PRIMARY KEY,
  claim_id INTEGER NOT NULL REFERENCES claims(id),
  listing_id INTEGER NOT NULL REFERENCES listings(id),
  version INTEGER NOT NULL,
  supersedes_draft_id INTEGER REFERENCES application_drafts(id),
  employer TEXT NOT NULL,
  title TEXT NOT NULL,
  destination_url TEXT NOT NULL,
  destination_origin TEXT NOT NULL,
  listing_snapshot_generation INTEGER NOT NULL,
  listing_snapshot_hash TEXT NOT NULL,
  package_id INTEGER NOT NULL REFERENCES application_packages(id),
  package_review_receipt_json TEXT NOT NULL,
  package_review_receipt_sha256 TEXT NOT NULL,
  document_manifest_json TEXT NOT NULL,
  canonical_source_hash TEXT NOT NULL,
  answers_json TEXT NOT NULL,
  content_sha256 TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(claim_id, version)
);
CREATE INDEX idx_application_drafts_claim ON application_drafts(claim_id, version DESC);
CREATE INDEX idx_application_drafts_package ON application_drafts(package_id, id DESC);

CREATE TABLE application_draft_events (
  id INTEGER PRIMARY KEY,
  draft_id INTEGER NOT NULL REFERENCES application_drafts(id),
  kind TEXT NOT NULL CHECK (kind IN ('created','needs_review','approved','superseded','revoked')),
  occurred_at TEXT NOT NULL DEFAULT (datetime('now')),
  payload TEXT
);
CREATE INDEX idx_application_draft_events_draft ON application_draft_events(draft_id, id);

CREATE TABLE application_approvals (
  id INTEGER PRIMARY KEY,
  draft_id INTEGER NOT NULL REFERENCES application_drafts(id),
  content_sha256 TEXT NOT NULL,
  approved_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(draft_id, content_sha256)
);
CREATE INDEX idx_application_approvals_draft ON application_approvals(draft_id, id DESC);

CREATE TABLE application_approval_events (
  id INTEGER PRIMARY KEY,
  approval_id INTEGER NOT NULL REFERENCES application_approvals(id),
  kind TEXT NOT NULL CHECK (kind IN ('approved','revoked')),
  occurred_at TEXT NOT NULL DEFAULT (datetime('now')),
  payload TEXT
);
CREATE INDEX idx_application_approval_events_approval
  ON application_approval_events(approval_id, id);

CREATE TABLE application_execution_attempts (
  id INTEGER PRIMARY KEY,
  draft_id INTEGER NOT NULL REFERENCES application_drafts(id),
  approval_id INTEGER NOT NULL REFERENCES application_approvals(id),
  application_job_key TEXT NOT NULL,
  application_job_identity_json TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  owner_token TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL CHECK (state IN ('in_progress','submitted','uncertain','revoked')),
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  confirmation_json TEXT
);
CREATE INDEX idx_application_execution_attempts_draft
  ON application_execution_attempts(draft_id, id DESC);
CREATE UNIQUE INDEX idx_application_execution_attempts_active_job
  ON application_execution_attempts(application_job_key)
  WHERE state IN ('in_progress','submitted','uncertain');

CREATE TABLE application_execution_events (
  id INTEGER PRIMARY KEY,
  attempt_id INTEGER NOT NULL REFERENCES application_execution_attempts(id),
  state TEXT NOT NULL CHECK (state IN ('in_progress','submitted','uncertain','revoked')),
  occurred_at TEXT NOT NULL DEFAULT (datetime('now')),
  evidence_json TEXT
);
CREATE INDEX idx_application_execution_events_attempt
  ON application_execution_events(attempt_id, id);

PRAGMA user_version = 33;
