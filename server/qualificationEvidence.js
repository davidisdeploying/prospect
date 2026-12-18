// The whole public qualification pool is available, not only direct job matches.
// Targeting labels, preferences, private plans and unfinished credentials are never evidence.
export function publicQualificationClaims(career) {
  return career.claims.filter((claim) => ['current', 'completed'].includes(claim.status)
    && [true, 'conditional'].includes(claim.public_safe_status)
    && ['P1', 'P2', 'C1', 'C2', 'X1'].includes(claim.evidence_class)
    && ['skill', 'project', 'degree', 'credential', 'certificate', 'certification', 'claim-boundary', 'employment', 'experience'].includes(claim.kind))
    .map(({ claim_id, kind, status, evidence_class, public_safe_status, claim, safe_language, prohibited_inference, source_refs }) =>
      ({ claim_id, kind, status, evidence_class, public_safe_status, claim, safe_language, prohibited_inference, source_refs }));
}
