import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Releases are immutable. Persist recovery bundles beside the writable runtime database.
export const DELETED_CLAIMS_DIR = path.join(__dirname, '..', 'data', 'deleted-claims');
export function deletedClaimsDirectory(db) {
  return db?.name && db.name !== ':memory:'
    ? path.join(path.dirname(path.resolve(db.name)), 'deleted-claims')
    : DELETED_CLAIMS_DIR;
}

export class ClaimDeleteError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function gatherClaimBundle(db, claimId) {
  const claim = db.prepare('SELECT * FROM claims WHERE id = ?').get(claimId);
  if (!claim) throw new ClaimDeleteError(404, 'claim not found');

  const listing = claim.listing_id != null
    ? db.prepare('SELECT * FROM listings WHERE id = ?').get(claim.listing_id)
    : null;

  const hasScout = db.prepare(`
    SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='scout_discoveries'
  `).get().n > 0;
  const hasTable = (name) => db.prepare(`
    SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name=?
  `).get(name).n > 0;
  const hasCommitments = hasTable('next_action_commitments');
  const hasInterviews = hasTable('interviews');
  const hasQuestions = hasTable('interview_questions');
  const hasArtifacts = hasTable('company_process_artifacts');
  const hasOutreach = hasTable('outreach_threads');
  const hasVendorStatus = hasTable('vendor_status_observations');
  const hasPredictions = hasTable('claim_predictions');
  const hasAdvisorOutputs = hasTable('advisor_outputs');
  const hasOffers = hasTable('claim_offers');
  const hasJobAudits = hasTable('job_listing_audits');
  const hasApplicationPackages = hasTable('application_packages');
  const hasApplicationGenerationJobs = hasTable('application_generation_jobs');
  const hasApplicationDrafts = hasTable('application_drafts');
  const hasSalaryGuidance = hasTable('salary_guidance');
  const hasInterviewPreparations = hasTable('interview_preparations');
  const hasInterviewResearchJobs = hasTable('interview_research_jobs');
  const packageIds = hasApplicationPackages
    ? db.prepare('SELECT id FROM application_packages WHERE claim_id = ?').all(claimId).map((row) => row.id)
    : [];
  const packagePlaceholders = packageIds.map(() => '?').join(',');
  const preparationIds = hasInterviewPreparations
    ? db.prepare('SELECT id FROM interview_preparations WHERE claim_id = ?').all(claimId).map((row) => row.id)
    : [];
  const preparationPlaceholders = preparationIds.map(() => '?').join(',');
  const draftIds = hasApplicationDrafts
    ? db.prepare('SELECT id FROM application_drafts WHERE claim_id = ?').all(claimId).map((row) => row.id)
    : [];
  const draftPlaceholders = draftIds.map(() => '?').join(',');
  const approvalIds = draftIds.length
    ? db.prepare(`SELECT id FROM application_approvals WHERE draft_id IN (${draftPlaceholders})`).all(...draftIds).map((row) => row.id)
    : [];
  const approvalPlaceholders = approvalIds.map(() => '?').join(',');
  const attemptIds = draftIds.length
    ? db.prepare(`SELECT id FROM application_execution_attempts WHERE draft_id IN (${draftPlaceholders})`).all(...draftIds).map((row) => row.id)
    : [];
  const attemptPlaceholders = attemptIds.map(() => '?').join(',');

