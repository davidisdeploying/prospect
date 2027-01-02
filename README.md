# Prospect

Prospect is a self-hosted, local-first job-application tracker.

- Local-first: no paid or AI runtime dependency.
- Faithful-tracker: the scraped listing snapshot is kept verbatim and distinct
  from the user's own notes/edits; every stage transition is recorded.

## Running this

Node plus SQLite, with a browser extension loaded separately. No paid or AI
runtime dependency — the local-first constraint is deliberate.

```sh
npm ci
npm run dev:api      # server
npm run dev:web      # app
npm test             # node --test
```

`data/` holds `prospect.db` and is gitignored: the database is rebuilt from
schema plus your own captures, and nothing personal is tracked.

`config/scout-profile.json` ships a **generic example** profile. Scout scores
listings against whatever profile has been saved into the database, so seed it
once with your own and the tracked file stays an example:

```sh
node scripts/scout-feed.mjs profile config/scout-profile.local.json
```

`extension/` loads unpacked in a Chromium browser. `deploy/` holds systemd units
as worked examples; they assume this repository at `~/prospect`.

## Pipeline stages

Showings -> Staked -> Working the Vein -> Strike, plus Tailings.

## Automatic application packages

Schema 29 adds a durable `application_generation_jobs` queue. A future claim is queued exactly once when it
actually enters Staked; an already-Staked no-op and a previously linked Scout claim do not enqueue. Migration
and service startup never backfill existing claims. An explicit Regenerate action creates a new immutable
request only after the current listing snapshot, Career evidence, audited baseline, and deterministic audit
are all resolved.

The package worker owns this local lifecycle:

```text
queued -> auditing -> drafting -> rendering -> ready
                                 \-> needs_review / failed
```

Deterministic job audits are complete as soon as their evidence matrix is stored. Optional Ollama synthesis is
tracked separately as enrichment (`synthesis_status`, `synthesis_error`) and cannot block package readiness.
During drafting, the worker uses Tower's trusted loopback Streamable HTTP endpoint. Tower receives a fresh,
single-use token and `seat=auto`, `provider=auto`, `lane=prompts`, `task_size=medium`, `target_host=tensor`, and
the fixed staging collision scope. Tests inject `FakePackageProvider`; they never call Tower or consume quota.

Rendering uses the pinned Node DOCX/PDF libraries without a browser, LibreOffice, Python, global package, or external network. Each
generation writes a new directory beneath:

```text
~/Vaults/career-vault/files/YYYY/YYYY-MM-DD/prospect-worker-prospect-package-<package-id>/
```

It contains résumé and cover-letter DOCX/PDF files plus `verification.json` and `MANIFEST.md`. Prospect records
the four document hashes. Downloads accept an artifact ID only and re-check path containment, regular-file
status, and SHA-256 before returning a private, no-store attachment.

The drafting contract separates paid employment (`resume.experience`) from personal infrastructure,
self-hosted work, homelab, and Loupe (`resume.projects`, with name, context, dates, and bullets). Both DOCX and
PDF render Professional Experience followed by Technical Projects; the project section is omitted when empty.
Legacy staged drafts may omit projects: explicitly labeled personal project entries are moved out of employment
without changing their wording or dates. Technology mentions within paid-job bullets do not trigger that move.
Existing generated documents and registered hashes remain immutable; use Regenerate after rollout for the new
format. The layout uses a consistent sans-serif family, aligned headings and entries, real list bullets, and
page-break guards that keep headings and entry headers with their first content. Drafting requests concise
skills and a focused summary while retaining evidence restrictions and coursework/exposure qualifiers.
Employer-facing resumes and cover letters use generic self-hosted web application wording rather than the
internal Loupe name. The drafting brief requests this, and rendering normalizes older staged drafts too;
canonical Career evidence and verification claim IDs remain unchanged.

Education selects four to six relevant course/lab topics from canonical Career records, where enough
eligible evidence exists. Explicit title/description matches rank first; a role-family foundation order
fills short selections to four without inventing or padding unavailable courses. Eligibility requires a
public-safe completed/current claim with a matching course reference; current records require a passing
grade, with D-grade C2 coursework retained only as explicitly labeled exposure. Private/planned, failed,
and unsourced records are excluded. AWS capstones, Azure and VMware labs, and Windows Server exposure retain
their qualifiers; a Kubernetes listing may select container coursework without claiming Kubernetes
administration. The immutable package stores the selection, source references, relevance reasons, and
canonical claim IDs. These supplemental education records do not change the job audit verdict. Rendering
uses the canonical completed degree and selected coursework line directly, and adds their evidence IDs to
verification.json. Legacy packages without a course selection retain their audited education content.

