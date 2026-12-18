import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import { loadVecExtension } from '../server/vecExtension.js';
import { careerClaimsFixture } from './helpers/careerClaims.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const schema = fs.readFileSync(path.join(root, 'schema.sql'), 'utf8');
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const reviewHash = (value) => hash(JSON.stringify(value));

async function fixture({ fileDatabase = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prospect-approval-'));
  const careerPath = path.join(dir, 'claims.md'); fs.writeFileSync(careerPath, careerClaimsFixture());
  const artifactRoot = path.join(dir, 'career-files'); const packageDir = path.join(artifactRoot, '2026', '2026-10-27', 'prospect-worker-prospect-package-1');
  fs.mkdirSync(packageDir, { recursive: true });
  process.env.CAREER_CLAIMS_PATH = careerPath; process.env.CAREER_ARTIFACT_ROOT = artifactRoot;
  const mod = await import(`../server/applicationApprovalQueue.js?fixture=${Date.now()}-${Math.random()}`);
  const dbPath = fileDatabase ? path.join(dir, 'prospect.db') : ':memory:';
  const database = new Database(dbPath); loadVecExtension(database); database.exec(schema);
  const description = 'Required: Linux operations.'; const listingHash = '1'.repeat(64); const careerHash = hash(fs.readFileSync(careerPath));
  database.prepare(`INSERT INTO listings
    (id,source,source_url,apply_url,company,role,description,desc_hash,snapshot_hash,snapshot_generation)
    VALUES (1,'fixture','https://jobs.example/1','https://apply.example/jobs/1','Example Systems','Operations Engineer',?,?,?,3)`)
    .run(description, hash(description), listingHash);
  database.prepare("INSERT INTO claims (id,listing_id,stage) VALUES (1,1,'Showings')").run();
  database.prepare(`INSERT INTO resume_versions
    (id,label,body,kind,source_path,source_sha256,style_reference_path,style_reference_sha256,career_claims_sha256,audit_status,audit_json)
    VALUES (1,'Baseline','body','baseline','source','${'2'.repeat(64)}','style','${'3'.repeat(64)}',?,'audited','{}')`).run(careerHash);
  database.prepare(`INSERT INTO job_listing_audits
    (id,listing_id,claim_id,listing_desc_hash,career_source_path,career_claims_hash,resume_version_id,prompt_version,input_hash,status,deterministic_json,completed_at)
    VALUES (1,1,1,?,?,?,?,?,?,'complete',?,datetime('now'))`)
    .run(hash(description), careerPath, careerHash, 1, 'job-audit-v1', '4'.repeat(64), JSON.stringify({ listing: { id: 1, snapshot_generation: 3, snapshot_hash: listingHash }, requirements: [] }));
  database.prepare(`INSERT INTO application_packages
    (id,claim_id,listing_id,listing_snapshot_generation,listing_snapshot_hash,job_audit_id,baseline_resume_version_id,
     career_claims_sha256,career_claims_schema_version,evidence_snapshot_json,baseline_audit_json,prompt_version,brief_markdown)
    VALUES (1,1,1,3,?,1,1,?,2,'{}','{}','application-package-v13','brief')`).run(listingHash, careerHash);
  const files = { 'resume.pdf': 'resume bytes', 'cover_letter.pdf': 'letter bytes', 'resume.docx': 'resume docx', 'cover_letter.docx': 'letter docx' };
  for (const [name, bytes] of Object.entries(files)) fs.writeFileSync(path.join(packageDir, name), bytes);
  const unit = { id: 'resume.summary', text: 'Safe language for skill-linux-administration.', context: '' };
  const qualification = { claim_id: 'skill-linux-administration', kind: 'skill', status: 'current', evidence_class: 'P2',
    public_safe_status: true, claim: 'Canonical fact for skill-linux-administration.', safe_language: unit.text,
    prohibited_inference: ['unsupported inference'], source_refs: ['fixture source'] };
  const reviewInputBase = { version: 'application-claim-review-v1', package_id: 1, canonical_sha256: careerHash,
    canonical_schema_version: 2, baseline_resume_version_id: 1, baseline_body_sha256: reviewHash('body'),
    document_sha256: reviewHash([unit]), units: [unit], identity_metadata: {}, qualifications: [qualification] };
  const reviewInput = { ...reviewInputBase, input_sha256: reviewHash(reviewInputBase) };
  const reviewResponse = { version: 'application-claim-review-v1', input_sha256: reviewInput.input_sha256, units: [{
    unit_id: unit.id, text: unit.text, verdict: 'supported', reason: 'Exact canonical safe language.',
    evidence: [{ claim_id: qualification.claim_id, source_field: 'safe_language', quote: qualification.safe_language }],
  }] };
  const report = { version: 'application-claim-review-v1', input: reviewInput,
    reviewer: { token: 'FLEET-RECON-test', provider: 'codex', model: 'gpt-5.6-sol', response_token_match: true },
    response: reviewResponse, outcome: { passed: true, unit_count: 1, findings: [] } };
  const reportPath = path.join(packageDir, 'claim-review.json'); fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
  const review = { version: 'application-claim-review-v1', input_sha256: reviewInput.input_sha256, canonical_sha256: careerHash,
    document_sha256: reviewInput.document_sha256, run_token: 'FLEET-RECON-test', response_token_match: true, unit_count: 1,
    report_path: reportPath, report_sha256: hash(fs.readFileSync(reportPath)) };
  const artifactHashes = Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, hash(bytes)]));
  fs.writeFileSync(path.join(packageDir, 'verification.json'), JSON.stringify({ package_id: 1, response_token_match: true, claim_review: review, artifacts: artifactHashes }, null, 2));
  let artifactId = 1;
  for (const name of Object.keys(files)) {
    database.prepare('INSERT INTO application_package_artifacts (id,package_id,kind,format,path,sha256) VALUES (?,?,?,?,?,?)')
      .run(artifactId++, 1, name.startsWith('resume') ? 'resume' : 'cover_letter', path.extname(name).slice(1), path.join(packageDir, name), artifactHashes[name]);
  }
  database.prepare("INSERT INTO application_package_events (package_id,kind,payload) VALUES (1,'prepared','{}')").run();
  database.prepare(`INSERT INTO application_generation_jobs
    (id,request_key,source_input_hash,trigger_kind,claim_id,listing_id,listing_snapshot_generation,listing_snapshot_hash,
     baseline_resume_version_id,package_id,status,attempts,max_attempts,created_at,updated_at,completed_at)
    VALUES (1,'request','source','manual',1,1,3,?,1,1,'ready',1,3,datetime('now'),datetime('now'),datetime('now'))`).run(listingHash);
  return { database, mod, dir, dbPath, careerPath, careerHash, artifactRoot, packageDir };
}

