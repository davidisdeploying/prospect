import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { loadCareerClaims } from './careerClaims.js';
import { publicQualificationClaims } from './qualificationEvidence.js';
import { isSupportedClaimReviewVersion, reviewHash, validateClaimReview } from './applicationClaimReview.js';
import { APPLICATION_PACKAGE_PROMPT_VERSION, verifiedApplicationPackageArtifact } from './applicationPackages.js';
import { listingSnapshotHash } from './listingSnapshot.js';

export const APPLICATION_DRAFT_VERSION = 'application-draft-v1';
export const APPLICATION_HANDOFF_VERSION = 'application-browser-handoff-v1';
const SHA256_RE = /^[a-f0-9]{64}$/;
const ANSWER_CATEGORIES = new Set(['personal', 'preference', 'qualification']);
const CONFIRMATION_TYPES = new Set(['url', 'application_id', 'email_id', 'user_observed']);

export class ApplicationApprovalError extends Error {
  constructor(status, message, details = null) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

const fail = (status, message, details = null) => { throw new ApplicationApprovalError(status, message, details); };
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function parseJson(value, label) {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    if (parsed == null) fail(409, `${label} is missing`);
    return parsed;
  } catch (error) {
    if (error instanceof ApplicationApprovalError) throw error;
    fail(409, `${label} is malformed`);
  }
}

function nonblank(value, label, max = 4000) {
  if (typeof value !== 'string' || !value.trim()) fail(400, `${label} is required`);
  const clean = value.trim();
  if (clean.length > max) fail(400, `${label} is too long`);
  return clean;
}

export function validateDestination(value) {
  const raw = nonblank(value, 'destination_url', 2048);
  let url;
  try { url = new URL(raw); } catch { fail(400, 'destination_url must be a valid absolute HTTP(S) URL'); }
  if (!['http:', 'https:'].includes(url.protocol)) fail(400, 'destination_url must use HTTP or HTTPS');
  if (url.username || url.password) fail(400, 'credentialed destination URLs are not allowed');
  if (url.protocol === 'http:' && url.hostname !== 'localhost') fail(400, 'non-local application destinations must use HTTPS');
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')
    || host === '0.0.0.0' || host === '::1' || host.startsWith('127.') || host.startsWith('169.254.')
    || host.startsWith('10.') || host.startsWith('192.168.') || /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    || /^f[cd][0-9a-f]{2}:/i.test(host) || /^fe[89ab][0-9a-f]:/i.test(host)) {
    fail(400, 'local, private, link-local and unsafe destination hosts are not allowed');
  }
  url.hash = '';
  return { url: url.toString(), origin: url.origin };
}

function qualificationClaim(claimId) {
  const career = loadCareerClaims();
  return {
    career,
    claim: publicQualificationClaims(career).find((item) => item.claim_id === claimId) || null,
  };
}

function validateReviewedAnswer(input) {
  if (input.category !== 'qualification') return;
  const { claim } = qualificationClaim(input.canonical_claim_id);
  if (!claim) fail(409, 'qualification answers require an eligible canonical claim');
  if (input.answer_value !== claim.safe_language) {
    fail(409, 'qualification answers must exactly match eligible canonical safe language in v1');
  }
  if (input.canonical_safe_language && input.canonical_safe_language !== claim.safe_language) {
    fail(409, 'canonical safe language changed; review the current source');
  }
}

export function createAnswerRevision(database, input = {}) {
  const questionKey = nonblank(input.question_key, 'question_key', 200);
  const questionText = nonblank(input.question_text, 'question_text', 1000);
  const answerValue = nonblank(input.answer_value, 'answer_value', 8000);
  const category = nonblank(input.category, 'category', 40);
  if (!ANSWER_CATEGORIES.has(category)) fail(400, 'category must be personal, preference or qualification');
  const reviewStatus = input.review_status === 'reviewed' ? 'reviewed' : 'unreviewed';
  const provenance = input.provenance && typeof input.provenance === 'object' && !Array.isArray(input.provenance)
    ? input.provenance : { source: 'user_entered' };
  const canonicalClaimId = category === 'qualification' ? nonblank(input.canonical_claim_id, 'canonical_claim_id', 300) : null;
  const candidate = {
    category, answer_value: answerValue, canonical_claim_id: canonicalClaimId,
    canonical_safe_language: input.canonical_safe_language || null,
  };
  if (reviewStatus === 'reviewed') validateReviewedAnswer(candidate);
  let supersedes = null;
  if (input.supersedes_revision_id != null) {
    supersedes = database.prepare('SELECT * FROM application_answer_revisions WHERE id=?').get(Number(input.supersedes_revision_id));
    if (!supersedes || supersedes.question_key !== questionKey) fail(409, 'superseded answer revision does not match this question');
  }
  const info = database.prepare(`
    INSERT INTO application_answer_revisions
      (question_key,question_text,category,answer_value,review_status,provenance_json,
       canonical_claim_id,canonical_safe_language,supersedes_revision_id,reviewed_at)
    VALUES (?,?,?,?,?,?,?,?,?,CASE WHEN ?='reviewed' THEN datetime('now') END)
  `).run(questionKey, questionText, category, answerValue, reviewStatus, JSON.stringify(provenance),
    canonicalClaimId, candidate.canonical_safe_language, supersedes?.id || null, reviewStatus);
  return hydrateAnswer(database.prepare('SELECT * FROM application_answer_revisions WHERE id=?').get(info.lastInsertRowid));
}

