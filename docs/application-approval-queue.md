# Application approval queue

The approval queue is a local review and browser-handoff system. It is not an auto-apply agent and has no
submission endpoint. It never contacts an employer, fills a remote form, clicks a final submit control,
stores a password, changes a Prospect claim stage, or treats opening a browser tab as submission.

## Lifecycle and records

- `application_answer_revisions`: append-only private answer revisions, type, provenance, and review status.
- `application_drafts`: immutable content-addressed versions. Material edits create a successor row.
- `application_draft_events`: created, needs-review, approved, superseded, and revoked history.
- `application_approvals` and `application_approval_events`: exact-content approval and revocation ledger.
- `application_execution_attempts` and `application_execution_events`: owned, idempotent browser execution
  attempts with `in_progress`, `submitted`, `uncertain`, and `revoked` states.

The review UI derives the complete user-facing lifecycle as `draft`, `needs_review`, `approved`,
`in_progress`, `submitted`, `uncertain`, `revoked`, or `superseded`. These are application states, not the
Showings, Staked, Working the Vein, Strike, or Tailings claim stages.

## API

All JSON mutation routes use the existing trusted Prospect API boundary.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/application-answer-bank` | Latest revision for every reusable question key. |
| `POST` | `/api/application-answer-bank` | Append an unreviewed or explicitly reviewed answer revision. |
| `POST` | `/api/application-answer-bank/:id/review` | Append a reviewed successor without overwriting the prior revision. |
| `GET` | `/api/application-qualification-catalog` | Read-only eligible canonical safe wording and its source evidence. |
| `GET` | `/api/application-queue` | All immutable drafts with current derived state and blockers. |
| `POST` | `/api/application-drafts` | Create the next claim-scoped immutable version. |
| `GET` | `/api/application-drafts/:id` | Read one complete review record. |
| `POST` | `/api/application-drafts/:id/approve` | Approve one exact `content_sha256`. |
| `POST` | `/api/application-approvals/:id/revoke` | Append revocation; an in-progress attempt becomes uncertain. |
| `GET` | `/api/application-drafts/:id/handoff?approval_id=...&attempt_id=...` | Revalidate and return a packet only to the matching in-progress attempt owner. |
| `POST` | `/api/application-attempts` | Claim transactional single-attempt ownership with an idempotency key. |
| `POST` | `/api/application-attempts/:id/state` | Record submitted proof, uncertainty, or revocation. |
| `POST` | `/api/application-attempts/:id/reconcile` | Explicitly reconcile an uncertain attempt before any retry. |

There is intentionally no `submit`, `upload`, `email`, browser automation, crawler, or external-profile API.

## Fail-closed checks

Queue reads, approval, and handoff revalidate the current Ready application-package-v13 job, listing
generation/hash, canonical Career source hash, package verification receipt, and every actual registered
document hash. The independent claim-review report must itself be a passed, zero-finding, full-coverage
review whose input/package/canonical/document hashes, reviewer token, token-match receipt, and unit count all
bind to the package receipt. A hash-matching failed, malformed, partial, or mismatched report is rejected.
The immutable draft content digest is recomputed on every read. Historical approval events remain visible,
but stale evidence makes current readiness `needs_review` and disables handoff. Held, void, submitted,
legacy-unreviewed, stale, missing, symlinked, or tampered package inputs are rejected.

Required questions block on missing, stale, or unreviewed revisions. Qualification answers must exactly match
eligible canonical safe language. Personal facts and preferences carry user provenance and are never promoted
to canonical qualification evidence. The database migration creates no answer records, including work
authorization, salary, availability, relocation, clearance, demographic, or health answers.

Destinations must be absolute HTTP(S) URLs. Non-local HTTP, URL credentials, localhost, private-address,
link-local, malformed, and unsafe destinations are rejected. Prospect does not fetch the destination, so this
surface performs no SSRF request. The approved exact URL is frozen into the content hash.

Starting a browser handoff first obtains transactional ownership for one exact draft and approval. The packet
includes the attempt identity and is available only while that same owner remains `in_progress`; a completed,
submitted, uncertain, stale, or differently owned attempt cannot obtain a reusable packet. Opening or copying
the packet never means applied.

`submitted` requires an observed confirmation type, nonblank reference and source, and ISO timestamp. An
uncertain attempt keeps the job-identity lock and cannot be retried until the same owner explicitly records
either (a) a discovered confirmed submission with the same evidence fields or (b) confirmed-not-submitted
with an explanation, source, and observation time. Generic reconciliation prose cannot unlock retry.
Revoking an approval during `in_progress` still changes that attempt to `uncertain`.

Duplicate ownership prefers a captured external/requisition identity, including normalized LinkedIn job IDs;
otherwise it uses a canonical destination or source path with query tracking and fragments removed. That
makes duplicate captures and tracking variants collide while allowing distinct requisition paths at the same
ATS origin. Only when no stable ID or non-root path exists does the deliberately conservative
employer/title/destination-origin fallback apply. Mutable listing database IDs are never part of the key.

## Source preview

Use the pinned runtime and a source-only Vite preview. This does not start the API or touch any database:

```sh
cd ~/prospect
export PATH=/data/standby/scalar/runtime/mise/installs/node/20.19.2/bin:$PATH
npm run build
npm run dev:web -- --host 127.0.0.1
```

Open the printed loopback URL and `/applications`. API-backed states require an explicitly prepared scratch
database and API process. Never point source preview commands at the live database.

## Migration and rollback plan

Deployment is a separate, user-approved operation. Before it, stop writers through the normal release
procedure, make a verified private backup of the exact production database outside the vault, record its
SHA-256, run `PRAGMA quick_check` and `foreign_key_check`, then run `node server/migrate.js` with an explicit
`PROSPECT_DB_PATH`. Verify schema 33, old row counts, empty new tables, the queue API, and the deployed asset
hash before restarting any writer.

Migration 033 is additive and performs no backfill. The safest code rollback is the prior immutable release;
older code ignores the new tables, so database restoration is normally unnecessary. If database restoration
is required, keep the post-migration database as evidence, prove no newer legitimate writes would be lost,
restore the verified backup atomically, and re-run quick/FK checks before service start. Never restore over
newer application history merely to remove additive tables.

## Current limits

- Qualification review supports exact eligible canonical safe language only. Independently reviewed free-form
  answer receipts are a future extension.
- Handoff is an attempt-owned JSON copy/download plus verified file downloads and an exact destination link.
  It does not fill browser fields, automate a browser, or itself record submission.
- Password-manager integration, including 1Password, is future work.
- Confirmation is user/strategy-agent supplied evidence; Prospect does not inspect employer portals or email.
- The package worker remains document-only and never submits.

The review form can save an unanswered question without creating an answer-bank revision. Required unanswered questions block approval. Editing answer wording or its question clears the explicit answer confirmation; each selected draft has separate form and execution state.
