import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createClaimReviewInput, validateClaimReview, reviewApplicationClaims, documentReviewUnits, reviewHash } from '../server/applicationClaimReview.js';
import { publicQualificationClaims } from '../server/qualificationEvidence.js';

const canonical = { source_sha256: 'a'.repeat(64), schema_version: 2, person: 'David Gomez', claims: [
  { claim_id: 'linux-projects', kind: 'skill', status: 'current', evidence_class: 'P2', public_safe_status: true, claim: 'Administers Linux in a personal homelab.', safe_language: 'Linux homelab administration.', prohibited_inference: ['professional Linux administrator tenure'], source_refs: ['project record'] },
  { claim_id: 'cloud-course', kind: 'skill', status: 'completed', evidence_class: 'C1', public_safe_status: true, claim: 'Completed AWS coursework.', safe_language: 'AWS coursework.', prohibited_inference: ['AWS certification'], source_refs: ['transcript'] },
] };
const document = {
  resume: { name: 'David Gomez', contact_line: 'Dallas | career@example.test', summary: 'Linux homelab administration.', skills: ['Linux homelab administration.'], experience: [{ employer: 'Example', title: 'Technician', dates: '2020–2025', location: 'Dallas', bullets: ['Documented hardware work.'] }], projects: [{ name: 'Personal Linux fleet', context: 'Personal homelab', dates: 'Ongoing', bullets: ['Administers Linux in a personal homelab.'] }], education: ['AWS coursework.'], certifications: [] },
  cover_letter: { salutation: 'Dear Hiring Team,', paragraphs: ['I am applying for this role.', 'I administer a personal Linux homelab.'], closing: 'Sincerely, David Gomez' },
};
const listing = { id: 7, snapshot_generation: 2, snapshot_hash: 'b'.repeat(64), company: 'Example', role: 'Support Technician', location: 'Dallas', description: 'The role focuses on troubleshooting, documentation, and user support.' };
const makeInput = (validated = document, career = canonical) => createClaimReviewInput({ validated, career, packageRow: { id: 1, baseline_resume_version_id: 2, career_claims_sha256: canonical.source_sha256, listing_id: 7, listing_snapshot_generation: 2, listing_snapshot_hash: listing.snapshot_hash }, listing, baseline: { body: 'David Gomez\nDallas | career@example.test' } });
// Explicit mock verdicts test the gate protocol; they are not a semantic-review implementation.
function response(input) {
  return { version: input.version, input_sha256: input.input_sha256, units: input.units.map((unit) => ({ unit_id: unit.id, text: unit.text, scope: 'qualification', listing_evidence: [], verdict: input.identity_metadata[unit.id] ? 'identity_metadata' : 'supported', evidence: input.identity_metadata[unit.id] ? [] : [{ claim_id: 'linux-projects', source_field: 'safe_language', quote: canonical.claims[0].safe_language }], reason: 'Explicit test reviewer fixture.' })) };
}

 test('coverage includes final text, all employment/project metadata and both documents', () => {
  const input = makeInput();
  assert.equal(input.units.length, 18);
  assert.ok(input.units.some((u) => u.id === 'resume.experience.0.dates' && u.text === '2020-2025'));
  assert.ok(input.units.find((u) => u.id === 'resume.experience.0.bullets.0').context.startsWith('Work history:'));
  assert.ok(input.units.find((u) => u.id === 'resume.projects.0.bullets.0').context.startsWith('Personal technical project:'));
  assert.ok(input.units.some((u) => u.id === 'cover_letter.paragraphs.1'));
  assert.deepEqual(Object.keys(input.identity_metadata), ['resume.name', 'resume.contact_line']);
  assert.equal(input.document_sha256, reviewHash(documentReviewUnits(document)));
  assert.equal(validateClaimReview(response(input), input).passed, true);
});

test('private, unfinished, unsupported and targeting records cannot become qualification evidence', () => {
  const seed = canonical.claims[0];
  const extra = [
    { public_safe_status: false }, { status: 'planned' }, { status: 'in_progress' }, { evidence_class: 'X0' }, { kind: 'preference' }, { kind: 'job-family' },
  ].map((change, i) => ({ ...seed, claim_id: `excluded-${i}`, ...change }));
  assert.deepEqual(publicQualificationClaims({ claims: [...canonical.claims, ...extra] }).map((c) => c.claim_id), ['linux-projects', 'cloud-course']);
  const input = makeInput(); const output = response(input); output.units[2].evidence[0].claim_id = 'excluded-0';
  assert.throws(() => validateClaimReview(output, input), /ineligible/);
});

