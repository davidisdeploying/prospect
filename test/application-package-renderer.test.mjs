import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { validatePackageDraft, renderApplicationPackage } from '../server/applicationPackageRenderer.js';
import { documentReviewUnits } from '../server/applicationClaimReview.js';

const packageRow = { id: 20261024, evidence_snapshot: { claims: [{ claim_id: 'project-linux' }] } };
const job = { employer: 'Example Employer', title: 'Support Technician', dates: '2023 - Present', location: 'Dallas, TX', bullets: ['Supported self-hosted Linux applications in a paid role.'] };
const legacyProject = { employer: 'Self-Hosted Linux Fleet and Loupe', title: 'Personal Infrastructure and Application Projects', dates: 'Ongoing', location: 'Personal homelab', bullets: ['Maintain a personal Linux homelab.'] };
function draft() {
  return {
    resume: { name: 'Example Candidate', contact_line: 'Dallas, TX | example@example.test', summary: 'Support technician with personal Linux project experience.', skills: ['Hardware support', 'Personal Linux administration'], experience: [structuredClone(job)], education: ['Example education'], certifications: [] },
    cover_letter: { salutation: 'Dear Hiring Team,', paragraphs: ['I am interested in the role.', 'My support experience aligns with the work.'], closing: 'Sincerely,\nExample Candidate' },
    verification: [{ statement: 'Linux project experience is personal.', evidence_claim_ids: ['project-linux'] }],
  };
}

test('legacy project entries are separated without losing source wording or classifying paid-job bullets', () => {
  for (const project of [legacyProject, { ...legacyProject, employer: 'Independent Technical Project', title: 'Self-Hosted Linux Fleet', location: 'Self-hosted environment' }]) {
    const value = draft(); value.resume.experience.push(project);
    const result = validatePackageDraft(value, packageRow);
    assert.deepEqual(result.resume.experience, [job]);
    const name = project.employer === legacyProject.employer ? 'Self-Hosted Linux Fleet and Applications' : project.employer;
    assert.deepEqual(result.resume.projects, [{ name, context: `${project.title} | ${project.location}`, dates: project.dates, bullets: project.bullets }]);
    assert.equal(value.resume.experience.length, 2, 'input remains immutable');
  }
});

test('internal project names are generic in both documents while source evidence remains intact', () => {
  const value = draft();
  value.resume.summary = 'Built Loupe using Python.';
  value.resume.projects = [{ name: 'Loupe', context: 'Personal application project', dates: 'Ongoing', bullets: ['Operate Loupe in a personal Linux homelab.'] }];
  value.cover_letter.paragraphs[1] = 'My work on Loupe involved Python.';
  const result = validatePackageDraft(value, packageRow);
  assert.equal(result.resume.projects[0].name, 'Self-Hosted Application');
  assert.doesNotMatch(JSON.stringify([result.resume, result.cover_letter]), /\bloupe\b/i);
  assert.equal(value.resume.projects[0].name, 'Loupe');
  value.resume.projects[0].name = 'Self-Hosted Linux Fleet and Web Applications';
  assert.equal(validatePackageDraft(value, packageRow).resume.projects[0].name, 'Self-Hosted Linux Fleet and Applications');
  assert.equal(value.resume.projects[0].name, 'Self-Hosted Linux Fleet and Web Applications', 'normalization never edits the saved draft');
  assert.deepEqual(result.verification, value.verification);
});

test('explicit projects keep strict shape and evidence/privacy checks', () => {
  const value = draft();
  value.resume.projects = [{ name: 'Personal Linux Fleet', context: 'Personal infrastructure project', dates: 'Ongoing', bullets: ['Maintain documented Linux services.'] }];
  assert.deepEqual(validatePackageDraft(value, packageRow).resume.projects, value.resume.projects);
  const invalid = structuredClone(value); invalid.resume.projects[0].employer = 'Misleading employment';
  assert.throws(() => validatePackageDraft(invalid, packageRow), /must contain exactly/);
  invalid.resume.projects = null;
  assert.throws(() => validatePackageDraft(invalid, packageRow), /projects must be an array/);
  invalid.resume.projects = [{ ...value.resume.projects[0], bullets: [] }];
  assert.throws(() => validatePackageDraft(invalid, packageRow), /at least 1/);
  invalid.resume.projects = [{ ...value.resume.projects[0], name: 'WGU private plan' }];
  assert.throws(() => validatePackageDraft(invalid, packageRow), /private WGU/);
  assert.deepEqual(validatePackageDraft(draft(), packageRow).resume.projects, []);
});