export function reviewAnswerRevision(database, revisionId) {
  const prior = database.prepare('SELECT * FROM application_answer_revisions WHERE id=?').get(Number(revisionId));
  if (!prior) fail(404, 'answer revision not found');
  return createAnswerRevision(database, {
    question_key: prior.question_key, question_text: prior.question_text, category: prior.category,
    answer_value: prior.answer_value, review_status: 'reviewed',
    provenance: { ...parseJson(prior.provenance_json, 'answer provenance'), reviewed_by: 'user' },
    canonical_claim_id: prior.canonical_claim_id, canonical_safe_language: prior.canonical_safe_language,
    supersedes_revision_id: prior.id,
  });
}

function hydrateAnswer(row) {
  return row ? { ...row, provenance: parseJson(row.provenance_json, 'answer provenance') } : null;
}

export function listAnswerBank(database) {
  return database.prepare(`
    SELECT r.* FROM application_answer_revisions r
    JOIN (SELECT question_key, MAX(id) id FROM application_answer_revisions GROUP BY question_key) latest
      ON latest.id=r.id ORDER BY r.question_text COLLATE NOCASE
  `).all().map(hydrateAnswer);
}

export function listQualificationCatalog() {
  const career = loadCareerClaims();
  return {
    canonical_source_hash: career.source_sha256,
    canonical_schema_version: career.schema_version,
    qualifications: publicQualificationClaims(career),
  };
}

function regularJson(file, label) {
  let stat;
  try { stat = fs.lstatSync(file); } catch { fail(409, `${label} is unavailable`); }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) fail(409, `${label} is not a bounded regular file`);
  return parseJson(fs.readFileSync(file, 'utf8'), label);
}

function validateClaimReviewReport(report, verification, packageRow) {
  const receipt = verification.claim_review;
  const input = report?.input;
  if (!isSupportedClaimReviewVersion(report?.version) || input?.version !== report.version
    || receipt?.version !== report.version || Number(input?.package_id) !== Number(packageRow.id)
    || input?.canonical_sha256 !== packageRow.career_claims_sha256
    || Number(input?.canonical_schema_version) !== Number(packageRow.career_claims_schema_version)
    || Number(input?.baseline_resume_version_id) !== Number(packageRow.baseline_resume_version_id)
    || input?.input_sha256 !== receipt.input_sha256 || input?.document_sha256 !== receipt.document_sha256
    || report?.reviewer?.token !== receipt.run_token || report?.reviewer?.response_token_match !== true
    || receipt.response_token_match !== true) {
    fail(409, 'claim-review report is stale or does not bind to this package and verification receipt');
  }
  if (input.version !== 'application-claim-review-v1'
    && (input.listing?.snapshot_sha256 !== packageRow.listing_snapshot_hash
      || input.listing?.source_id !== `listing:${packageRow.listing_id}:generation:${packageRow.listing_snapshot_generation}`)) {
    fail(409, 'claim-review listing evidence does not bind to this package');
  }
  const unsignedInput = { ...input }; delete unsignedInput.input_sha256;
  if (reviewHash(unsignedInput) !== input.input_sha256) fail(409, 'claim-review input hash is invalid');
  let derived;
  try { derived = validateClaimReview(report.response, input); }
  catch { fail(409, 'claim-review response is malformed, incomplete or not bound to its input'); }
  if (derived.passed !== true || report.outcome?.passed !== true || !Array.isArray(report.outcome?.findings)
    || report.outcome.findings.length !== 0 || Number(report.outcome.unit_count) !== derived.unit_count
    || Number(receipt.unit_count) !== derived.unit_count) {
    fail(409, 'claim-review report did not pass with complete zero-finding coverage');
  }
}