test('a valid author citation never overrides an independent overstatement or missing-evidence verdict', () => {
  for (const verdict of ['overstated', 'unsupported', 'uncertain']) {
    const draft = structuredClone(document); draft.resume.summary = 'AWS certified with five years administering production Kubernetes.';
    const input = makeInput(draft); const output = response(input);
    output.units.find((u) => u.unit_id === 'resume.summary').verdict = verdict;
    output.units.find((u) => u.unit_id === 'resume.summary').reason = 'Coursework and a personal project do not establish certification or professional tenure.';
    const result = validateClaimReview(output, input);
    assert.equal(result.passed, false); assert.equal(result.findings.length, 1);
    assert.equal(result.findings[0].text, draft.resume.summary);
  }
});

test('missing, duplicate, altered, stale and falsely exempted statements fail closed', () => {
  const input = makeInput();
  const mutations = [
    (r) => r.units.pop(), (r) => { r.units[1] = r.units[0]; },
    (r) => { r.units[2].unit_id = 'unknown'; }, (r) => { r.units[2].text += ' changed'; },
    (r) => { r.input_sha256 = 'stale'; }, (r) => { r.units[2].verdict = 'non_claim'; },
    (r) => { r.units[2].verdict = 'identity_metadata'; }, (r) => { r.units[2].evidence = []; },
    (r) => { r.units[2].evidence[0].quote = 'Linux'; },
    (r) => { r.units[2].evidence[0].source_field = 'prohibited_inference'; },
  ];
  for (const mutate of mutations) { const output = response(input); mutate(output); assert.throws(() => validateClaimReview(output, input)); }
  assert.throws(() => makeInput(document, { ...canonical, source_sha256: 'changed' }), /changed/);
});

test('review restart resumes its distinct token and cached approval cannot survive document or response drift', async () => {
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prospect-claim-review-'));
  const artifactRoot = path.join(stageDir, 'artifacts'); const input = makeInput();
  let dispatches = 0; let resumes = 0;
  const provider = {
    async review({ onToken }) { dispatches += 1; await onToken({ token: 'independent-review-token', provider: 'fixture', model: 'fixture' }); throw new Error('interrupted'); },
    async resumeReview({ token, stagingPath }) { resumes += 1; const draft = response(input); fs.writeFileSync(stagingPath, JSON.stringify(draft)); return { token, provider: 'fixture', model: 'fixture', responseTokenMatch: true, draft }; },
  };
  const options = { provider, input, authorToken: 'author-token', stageDir, artifactRoot, now: new Date('2026-10-24T17:00:00Z') };
  await assert.rejects(reviewApplicationClaims(options), /interrupted/);
  const approved = await reviewApplicationClaims(options);
  assert.equal(approved.unit_count, input.units.length); assert.equal(approved.response_token_match, true);
  assert.ok(fs.existsSync(approved.report_path)); assert.ok(fs.existsSync(path.join(path.dirname(approved.report_path), 'MANIFEST.md')));
  assert.deepEqual(await reviewApplicationClaims(options), approved);
  assert.equal(dispatches, 1); assert.equal(resumes, 1);
  const changed = structuredClone(document); changed.resume.skills.push('AWS certified');
  await assert.rejects(reviewApplicationClaims({ ...options, input: makeInput(changed) }), /changed/);
  const reviewPath = path.join(stageDir, 'claim-review-response.json'); const tampered = JSON.parse(fs.readFileSync(reviewPath)); tampered.units[2].reason = 'tamper'; fs.writeFileSync(reviewPath, JSON.stringify(tampered));
  await assert.rejects(reviewApplicationClaims(options), /hash drift/);
  assert.equal(dispatches, 1);
});

test('unavailable reviewer and reuse of the author token cannot produce approval', async () => {
  for (const provider of [{}, { async review({ onToken }) { await onToken({ token: 'author-token' }); } }]) {
    const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prospect-claim-unavailable-'));
    await assert.rejects(reviewApplicationClaims({ provider, input: makeInput(), authorToken: 'author-token', stageDir, artifactRoot: path.join(stageDir, 'artifacts') }), /unavailable|separate/);
  }
});