### Operator lifecycle

Production rollout is deliberately separate from source development. After a verified database backup and
source review, the strategy operator may install and migrate explicitly:

```sh
cd ~/prospect
npm ci
PROSPECT_DB_PATH=~/prospect/data/prospect.db node server/migrate.js
install -m 0644 deploy/prospect-package-worker.service ~/.config/systemd/user/prospect-package-worker.service
systemctl --user daemon-reload
systemctl --user enable --now prospect-package-worker.service
```

The service environment is:

- `PROSPECT_DB_PATH` — exact schema-29 database.
- `PROSPECT_PACKAGE_STAGING_ROOT` — private per-job draft staging root; defaults to
  `~/prospect/data/application-generation`.
- `CAREER_ARTIFACT_ROOT` — governed Career `files/` root.
- `TOWER_MCP_URL` — defaults to trusted target-host loopback `http://127.0.0.1:8765/mcp`.
- `CAREER_CLAIMS_PATH` — canonical Career evidence source used by audits/readiness.

Workers atomically lease one job, recover expired leases, and use bounded attempts with retry backoff. A
staged draft with verified token metadata resumes without another dispatch. Missing or stale source inputs,
or ambiguous prior Tower state, stop at `needs_review` rather than hallucinating or looping. Inspect with
`systemctl --user status prospect-package-worker.service` and `journalctl --user -u
prospect-package-worker.service`; resolve the stated input error and use Regenerate for a new immutable run.

This automation never submits an application, emails an employer, changes an external profile, or moves a
claim after the initiating Staked transition. Human review and any later external action remain separate.

## Application approval queue

Schema 33 adds a separate, persisted application lifecycle. Open `/applications` from the app navigation,
or add the current Ready application-package-v13 documents from Claim Detail. A draft freezes the claim,
employer/title, exact HTTPS destination, listing generation and hash, current Ready package, independent
claim-review receipt, actual document hashes, canonical Career hash, and exact answer-bank revision values.
Drafts are immutable: changing a destination, document package, question, answer, or evidence input creates
a new version and makes every prior approval unusable for handoff.

The private answer bank is revisioned and records provenance plus `reviewed` or `unreviewed` status. The
migration seeds no answers. Required unknown or unreviewed answers block approval. Personal facts and
preferences remain visibly distinct from canonical qualifications. Qualification answers are deliberately
conservative in v1: reviewed text must exactly equal the current eligible canonical `safe_language` field.
A claim ID by itself never authorizes different or stronger wording. There is no semantic similarity claim
and no paid or mandatory model check.

The user must review every document, answer, evidence receipt, gap, and destination before selecting
**Approve this application**. Approval is append-only for one content hash and can be revoked. Browser handoff
provides a copyable/downloadable packet, verified document download references, and a link that opens the exact
approved destination in the signed-in browser. Opening is not submitting. Prospect stores no passwords and
does not integrate with 1Password in this version.

Application execution state is independent from Prospect stages. Attempts have transactional ownership,
idempotency keys, duplicate job-identity protection, and append-only events. `submitted` requires actual
confirmation evidence (confirmation URL, application ID, email ID, or a user-observed source and timestamp).
Interrupted or ambiguous work is `uncertain` and cannot retry until explicitly reconciled. No approval,
handoff, attempt, or confirmation route changes the claim stage.

Exact APIs, safety boundaries, current limits, preview steps, and migration/rollback plan are in
[`docs/application-approval-queue.md`](docs/application-approval-queue.md). The package worker still only
creates and verifies documents; it never submits applications.

## Layout

- Design system: `./design-system/`
- Data: `./data/prospect.db`

## Independent pre-Ready claim review (application-package-v13)

New packages snapshot the entire eligible canonical qualification pool as `qualification_claims`, alongside
selected job/course matches. Only public-safe or conditional, current/completed P1/P2/C1/C2/X1 qualification
records are eligible. Private plans, unfinished credentials, targeting labels and preferences are excluded.
Career remains the authority; this consumer never edits qualifications to make a draft pass.