function reviewedPersonal(f, key = 'availability', value = 'Two weeks after a written offer') {
  return f.mod.createAnswerRevision(f.database, { question_key: key, question_text: 'When can you start?',
    category: 'personal', answer_value: value, review_status: 'reviewed', provenance: { source: 'user_attested' } });
}

function createDraft(f, answer, overrides = {}) {
  return f.mod.createApplicationDraft(f.database, { claim_id: 1, package_id: 1,
    destination_url: 'https://apply.example/jobs/1', answers: answer ? [{ question_key: answer.question_key,
      question_text: answer.question_text, required: true, answer_revision_id: answer.id }] : [], ...overrides });
}

function mutateReviewReport(f, mutate) {
  const verificationPath = path.join(f.packageDir, 'verification.json');
  const verification = JSON.parse(fs.readFileSync(verificationPath, 'utf8'));
  const report = JSON.parse(fs.readFileSync(verification.claim_review.report_path, 'utf8'));
  mutate(report);
  fs.writeFileSync(verification.claim_review.report_path, JSON.stringify(report, null, 2) + '\n');
  verification.claim_review.report_sha256 = hash(fs.readFileSync(verification.claim_review.report_path));
  fs.writeFileSync(verificationPath, JSON.stringify(verification, null, 2) + '\n');
}

test('unknown required answers block exact-version approval without moving the claim stage', async () => {
  const f = await fixture();
  const draft = createDraft(f, null, { answers: [{ question_key: 'work-auth', question_text: 'Are you authorized to work?', required: true }] });
  assert.equal(draft.state, 'needs_review');
  assert.match(draft.blockers[0], /answer required/);
  assert.throws(() => f.mod.approveApplicationDraft(f.database, draft.id, draft.content_sha256), /answer required/);
  assert.equal(f.database.prepare('SELECT stage FROM claims WHERE id=1').get().stage, 'Showings');
  f.database.close(); fs.rmSync(f.dir, { recursive: true, force: true });
});