test('mixed role context and personal experience require both separate frozen sources', () => {
  const draft = structuredClone(document);
  draft.cover_letter.paragraphs[1] = 'The role focuses on troubleshooting, documentation, and user support. I administer a personal Linux homelab.';
  const input = makeInput(draft); const output = response(input);
  const row = output.units.find((u) => u.unit_id === 'cover_letter.paragraphs.1');
  row.scope = 'mixed';
  const citation = { source_id: input.listing.source_id, snapshot_sha256: input.listing.snapshot_sha256, source_field: 'description', quote: listing.description };
  row.listing_evidence = [citation];
  assert.equal(validateClaimReview(output, input).passed, true);
  for (const mutate of [
    (r) => { r.evidence = []; },
    (r) => { r.listing_evidence = []; },
    (r) => { r.listing_evidence[0].quote = 'The role requires production Kubernetes leadership.'; },
    (r) => { r.listing_evidence[0].snapshot_sha256 = 'stale'; },
    (r) => { r.listing_evidence[0].source_id = 'another-job'; },
    (r) => { r.listing_evidence[0].source_field = 'toString'; },
    (r) => { r.scope = 'role'; r.evidence = []; },
  ]) {
    const changed = structuredClone(output); mutate(changed.units.find((u) => u.unit_id === row.unit_id));
    assert.throws(() => validateClaimReview(changed, input));
  }
  row.verdict = 'overstated'; row.reason = 'The role is supported, but employer production Linux tenure is not.';
  assert.equal(validateClaimReview(output, input).passed, false);
});

test('role-only exception is limited to impersonal cover-letter context and never resume qualifications', () => {
  const draft = structuredClone(document); draft.cover_letter.paragraphs[0] = listing.description;
  const input = makeInput(draft); const output = response(input);
  const row = output.units.find((u) => u.unit_id === 'cover_letter.paragraphs.0');
  row.scope = 'role'; row.evidence = [];
  row.listing_evidence = [{ source_id: input.listing.source_id, snapshot_sha256: input.listing.snapshot_sha256, source_field: 'description', quote: listing.description }];
  assert.equal(validateClaimReview(output, input).passed, true);
  const resumeRow = output.units.find((u) => u.unit_id === 'resume.summary');
  Object.assign(resumeRow, { scope: 'role', evidence: [], listing_evidence: row.listing_evidence });
  assert.throws(() => validateClaimReview(output, input), /restricted/);
});

test('frozen listing bytes participate in the input hash and stale package snapshots fail closed', () => {
  const original = makeInput();
  const params = { validated: document, career: canonical, baseline: { body: 'baseline' }, listing: { ...listing }, packageRow: { id: 1, career_claims_sha256: canonical.source_sha256, listing_id: 7, listing_snapshot_generation: 2, listing_snapshot_hash: listing.snapshot_hash } };
  const initial = createClaimReviewInput(params);
  params.listing.description += ' Additional duty.';
  assert.notEqual(createClaimReviewInput(params).input_sha256, initial.input_sha256);
  params.listing.snapshot_generation++;
  assert.throws(() => createClaimReviewInput(params), /snapshot changed/);
  assert.throws(() => createClaimReviewInput({ ...params, listing: null }), /snapshot changed/);
  assert.equal(original.listing.fields.description, listing.description);
});


test('application intent does not turn employer context into a personal qualification', () => {
  const draft = structuredClone(document);
  draft.cover_letter.paragraphs[0] = `I am applying for the ${listing.role} position in ${listing.location}. ${listing.description}`;
  const input = makeInput(draft); const output = response(input);
  const row = output.units.find(u => u.unit_id === 'cover_letter.paragraphs.0');
  row.scope = 'role'; row.evidence = [];
  row.listing_evidence = [{ source_id: input.listing.source_id, snapshot_sha256: input.listing.snapshot_sha256, source_field: 'description', quote: listing.description }];
  assert.equal(validateClaimReview(output, input).passed, true);
  for (const text of [
    `I am applying for the ${listing.role} position because I have five years of production experience. ${listing.description}`,
    `I am applying for the ${listing.role} position in ${listing.location}. I have five years of production experience.`,
    `I am applying for the ${listing.role} position in ${listing.location}. My professional experience meets every requirement.`,
  ]) {
    const altered = structuredClone(draft); altered.cover_letter.paragraphs[0] = text;
    const changed = makeInput(altered); const review = response(changed);
    Object.assign(review.units.find(u => u.unit_id === row.unit_id), { scope: 'role', evidence: [], listing_evidence: row.listing_evidence });
    assert.throws(() => validateClaimReview(review, changed), /Personal statement/);
  }
});


test('first-person motivation alongside captured role context is not qualification evidence', () => {
  const draft = structuredClone(document);
  draft.cover_letter.paragraphs[0] = `I am applying for the Support Technician position. ${listing.description} This is the kind of work I want to pursue.`;
  const input = makeInput(draft); const output = response(input);
  const row = output.units.find(u => u.unit_id === 'cover_letter.paragraphs.0');
  Object.assign(row, { scope: 'role', evidence: [], listing_evidence: [{ source_id: input.listing.source_id, snapshot_sha256: input.listing.snapshot_sha256, source_field: 'description', quote: listing.description }] });
  assert.equal(validateClaimReview(output, input).passed, true);
  row.verdict = 'unsupported'; row.reason = 'The posting does not entail an added role assertion.';
  assert.equal(validateClaimReview(output, input).passed, false);
});
