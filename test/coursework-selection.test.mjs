import test from 'node:test';
import assert from 'node:assert/strict';
import { selectCoursework, canonicalEducation } from '../server/courseworkSelection.js';
import { validatePackageDraft } from '../server/applicationPackageRenderer.js';

function career() {
  const rows = [
    ['skill-linux-administration', 'ITSC 1316', 'P2'],
    ['skill-networking-foundations', 'ITNW 1358', 'P2'],
    ['skill-python-automation', 'ITSE 1359', 'P2'],
    ['skill-containers', 'ITNW 2370', 'P2'],
    ['skill-vmware-coursework', 'ITNW 2375', 'C1'],
    ['skill-aws-coursework', 'ITNW 1336', 'C1'],
    ['skill-azure-coursework', 'ITNW 1376', 'C1'],
    ['boundary-cloud-security-infrastructure-only', 'ITNW 1374', 'C1'],
    ['skill-windows-server-active-directory', 'ITNW 1354', 'C2'],
  ].map(([claim_id, course, evidence_class]) => ({
    claim_id, kind: 'skill', status: 'completed', evidence_class,
    safe_language: `Completed coursework for ${claim_id}.`,
    source_refs: [`${course} grade ${evidence_class === 'C2' ? 'D' : 'A'}`],
    prohibited_inference: ['professional tenure', 'vendor certification'], public_safe_status: true,
  }));
  rows.push({ claim_id: 'education-collin-aas-cloud-infrastructure', kind: 'degree', status: 'completed', evidence_class: 'X1', public_safe_status: true, safe_language: 'AAS in Cloud Computing, Infrastructure, Collin College, May 2026.' });
  return { claims_by_id: Object.fromEntries(rows.map((r) => [r.claim_id, r])) };
}

test('Linux fleet role highlights its four relevant course topics instead of every vendor', () => {
  const c = career(); const before = JSON.stringify(c);
  const result = selectCoursework(c, { role: 'Operations Engineer, Fleet Reliability', description: 'Linux system administration; Python scripting; networking; Kubernetes administration; hardware troubleshooting.' });
  assert.deepEqual(result.topics.map((t) => t.topic_id), ['linux', 'networking', 'python', 'containers']);
  assert.ok(result.topics.every((t) => t.relevance === 'listing_match'));
  assert.doesNotMatch(canonicalEducation(result).join(' '), /AWS|Azure|Kubernetes administration|certified/i);
  assert.equal(JSON.stringify(c), before);
  assert.match(canonicalEducation(result)[1], /^Relevant coursework: /);
  assert.doesNotMatch(canonicalEducation(result)[1], /labs/i, 'course evidence does not establish a blanket lab claim');
});

test('cloud and endpoint jobs get different named coursework with explicit exposure boundaries', () => {
  const cloud = selectCoursework(career(), { role: 'Azure Cloud Support Engineer', description: 'Azure administration, AWS, IAM, cloud security, networking, Python, virtualization, Linux.' });
  assert.equal(cloud.topics[0].topic_id, 'azure');
  assert.match(canonicalEducation(cloud)[1], /Azure administration labs/, 'retain individually sourced lab qualifiers');
  assert.equal(cloud.topics.length, 6);
  assert.ok(cloud.topics.some((t) => t.topic_id === 'aws'));
  const endpoint = selectCoursework(career(), { role: 'Desktop Support Technician', description: 'Windows Server, Active Directory, DNS, DHCP, device support.' });
  assert.equal(endpoint.topics[0].topic_id, 'networking');
  assert.ok(endpoint.topics.some((t) => t.label === 'Windows Server (course exposure)'));
  assert.doesNotMatch(canonicalEducation(endpoint).join(' '), /AWS|Azure|administrator tenure/i);
  assert.equal(endpoint.topics.length, 4);
});

test('private, planned, failed, and unsourced coursework cannot be selected or used as degree facts', () => {
  const c = career();
  c.claims_by_id['skill-aws-coursework'].status = 'planned';
  c.claims_by_id['skill-azure-coursework'].public_safe_status = false;
  c.claims_by_id['skill-vmware-coursework'].source_refs = ['Unverified resume keyword'];
  c.claims_by_id['skill-linux-administration'].source_refs = ['ITSC 1316 grade F'];
  c.claims_by_id['education-collin-aas-cloud-infrastructure'].status = 'planned';
  const result = selectCoursework(c, { role: 'AWS Azure Linux VMware Cloud Engineer', description: 'AWS Azure Linux VMware' });
  assert.equal(result.degree, null);
  assert.ok(result.topics.every((t) => !['aws', 'azure', 'vmware', 'linux'].includes(t.topic_id)));
  const scarce = { claims_by_id: { 'skill-python-automation': c.claims_by_id['skill-python-automation'] } };
  assert.equal(selectCoursework(scarce, { role: 'Python Engineer' }).topics.length, 1, 'never pad missing qualifications');
  assert.equal(canonicalEducation(selectCoursework({ claims_by_id: {} }, {})), null);
});

test('renderer enforces the selected education and records exact source claim IDs', () => {
  const selection = selectCoursework(career(), { role: 'Linux Operations', description: 'Linux, networking, Python, containers' });
  const claims = [...selection.topics, selection.degree].map((t) => ({ claim_id: t.claim_id }));
  const row = { evidence_snapshot: { claims, education_selection: selection } };
  const draft = {
    resume: { name: 'Example Candidate', contact_line: 'candidate@example.test', summary: 'Supported infrastructure.', skills: ['Linux coursework'], experience: [{ employer: 'Employer', title: 'Technician', dates: '2020 - Present', location: 'Dallas', bullets: ['Supported hardware.'] }], education: ['Generic baseline list with unrelated topics'], certifications: [] },
    cover_letter: { salutation: 'Dear Hiring Team,', paragraphs: ['I am interested in this role.', 'My experience is relevant.'], closing: 'Sincerely, Example Candidate' },
    verification: [{ statement: 'Linux coursework is grounded.', evidence_claim_ids: ['skill-linux-administration'] }],
  };
  const result = validatePackageDraft(draft, row);
  assert.deepEqual(result.resume.education, canonicalEducation(selection));
  assert.doesNotMatch(result.resume.education.join(' '), /Generic baseline/);
  for (const t of selection.topics) assert.ok(result.verification.some((v) => v.statement.startsWith('Education coursework:') && v.evidence_claim_ids.includes(t.claim_id)));
  const badRow = structuredClone(row); badRow.evidence_snapshot.claims.pop();
  assert.throws(() => validatePackageDraft(draft, badRow), /selected education cites/);
  const privateDraft = structuredClone(draft); privateDraft.resume.education = ['WGU private plan'];
  assert.throws(() => validatePackageDraft(privateDraft, row), /private WGU/);
});