test('qualification answers fail closed unless they exactly match eligible canonical safe language', async () => {
  const f = await fixture();
  const catalog = f.mod.listQualificationCatalog();
  assert.equal(catalog.canonical_source_hash, f.careerHash);
  assert.equal(catalog.qualifications.find((item) => item.claim_id === 'skill-linux-administration').safe_language,
    'Safe language for skill-linux-administration.');
  assert.throws(() => f.mod.createAnswerRevision(f.database, { question_key: 'linux', question_text: 'Describe Linux experience',
    category: 'qualification', answer_value: 'Expert Linux engineer with ten years of experience', review_status: 'reviewed',
    canonical_claim_id: 'skill-linux-administration', provenance: { source: 'user' } }), /exactly match/);
  const safe = 'Safe language for skill-linux-administration.';
  const answer = f.mod.createAnswerRevision(f.database, { question_key: 'linux', question_text: 'Describe Linux experience',
    category: 'qualification', answer_value: safe, review_status: 'reviewed', canonical_claim_id: 'skill-linux-administration', provenance: { source: 'canonical' } });
  const draft = createDraft(f, answer); const approval = f.mod.approveApplicationDraft(f.database, draft.id, draft.content_sha256);
  assert.equal(approval.state, 'approved');
  f.database.close(); fs.rmSync(f.dir, { recursive: true, force: true });
});

test('answer bank exposes the latest append-only revision and reviews unreviewed entries by successor', async () => {
  const f = await fixture();
  const unreviewed = f.mod.createAnswerRevision(f.database, { question_key: 'salary', question_text: 'What range do you prefer?',
    category: 'preference', answer_value: 'Discuss after role scope is clear', provenance: { source: 'user_entered' } });
  const reviewed = f.mod.reviewAnswerRevision(f.database, unreviewed.id);
  assert.equal(reviewed.supersedes_revision_id, unreviewed.id); assert.equal(reviewed.review_status, 'reviewed');
  assert.deepEqual(f.mod.listAnswerBank(f.database).map((item) => item.id), [reviewed.id]);
  f.database.close(); fs.rmSync(f.dir, { recursive: true, force: true });
});

test('stale answer revisions and changed destinations create new versions and invalidate old approval', async () => {
  const f = await fixture(); const answer = reviewedPersonal(f); const v1 = createDraft(f, answer);
  const approval = f.mod.approveApplicationDraft(f.database, v1.id, v1.content_sha256);
  const nextAnswer = f.mod.createAnswerRevision(f.database, { question_key: answer.question_key, question_text: answer.question_text,
    category: 'personal', answer_value: 'Three weeks', review_status: 'reviewed', provenance: { source: 'user_attested' }, supersedes_revision_id: answer.id });
  assert.throws(() => f.mod.startExecutionAttempt(f.database, { draft_id: v1.id, approval_id: approval.id, idempotency_key: 'stale-answer' }),
    (error) => /needs review/.test(error.message) && error.details.some((item) => /answer revision is stale/.test(item)));
  const v2 = createDraft(f, nextAnswer, { supersedes_draft_id: v1.id, destination_url: 'https://apply.example/jobs/1?source=direct' });
  assert.equal(v2.version, 2); assert.notEqual(v2.content_sha256, v1.content_sha256);
  assert.throws(() => f.mod.startExecutionAttempt(f.database, { draft_id: v2.id, approval_id: approval.id, idempotency_key: 'wrong-approval' }), /approval is missing/);
  f.database.close(); fs.rmSync(f.dir, { recursive: true, force: true });
});