  return {
    claim,
    listing,
    claim_notes: db.prepare('SELECT * FROM claim_notes WHERE claim_id = ?').all(claimId),
    stage_transitions: db.prepare('SELECT * FROM stage_transitions WHERE claim_id = ?').all(claimId),
    contacts: db.prepare('SELECT * FROM contacts WHERE claim_id = ?').all(claimId),
    claim_events: db.prepare('SELECT * FROM claim_events WHERE claim_id = ?').all(claimId),
    resume_version_sends: db.prepare('SELECT * FROM resume_version_sends WHERE claim_id = ?').all(claimId),
    next_action_commitments: hasCommitments
      ? db.prepare('SELECT * FROM next_action_commitments WHERE claim_id = ?').all(claimId)
      : [],
    claim_offers: hasOffers
      ? db.prepare('SELECT * FROM claim_offers WHERE claim_id = ?').all(claimId)
      : [],
    interviews: hasInterviews
      ? db.prepare('SELECT * FROM interviews WHERE claim_id = ?').all(claimId)
      : [],
    interview_questions: hasQuestions
      ? db.prepare('SELECT * FROM interview_questions WHERE claim_id = ?').all(claimId)
      : [],
    // Recorded for the backup only. These artifacts are NOT deleted with the claim -- see the
    // cascade below.
    company_process_artifacts: hasArtifacts
      ? db.prepare('SELECT * FROM company_process_artifacts WHERE source_claim_id = ?').all(claimId)
      : [],
    advisor_outputs: hasAdvisorOutputs
      ? db.prepare("SELECT * FROM advisor_outputs WHERE subject_type = 'claim' AND subject_id = ?").all(claimId)
      : [],
    claim_predictions: hasPredictions
      ? db.prepare('SELECT * FROM claim_predictions WHERE claim_id = ?').all(claimId)
      : [],
    vendor_status_observations: hasVendorStatus
      ? db.prepare('SELECT * FROM vendor_status_observations WHERE claim_id = ?').all(claimId)
      : [],
    // Recorded for the backup only; these threads are unlinked, not deleted.
    outreach_threads: hasOutreach
      ? db.prepare('SELECT * FROM outreach_threads WHERE converted_claim_id = ?').all(claimId)
      : [],
    listing_skills: listing
      ? db.prepare('SELECT * FROM listing_skills WHERE listing_id = ?').all(listing.id)
      : [],
    listing_advisories: listing
      ? db.prepare('SELECT * FROM listing_advisories WHERE listing_id = ?').all(listing.id)
      : [],
    job_listing_audits: hasJobAudits
      ? db.prepare('SELECT * FROM job_listing_audits WHERE claim_id = ? OR listing_id = ?').all(claimId, listing?.id ?? -1)
      : [],
    application_packages: hasApplicationPackages
      ? db.prepare('SELECT * FROM application_packages WHERE claim_id = ?').all(claimId)
      : [],
    application_package_artifacts: packageIds.length
      ? db.prepare(`SELECT * FROM application_package_artifacts WHERE package_id IN (${packagePlaceholders})`).all(...packageIds)
      : [],
    application_package_events: packageIds.length
      ? db.prepare(`SELECT * FROM application_package_events WHERE package_id IN (${packagePlaceholders})`).all(...packageIds)
      : [],
    application_generation_jobs: hasApplicationGenerationJobs
      ? db.prepare('SELECT * FROM application_generation_jobs WHERE claim_id = ?').all(claimId)
      : [],
    application_drafts: hasApplicationDrafts
      ? db.prepare('SELECT * FROM application_drafts WHERE claim_id = ?').all(claimId)
      : [],
    application_draft_events: draftIds.length
      ? db.prepare(`SELECT * FROM application_draft_events WHERE draft_id IN (${draftPlaceholders})`).all(...draftIds)
      : [],
    application_approvals: draftIds.length
      ? db.prepare(`SELECT * FROM application_approvals WHERE draft_id IN (${draftPlaceholders})`).all(...draftIds)
      : [],
    application_approval_events: approvalIds.length
      ? db.prepare(`SELECT * FROM application_approval_events WHERE approval_id IN (${approvalPlaceholders})`).all(...approvalIds)
      : [],
    application_execution_attempts: draftIds.length
      ? db.prepare(`SELECT * FROM application_execution_attempts WHERE draft_id IN (${draftPlaceholders})`).all(...draftIds)
      : [],
    application_execution_events: attemptIds.length
      ? db.prepare(`SELECT * FROM application_execution_events WHERE attempt_id IN (${attemptPlaceholders})`).all(...attemptIds)
      : [],
    salary_guidance: hasSalaryGuidance
      ? db.prepare('SELECT * FROM salary_guidance WHERE claim_id = ?').all(claimId)
      : [],
    interview_preparations: hasInterviewPreparations
      ? db.prepare('SELECT * FROM interview_preparations WHERE claim_id = ?').all(claimId)
      : [],
    interview_preparation_artifacts: preparationIds.length
      ? db.prepare(`SELECT * FROM interview_preparation_artifacts WHERE preparation_id IN (${preparationPlaceholders})`).all(...preparationIds)
      : [],
    interview_preparation_events: preparationIds.length
      ? db.prepare(`SELECT * FROM interview_preparation_events WHERE preparation_id IN (${preparationPlaceholders})`).all(...preparationIds)
      : [],
    interview_research_jobs: hasInterviewResearchJobs
      ? db.prepare('SELECT * FROM interview_research_jobs WHERE claim_id = ?').all(claimId)
      : [],
    scout_discoveries: hasScout
      ? db.prepare('SELECT * FROM scout_discoveries WHERE linked_claim_id = ?').all(claimId)
      : [],
  };
}

