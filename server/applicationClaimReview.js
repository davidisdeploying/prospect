import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { publicQualificationClaims } from './qualificationEvidence.js';
import { safeAscii } from './applicationPackageRenderer.js';
import { listingSnapshotHash } from './listingSnapshot.js';

export const CLAIM_REVIEW_VERSION = 'application-claim-review-v2';
export const isSupportedClaimReviewVersion = (version) => ['application-claim-review-v1', CLAIM_REVIEW_VERSION].includes(version);
export class ClaimReviewError extends Error {}
export const reviewHash = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail = (message) => { throw new ClaimReviewError(message); };

// Review the final normalized render model, after education replacement and project naming.
// Employment context travels with bullets so project evidence cannot establish paid tenure.
export function documentReviewUnits(validated) {
  const units = [];
  const add = (id, text, context = '') => {
    if (typeof text === 'string' && text.trim()) units.push({ id, text: safeAscii(text), context: safeAscii(context) });
  };
  const r = validated.resume;
  for (const field of ['name', 'contact_line', 'summary']) add(`resume.${field}`, r[field]);
  r.skills.forEach((text, i) => add(`resume.skills.${i}`, text));
  for (const [i, job] of r.experience.entries()) {
    const context = `Work history: ${job.employer}; ${job.title}; ${job.dates}; ${job.location || ''}`;
    for (const field of ['employer', 'title', 'dates', 'location']) add(`resume.experience.${i}.${field}`, job[field], context);
    job.bullets.forEach((text, j) => add(`resume.experience.${i}.bullets.${j}`, text, context));
  }
  for (const [i, project] of r.projects.entries()) {
    const context = `Personal technical project: ${project.name}; ${project.context}; ${project.dates}`;
    for (const field of ['name', 'context', 'dates']) add(`resume.projects.${i}.${field}`, project[field], context);
    project.bullets.forEach((text, j) => add(`resume.projects.${i}.bullets.${j}`, text, context));
  }
  for (const field of ['education', 'certifications']) r[field].forEach((text, i) => add(`resume.${field}.${i}`, text));
  add('cover_letter.salutation', validated.cover_letter.salutation);
  validated.cover_letter.paragraphs.forEach((text, i) => add(`cover_letter.paragraphs.${i}`, text));
  add('cover_letter.closing', validated.cover_letter.closing);
  return units;
}

export function createClaimReviewInput({ validated, packageRow, career, baseline, listing }) {
  if (career.source_sha256 !== packageRow.career_claims_sha256) fail('Canonical qualifications changed after this package was prepared; regenerate.');
  if (!listing || listing.id !== packageRow.listing_id
    || Number(listing.snapshot_generation || 1) !== Number(packageRow.listing_snapshot_generation)
    || listingSnapshotHash(listing) !== packageRow.listing_snapshot_hash) fail('Listing snapshot changed after this package was prepared; regenerate.');
  const listingSource = {
    source_id: `listing:${listing.id}:generation:${listing.snapshot_generation || 1}`,
    snapshot_sha256: listingSnapshotHash(listing),
    fields: Object.fromEntries(['company', 'role', 'location', 'description'].map((field) => [field, String(listing[field] || '')])),
  };
  if (!listingSource.fields.description.trim() || JSON.stringify(listingSource).length > 200000) fail('No bounded captured job description is available for review.');
  const units = documentReviewUnits(validated);
  // Only identity/contact formatting may be preserved from an approved baseline. Employment
  // metadata and duties are qualification claims and have no baseline-as-evidence exception.
  const identity = {};
  for (const unit of units) {
    if (unit.id === 'resume.name' && unit.text === safeAscii(career.person)) identity[unit.id] = 'canonical person';
    if (unit.id === 'resume.contact_line' && safeAscii(baseline?.body || '').includes(unit.text)) identity[unit.id] = 'exact approved baseline contact metadata; not a qualification';
  }
  const payload = {
    version: CLAIM_REVIEW_VERSION, package_id: packageRow.id,
    canonical_sha256: career.source_sha256, canonical_schema_version: career.schema_version,
    baseline_resume_version_id: packageRow.baseline_resume_version_id,
    baseline_body_sha256: reviewHash(baseline?.body || ''),
    document_sha256: reviewHash(units), units, identity_metadata: identity,
    qualifications: publicQualificationClaims(career),
    listing: listingSource,
  };
  if (!payload.qualifications.length || !units.length || units.length > 400) fail('No complete, bounded canonical review input is available.');
  return { ...payload, input_sha256: reviewHash(payload) };
}