function currentPackageEvidence(database, packageId) {
  const packageRow = database.prepare('SELECT * FROM application_packages WHERE id=?').get(Number(packageId));
  if (!packageRow) fail(404, 'application package not found');
  if (!['application-package-v13', APPLICATION_PACKAGE_PROMPT_VERSION].includes(packageRow.prompt_version)) fail(409, 'legacy-unreviewed packages cannot enter the approval queue');
  const latestJob = database.prepare('SELECT * FROM application_generation_jobs WHERE claim_id=? ORDER BY id DESC LIMIT 1').get(packageRow.claim_id);
  if (!latestJob || latestJob.status !== 'ready' || Number(latestJob.package_id) !== Number(packageRow.id)) {
    fail(409, 'select the current Ready package; held, stale and needs-review packages are rejected');
  }
  const voided = database.prepare("SELECT id FROM application_package_events WHERE package_id=? AND kind='void' LIMIT 1").get(packageRow.id);
  if (voided) fail(409, 'void application packages cannot enter the approval queue');
  const submitted = database.prepare("SELECT id FROM application_package_events WHERE package_id=? AND kind='submitted' LIMIT 1").get(packageRow.id);
  if (submitted) fail(409, 'a package already recorded as submitted cannot enter a new approval queue');
  const listing = database.prepare('SELECT * FROM listings WHERE id=?').get(packageRow.listing_id);
  if (!listing || Number(listing.snapshot_generation || 1) !== Number(packageRow.listing_snapshot_generation)
    || listingSnapshotHash(listing) !== packageRow.listing_snapshot_hash) fail(409, 'listing snapshot changed; regenerate the package');
  const career = loadCareerClaims();
  if (career.source_sha256 !== packageRow.career_claims_sha256) fail(409, 'canonical Career evidence changed; regenerate the package');
  const artifacts = database.prepare('SELECT * FROM application_package_artifacts WHERE package_id=? ORDER BY id').all(packageRow.id)
    .map((artifact) => verifiedApplicationPackageArtifact(database, artifact.id));
  if (!artifacts.some((item) => item.kind === 'resume' && item.format === 'pdf')
    || !artifacts.some((item) => item.kind === 'cover_letter' && item.format === 'pdf')) {
    fail(409, 'a Ready package requires verified résumé and cover-letter PDFs');
  }
  const verificationPath = path.join(path.dirname(artifacts[0].path), 'verification.json');
  const verification = regularJson(verificationPath, 'package verification receipt');
  if (Number(verification.package_id) !== Number(packageRow.id) || verification.response_token_match !== true
    || !verification.claim_review || verification.claim_review.response_token_match !== true
    || verification.claim_review.canonical_sha256 !== packageRow.career_claims_sha256) {
    fail(409, 'package lacks the matching independent claim-review receipt');
  }
  for (const artifact of artifacts) {
    if (verification.artifacts?.[path.basename(artifact.path)] !== artifact.sha256) fail(409, 'package verification does not match actual document hashes');
  }
  const reportPath = verification.claim_review.report_path;
  if (!reportPath || !SHA256_RE.test(verification.claim_review.report_sha256 || '')) fail(409, 'claim-review report receipt is incomplete');
  const report = regularJson(reportPath, 'independent claim-review report');
  if (sha256(fs.readFileSync(reportPath)) !== verification.claim_review.report_sha256) fail(409, 'independent claim-review report hash drift');
  validateClaimReviewReport(report, verification, packageRow);
  const receipt = {
    version: verification.claim_review.version,
    input_sha256: verification.claim_review.input_sha256,
    canonical_sha256: verification.claim_review.canonical_sha256,
    document_sha256: verification.claim_review.document_sha256,
    run_token: verification.claim_review.run_token,
    response_token_match: true,
    report_path: reportPath,
    report_sha256: verification.claim_review.report_sha256,
    verification_sha256: sha256(fs.readFileSync(verificationPath)),
  };
  const documents = artifacts.map(({ id, kind, format, sha256: hash }) => ({ artifact_id: id, kind, format, sha256: hash }));
  return { packageRow, listing, career, receipt, documents };
}

function freezeAnswers(database, inputs) {
  if (!Array.isArray(inputs)) fail(400, 'answers must be an array');
  const seen = new Set();
  return inputs.map((item, index) => {
    const questionKey = nonblank(item?.question_key, `answers[${index}].question_key`, 200);
    if (seen.has(questionKey)) fail(400, `duplicate question_key: ${questionKey}`);
    seen.add(questionKey);
    const questionText = nonblank(item?.question_text, `answers[${index}].question_text`, 1000);
    const required = item.required !== false;
    if (item.answer_revision_id == null || item.answer_revision_id === '') {
      return { question_key: questionKey, question_text: questionText, required, answer_revision_id: null,
        answer_value: null, category: null, review_status: 'unreviewed', provenance: null };
    }
    const revision = database.prepare('SELECT * FROM application_answer_revisions WHERE id=?').get(Number(item.answer_revision_id));
    if (!revision || revision.question_key !== questionKey) fail(409, `answer revision does not match ${questionKey}`);
    return {
      question_key: questionKey, question_text: questionText, required, answer_revision_id: revision.id,
      answer_value: revision.answer_value, category: revision.category, review_status: revision.review_status,
      provenance: parseJson(revision.provenance_json, 'answer provenance'), canonical_claim_id: revision.canonical_claim_id,
      canonical_safe_language: revision.canonical_safe_language,
    };
  });
}

