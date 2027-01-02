// Labels describe verified courses, never professional tenure or vendor certifications.
const TOPICS = [
  { id: 'linux', claimId: 'skill-linux-administration', label: 'Linux administration', course: /\bITSC\s*1316\b/i, terms: ['linux', 'ubuntu', 'systemd'] },
  { id: 'networking', claimId: 'skill-networking-foundations', label: 'TCP/IP networking fundamentals', course: /\bITNW\s*1358\b/i, terms: ['network', 'networking', 'tcp/ip', 'dns', 'dhcp', 'routing', 'subnetting'] },
  { id: 'python', claimId: 'skill-python-automation', label: 'Python scripting', course: /\bITSE\s*1359\b/i, terms: ['python', 'scripting', 'automation'] },
  { id: 'containers', claimId: 'skill-containers', label: 'Containerization and microservices', course: /\bITNW\s*2370\b/i, terms: ['containers', 'containerization', 'microservices', 'docker', 'podman', 'kubernetes'] },
  { id: 'vmware', claimId: 'skill-vmware-coursework', label: 'VMware vSphere virtualization labs', course: /\bITNW\s*2375\b/i, terms: ['vmware', 'vsphere', 'virtualization', 'virtual machines', 'hypervisor'] },
  { id: 'aws', claimId: 'skill-aws-coursework', label: 'AWS infrastructure design (course capstone)', course: /\bITNW\s*(1336|2327)\b/i, terms: ['aws', 'amazon web services', 'ec2', 'rds', 's3'] },
  { id: 'azure', claimId: 'skill-azure-coursework', label: 'Azure administration labs', course: /\bITNW\s*1376\b/i, terms: ['azure', 'microsoft azure'] },
  { id: 'iam', claimId: 'boundary-cloud-security-infrastructure-only', label: 'Cloud IAM and infrastructure security', course: /\bITNW\s*1374\b/i, terms: ['iam', 'identity and access management', 'cloud security', 'permissions'] },
  { id: 'windows', claimId: 'skill-windows-server-active-directory', label: 'Windows Server (course exposure)', course: /\bITNW\s*1354\b/i, terms: ['windows server', 'active directory', 'group policy', 'gpo'] },
];

const normalize = (value) => String(value || '').replace(/<[^>]*>/g, ' ').toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
const contains = (text, term) => ` ${text} `.includes(` ${normalize(term)} `);
const publicRecord = (claim) => claim && ['completed', 'current'].includes(claim.status)
  && (claim.public_safe_status === true || claim.public_safe_status === 'conditional' || (claim.public_safe_status == null && claim.public_safe === true));

function profileOrder(role) {
  if (/cloud|aws|azure/.test(role)) return ['aws', 'azure', 'iam', 'networking', 'linux', 'python', 'containers', 'vmware', 'windows'];
  if (/desktop|endpoint|help desk|service desk|configuration|deployment/.test(role)) return ['networking', 'windows', 'linux', 'python', 'vmware', 'containers', 'azure', 'aws', 'iam'];
  if (/software|developer|automation|python/.test(role)) return ['python', 'linux', 'containers', 'networking', 'aws', 'azure', 'vmware', 'iam', 'windows'];
  return ['linux', 'networking', 'python', 'containers', 'vmware', 'aws', 'azure', 'iam', 'windows'];
}

export function selectCoursework(career, listing) {
  const title = normalize(listing.role);
  const description = normalize(listing.description);
  const order = profileOrder(title);
  const candidates = TOPICS.flatMap((topic) => {
    const claim = career.claims_by_id[topic.claimId];
    if (!publicRecord(claim)) return [];
    const courseRefs = (claim.source_refs || []).filter((ref) => topic.course.test(ref));
    if (!courseRefs.length || courseRefs.every((ref) => /\bgrade\s+F\b|\bfailed\b/i.test(ref))) return [];
    if (claim.status === 'current' && !courseRefs.some((ref) => /\bgrade\s+[ABC]\b/i.test(ref))
      && !(claim.evidence_class === 'C2' && courseRefs.some((ref) => /\bgrade\s+D\b/i.test(ref)))) return [];
    if (!['P2', 'C1', 'C2'].includes(claim.evidence_class)) return [];
    const matched = topic.terms.filter((term) => contains(title, term) || contains(description, term));
    const score = (topic.terms.some((term) => contains(title, term)) ? 6 : 0) + (matched.length ? 3 : 0);
    return [{ topic, claim, score, matched }];
  }).sort((a, b) => b.score - a.score || order.indexOf(a.topic.id) - order.indexOf(b.topic.id));
  // Prioritize direct listing terms. Fill to four with related verified foundation courses;
  // never invent or pad courses if fewer than four eligible records exist.
  const selected = candidates.filter((item) => item.score > 0).slice(0, 6);
  for (const candidate of candidates) {
    if (selected.length >= 4) break;
    if (!selected.includes(candidate)) selected.push(candidate);
  }
  const degree = career.claims_by_id['education-collin-aas-cloud-infrastructure'];
  return {
    version: 'coursework-selection-v1',
    degree: publicRecord(degree) && degree.status === 'completed' && degree.evidence_class === 'X1' && degree.kind === 'degree'
      ? { claim_id: degree.claim_id, safe_language: degree.safe_language } : null,
    topics: selected.map(({ topic, claim, score, matched }) => ({
      topic_id: topic.id, label: topic.label, claim_id: claim.claim_id,
      evidence_class: claim.evidence_class, safe_language: claim.safe_language,
      prohibited_inference: claim.prohibited_inference, source_refs: claim.source_refs,
      relevance: score ? 'listing_match' : 'related_foundation', matched_terms: matched,
    })),
  };
}

export function courseworkLine(selection) {
  return selection?.topics?.length ? `Relevant coursework: ${selection.topics.map((topic) => topic.label).join('; ')}.` : null;
}

export function canonicalEducation(selection) {
  if (!selection?.topics?.length) return null; // Legacy and evidence-sparse packages retain audited content.
  return [selection.degree?.safe_language, courseworkLine(selection)].filter(Boolean);
}