// Intent and motivation are not qualifications. The independent reviewer owns semantic
// classification; this extra guard blocks common first-person factual assertions from using
// role-only citations, without treating every pronoun as an experience claim.
const PERSONAL_QUALIFICATION = /\b(?:i|we)\s+(?:have|had|hold|held|earned|completed|administer|administered|built|maintain|maintained|managed|deployed|worked|supported|provided|bring|offer|led|operated|configured|installed|am certified|am experienced|am skilled|am proficient)\b|\b(?:my|our)\s+(?:(?:professional|technical|prior|earlier|relevant|production|enterprise)\s+){0,3}(?:experience|background|skills|expertise|degree|certification|employment|tenure|training)\b/i;

export function validateClaimReview(response, input) {
  if (!isSupportedClaimReviewVersion(input?.version) || !response || response.version !== input.version || response.input_sha256 !== input.input_sha256
    || !Array.isArray(response.units) || response.units.length !== input.units.length) fail('Claim review is malformed, stale, or omits document statements.');
  const claims = new Map(input.qualifications.map((claim) => [claim.claim_id, claim]));
  const expected = new Map(input.units.map((unit) => [unit.id, unit]));
  const seen = new Set();
  const findings = [];
  for (const row of response.units) {
    const unit = expected.get(row?.unit_id);
    if (!unit || seen.has(row.unit_id) || row.text !== unit.text) fail('Claim review contains duplicate, unknown, or altered statements.');
    seen.add(row.unit_id);
    if (!['supported', 'overstated', 'unsupported', 'uncertain', 'non_claim', 'identity_metadata'].includes(row.verdict)
      || typeof row.reason !== 'string' || !row.reason.trim() || row.reason.length > 2500
      || !Array.isArray(row.evidence) || row.evidence.length > 30) fail(`Invalid claim review verdict for ${unit.id}.`);
    if (row.verdict === 'identity_metadata' && !input.identity_metadata[unit.id]) fail(`Unapproved identity metadata exception: ${unit.id}.`);
    if (row.verdict === 'non_claim' && !unit.id.startsWith('cover_letter.')) fail(`Factual resume content cannot bypass review as non-claim: ${unit.id}.`);
    if (input.version === 'application-claim-review-v1') {
      // Preserve verification of immutable historical reports; new reviews always use v2.
      if (row.verdict === 'supported' && !row.evidence.length) fail(`Supported statement has no canonical evidence: ${unit.id}.`);
    } else {
      const scope = row.scope;
      if (row.verdict === 'supported') {
        if (!['qualification', 'role', 'mixed'].includes(scope)) fail(`Supported statement lacks its evidence scope: ${unit.id}.`);
        if (scope !== 'qualification' && !/^cover_letter\.paragraphs\.\d+$/.test(unit.id)) fail(`Listing evidence is restricted to cover-letter role context: ${unit.id}.`);
        // Common factual personal assertions cannot use a role-only exception.
        // The independent reviewer still has to inspect every assertion and implication.
        if (scope === 'role' && PERSONAL_QUALIFICATION.test(unit.text)) fail(`Personal statement cannot use role-only evidence: ${unit.id}.`);
        if (scope !== 'role' && !row.evidence.length) fail(`Supported statement has no canonical evidence: ${unit.id}.`);
        if (scope === 'role' && row.evidence.length) fail(`Role-only statement mixes qualification evidence: ${unit.id}.`);
      }
      if (!Array.isArray(row.listing_evidence) || row.listing_evidence.length > 20) fail(`Invalid listing evidence for ${unit.id}.`);
      if (row.verdict === 'supported' && scope === 'qualification' && row.listing_evidence.length) fail(`Qualification-only statement mixes listing evidence: ${unit.id}.`);
      if (row.verdict === 'supported' && ['role', 'mixed'].includes(scope) && !row.listing_evidence.length) fail(`Role statement has no captured listing evidence: ${unit.id}.`);
      for (const cited of row.listing_evidence) {
        const field = input.listing.fields[cited?.source_field];
        if (cited?.source_id !== input.listing.source_id || cited.snapshot_sha256 !== input.listing.snapshot_sha256
          || !Object.hasOwn(input.listing.fields, cited.source_field) || typeof cited.quote !== 'string'
          || !cited.quote.trim() || !field.includes(cited.quote)) fail(`Unknown, stale or misquoted listing evidence for ${unit.id}.`);
      }
    }
    for (const cited of row.evidence) {
      const claim = claims.get(cited?.claim_id);
      if (!claim || !['claim', 'safe_language'].includes(cited.source_field) || cited.quote !== claim[cited.source_field]) {
        fail(`Unknown, ineligible or misquoted canonical evidence for ${unit.id}.`);
      }
    }
    if (['overstated', 'unsupported', 'uncertain'].includes(row.verdict)) findings.push({ unit_id: unit.id, text: unit.text, verdict: row.verdict, reason: row.reason, suggested_rewrite: typeof row.suggested_rewrite === 'string' ? row.suggested_rewrite.slice(0, 2000) : null });
  }
  return { passed: findings.length === 0, unit_count: seen.size, findings };
}