function answerBlockers(database, answers) {
  const blockers = [];
  for (const answer of answers) {
    if (answer.required && !answer.answer_revision_id) { blockers.push(`${answer.question_text}: answer required`); continue; }
    if (!answer.answer_revision_id) continue;
    const current = database.prepare('SELECT * FROM application_answer_revisions WHERE id=?').get(answer.answer_revision_id);
    const latest = database.prepare('SELECT id FROM application_answer_revisions WHERE question_key=? ORDER BY id DESC LIMIT 1').get(answer.question_key);
    if (!current || latest?.id !== current.id) blockers.push(`${answer.question_text}: answer revision is stale`);
    else if (current.review_status !== 'reviewed') blockers.push(`${answer.question_text}: answer is unreviewed`);
    else if (current.answer_value !== answer.answer_value) blockers.push(`${answer.question_text}: answer value changed`);
    else if (current.category === 'qualification') {
      try { validateReviewedAnswer(current); } catch (error) { blockers.push(`${answer.question_text}: ${error.message}`); }
    }
  }
  return blockers;
}

function draftContentPayload(row, receipt, documents, answers) {
  return {
    schema_version: APPLICATION_DRAFT_VERSION, claim_id: row.claim_id, listing_id: row.listing_id,
    version: row.version, employer: row.employer, title: row.title,
    destination_url: row.destination_url, destination_origin: row.destination_origin,
    listing_snapshot_generation: row.listing_snapshot_generation,
    listing_snapshot_hash: row.listing_snapshot_hash, package_id: row.package_id,
    package_review_receipt: receipt, document_manifest: documents,
    canonical_source_hash: row.canonical_source_hash, answers,
  };
}

function currentEvidenceCached(database, packageId, cache) {
  if (!cache) return currentPackageEvidence(database, packageId);
  if (!cache.has(packageId)) {
    try { cache.set(packageId, { evidence: currentPackageEvidence(database, packageId) }); }
    catch (error) { cache.set(packageId, { error }); }
  }
  const cached = cache.get(packageId);
  if (cached.error) throw cached.error;
  return cached.evidence;
}

function readinessBlockers(database, row, receipt, documents, answers, evidenceCache) {
  const blockers = [];
  if (sha256(canonical(draftContentPayload(row, receipt, documents, answers))) !== row.content_sha256) {
    blockers.push('Draft content no longer matches its immutable content hash; create a new version from trusted inputs.');
  }
  if (sha256(canonical(receipt)) !== row.package_review_receipt_sha256) {
    blockers.push('The frozen package review receipt no longer matches its recorded hash.');
  }
  try {
    const destination = validateDestination(row.destination_url);
    if (destination.url !== row.destination_url || destination.origin !== row.destination_origin) {
      blockers.push('The frozen destination no longer matches its validated canonical form.');
    }
  } catch (error) { blockers.push(error.message); }
  try {
    const evidence = currentEvidenceCached(database, row.package_id, evidenceCache);
    if (Number(evidence.packageRow.claim_id) !== Number(row.claim_id)
      || Number(evidence.listing.id) !== Number(row.listing_id)
      || evidence.packageRow.listing_snapshot_hash !== row.listing_snapshot_hash
      || evidence.career.source_sha256 !== row.canonical_source_hash
      || sha256(canonical(evidence.receipt)) !== row.package_review_receipt_sha256
      || canonical(evidence.documents) !== canonical(documents)) {
      blockers.push('Listing, canonical evidence, package review or document artifacts changed; create a new draft version.');
    }
  } catch (error) { blockers.push(error.message); }
  return [...new Set(blockers)];
}