test('stale listing, canonical source, held or void package, and tampered artifact are rejected at approval', async (t) => {
  await t.test('listing', async () => { const f = await fixture(); const d = createDraft(f, reviewedPersonal(f)); f.database.prepare("UPDATE listings SET snapshot_hash=? WHERE id=1").run('9'.repeat(64)); assert.throws(() => f.mod.approveApplicationDraft(f.database, d.id, d.content_sha256), /listing snapshot changed/); f.database.close(); fs.rmSync(f.dir, { recursive: true, force: true }); });
  await t.test('canonical', async () => { const f = await fixture(); const d = createDraft(f, reviewedPersonal(f)); fs.appendFileSync(f.careerPath, '\n'); assert.throws(() => f.mod.approveApplicationDraft(f.database, d.id, d.content_sha256), /canonical Career evidence changed/); f.database.close(); fs.rmSync(f.dir, { recursive: true, force: true }); });
  await t.test('void', async () => { const f = await fixture(); const d = createDraft(f, reviewedPersonal(f)); f.database.prepare("INSERT INTO application_package_events (package_id,kind) VALUES (1,'void')").run(); assert.throws(() => f.mod.approveApplicationDraft(f.database, d.id, d.content_sha256), /void/); f.database.close(); fs.rmSync(f.dir, { recursive: true, force: true }); });
  await t.test('held', async () => { const f = await fixture(); const d = createDraft(f, reviewedPersonal(f)); f.database.prepare("UPDATE application_generation_jobs SET status='needs_review' WHERE id=1").run(); assert.throws(() => f.mod.approveApplicationDraft(f.database, d.id, d.content_sha256), /current Ready package/); f.database.close(); fs.rmSync(f.dir, { recursive: true, force: true }); });
  await t.test('artifact', async () => { const f = await fixture(); const d = createDraft(f, reviewedPersonal(f)); fs.appendFileSync(path.join(f.packageDir, 'resume.pdf'), 'tamper'); assert.throws(() => f.mod.approveApplicationDraft(f.database, d.id, d.content_sha256), /hash drift/); f.database.close(); fs.rmSync(f.dir, { recursive: true, force: true }); });
});

test('queue reads downgrade historical approval when current evidence or immutable draft content is stale', async () => {
  const f = await fixture(); const draft = createDraft(f, reviewedPersonal(f));
  f.mod.approveApplicationDraft(f.database, draft.id, draft.content_sha256);
  f.database.prepare('UPDATE application_drafts SET destination_url=? WHERE id=?').run('https://apply.example/jobs/changed', draft.id);
  const stale = f.mod.getApplicationDraft(f.database, draft.id);
  assert.equal(stale.state, 'needs_review');
  assert.equal(stale.approvals.length, 1);
  assert.match(stale.readiness_blockers.join(' '), /immutable content hash/);
  assert.throws(() => f.mod.applicationHandoff(f.database, stale.id, stale.approvals[0].id), /needs review/);
  f.database.close(); fs.rmSync(f.dir, { recursive: true, force: true });
});

test('claim-review report must be passed, exhaustive and bound beyond its file hash', async (t) => {
  await t.test('failed outcome', async () => {
    const f = await fixture(); const draft = createDraft(f, reviewedPersonal(f)); f.mod.approveApplicationDraft(f.database, draft.id, draft.content_sha256);
    mutateReviewReport(f, (report) => { report.outcome = { passed: false, unit_count: 1, findings: [{ unit_id: 'resume.summary' }] }; });
    const stale = f.mod.getApplicationDraft(f.database, draft.id);
    assert.equal(stale.state, 'needs_review'); assert.match(stale.readiness_blockers.join(' '), /did not pass/);
    f.database.close(); fs.rmSync(f.dir, { recursive: true, force: true });
  });
  await t.test('malformed partial response', async () => {
    const f = await fixture(); mutateReviewReport(f, (report) => { report.response.units = []; report.outcome.unit_count = 0; });
    assert.throws(() => createDraft(f, reviewedPersonal(f)), /malformed|incomplete/);
    f.database.close(); fs.rmSync(f.dir, { recursive: true, force: true });
  });
  await t.test('mismatched package binding', async () => {
    const f = await fixture(); mutateReviewReport(f, (report) => { report.input.package_id = 99; });
    assert.throws(() => createDraft(f, reviewedPersonal(f)), /does not bind/);
    f.database.close(); fs.rmSync(f.dir, { recursive: true, force: true });
  });
});