function readJson(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) fail('Review evidence is not a bounded regular file.');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function atomicJson(file, value) {
  const temp = `${file}.tmp-${crypto.randomUUID()}`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  fs.renameSync(temp, file);
}

function persistReport({ input, result, outcome, error, artifactRoot, now }) {
  const date = now.toISOString().slice(0, 10);
  const report = { version: CLAIM_REVIEW_VERSION, input, reviewer: result ? {
    token: result.token, provider: result.provider, model: result.model, response_token_match: result.responseTokenMatch === true,
  } : null, response: result?.draft || null, outcome: outcome || { passed: false, error } };
  const bytes = JSON.stringify(report, null, 2) + '\n';
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const directory = path.join(path.resolve(artifactRoot), date.slice(0, 4), date,
    `prospect-worker-prospect-package-${input.package_id}-claim-review-${input.input_sha256.slice(0, 12)}-${sha256.slice(0, 12)}`);
  const reportPath = path.join(directory, 'claim-review.json');
  if (fs.existsSync(directory)) {
    if (crypto.createHash('sha256').update(fs.readFileSync(reportPath)).digest('hex') !== sha256) fail('Immutable claim review report differs from the cached result.');
  } else {
    fs.mkdirSync(path.dirname(directory), { recursive: true });
    const temp = `${directory}.tmp-${crypto.randomUUID()}`; fs.mkdirSync(temp);
    fs.writeFileSync(path.join(temp, 'claim-review.json'), bytes, { flag: 'wx', mode: 0o600 });
    const central = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', dateStyle: 'short', timeStyle: 'long' }).format(now);
    fs.writeFileSync(path.join(temp, 'MANIFEST.md'), `# Claim review artifact manifest\n\n- Created: ${now.toISOString()} UTC / ${central}\n- Project: Career\n- Producing seat: prospect-worker\n- Model/provider: ${result?.model || 'unavailable'} / ${result?.provider || 'unavailable'}\n- Source task/token: ${result?.token || `package-${input.package_id}`}\n- Purpose: independent pre-Ready review of every rendered statement\n- Sensitivity: private career information\n- Retention: keep with package; never submitted\n- Source authority: canonical Career hash ${input.canonical_sha256}; this report is a generated derivative\n\n| File | SHA-256 | Role |\n|---|---|---|\n| claim-review.json | ${sha256} | generated review and frozen source input |\n`, { flag: 'wx' });
    fs.renameSync(temp, directory);
  }
  return { report_path: reportPath, report_sha256: sha256 };
}