test('both formats render projects after employment, omit empty headings, and paginate long resumes', async () => {
  const artifactRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'prospect-resume-layout-'));
  try {
    const value = draft(); value.resume.experience.push(legacyProject);
    const output = await renderApplicationPackage({ packageRow, draft: value, artifactRoot });
    const archive = await JSZip.loadAsync(fs.readFileSync(path.join(output.directory, 'resume.docx')));
    const xml = await archive.file('word/document.xml').async('string');
    const experience = xml.indexOf('PROFESSIONAL EXPERIENCE');
    const projects = xml.indexOf('TECHNICAL PROJECTS');
    assert.ok(experience < xml.indexOf('Example Employer') && xml.indexOf('Example Employer') < projects);
    assert.ok(projects < xml.indexOf('Self-Hosted Linux Fleet and Applications'));
    assert.ok(xml.indexOf('Self-Hosted Linux Fleet and Applications') < xml.indexOf('EDUCATION'));
    assert.doesNotMatch(xml, /\bloupe\b/i);
    assert.match(xml, /w:pStyle w:val="Title"/);
    assert.match(await archive.file('word/styles.xml').async('string'), /w:keepNext/);
    const undated = draft();
    undated.resume.projects = [{ name: 'Personal Linux Fleet', context: 'Undated personal context', dates: '', bullets: ['Maintain a personal Linux homelab.'] }];
    const undatedOutput = await renderApplicationPackage({ packageRow: { ...packageRow, id: packageRow.id + 3 }, draft: undated, artifactRoot });
    const undatedArchive = await JSZip.loadAsync(fs.readFileSync(path.join(undatedOutput.directory, 'resume.docx')));
    const undatedXml = await undatedArchive.file('word/document.xml').async('string');
    assert.match(undatedXml, /Undated personal context<\/w:t>/);
    assert.doesNotMatch(undatedXml, /Undated personal context \|/);
    const noProjects = await renderApplicationPackage({ packageRow: { ...packageRow, id: packageRow.id + 1 }, draft: draft(), artifactRoot });
    const emptyArchive = await JSZip.loadAsync(fs.readFileSync(path.join(noProjects.directory, 'resume.docx')));
    assert.doesNotMatch(await emptyArchive.file('word/document.xml').async('string'), /TECHNICAL PROJECTS/);
    const long = draft();
    long.resume.experience = Array.from({ length: 8 }, (_, index) => ({ ...job, employer: `Employer ${index}`, bullets: Array(4).fill('Documented and resolved hardware support incidents while preserving service history and clear handoffs across the support team.') }));
    const multi = await renderApplicationPackage({ packageRow: { ...packageRow, id: packageRow.id + 2 }, draft: long, artifactRoot });
    const pdf = fs.readFileSync(path.join(multi.directory, 'resume.pdf'), 'latin1');
    assert.ok((pdf.match(/\/Type \/Page\b/g) || []).length > 1, 'long content paginates instead of clipping');
  } finally { fs.rmSync(artifactRoot, { recursive: true, force: true }); }
});


test('employment without supported duties reaches review with every metadata fact intact', () => {
  const value = draft(); value.resume.experience[0].bullets = [];
  const result = validatePackageDraft(value, packageRow);
  assert.deepEqual(result.resume.experience[0], { ...job, bullets: [] });
  const units = documentReviewUnits(result).filter((unit) => unit.id.startsWith('resume.experience.0.'));
  assert.deepEqual(units.map((unit) => unit.id), ['resume.experience.0.employer', 'resume.experience.0.title', 'resume.experience.0.dates', 'resume.experience.0.location']);
  assert.ok(units.every((unit) => unit.context.startsWith('Work history:')));
  assert.throws(() => validatePackageDraft({ ...value, resume: { ...value.resume, experience: [{ ...job, bullets: null }] } }, packageRow), /must be an array/);
});


test('undated personal projects retain every supplied fact for independent review without inventing tenure', () => {
  const value = draft();
  value.resume.projects = [{ name: 'Personal Linux Fleet', context: 'Personal infrastructure project', dates: '', bullets: ['Maintain a personal Linux homelab.'] }];
  const validated = validatePackageDraft(value, packageRow);
  assert.equal(validated.resume.projects[0].dates, '');
  const units = documentReviewUnits(validated).filter(u => u.id.startsWith('resume.projects.0.'));
  assert.deepEqual(units.map(u => u.id), ['resume.projects.0.name', 'resume.projects.0.context', 'resume.projects.0.bullets.0']);
  value.resume.projects[0].dates = '2024 - Present';
  assert.ok(documentReviewUnits(validatePackageDraft(value, packageRow)).some(u => u.id === 'resume.projects.0.dates' && u.text === '2024 - Present'));
  value.resume.projects[0].context = '';
  assert.throws(() => validatePackageDraft(value, packageRow), /missing name or context/);
});