test('approval is append-only, revocable, and handoff includes exact files, answers and destination', async () => {
  const f = await fixture(); const answer = reviewedPersonal(f); const draft = createDraft(f, answer);
  assert.throws(() => f.mod.approveApplicationDraft(f.database, draft.id, '0'.repeat(64)), /exact current draft content hash/);
  const approval = f.mod.approveApplicationDraft(f.database, draft.id, draft.content_sha256);
  assert.throws(() => f.mod.applicationHandoff(f.database, draft.id, approval.id), /attempt ownership/);
  const attempt = f.mod.startExecutionAttempt(f.database, { draft_id: draft.id, approval_id: approval.id, idempotency_key: 'handoff-1' });
  const handoff = f.mod.applicationHandoff(f.database, draft.id, approval.id, attempt.id, attempt.owner_token);
  assert.equal(handoff.handoff_only, true); assert.equal(handoff.documents.length, 4);
  assert.equal(handoff.application.attempt_id, attempt.id);
  assert.equal(handoff.answers[0].answer_revision_id, answer.id); assert.equal(handoff.application.destination_url, 'https://apply.example/jobs/1');
  f.mod.revokeApplicationApproval(f.database, approval.id, 'Destination closed');
  assert.throws(() => f.mod.applicationHandoff(f.database, draft.id, approval.id), /revoked/);
  assert.deepEqual(f.database.prepare('SELECT kind FROM application_approval_events ORDER BY id').all(), [{ kind: 'approved' }, { kind: 'revoked' }]);
  f.database.close(); fs.rmSync(f.dir, { recursive: true, force: true });
});

test('attempt ownership is idempotent, duplicates are guarded, submitted requires proof, and uncertainty requires reconciliation', async () => {
  const f = await fixture(); const draft = createDraft(f, reviewedPersonal(f));
  const approval = f.mod.approveApplicationDraft(f.database, draft.id, draft.content_sha256);
  const first = f.mod.startExecutionAttempt(f.database, { draft_id: draft.id, approval_id: approval.id, idempotency_key: 'attempt-1' });
  assert.equal(f.mod.startExecutionAttempt(f.database, { draft_id: draft.id, approval_id: approval.id, idempotency_key: 'attempt-1', owner_token: first.owner_token }).id, first.id);
  assert.throws(() => f.mod.startExecutionAttempt(f.database, { draft_id: draft.id, approval_id: approval.id, idempotency_key: 'attempt-1' }), /owner token/);
  assert.throws(() => f.mod.startExecutionAttempt(f.database, { draft_id: draft.id, approval_id: approval.id, idempotency_key: 'attempt-2' }), /already owns/);
  assert.throws(() => f.mod.transitionExecutionAttempt(f.database, first.id, { owner_token: first.owner_token, state: 'submitted' }), /confirmation evidence/);
  const uncertain = f.mod.transitionExecutionAttempt(f.database, first.id, { owner_token: first.owner_token, state: 'uncertain', reason: 'Browser closed after final click' });
  assert.equal(uncertain.state, 'uncertain');
  assert.throws(() => f.mod.transitionExecutionAttempt(f.database, first.id, { owner_token: first.owner_token, state: 'submitted', confirmation: {} }), /reconcile/);
  assert.throws(() => f.mod.reconcileUncertainAttempt(f.database, first.id, { owner_token: first.owner_token, resolution: 'Employer portal shows no application record' }), /outcome/);
  f.mod.reconcileUncertainAttempt(f.database, first.id, { owner_token: first.owner_token, outcome: 'confirmed_not_submitted',
    explanation: 'Employer portal shows no application record', source: 'employer portal history', observed_at: '2026-10-27T22:05:00Z' });
  const retry = f.mod.startExecutionAttempt(f.database, { draft_id: draft.id, approval_id: approval.id, idempotency_key: 'attempt-2' });
  const submitted = f.mod.transitionExecutionAttempt(f.database, retry.id, { owner_token: retry.owner_token, state: 'submitted', confirmation: {
    type: 'application_id', reference: 'APP-1042', source: 'employer confirmation page', observed_at: '2026-10-27T22:00:00Z',
  } });
  assert.equal(submitted.state, 'submitted');
  assert.throws(() => f.mod.applicationHandoff(f.database, draft.id, approval.id, retry.id, retry.owner_token), /submitted/);
  assert.equal(f.database.prepare('SELECT stage FROM claims WHERE id=1').get().stage, 'Showings');
  assert.deepEqual(f.database.prepare('SELECT state FROM application_execution_events WHERE attempt_id=? ORDER BY id').all(retry.id), [{ state: 'in_progress' }, { state: 'submitted' }]);
  f.database.close(); fs.rmSync(f.dir, { recursive: true, force: true });
});

