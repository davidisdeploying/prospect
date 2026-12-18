async function asJson(res, fallbackError) {
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || fallbackError);
  }
  return res.json();
}

export function getBoard() {
  return fetch('/api/board').then((res) => asJson(res, 'Failed to load the board'));
}

export function stakeClaim(payload) {
  return fetch('/api/claims', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }).then((res) => asJson(res, 'Failed to stake claim'));
}

export function moveStage(claimId, toStage, opts) {
  const { note, outcome_reason, transition_cause } = opts || {};
  return fetch(`/api/claims/${claimId}/stage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ to_stage: toStage, note, outcome_reason, transition_cause }),
  }).then((res) => asJson(res, 'Failed to move claim'));
}

export function listResumeVersions() {
  return fetch('/api/resume-versions').then((res) => asJson(res, 'Failed to load resume versions'));
}

export function createResumeVersion(payload) {
  return fetch('/api/resume-versions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }).then((res) => asJson(res, 'Failed to create resume version'));
}

export function getClaim(claimId) {
  return fetch(`/api/claims/${claimId}`).then((res) => asJson(res, 'Failed to load claim'));
}

export function addNote(claimId, body) {
  return fetch(`/api/claims/${claimId}/notes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ body }),
  }).then((res) => asJson(res, 'Failed to add note'));
}

export function addClaimEvent(claimId, event) {
  return fetch(`/api/claims/${claimId}/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(event),
  }).then((res) => asJson(res, 'Failed to log touchpoint'));
}

export function resolveClaimEvent(claimId, eventId, resolution) {
  return fetch(`/api/claims/${claimId}/events/${eventId}/resolve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(resolution),
  }).then((res) => asJson(res, 'Failed to resolve hard gate'));
}