export async function reviewApplicationClaims({ provider, input, authorToken, stageDir, artifactRoot, now = new Date() }) {
  const inputPath = path.join(stageDir, 'claim-review-input.json');
  const statePath = path.join(stageDir, 'claim-review-run.json');
  const responsePath = path.join(stageDir, 'claim-review-response.json');
  let result;
  let outcome;
  try {
    if (fs.existsSync(inputPath)) {
      if (reviewHash(readJson(inputPath)) !== reviewHash(input)) fail('Reviewed document or canonical input changed; regenerate instead of reusing a review.');
    } else atomicJson(inputPath, input);
    const state = fs.existsSync(statePath) ? readJson(statePath) : null;
    if (state && (state.input_sha256 !== input.input_sha256 || !state.token || state.token === authorToken)) fail('Review run is not independent or is stale.');
    if (state?.response_token_match === true) {
      const response = readJson(responsePath);
      if (reviewHash(response) !== state.response_sha256) fail('Verified claim review response hash drift.');
      result = { token: state.token, provider: state.provider, model: state.model, responseTokenMatch: true, draft: response };
    } else if (state?.token) {
      if (typeof provider.resumeReview !== 'function') fail('Prior review token cannot be safely resumed.');
      result = await provider.resumeReview({ token: state.token, stagingPath: responsePath });
    } else {
      if (typeof provider.review !== 'function') fail('Independent canonical claim reviewer is unavailable.');
      result = await provider.review({ input, inputPath, stagingPath: responsePath,
        onToken: (metadata) => {
          if (!metadata.token || metadata.token === authorToken) fail('Review must use a separate provider run.');
          atomicJson(statePath, { ...metadata, input_sha256: input.input_sha256 });
        },
      });
    }
    const dispatched = readJson(statePath);
    if (result.responseTokenMatch !== true || !result.token || result.token !== dispatched.token || result.token === authorToken) fail('Independent reviewer did not prove its exact response token.');
    const response = readJson(responsePath);
    if (reviewHash(response) !== reviewHash(result.draft)) fail('Claim review response differs from provider output.');
    atomicJson(statePath, { token: result.token, provider: result.provider, model: result.model,
      input_sha256: input.input_sha256, response_token_match: true, response_sha256: reviewHash(response) });
    outcome = validateClaimReview(response, input);
    const report = persistReport({ input, result, outcome, artifactRoot, now });
    if (!outcome.passed) {
      const details = outcome.findings.slice(0, 3).map((row) => `${row.unit_id}: ${row.reason}`).join(' ');
      const error = new ClaimReviewError(`${outcome.findings.length} statement(s) need canonical review. ${details}`);
      error.report = report; error.findings = outcome.findings;
      throw error;
    }
    return { version: CLAIM_REVIEW_VERSION, input_sha256: input.input_sha256,
      canonical_sha256: input.canonical_sha256, document_sha256: input.document_sha256,
      run_token: result.token, provider: result.provider, model: result.model,
      response_token_match: true, unit_count: outcome.unit_count, ...report };
  } catch (error) {
    if (error instanceof ClaimReviewError && error.report) throw error;
    const wrapped = new ClaimReviewError(`Canonical claim check could not pass: ${String(error.message || error).slice(0, 1500)}`);
    try { wrapped.report = persistReport({ input, result, outcome: null, error: wrapped.message, artifactRoot, now }); }
    catch (reportError) { wrapped.message += ` Review report could not be preserved: ${String(reportError.message).slice(0, 300)}`; }
    throw wrapped;
  }
}