test('uncertainty can reconcile to a discovered confirmed submission but not generic prose', async () => {
  const f = await fixture(); const draft = createDraft(f, reviewedPersonal(f));
  const approval = f.mod.approveApplicationDraft(f.database, draft.id, draft.content_sha256);
  const attempt = f.mod.startExecutionAttempt(f.database, { draft_id: draft.id, approval_id: approval.id, idempotency_key: 'discover-submission' });
  f.mod.transitionExecutionAttempt(f.database, attempt.id, { owner_token: attempt.owner_token, state: 'uncertain', reason: 'Confirmation page disappeared' });
  assert.throws(() => f.mod.reconcileUncertainAttempt(f.database, attempt.id, { owner_token: attempt.owner_token, outcome: 'confirmed_submitted' }), /confirmation evidence/);
  const reconciled = f.mod.reconcileUncertainAttempt(f.database, attempt.id, { owner_token: attempt.owner_token, outcome: 'confirmed_submitted', confirmation: {
    type: 'email_id', reference: 'message-42', source: 'employer confirmation email', observed_at: '2026-10-27T22:10:00Z',
  } });
  assert.equal(reconciled.state, 'submitted');
  assert.throws(() => f.mod.startExecutionAttempt(f.database, { draft_id: draft.id, approval_id: approval.id, idempotency_key: 'blind-retry' }), /already owns/);
  f.database.close(); fs.rmSync(f.dir, { recursive: true, force: true });
});

test('job identity removes tracking while keeping distinct requisition paths separate', async () => {
  const f = await fixture(); const answer = reviewedPersonal(f); const v1 = createDraft(f, answer);
  const approval1 = f.mod.approveApplicationDraft(f.database, v1.id, v1.content_sha256);
  const first = f.mod.startExecutionAttempt(f.database, { draft_id: v1.id, approval_id: approval1.id, idempotency_key: 'req-1' });
  assert.equal(first.job_identity.basis, 'canonical_destination_path');
  const v2 = createDraft(f, answer, { supersedes_draft_id: v1.id, destination_url: 'https://apply.example/jobs/1?utm_source=alert#apply' });
  const approval2 = f.mod.approveApplicationDraft(f.database, v2.id, v2.content_sha256);
  assert.throws(() => f.mod.startExecutionAttempt(f.database, { draft_id: v2.id, approval_id: approval2.id,
    idempotency_key: 'req-1', owner_token: first.owner_token }), /another approved application/);
  assert.throws(() => f.mod.startExecutionAttempt(f.database, { draft_id: v2.id, approval_id: approval2.id, idempotency_key: 'req-1-tracking' }), /already owns/);
  const v3 = createDraft(f, answer, { supersedes_draft_id: v2.id, destination_url: 'https://apply.example/jobs/2?utm_source=alert' });
  const approval3 = f.mod.approveApplicationDraft(f.database, v3.id, v3.content_sha256);
  const distinct = f.mod.startExecutionAttempt(f.database, { draft_id: v3.id, approval_id: approval3.id, idempotency_key: 'req-2' });
  assert.notEqual(distinct.application_job_key, first.application_job_key);
  assert.deepEqual(f.mod.applicationJobIdentity({ id: 10, source_url: 'https://www.linkedin.com/jobs/view/123/?trk=a' }, v1),
    f.mod.applicationJobIdentity({ id: 99, source_url: 'https://www.linkedin.com/jobs/view/123/?trk=b#x' }, v3));
  assert.notDeepEqual(f.mod.applicationJobIdentity({ source: 'ats' }, { ...v1, destination_url: 'https://ats.example/apply?jobId=REQ-1&utm_source=x' }),
    f.mod.applicationJobIdentity({ source: 'ats' }, { ...v1, destination_url: 'https://ats.example/apply?jobId=REQ-2&utm_source=y' }));
  f.database.close(); fs.rmSync(f.dir, { recursive: true, force: true });
});