// Writes the full pre-delete bundle to disk BEFORE any DELETE statement runs — the caller must
// never begin the transaction if this throws (a failed backup means nothing gets deleted).
function writeBackup(backupDir, claimId, bundle) {
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/:/g, '');
  const filePath = path.join(backupDir, `${claimId}-${stamp}.json`);
  fs.writeFileSync(filePath, JSON.stringify(bundle, null, 2), { flag: 'wx', mode: 0o600 });
  return filePath;
}

// deleteClaimById(db, claimId, backupDir) -> {deleted, listing_deleted, backup_path}
// FK-ordered cascade (schema has no ON DELETE clause anywhere -- every FK is RESTRICT):
// claim_notes -> stage_transitions -> contacts -> claim_events -> resume_version_sends ->
// next_action_commitments -> claim_offers plus any Scout links -> claims,
// then the listing IFF no other claim or repost still references it. Whole cascade runs in one
// transaction, backup-first.
export function deleteClaimById(db, claimId, backupDir = deletedClaimsDirectory(db)) {
  const bundle = gatherClaimBundle(db, claimId);
  let backupPath;
  try { backupPath = writeBackup(backupDir, claimId, bundle); }
  catch (cause) {
    const error = new ClaimDeleteError(503, 'Claim was not deleted because its recovery backup could not be saved. Please try again after backup storage is repaired.');
    error.cause = cause;
    throw error;
  }
  const listingId = bundle.claim.listing_id;

  let listingDeleted = false;

  db.transaction(() => {
    db.prepare('DELETE FROM claim_notes WHERE claim_id = ?').run(claimId);
    db.prepare('DELETE FROM stage_transitions WHERE claim_id = ?').run(claimId);
    db.prepare('DELETE FROM contacts WHERE claim_id = ?').run(claimId);
    db.prepare('DELETE FROM claim_events WHERE claim_id = ?').run(claimId);
    db.prepare('DELETE FROM resume_version_sends WHERE claim_id = ?').run(claimId);
    // Every FK in this schema is RESTRICT, so a child table added by a later migration MUST be
    // added here too or hard delete starts failing the moment its first row exists.
    if (bundle.next_action_commitments.length) {
      db.prepare('DELETE FROM next_action_commitments WHERE claim_id = ?').run(claimId);
    }
    if (bundle.claim_offers.length) {
      db.prepare('DELETE FROM claim_offers WHERE claim_id = ?').run(claimId);
    }
    // Preparations can reference interviews and listings, so preserve and release their
    // complete immutable ledger before either parent is deleted. Artifact files remain on
    // disk beside the backup; this operation never silently removes durable deliverables.
    if (bundle.interview_preparations.length) {
      if (bundle.interview_research_jobs.length) {
        db.prepare('DELETE FROM interview_research_jobs WHERE claim_id = ?').run(claimId);
      }
      db.prepare('DELETE FROM interview_preparation_artifacts WHERE preparation_id IN (SELECT id FROM interview_preparations WHERE claim_id = ?)').run(claimId);
      db.prepare('DELETE FROM interview_preparation_events WHERE preparation_id IN (SELECT id FROM interview_preparations WHERE claim_id = ?)').run(claimId);
      db.prepare('DELETE FROM interview_preparations WHERE claim_id = ?').run(claimId);
    }
    // interview_questions references interviews, so questions go first.
    if (bundle.interview_questions.length) {
      db.prepare('DELETE FROM interview_questions WHERE claim_id = ?').run(claimId);
    }
    if (bundle.interviews.length) {
      db.prepare('DELETE FROM interviews WHERE claim_id = ?').run(claimId);
    }
    // advisor_outputs has no FK (subject_id is a loose pair, see migration 025), so this is
    // cleanup rather than an FK requirement -- but leaving orphaned judgments about a deleted
    // claim would let a later id reuse inherit another claim's verdicts.
    if (bundle.advisor_outputs.length) {
      db.prepare("DELETE FROM advisor_outputs WHERE subject_type = 'claim' AND subject_id = ?").run(claimId);
    }
    if (bundle.claim_predictions.length) {
      db.prepare('DELETE FROM claim_predictions WHERE claim_id = ?').run(claimId);
    }
    if (bundle.vendor_status_observations.length) {
      db.prepare('DELETE FROM vendor_status_observations WHERE claim_id = ?').run(claimId);
    }
    // §6.4 process artifacts are COMPANY-scoped and deliberately outlive the claim they were
    // learned from -- how a company runs its assessment is still true after this application
    // ends. source_claim_id is only provenance, so it is released rather than cascaded, the same
    // way a Scout discovery is unlinked rather than destroyed.
    if (bundle.company_process_artifacts.length) {
      db.prepare('UPDATE company_process_artifacts SET source_claim_id = NULL WHERE source_claim_id = ?').run(claimId);
    }
    // §6.6 origin edge: the thread is real history and outlives the claim it produced. Release
    // the edge and leave the status alone -- the outreach DID convert, and rewriting that to
    // 'open' would falsify the record to keep a column tidy.
    if (bundle.outreach_threads.length) {
      db.prepare('UPDATE outreach_threads SET converted_claim_id = NULL WHERE converted_claim_id = ?').run(claimId);
    }
    if (bundle.scout_discoveries.length) {
      db.prepare(`
        UPDATE scout_discoveries SET linked_claim_id=NULL, status='new' WHERE linked_claim_id=?
      `).run(claimId);
    }
    // Package rows, artifacts, events, and audits are append-only during normal operation.
    // Explicit claim deletion is the
    // product's existing backup-first destructive boundary, so the complete rows above are
    // preserved in the recovery bundle before their restrictive FKs are released.
    if (bundle.application_generation_jobs.length) {
      db.prepare('DELETE FROM application_generation_jobs WHERE claim_id = ?').run(claimId);
    }
    if (bundle.application_drafts.length) {
      db.prepare('DELETE FROM application_execution_events WHERE attempt_id IN (SELECT id FROM application_execution_attempts WHERE draft_id IN (SELECT id FROM application_drafts WHERE claim_id = ?))').run(claimId);
      db.prepare('DELETE FROM application_execution_attempts WHERE draft_id IN (SELECT id FROM application_drafts WHERE claim_id = ?)').run(claimId);
      db.prepare('DELETE FROM application_approval_events WHERE approval_id IN (SELECT id FROM application_approvals WHERE draft_id IN (SELECT id FROM application_drafts WHERE claim_id = ?))').run(claimId);
      db.prepare('DELETE FROM application_approvals WHERE draft_id IN (SELECT id FROM application_drafts WHERE claim_id = ?)').run(claimId);
      db.prepare('DELETE FROM application_draft_events WHERE draft_id IN (SELECT id FROM application_drafts WHERE claim_id = ?)').run(claimId);
      db.prepare('DELETE FROM application_drafts WHERE claim_id = ?').run(claimId);
    }
    if (bundle.application_packages.length) {
      db.prepare('DELETE FROM application_package_artifacts WHERE package_id IN (SELECT id FROM application_packages WHERE claim_id = ?)').run(claimId);
      db.prepare('DELETE FROM application_package_events WHERE package_id IN (SELECT id FROM application_packages WHERE claim_id = ?)').run(claimId);
      db.prepare('DELETE FROM application_packages WHERE claim_id = ?').run(claimId);
    }
    if (bundle.job_listing_audits.length) {
      db.prepare('DELETE FROM job_listing_audits WHERE claim_id = ?').run(claimId);
    }
    if (bundle.salary_guidance.length) {
      db.prepare('DELETE FROM salary_guidance WHERE claim_id = ?').run(claimId);
    }
    db.prepare('DELETE FROM claims WHERE id = ?').run(claimId);

    if (listingId != null) {
      const { c: claimCount } = db.prepare('SELECT COUNT(*) AS c FROM claims WHERE listing_id = ?').get(listingId);
      const { c: repostCount } = db.prepare('SELECT COUNT(*) AS c FROM listings WHERE repost_of = ?').get(listingId);
      if (claimCount === 0 && repostCount === 0) {
        db.prepare('DELETE FROM listing_skills WHERE listing_id = ?').run(listingId);
        db.prepare('DELETE FROM listing_advisories WHERE listing_id = ?').run(listingId);
        db.prepare('DELETE FROM listings_vec WHERE listing_id = ?').run(BigInt(listingId));
        db.prepare('DELETE FROM listings WHERE id = ?').run(listingId);
        listingDeleted = true;
      }
    }
  })();

  return { deleted: true, listing_deleted: listingDeleted, backup_path: backupPath };
}