v9 narrows the deterministic education prefix to `Relevant coursework:`. Individually supported Azure or
VMware lab qualifiers remain attached to their course labels. Drafting must use employer-specific canonical
records for employment attribution and describe supported experience rather than invent a target-role
identity. Source normalization keeps candidate-reported work history distinct from payroll corroboration;
this does not relax the independent review policy or turn archived resume wording into employer verification.

Before rendering or marking a job Ready, `applicationClaimReview.js` enumerates every final document field,
including summary, individual skills, employment and project metadata, bullets, education, credentials, and
all cover-letter text. This happens after canonical education replacement, generic project naming and
render text normalization. Neutral Work history context accompanies each work-entry bullet. A separate Tower run,
with a fresh review token and no author conversation, checks every assertion against the frozen canonical
records and their evidence boundaries. The author's partial verification table cannot approve a document.
The review uses the same existing Tower auto-routing and fixed provider models; it requires no new service.

Every unit must appear exactly once with unchanged text. Supported units require eligible claim IDs and
exact full-field quotations. Any overstatement, unsupported fact, uncertainty, missing/malformed response,
reviewer failure, or stale evidence holds the job at Needs review with an actionable reason. Source gaps
are findings: old resume wording does not independently establish employment titles, dates, locations or
duties. Only the canonical person and exact approved-baseline contact metadata have an explicit identity
exception. Non-claim verdicts are confined to cover-letter greetings, signoff and pure intent without
qualification assertions. P2 projects never become paid tenure, coursework never becomes professional
ownership or vendor certification, and C2 remains exposure.

The normalized document hash, canonical source hash, baseline body hash, policy version and all review
units form the immutable review input. Private job staging stores the request, distinct reviewer token,
response and response hash. Recovery resumes that token instead of dispatching again; cached approval
cannot be used for changed text or evidence. A bounded immutable `claim-review.json` and `MANIFEST.md` are
preserved beneath the governed artifact root, including failed reviews. Successful render verification
binds all four output hashes to the matching review receipt; legacy cached renders without that receipt
cannot advance to Ready. Inputs are checked again after review and immediately before Ready.

This is an independent model review with strict coverage and provenance checks, not a guarantee that a
model can never miss a semantic error. Human review remains required before external use. Historical Ready
packages, documents and baselines are preserved; the gate applies when future or resumed jobs attempt Ready.
No database migration or automatic historical backfill is part of this change.

Employment rows may retain metadata with an empty bullets array when no duties have canonical support.
This avoids fabricated filler and lets the independent gate review employer/title/date/location rather than
stopping at an unrelated formatting minimum. Empty project descriptions remain invalid; metadata-only
employment never bypasses the canonical claim review. This refinement is prompt contract v7.

Undated personal projects may leave the required `dates` field empty rather than inventing tenure. Project
name, personal context and substantive bullets remain required. Any supplied date remains a factual unit
subject to independent review; empty strings create no date claim or implied ongoing status. This applies
only to personal projects and does not remove required employment dates or canonical claim coverage.

The generic project heading is `Self-Hosted Linux Fleet and Applications`. Internal application names and
the earlier `Web Applications` heading normalize to the narrower label before independent review. This
avoids asserting a more specific application category absent from the frozen canonical positive fields;
it neither adds evidence nor changes historical documents. No review exception is granted to the label.

Project metadata in both PDF and Word joins only populated fields, so an undated project shows its personal
context without an orphan separator. This is formatting only; dates are never filled in or inferred.

Drafting preserves canonical singular/plural scope and feature attribution. One documented Python/SQLite
application does not establish that its complete pipeline, deployment and local-ML bundle belongs to
multiple applications. The internal name's body alias stays singular. Independent review still checks
every composite statement; no exception or evidence expansion clears a finding.

The review context uses `Work history`, rather than asserting `Paid employment` for every organization.
The resume schema's employer field groups organization metadata and does not establish employee or
contractor legal status. Every actual metadata/duty assertion remains covered, personal projects remain
separate, and any displayed legal-classification assertion still requires explicit canonical evidence.
This clarifies internal context without weakening source coverage or changing the frozen-record authority.