test('revoked approval can create an unchanged successor version without fake edits', async () => {
  const f = await fixture(); const answer = reviewedPersonal(f); const v1 = createDraft(f, answer);
  const approval = f.mod.approveApplicationDraft(f.database, v1.id, v1.content_sha256);
  f.mod.revokeApplicationApproval(f.database, approval.id, 'User changed their mind');
  const v2 = createDraft(f, answer, { supersedes_draft_id: v1.id });
  assert.equal(v2.version, 2); assert.equal(v2.destination_url, v1.destination_url); assert.notEqual(v2.content_sha256, v1.content_sha256);
  f.database.close(); fs.rmSync(f.dir, { recursive: true, force: true });
});

test('real API routes require owned handoff and explicit uncertain reconciliation', async () => {
  const f = await fixture({ fileDatabase: true }); const draft = createDraft(f, reviewedPersonal(f));
  const approval = f.mod.approveApplicationDraft(f.database, draft.id, draft.content_sha256); f.database.close();
  const port = 19000 + Math.floor(Math.random() * 1000);
  const indexUrl = pathToFileURL(path.join(root, 'server', 'index.js')).href;
  const script = `
    await import(${JSON.stringify(indexUrl)});
    await new Promise((resolve) => setTimeout(resolve, 150));
    const base = 'http://127.0.0.1:${port}';
    const json = async (path, options = {}) => {
      const response = await fetch(base + path, options);
      return { status: response.status, body: await response.json() };
    };
    const start = await json('/api/application-attempts', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ draft_id: ${draft.id}, approval_id: ${approval.id}, idempotency_key: 'api-owned-attempt' }) });
    const denied = await json('/api/application-drafts/${draft.id}/handoff?approval_id=${approval.id}&attempt_id=' + start.body.id);
    const handoff = await json('/api/application-drafts/${draft.id}/handoff?approval_id=${approval.id}&attempt_id=' + start.body.id,
      { headers: { 'x-application-attempt-owner': start.body.owner_token } });
    const uncertain = await json('/api/application-attempts/' + start.body.id + '/state', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ owner_token: start.body.owner_token, state: 'uncertain', reason: 'browser outcome unknown' }) });
    const generic = await json('/api/application-attempts/' + start.body.id + '/reconcile', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ owner_token: start.body.owner_token, resolution: 'probably fine' }) });
    const reconciled = await json('/api/application-attempts/' + start.body.id + '/reconcile', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ owner_token: start.body.owner_token, outcome: 'confirmed_not_submitted', explanation: 'No application in portal history', source: 'employer portal', observed_at: '2026-10-27T22:20:00Z' }) });
    const stalePacket = await json('/api/application-drafts/${draft.id}/handoff?approval_id=${approval.id}&attempt_id=' + start.body.id,
      { headers: { 'x-application-attempt-owner': start.body.owner_token } });
    console.log('RESULT_JSON:' + JSON.stringify({ start, denied, handoff, uncertain, generic, reconciled, stalePacket }));
    process.exit(0);
  `;
  try {
    const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], { timeout: 10000,
      env: { ...process.env, PROSPECT_DB_PATH: f.dbPath, CAREER_CLAIMS_PATH: f.careerPath,
        CAREER_ARTIFACT_ROOT: f.artifactRoot, PORT: String(port) } }).toString();
    const result = JSON.parse(output.split('\n').find((line) => line.startsWith('RESULT_JSON:')).slice('RESULT_JSON:'.length));
    assert.equal(result.start.status, 201); assert.equal(result.denied.status, 409); assert.equal(result.handoff.status, 200);
    assert.equal(result.handoff.body.application.attempt_id, result.start.body.id);
    assert.equal(result.uncertain.body.state, 'uncertain'); assert.equal(result.generic.status, 400);
    assert.equal(result.reconciled.body.state, 'revoked'); assert.equal(result.stalePacket.status, 409);
  } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
});

test('destination validation rejects credentialed, malformed, private and non-HTTPS URLs without fetching', async () => {
  const f = await fixture(); const answer = reviewedPersonal(f);
  for (const url of ['not a url', 'https://user:secret@example.com/apply', 'http://apply.example/jobs/1', 'https://127.0.0.1/apply', 'https://10.0.0.1/apply']) {
    assert.throws(() => createDraft(f, answer, { destination_url: url }), /destination_url|credentialed|HTTPS|unsafe/);
  }
  f.database.close(); fs.rmSync(f.dir, { recursive: true, force: true });
});