export function patchClaim(claimId, patch) {
  return fetch(`/api/claims/${claimId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  }).then((res) => asJson(res, 'Failed to update claim'));
}

export function search(q) {
  return fetch(`/api/search?q=${encodeURIComponent(q)}`).then((res) => asJson(res, 'Search failed'));
}

export function deleteClaim(claimId) {
  return fetch(`/api/claims/${claimId}`, { method: 'DELETE' }).then((res) => asJson(res, 'Failed to delete claim'));
}

export function createJobAudit(claimId, force = false, resumeVersionId = null) {
  return fetch(`/api/claims/${claimId}/job-audits`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      force,
      resume_version_id: resumeVersionId == null || resumeVersionId === '' ? null : Number(resumeVersionId),
    }),
  }).then((res) => asJson(res, 'Failed to start job listing audit'));
}

export function getApplicationPackages(claimId, baselineResumeVersionId = null) {
  const query = baselineResumeVersionId ? `?baseline_resume_version_id=${encodeURIComponent(baselineResumeVersionId)}` : '';
  return fetch(`/api/claims/${claimId}/application-packages${query}`)
    .then((res) => asJson(res, 'Failed to load application packages'));
}

export function prepareApplicationPackage(claimId, baselineResumeVersionId) {
  return fetch(`/api/claims/${claimId}/application-packages`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ baseline_resume_version_id: Number(baselineResumeVersionId) }),
  }).then((res) => asJson(res, 'Failed to prepare application package'));
}

export function registerApplicationPackageArtifact(packageId, artifact) {
  return fetch(`/api/application-packages/${packageId}/artifacts`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(artifact),
  }).then((res) => asJson(res, 'Failed to register application package artifact'));
}

export function appendApplicationPackageEvent(packageId, kind, payload = null) {
  return fetch(`/api/application-packages/${packageId}/events`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, payload }),
  }).then((res) => asJson(res, 'Failed to append application package event'));
}

export function regenerateApplicationPackage(claimId, baselineResumeVersionId) {
  return fetch(`/api/claims/${claimId}/application-generation/regenerate`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ baseline_resume_version_id: Number(baselineResumeVersionId) }),
  }).then((res) => asJson(res, 'Failed to queue application package regeneration'));
}

export function applicationArtifactDownloadUrl(artifactId) {
  return `/api/application-package-artifacts/${encodeURIComponent(artifactId)}/download`;
}

export function getApplicationQueue() {
  return fetch('/api/application-queue').then((res) => asJson(res, 'Failed to load the application queue'));
}

export function createApplicationDraft(payload) {
  return fetch('/api/application-drafts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  }).then((res) => asJson(res, 'Failed to create application draft'));
}

export function createApplicationAnswer(payload) {
  return fetch('/api/application-answer-bank', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  }).then((res) => asJson(res, 'Failed to save answer revision'));
}

export function getApplicationAnswerBank() {
  return fetch('/api/application-answer-bank').then((res) => asJson(res, 'Failed to load saved answers'));
}

export function getApplicationQualificationCatalog() {
  return fetch('/api/application-qualification-catalog')
    .then((res) => asJson(res, 'Failed to load canonical qualifications'));
}

export function reviewApplicationAnswer(revisionId) {
  return fetch(`/api/application-answer-bank/${encodeURIComponent(revisionId)}/review`, { method: 'POST' })
    .then((res) => asJson(res, 'Failed to review saved answer'));
}

export function approveApplicationDraft(draftId, contentSha256) {
  return fetch(`/api/application-drafts/${encodeURIComponent(draftId)}/approve`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content_sha256: contentSha256 }),
  }).then((res) => asJson(res, 'Failed to approve application'));
}

export function revokeApplicationApproval(approvalId, reason) {
  return fetch(`/api/application-approvals/${encodeURIComponent(approvalId)}/revoke`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason }),
  }).then((res) => asJson(res, 'Failed to revoke application approval'));
}

export function startApplicationAttempt(payload) {
  return fetch('/api/application-attempts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  }).then((res) => asJson(res, 'Failed to start or resume browser handoff'));
}

export function updateApplicationAttempt(attemptId, payload) {
  return fetch(`/api/application-attempts/${encodeURIComponent(attemptId)}/state`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  }).then((res) => asJson(res, 'Failed to record browser-attempt status'));
}

export function reconcileApplicationAttempt(attemptId, payload) {
  return fetch(`/api/application-attempts/${encodeURIComponent(attemptId)}/reconcile`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  }).then((res) => asJson(res, 'Failed to reconcile uncertain attempt'));
}

export function getApplicationHandoff(draftId, approvalId, attemptId, ownerToken) {
  return fetch(`/api/application-drafts/${encodeURIComponent(draftId)}/handoff?approval_id=${encodeURIComponent(approvalId)}&attempt_id=${encodeURIComponent(attemptId)}`, {
    headers: { 'x-application-attempt-owner': ownerToken },
  })
    .then((res) => asJson(res, 'Failed to prepare browser handoff'));
}

export function prepareInterview(claimId, payload) {
  return fetch(`/api/claims/${claimId}/interview-preparations`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  }).then((res) => asJson(res, 'Failed to prepare for interview'));
}

export function getInterviewPreparation(preparationId) {
  return fetch(`/api/interview-preparations/${encodeURIComponent(preparationId)}`)
    .then((res) => asJson(res, 'Failed to refresh interview preparation'));
}

export function retryInterviewResearch(preparationId) {
  return fetch(`/api/interview-preparations/${encodeURIComponent(preparationId)}/research/retry`, { method: 'POST' })
    .then((res) => asJson(res, 'Failed to retry interview research'));
}

export function interviewPrepArtifactDownloadUrl(artifactId) {
  return `/api/interview-preparation-artifacts/${encodeURIComponent(artifactId)}/download`;
}

export function getJobAudit(auditId) {
  return fetch(`/api/job-audits/${auditId}`).then((res) => asJson(res, 'Failed to load job listing audit'));
}

export function getWaypointHandoff(auditId) {
  return fetch(`/api/job-audits/${auditId}/waypoint-handoff`).then((res) => asJson(res, 'Failed to prepare Waypoint handoff'));
}

export function linkRepost(claimId, repostOf) {
  return fetch(`/api/claims/${claimId}/link-repost`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ repost_of: repostOf }),
  }).then((res) => asJson(res, 'Failed to link repost'));
}