export function createApplicationDraft(database, input = {}) {
  const claimId = Number(input.claim_id);
  if (!Number.isInteger(claimId) || claimId <= 0) fail(400, 'claim_id must be a positive integer');
  const evidence = currentPackageEvidence(database, Number(input.package_id));
  if (Number(evidence.packageRow.claim_id) !== claimId) fail(409, 'package does not belong to this claim');
  const destination = validateDestination(input.destination_url);
  const answers = freezeAnswers(database, input.answers || []);
  const latest = database.prepare('SELECT * FROM application_drafts WHERE claim_id=? ORDER BY version DESC LIMIT 1').get(claimId);
  if (input.supersedes_draft_id != null && Number(input.supersedes_draft_id) !== Number(latest?.id)) {
    fail(409, 'new draft versions must supersede the latest version');
  }
  const version = Number(latest?.version || 0) + 1;
  const payload = draftContentPayload({
    claim_id: claimId, listing_id: evidence.listing.id, version,
    employer: evidence.listing.company || 'Unknown employer', title: evidence.listing.role || 'Untitled role',
    destination_url: destination.url, destination_origin: destination.origin,
    listing_snapshot_generation: evidence.packageRow.listing_snapshot_generation,
    listing_snapshot_hash: evidence.packageRow.listing_snapshot_hash, package_id: evidence.packageRow.id,
    canonical_source_hash: evidence.career.source_sha256,
  }, evidence.receipt, evidence.documents, answers);
  const contentHash = sha256(canonical(payload));
  const blockers = answerBlockers(database, answers);
  return database.transaction(() => {
    const info = database.prepare(`
      INSERT INTO application_drafts
        (claim_id,listing_id,version,supersedes_draft_id,employer,title,destination_url,destination_origin,
         listing_snapshot_generation,listing_snapshot_hash,package_id,package_review_receipt_json,
         package_review_receipt_sha256,document_manifest_json,canonical_source_hash,answers_json,content_sha256)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(claimId, evidence.listing.id, version, latest?.id || null, payload.employer, payload.title,
      destination.url, destination.origin, payload.listing_snapshot_generation, payload.listing_snapshot_hash,
      payload.package_id, JSON.stringify(evidence.receipt), sha256(canonical(evidence.receipt)),
      JSON.stringify(evidence.documents), payload.canonical_source_hash, JSON.stringify(answers), contentHash);
    const draftId = Number(info.lastInsertRowid);
    database.prepare("INSERT INTO application_draft_events (draft_id,kind,payload) VALUES (?,'created',?)")
      .run(draftId, JSON.stringify({ content_sha256: contentHash }));
    if (blockers.length) database.prepare("INSERT INTO application_draft_events (draft_id,kind,payload) VALUES (?,'needs_review',?)")
      .run(draftId, JSON.stringify({ blockers }));
    if (latest) database.prepare("INSERT INTO application_draft_events (draft_id,kind,payload) VALUES (?,'superseded',?)")
      .run(latest.id, JSON.stringify({ superseded_by_draft_id: draftId }));
    return getApplicationDraft(database, draftId);
  })();
}

function latestApprovalEvent(database, approvalId) {
  return database.prepare('SELECT * FROM application_approval_events WHERE approval_id=? ORDER BY id DESC LIMIT 1').get(approvalId);
}

function hydrateDraft(database, row, { evidenceCache = null } = {}) {
  if (!row) return null;
  const answers = parseJson(row.answers_json, 'draft answers');
  const packageReviewReceipt = parseJson(row.package_review_receipt_json, 'package review receipt');
  const documentManifest = parseJson(row.document_manifest_json, 'document manifest');
  const events = database.prepare('SELECT * FROM application_draft_events WHERE draft_id=? ORDER BY id').all(row.id);
  const approvals = database.prepare('SELECT * FROM application_approvals WHERE draft_id=? ORDER BY id').all(row.id)
    .map((approval) => ({ ...approval, events: database.prepare('SELECT * FROM application_approval_events WHERE approval_id=? ORDER BY id').all(approval.id) }));
  const attempts = database.prepare('SELECT * FROM application_execution_attempts WHERE draft_id=? ORDER BY id').all(row.id)
    .map((attempt) => publicAttempt({ ...attempt,
      events: database.prepare('SELECT * FROM application_execution_events WHERE attempt_id=? ORDER BY id').all(attempt.id) }));
  const latestForClaim = database.prepare('SELECT id FROM application_drafts WHERE claim_id=? ORDER BY version DESC LIMIT 1').get(row.claim_id);
  const answer_blockers = answerBlockers(database, answers);
  const readiness_blockers = readinessBlockers(database, row, packageReviewReceipt, documentManifest, answers, evidenceCache);
  const blockers = [...new Set([...answer_blockers, ...readiness_blockers])];
  const approval = approvals.at(-1) || null;
  const approvalRevoked = approval ? latestApprovalEvent(database, approval.id)?.kind === 'revoked' : false;
  let state = blockers.length ? 'needs_review' : 'draft';
  if (approval && !approvalRevoked && blockers.length === 0) state = 'approved';
  if (approvalRevoked) state = 'revoked';
  if (attempts.at(-1)) state = attempts.at(-1).state;
  if (latestForClaim?.id !== row.id) state = 'superseded';
  return { ...row, package_review_receipt: packageReviewReceipt,
    document_manifest: documentManifest, answers, events, approvals, attempts,
    blockers, answer_blockers, readiness_blockers, current_readiness: blockers.length ? 'needs_review' : 'ready',
    state, is_latest_version: latestForClaim?.id === row.id };
}

export function getApplicationDraft(database, draftId) {
  return hydrateDraft(database, database.prepare('SELECT * FROM application_drafts WHERE id=?').get(Number(draftId)));
}

export function listApplicationQueue(database) {
  const evidenceCache = new Map();
  return database.prepare('SELECT * FROM application_drafts ORDER BY created_at DESC, id DESC').all()
    .map((row) => hydrateDraft(database, row, { evidenceCache }));
}

function revalidateDraft(database, draftId) {
  const draft = hydrateDraft(database, database.prepare('SELECT * FROM application_drafts WHERE id=?').get(Number(draftId)),
    { evidenceCache: new Map() });
  if (!draft) fail(404, 'application draft not found');
  if (!draft.is_latest_version) fail(409, 'this application draft was superseded by a newer version');
  if (draft.blockers.length) fail(409, `application draft needs review: ${draft.blockers.join(' ')}`, draft.blockers);
  return draft;
}

export function approveApplicationDraft(database, draftId, expectedHash) {
  const draft = revalidateDraft(database, draftId);
  if (!SHA256_RE.test(expectedHash || '') || expectedHash !== draft.content_sha256) fail(409, 'approval must name the exact current draft content hash');
  return database.transaction(() => {
    let approval = database.prepare('SELECT * FROM application_approvals WHERE draft_id=? AND content_sha256=?').get(draft.id, expectedHash);
    if (approval && latestApprovalEvent(database, approval.id)?.kind === 'revoked') fail(409, 'a revoked approval cannot be reused; create a new draft version');
    if (!approval) {
      const info = database.prepare('INSERT INTO application_approvals (draft_id,content_sha256) VALUES (?,?)').run(draft.id, expectedHash);
      approval = database.prepare('SELECT * FROM application_approvals WHERE id=?').get(info.lastInsertRowid);
      database.prepare("INSERT INTO application_approval_events (approval_id,kind,payload) VALUES (?,'approved',?)")
        .run(approval.id, JSON.stringify({ content_sha256: expectedHash }));
      database.prepare("INSERT INTO application_draft_events (draft_id,kind,payload) VALUES (?,'approved',?)")
        .run(draft.id, JSON.stringify({ approval_id: approval.id, content_sha256: expectedHash }));
    }
    return { ...approval, state: 'approved' };
  })();
}

export function revokeApplicationApproval(database, approvalId, reason) {
  const approval = database.prepare('SELECT * FROM application_approvals WHERE id=?').get(Number(approvalId));
  if (!approval) fail(404, 'application approval not found');
  if (latestApprovalEvent(database, approval.id)?.kind === 'revoked') return { ...approval, state: 'revoked' };
  return database.transaction(() => {
    database.prepare("INSERT INTO application_approval_events (approval_id,kind,payload) VALUES (?,'revoked',?)")
      .run(approval.id, JSON.stringify({ reason: nonblank(reason, 'reason', 1000) }));
    database.prepare("INSERT INTO application_draft_events (draft_id,kind,payload) VALUES (?,'revoked',?)")
      .run(approval.draft_id, JSON.stringify({ approval_id: approval.id }));
    const activeAttempts = database.prepare("SELECT * FROM application_execution_attempts WHERE approval_id=? AND state='in_progress'").all(approval.id);
    for (const attempt of activeAttempts) {
      database.prepare("UPDATE application_execution_attempts SET state='uncertain',updated_at=datetime('now') WHERE id=?").run(attempt.id);
      database.prepare("INSERT INTO application_execution_events (attempt_id,state,evidence_json) VALUES (?,'uncertain',?)")
        .run(attempt.id, JSON.stringify({ reason: 'approval revoked while browser execution was in progress; reconcile before retry' }));
    }
    return { ...approval, state: 'revoked' };
  })();
}

function usableApproval(database, draftId, approvalId) {
  const draft = revalidateDraft(database, draftId);
  const approval = database.prepare('SELECT * FROM application_approvals WHERE id=? AND draft_id=?').get(Number(approvalId), draft.id);
  if (!approval || approval.content_sha256 !== draft.content_sha256) fail(409, 'exact-version approval is missing');
  if (latestApprovalEvent(database, approval.id)?.kind !== 'approved') fail(409, 'application approval is revoked');
  return { draft, approval };
}

function cleanJobUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    const identityParams = [...url.searchParams.entries()].filter(([key]) =>
      /^(?:job(?:id|_id)?|requisition(?:id|_id)?|req(?:id|_id)?|gh_jid)$/i.test(key));
    url.username = ''; url.password = ''; url.search = ''; url.hash = '';
    identityParams.sort(([a], [b]) => a.localeCompare(b)).forEach(([key, value]) => url.searchParams.append(key.toLowerCase(), value));
    url.hostname = url.hostname.toLowerCase();
    url.pathname = url.pathname.replace(/\/{2,}/g, '/').replace(/\/$/, '') || '/';
    return url;
  } catch { return null; }
}

function linkedinJobId(url) {
  const clean = cleanJobUrl(url);
  if (!clean || !/(^|\.)linkedin\.com$/.test(clean.hostname)) return null;
  return clean.pathname.match(/\/jobs\/view\/([^/]+)/i)?.[1] || null;
}

export function applicationJobIdentity(listing, draft) {
  const urls = [listing.source_url, listing.apply_url, draft.destination_url];
  const linkedinId = urls.map(linkedinJobId).find(Boolean);
  if (linkedinId) return { basis: 'linkedin_job_id', provider: 'linkedin.com', external_id: linkedinId };
  const externalId = String(listing.external_job_id || listing.job_id || '').trim();
  if (externalId) {
    const providerUrl = urls.map(cleanJobUrl).find(Boolean);
    const source = String(listing.source || 'unknown').toLowerCase();
    const provider = providerUrl?.hostname || (source.includes('linkedin') ? 'linkedin' : source);
    return { basis: 'captured_external_job_id', provider, external_id: externalId };
  }
  const destination = cleanJobUrl(draft.destination_url);
  if (destination && (destination.pathname !== '/' || destination.search)) {
    return { basis: 'canonical_destination_path', canonical_url: `${destination.origin}${destination.pathname}${destination.search}` };
  }
  const source = cleanJobUrl(listing.source_url);
  if (source && (source.pathname !== '/' || source.search)) {
    return { basis: 'canonical_source_path', canonical_url: `${source.origin}${source.pathname}${source.search}` };
  }
  return { basis: 'conservative_fallback', employer: draft.employer.trim().toLowerCase(),
    title: draft.title.trim().toLowerCase(), destination_origin: draft.destination_origin };
}

function hydrateAttempt(row) {
  return row ? { ...row, job_identity: parseJson(row.application_job_identity_json, 'application job identity'),
    confirmation: row.confirmation_json ? parseJson(row.confirmation_json, 'confirmation') : null } : null;
}

function publicAttempt(row) {
  const hydrated = hydrateAttempt(row);
  if (!hydrated) return null;
  delete hydrated.owner_token; delete hydrated.idempotency_key;
  delete hydrated.application_job_identity_json; delete hydrated.confirmation_json;
  return hydrated;
}

export function applicationHandoff(database, draftId, approvalId, attemptId, ownerToken) {
  const { draft, approval } = usableApproval(database, draftId, approvalId);
  const attempt = database.prepare('SELECT * FROM application_execution_attempts WHERE id=? AND draft_id=? AND approval_id=?')
    .get(Number(attemptId), draft.id, approval.id);
  if (!attempt || ownerToken !== attempt.owner_token) fail(409, 'matching application attempt ownership is required for handoff');
  if (attempt.state !== 'in_progress') fail(409, `attempt is ${attempt.state}; a reusable handoff packet is unavailable`);
  return {
    schema_version: APPLICATION_HANDOFF_VERSION,
    handoff_only: true,
    warning: 'Opening the destination is not submitting. Confirm every field and file in the signed-in browser.',
    application: { draft_id: draft.id, version: draft.version, approval_id: approval.id,
      attempt_id: attempt.id, attempt_state: attempt.state, application_job_key: attempt.application_job_key,
      content_sha256: draft.content_sha256, claim_id: draft.claim_id, employer: draft.employer, title: draft.title,
      destination_url: draft.destination_url, listing_id: draft.listing_id,
      listing_snapshot_generation: draft.listing_snapshot_generation, listing_snapshot_hash: draft.listing_snapshot_hash,
      package_id: draft.package_id, package_review_receipt_sha256: draft.package_review_receipt_sha256,
      canonical_source_hash: draft.canonical_source_hash },
    documents: draft.document_manifest.map((item) => ({ ...item, download_url: `/api/application-package-artifacts/${item.artifact_id}/download` })),
    answers: draft.answers.map(({ question_key, question_text, answer_value, answer_revision_id, category, provenance }) =>
      ({ question_key, question_text, answer_value, answer_revision_id, category, provenance })),
  };
}

export function startExecutionAttempt(database, input = {}) {
  const { draft, approval } = usableApproval(database, Number(input.draft_id), Number(input.approval_id));
  const idempotencyKey = nonblank(input.idempotency_key, 'idempotency_key', 200);
  const existing = database.prepare('SELECT * FROM application_execution_attempts WHERE idempotency_key=?').get(idempotencyKey);
  if (existing) {
    if (existing.draft_id !== draft.id || existing.approval_id !== approval.id) fail(409, 'idempotency key already belongs to another approved application');
    if (input.owner_token !== existing.owner_token) fail(409, 'existing attempt requires its original owner token');
    if (existing.state !== 'in_progress') fail(409, `attempt is ${existing.state}; it cannot be resumed as a fresh handoff`);
    return hydrateAttempt(existing);
  }
  const listing = database.prepare('SELECT * FROM listings WHERE id=?').get(draft.listing_id);
  const jobIdentity = applicationJobIdentity(listing, draft);
  const jobKey = sha256(canonical(jobIdentity));
  const ownerToken = crypto.randomUUID();
  try {
    return database.transaction(() => {
      const conflict = database.prepare("SELECT * FROM application_execution_attempts WHERE application_job_key=? AND state IN ('in_progress','submitted','uncertain') LIMIT 1").get(jobKey);
      if (conflict) fail(409, `application attempt ${conflict.id} already owns this job identity in state ${conflict.state}`);
      const info = database.prepare(`INSERT INTO application_execution_attempts
        (draft_id,approval_id,application_job_key,application_job_identity_json,idempotency_key,owner_token,state)
        VALUES (?,?,?,?,?,?,'in_progress')`).run(draft.id, approval.id, jobKey, JSON.stringify(jobIdentity), idempotencyKey, ownerToken);
      database.prepare("INSERT INTO application_execution_events (attempt_id,state,evidence_json) VALUES (?,'in_progress',?)")
        .run(info.lastInsertRowid, JSON.stringify({ handoff_only: true }));
      return hydrateAttempt(database.prepare('SELECT * FROM application_execution_attempts WHERE id=?').get(info.lastInsertRowid));
    })();
  } catch (error) {
    if (error instanceof ApplicationApprovalError) throw error;
    if (String(error.message).includes('UNIQUE constraint failed')) fail(409, 'another active attempt owns this job identity');
    throw error;
  }
}

function validConfirmation(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(409, 'submitted requires confirmation evidence');
  if (!CONFIRMATION_TYPES.has(value.type)) fail(409, 'confirmation type must be URL, application ID, email ID or user-observed');
  const reference = nonblank(value.reference, 'confirmation reference', 2000);
  const source = nonblank(value.source, 'confirmation source', 500);
  const observedAt = validObservedAt(value.observed_at, 'confirmation observed_at');
  if (value.type === 'url') validateDestination(reference);
  return { type: value.type, reference, source, observed_at: observedAt };
}

function validObservedAt(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    fail(409, `${label} must be an ISO timestamp with a timezone`);
  }
  const observed = new Date(value);
  if (Number.isNaN(observed.valueOf())) fail(409, `${label} must be an ISO timestamp with a timezone`);
  return observed.toISOString();
}

export function transitionExecutionAttempt(database, attemptId, input = {}) {
  const attempt = database.prepare('SELECT * FROM application_execution_attempts WHERE id=?').get(Number(attemptId));
  if (!attempt) fail(404, 'application attempt not found');
  if (input.owner_token !== attempt.owner_token) fail(409, 'application attempt ownership does not match');
  if (attempt.state !== 'in_progress') fail(409, `attempt is ${attempt.state}; reconcile it explicitly before any retry`);
  if (!['submitted', 'uncertain', 'revoked'].includes(input.state)) fail(400, 'state must be submitted, uncertain or revoked');
  const evidence = input.state === 'submitted' ? validConfirmation(input.confirmation)
    : { reason: nonblank(input.reason, 'reason', 1000) };
  return database.transaction(() => {
    database.prepare('UPDATE application_execution_attempts SET state=?,updated_at=datetime(\'now\'),confirmation_json=? WHERE id=?')
      .run(input.state, input.state === 'submitted' ? JSON.stringify(evidence) : null, attempt.id);
    database.prepare('INSERT INTO application_execution_events (attempt_id,state,evidence_json) VALUES (?,?,?)')
      .run(attempt.id, input.state, JSON.stringify(evidence));
    return hydrateAttempt(database.prepare('SELECT * FROM application_execution_attempts WHERE id=?').get(attempt.id));
  })();
}

export function reconcileUncertainAttempt(database, attemptId, input = {}) {
  const attempt = database.prepare('SELECT * FROM application_execution_attempts WHERE id=?').get(Number(attemptId));
  if (!attempt) fail(404, 'application attempt not found');
  if (input.owner_token !== attempt.owner_token) fail(409, 'application attempt ownership does not match');
  if (attempt.state !== 'uncertain') fail(409, 'only uncertain attempts require reconciliation');
  if (!['confirmed_submitted', 'confirmed_not_submitted'].includes(input.outcome)) {
    fail(400, 'reconciliation outcome must be confirmed_submitted or confirmed_not_submitted');
  }
  const evidence = input.outcome === 'confirmed_submitted' ? validConfirmation(input.confirmation) : {
    outcome: 'confirmed_not_submitted', explanation: nonblank(input.explanation, 'explanation', 2000),
    source: nonblank(input.source, 'source', 500),
    observed_at: validObservedAt(input.observed_at, 'observed_at'),
  };
  const nextState = input.outcome === 'confirmed_submitted' ? 'submitted' : 'revoked';
  return database.transaction(() => {
    database.prepare('UPDATE application_execution_attempts SET state=?,updated_at=datetime(\'now\'),confirmation_json=? WHERE id=?')
      .run(nextState, nextState === 'submitted' ? JSON.stringify(evidence) : null, attempt.id);
    database.prepare('INSERT INTO application_execution_events (attempt_id,state,evidence_json) VALUES (?,?,?)')
      .run(attempt.id, nextState, JSON.stringify({ reconciliation: input.outcome, ...evidence }));
    return hydrateAttempt(database.prepare('SELECT * FROM application_execution_attempts WHERE id=?').get(attempt.id));
  })();
}
