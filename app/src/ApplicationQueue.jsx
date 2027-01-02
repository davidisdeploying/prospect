import React from 'react';
import { Button } from '@ds/components/core/Button.jsx';
import { EmptyState } from '@ds/components/data/EmptyState.jsx';
import { Input } from '@ds/components/forms/Input.jsx';
import {
  applicationArtifactDownloadUrl, approveApplicationDraft, createApplicationAnswer,
  createApplicationDraft, getApplicationAnswerBank, getApplicationHandoff, getApplicationQualificationCatalog,
  getApplicationQueue, reconcileApplicationAttempt, revokeApplicationApproval, startApplicationAttempt,
  updateApplicationAttempt,
} from './api.js';

const STATE_LABELS = {
  draft: 'Ready for review', needs_review: 'Needs review', approved: 'Approved', in_progress: 'In progress',
  submitted: 'Submitted', uncertain: 'Uncertain', revoked: 'Revoked', superseded: 'Superseded',
};
const EMPTY_CONFIRMATION = { type: 'application_id', reference: '', source: '', observed_at: '' };

async function copyText(value) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(value);
  const node = document.createElement('textarea');
  node.value = value; node.setAttribute('readonly', ''); node.style.position = 'fixed'; node.style.opacity = '0';
  document.body.appendChild(node); node.select();
  const ok = document.execCommand('copy'); node.remove();
  if (!ok) throw new Error('Clipboard copy was blocked');
}

function downloadJson(value, name) {
  const blob = new Blob([JSON.stringify(value, null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a'); link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function QueueSkeleton() {
  return <div className="application-queue-skeleton" role="status" aria-label="Loading application queue">
    <span /><span /><span />
  </div>;
}

function ReviewSummary({ draft }) {
  return <div className="application-review-summary">
    <section>
      <h3>Ready documents</h3>
      <p>These verified files are available for a tracked browser attempt after exact-version approval.</p>
      <div className="application-document-list">
        {draft.document_manifest.map((document) => <a key={document.artifact_id} href={applicationArtifactDownloadUrl(document.artifact_id)}>
          <span>{document.kind === 'cover_letter' ? 'Cover letter' : 'Résumé'} {document.format.toUpperCase()}</span>
          <span>Download</span>
        </a>)}
      </div>
    </section>
    <section>
      <h3>Approval readiness</h3>
      <dl>
        <div><dt>Current evidence</dt><dd>{draft.current_readiness === 'ready' ? 'Ready for review' : 'Needs review'}</dd></div>
        <div><dt>Claim review</dt><dd>{draft.package_review_receipt.response_token_match ? 'Passed and bound' : 'Missing'}</dd></div>
        <div><dt>Listing</dt><dd>Generation {draft.listing_snapshot_generation}</dd></div>
        <div><dt>Package</dt><dd>{draft.package_id}</dd></div>
      </dl>
      <details className="application-technical-evidence">
        <summary>Technical evidence and hashes</summary>
        <dl>
          <div><dt>Draft content</dt><dd><code>{draft.content_sha256}</code></dd></div>
          <div><dt>Canonical source</dt><dd><code>{draft.canonical_source_hash}</code></dd></div>
          <div><dt>Listing snapshot</dt><dd><code>{draft.listing_snapshot_hash}</code></dd></div>
          {draft.document_manifest.map((document) => <div key={document.artifact_id}><dt>{document.kind} {document.format}</dt><dd><code>{document.sha256}</code></dd></div>)}
        </dl>
      </details>
    </section>
    <section>
      <h3>Questions and answers</h3>
      {draft.answers.length === 0 ? <p>No employer questions have been recorded for this draft.</p> : <div className="application-answer-list">
        {draft.answers.map((answer) => <article key={answer.question_key}>
          <div><strong>{answer.question_text}</strong>{answer.required && <span>Required</span>}</div>
          <p>{answer.answer_value || 'Unknown. An answer is required before approval.'}</p>
          <small>{answer.category || 'Unclassified'} / {answer.review_status}</small>
        </article>)}
      </div>}
    </section>
    <section>
      <h3>Exact application destination</h3>
      <p className="application-destination"><a href={draft.destination_url} target="_blank" rel="noreferrer">{draft.destination_url}</a></p>
      <p>Opening this address does not submit an application and is never recorded as applied.</p>
    </section>
  </div>;
}

function answerInputs(draft, revision, required) {
  const answers = draft.answers.filter((item) => item.question_key !== revision.question_key).map((item) => ({
    question_key: item.question_key, question_text: item.question_text, required: item.required,
    answer_revision_id: item.answer_revision_id,
  }));
  answers.push({ question_key: revision.question_key, question_text: revision.question_text, required,
    answer_revision_id: revision.id });
  return answers;
}

function AnswerRevisionForm({ draft, savedAnswers, qualifications, onCreated }) {
  const empty = { question_text: '', question_key: '', answer_value: '', category: 'personal', canonical_claim_id: '', required: true, reviewed: false, selected_revision_id: '' };
  const [form, setForm] = React.useState(empty);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const selectedSaved = savedAnswers.find((item) => item.id === Number(form.selected_revision_id));
  const selectedQualification = qualifications.find((item) => item.claim_id === form.canonical_claim_id);

  function selectSaved(id) {
    const revision = savedAnswers.find((item) => item.id === Number(id));
    if (!revision) return setForm({ ...empty, selected_revision_id: '' });
    setForm({ question_text: revision.question_text, question_key: revision.question_key,
      answer_value: revision.answer_value, category: revision.category,
      canonical_claim_id: revision.canonical_claim_id || '', required: true,
      reviewed: false, selected_revision_id: String(revision.id) });
  }

  function selectQualification(claimId) {
    const qualification = qualifications.find((item) => item.claim_id === claimId);
    setForm({ ...form, canonical_claim_id: claimId, answer_value: qualification?.safe_language || '', reviewed: false });
  }

  async function reuseSaved() {
    if (!selectedSaved || selectedSaved.review_status !== 'reviewed') return;
    setBusy(true); setError('');
    try {
      const created = await createApplicationDraft({ claim_id: draft.claim_id, package_id: draft.package_id,
        destination_url: draft.destination_url, supersedes_draft_id: draft.id,
        answers: answerInputs(draft, selectedSaved, form.required) });
      onCreated(created.id);
    } catch (cause) { setError(cause.message); }
    finally { setBusy(false); }
  }

  async function submit(event) {
    event.preventDefault(); setBusy(true); setError('');
    try {
      const questionKey = form.question_key.trim() || form.question_text.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 120);
      if (!form.answer_value.trim()) {
        if (form.reviewed) throw new Error('Add an answer before confirming it.');
        const answers = draft.answers.filter((item) => item.question_key !== questionKey).map((item) => ({
          question_key: item.question_key, question_text: item.question_text,
          required: item.required, answer_revision_id: item.answer_revision_id,
        }));
        answers.push({ question_key: questionKey, question_text: form.question_text,
          required: form.required, answer_revision_id: null });
        const created = await createApplicationDraft({ claim_id: draft.claim_id, package_id: draft.package_id,
          destination_url: draft.destination_url, supersedes_draft_id: draft.id, answers });
        setForm(empty); onCreated(created.id); return;
      }
      const revision = await createApplicationAnswer({
        question_key: questionKey, question_text: form.question_text, answer_value: form.answer_value,
        category: form.category, canonical_claim_id: form.category === 'qualification' ? form.canonical_claim_id : undefined,
        canonical_safe_language: form.category === 'qualification' ? selectedQualification?.safe_language : undefined,
        review_status: form.reviewed ? 'reviewed' : 'unreviewed', provenance: {
          source: form.category === 'qualification' ? 'canonical_catalog' : 'user_entered',
          user_confirmed: form.reviewed === true,
        },
        supersedes_revision_id: selectedSaved?.question_key === questionKey ? selectedSaved.id : undefined,
      });
      const created = await createApplicationDraft({ claim_id: draft.claim_id, package_id: draft.package_id,
        destination_url: draft.destination_url, supersedes_draft_id: draft.id,
        answers: answerInputs(draft, revision, form.required) });
      setForm(empty); onCreated(created.id);
    } catch (cause) { setError(cause.message); }
    finally { setBusy(false); }
  }

  return <form className="application-answer-form" onSubmit={submit}>
    <h3>Use or revise a saved answer</h3>
    <p>Answers are append-only versions. Personal facts and preferences are never prefilled as facts and require your explicit confirmation before approval.</p>
    <label>Saved answer<select value={form.selected_revision_id} onChange={(event) => selectSaved(event.target.value)}>
      <option value="">Start a new answer</option>
      {savedAnswers.map((answer) => <option key={answer.id} value={answer.id}>{answer.question_text} — {answer.review_status}</option>)}
    </select></label>
    <div className="application-saved-answer-action">
      <Button variant="quiet" size="sm" type="button" onClick={reuseSaved} disabled={busy || selectedSaved?.review_status !== 'reviewed'}>Use reviewed saved answer</Button>
      {selectedSaved?.review_status === 'unreviewed' && <small>Review or revise it below to create a new version.</small>}
    </div>
    <label>Question<Input value={form.question_text} onChange={(event) => setForm({ ...form, question_text: event.target.value, reviewed: false })} required /></label>
    <details><summary>Advanced question matching</summary><label>Stable question key<Input value={form.question_key} onChange={(event) => setForm({ ...form, question_key: event.target.value, reviewed: false })} placeholder="Generated from the question when blank" /></label></details>
    <label>Answer type<select value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value, canonical_claim_id: '', answer_value: '', reviewed: false })}>
      <option value="personal">Personal fact</option><option value="preference">Preference</option><option value="qualification">Canonical qualification</option>
    </select></label>
    {form.category === 'qualification' && <label>Eligible canonical qualification<select value={form.canonical_claim_id} onChange={(event) => selectQualification(event.target.value)} required={Boolean(form.answer_value.trim()) || form.reviewed}>
      <option value="">Choose safe wording</option>
      {qualifications.map((item) => <option key={item.claim_id} value={item.claim_id}>{item.safe_language}</option>)}
    </select></label>}
    <label className="application-answer-value">Answer<textarea value={form.answer_value} onChange={(event) => setForm({ ...form, answer_value: event.target.value, reviewed: false })} readOnly={form.category === 'qualification'} required={form.reviewed} placeholder="Leave blank until you can confirm the answer." /></label>
    {selectedQualification && <div className="application-qualification-evidence"><strong>Canonical evidence</strong><p>{selectedQualification.claim}</p><small>{selectedQualification.source_refs.join(' / ')}</small></div>}
    <label className="application-check"><input type="checkbox" checked={form.required} onChange={(event) => setForm({ ...form, required: event.target.checked })} />Required by the destination</label>
    <label className="application-check"><input type="checkbox" checked={form.reviewed} disabled={!form.answer_value.trim()} onChange={(event) => setForm({ ...form, reviewed: event.target.checked })} />I explicitly confirm this exact answer and its source</label>
    {error && <p className="application-inline-error" role="alert">{error}</p>}
    <Button size="sm" type="submit" disabled={busy}>{busy ? 'Saving revision...' : !form.answer_value.trim() ? 'Save unanswered question' : selectedSaved ? 'Save revised answer as new version' : 'Save answer as new version'}</Button>
  </form>;
}

function attemptSession(draftId) {
  try { return JSON.parse(sessionStorage.getItem(`prospect-application-attempt-${draftId}`) || 'null'); }
  catch { return null; }
}

function withObservedIso(value) {
  return { ...value, observed_at: value.observed_at ? new Date(value.observed_at).toISOString() : '' };
}

function ExecutionLifecycle({ draft, approval, handoff, setHandoff, onRefresh, setMessage, setError, busy, setBusy }) {
  const latestAttempt = draft.attempts.at(-1) || null;
  const [session, setSession] = React.useState(() => attemptSession(draft.id));
  const [uncertainReason, setUncertainReason] = React.useState('');
  const [confirmation, setConfirmation] = React.useState(EMPTY_CONFIRMATION);
  const [reconciliation, setReconciliation] = React.useState({ outcome: 'confirmed_not_submitted', explanation: '', source: '', observed_at: '' });
  React.useEffect(() => { setSession(attemptSession(draft.id)); setHandoff(null); }, [draft.id, setHandoff]);
  const ownsLatest = latestAttempt && session?.attempt_id === latestAttempt.id && session?.owner_token;

  async function startOrResume() {
    setBusy(true); setError('');
    try {
      let owned = session;
      if (!latestAttempt || latestAttempt.state === 'revoked') {
        const idempotencyKey = crypto.randomUUID();
        const started = await startApplicationAttempt({ draft_id: draft.id, approval_id: approval.id, idempotency_key: idempotencyKey });
        owned = { attempt_id: started.id, owner_token: started.owner_token, idempotency_key: idempotencyKey };
        sessionStorage.setItem(`prospect-application-attempt-${draft.id}`, JSON.stringify(owned)); setSession(owned);
      } else if (!ownsLatest) {
        throw new Error(`Attempt ${latestAttempt.id} is ${latestAttempt.state} and is owned by another browser session.`);
      } else if (latestAttempt.state !== 'in_progress') {
        throw new Error(`Attempt ${latestAttempt.id} is ${latestAttempt.state}; reconcile it instead of starting a fresh attempt.`);
      }
      const packet = await getApplicationHandoff(draft.id, approval.id, owned.attempt_id, owned.owner_token);
      setHandoff(packet); setMessage(`Tracked attempt ${owned.attempt_id} is in progress. Opening its destination is not submission.`); onRefresh();
    } catch (cause) { setError(cause.message); }
    finally { setBusy(false); }
  }

  async function recordState(state, payload) {
    if (!ownsLatest) return setError('This browser session does not own the active attempt.');
    setBusy(true); setError('');
    try {
      await updateApplicationAttempt(latestAttempt.id, { owner_token: session.owner_token, state, ...payload });
      setHandoff(null); setMessage(state === 'submitted' ? 'Observed submission confirmation recorded. The browser link alone was not treated as applied.' : 'Attempt marked uncertain. Reconcile it before any retry.'); onRefresh();
    } catch (cause) { setError(cause.message); }
    finally { setBusy(false); }
  }

  async function reconcile() {
    if (!ownsLatest) return setError('This browser session does not own the uncertain attempt.');
    setBusy(true); setError('');
    try {
      const payload = reconciliation.outcome === 'confirmed_submitted'
        ? { owner_token: session.owner_token, outcome: reconciliation.outcome, confirmation: withObservedIso(confirmation) }
        : { owner_token: session.owner_token, ...withObservedIso(reconciliation) };
      await reconcileApplicationAttempt(latestAttempt.id, payload);
      setMessage(reconciliation.outcome === 'confirmed_submitted' ? 'Reconciliation recorded confirmed submission evidence.' : 'Reconciliation confirms no submission; a new tracked attempt may now be created.'); onRefresh();
    } catch (cause) { setError(cause.message); }
    finally { setBusy(false); }
  }

  return <div className="application-execution-box">
    <h3>Tracked browser attempt</h3>
    {(!latestAttempt || latestAttempt.state === 'revoked') && <Button size="sm" onClick={startOrResume} disabled={busy}>Start browser handoff</Button>}
    {latestAttempt?.state === 'in_progress' && <>
      <p>Attempt {latestAttempt.id} is in progress. {ownsLatest ? 'This browser can resume it.' : 'Return to the browser session that started it.'}</p>
      <Button size="sm" onClick={startOrResume} disabled={busy || !ownsLatest}>Resume browser handoff</Button>
      {handoff && <div className="application-handoff-actions">
        <Button variant="quiet" size="sm" onClick={() => copyText(JSON.stringify(handoff, null, 2)).then(() => setMessage('Tracked handoff packet copied.')).catch((cause) => setError(cause.message))}>Copy packet</Button>
        <Button variant="quiet" size="sm" onClick={() => downloadJson(handoff, `prospect-application-attempt-${latestAttempt.id}.json`)}>Download packet</Button>
        <a className="application-open-destination" href={handoff.application.destination_url} target="_blank" rel="noreferrer">Open destination for attempt {latestAttempt.id}</a>
      </div>}
      <div className="application-attempt-grid">
        <label>Confirmation type<select value={confirmation.type} onChange={(event) => setConfirmation({ ...confirmation, type: event.target.value })}><option value="application_id">Application ID</option><option value="url">Confirmation URL</option><option value="email_id">Email ID</option><option value="user_observed">User observed</option></select></label>
        <label>Reference<Input value={confirmation.reference} onChange={(event) => setConfirmation({ ...confirmation, reference: event.target.value })} /></label>
        <label>Source<Input value={confirmation.source} onChange={(event) => setConfirmation({ ...confirmation, source: event.target.value })} placeholder="Employer confirmation page" /></label>
        <label>Observed at<Input type="datetime-local" value={confirmation.observed_at} onChange={(event) => setConfirmation({ ...confirmation, observed_at: event.target.value })} /></label>
        <Button size="sm" onClick={() => recordState('submitted', { confirmation: withObservedIso(confirmation) })} disabled={busy}>Record observed confirmation</Button>
      </div>
      <div className="application-uncertain-row"><Input value={uncertainReason} onChange={(event) => setUncertainReason(event.target.value)} placeholder="Why the outcome cannot be confirmed" /><Button variant="ghost" size="sm" onClick={() => recordState('uncertain', { reason: uncertainReason })} disabled={busy || !uncertainReason.trim()}>Mark outcome uncertain</Button></div>
    </>}
    {latestAttempt?.state === 'uncertain' && <div className="application-reconcile-box">
      <strong>Explicit reconciliation required</strong>
      <label>Observed outcome<select value={reconciliation.outcome} onChange={(event) => setReconciliation({ ...reconciliation, outcome: event.target.value })}><option value="confirmed_not_submitted">Confirmed not submitted</option><option value="confirmed_submitted">Confirmed submitted</option></select></label>
      {reconciliation.outcome === 'confirmed_submitted' ? <>
        <label>Confirmation type<select value={confirmation.type} onChange={(event) => setConfirmation({ ...confirmation, type: event.target.value })}><option value="application_id">Application ID</option><option value="url">Confirmation URL</option><option value="email_id">Email ID</option><option value="user_observed">User observed</option></select></label>
        <label>Reference<Input value={confirmation.reference} onChange={(event) => setConfirmation({ ...confirmation, reference: event.target.value })} /></label>
        <label>Source<Input value={confirmation.source} onChange={(event) => setConfirmation({ ...confirmation, source: event.target.value })} /></label>
        <label>Observed at<Input type="datetime-local" value={confirmation.observed_at} onChange={(event) => setConfirmation({ ...confirmation, observed_at: event.target.value })} /></label>
      </> : <>
        <label>Explanation<textarea value={reconciliation.explanation} onChange={(event) => setReconciliation({ ...reconciliation, explanation: event.target.value })} /></label>
        <label>Source<Input value={reconciliation.source} onChange={(event) => setReconciliation({ ...reconciliation, source: event.target.value })} placeholder="Employer portal application history" /></label>
        <label>Observed at<Input type="datetime-local" value={reconciliation.observed_at} onChange={(event) => setReconciliation({ ...reconciliation, observed_at: event.target.value })} /></label>
      </>}
      <Button size="sm" onClick={reconcile} disabled={busy || !ownsLatest}>Record reconciliation</Button>
    </div>}
    {latestAttempt?.state === 'submitted' && <p>Submitted is recorded only from observed confirmation evidence. This attempt cannot be blindly retried.</p>}
    {latestAttempt?.state === 'revoked' && <p>The prior attempt was closed after explicit reconciliation. A new tracked attempt may now be created.</p>}
  </div>;
}

function DraftReview({ draft, savedAnswers, qualifications, onRefresh }) {
  const [confirmed, setConfirmed] = React.useState(false);
  const [handoff, setHandoff] = React.useState(null);
  const [message, setMessage] = React.useState('');
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [destination, setDestination] = React.useState(draft.destination_url);
  React.useEffect(() => { setDestination(draft.destination_url); setConfirmed(false); setHandoff(null); setMessage(''); setError(''); }, [draft.id]);
  const activeApproval = [...draft.approvals].reverse().find((item) => item.events.at(-1)?.kind === 'approved');
  const hasRevokedApproval = draft.approvals.some((item) => item.events.at(-1)?.kind === 'revoked');

  async function approve() {
    setBusy(true); setError('');
    try { await approveApplicationDraft(draft.id, draft.content_sha256); setMessage('Approved for this exact version. Nothing was submitted.'); onRefresh(); }
    catch (cause) { setError(cause.message); }
    finally { setBusy(false); }
  }
  async function revoke() {
    setBusy(true); setError('');
    try { await revokeApplicationApproval(activeApproval.id, 'Revoked by user from the application queue'); setMessage('Approval revoked. An in-progress attempt is now uncertain.'); onRefresh(); }
    catch (cause) { setError(cause.message); }
    finally { setBusy(false); }
  }
  async function createNewVersion(nextDestination = draft.destination_url) {
    setBusy(true); setError('');
    try {
      const created = await createApplicationDraft({ claim_id: draft.claim_id, package_id: draft.package_id, destination_url: nextDestination,
        supersedes_draft_id: draft.id, answers: draft.answers.map((item) => ({ question_key: item.question_key,
          question_text: item.question_text, required: item.required, answer_revision_id: item.answer_revision_id })) });
      setMessage('New immutable version created. Historical approvals remain recorded but cannot be reused.'); onRefresh(created.id);
    } catch (cause) { setError(cause.message); }
    finally { setBusy(false); }
  }

  return <div className="application-review-pane">
    <header>
      <div><span className={`application-state application-state--${draft.state}`}>{STATE_LABELS[draft.state] || draft.state}</span>
        <h2>{draft.title}</h2><p>{draft.employer} / draft {draft.version} / claim {draft.claim_id}</p></div>
    </header>
    {draft.blockers.length > 0 && <div className="application-blockers" role="alert"><strong>Needs review before approval or handoff</strong><ul>{draft.blockers.map((item) => <li key={item}>{item}</li>)}</ul><p>Revise an answer, create a fresh version from current evidence, or regenerate the Ready document package when package evidence changed.</p></div>}
    <ReviewSummary draft={draft} />
    {draft.is_latest_version && <AnswerRevisionForm draft={draft} savedAnswers={savedAnswers} qualifications={qualifications} onCreated={onRefresh} />}
    {draft.is_latest_version && <form className="application-destination-form" onSubmit={(event) => { event.preventDefault(); createNewVersion(destination); }}>
      <label>Exact application destination<Input type="url" value={destination} onChange={(event) => setDestination(event.target.value)} required /></label>
      <Button variant="ghost" size="sm" type="submit" disabled={busy || destination === draft.destination_url}>Create revised destination</Button>
    </form>}
    {draft.is_latest_version && (hasRevokedApproval || draft.readiness_blockers.length > 0) && <div className="application-next-step">
      <strong>{hasRevokedApproval ? 'This approval was revoked.' : 'Current source evidence changed.'}</strong>
      <p>Create a new immutable version without inventing an answer or destination change. If the package itself is no longer Ready, regenerate it from Claim Detail first.</p>
      <Button variant="ghost" size="sm" onClick={() => createNewVersion()} disabled={busy}>Create new version</Button>
    </div>}
    {draft.is_latest_version && !activeApproval && !hasRevokedApproval && <div className="application-approval-box">
      <label className="application-check"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />I reviewed every document, answer, evidence source, gap, and the exact destination.</label>
      <Button size="sm" onClick={approve} disabled={busy || !confirmed || draft.blockers.length > 0}>Approve this application</Button>
      <p>This creates a usable exact-version approval. It does not submit, contact anyone, or move the claim stage.</p>
    </div>}
    {activeApproval && <div className="application-handoff-box">
      <div className="application-actions"><Button variant="ghost" size="sm" onClick={revoke} disabled={busy}>Revoke approval</Button></div>
      {draft.blockers.length > 0 ? <p>Browser handoff is disabled because the current inputs need review.</p>
        : <ExecutionLifecycle draft={draft} approval={activeApproval} handoff={handoff} setHandoff={setHandoff}
          onRefresh={onRefresh} setMessage={setMessage} setError={setError} busy={busy} setBusy={setBusy} />}
    </div>}
    {error && <p className="application-inline-error" role="alert">{error}</p>}
    {message && <p className="application-inline-message" role="status">{message}</p>}
  </div>;
}

export function ApplicationQueue() {
  React.useEffect(() => { document.title = 'Prospect | Application Queue'; }, []);
  const [drafts, setDrafts] = React.useState([]);
  const [savedAnswers, setSavedAnswers] = React.useState([]);
  const [qualifications, setQualifications] = React.useState([]);
  const [stateCounts, setStateCounts] = React.useState({});
  const [activeId, setActiveId] = React.useState(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const load = React.useCallback(async (preferredId = null) => {
    setError('');
    try {
      const [queue, bank, catalog] = await Promise.all([getApplicationQueue(), getApplicationAnswerBank(), getApplicationQualificationCatalog()]);
      setDrafts(queue.drafts || []); setSavedAnswers(bank.answers || []); setQualifications(catalog.qualifications || []); setStateCounts(queue.state_counts || {});
      setActiveId((current) => (queue.drafts || []).some((item) => item.id === preferredId) ? preferredId : (queue.drafts || []).some((item) => item.id === current) ? current : queue.drafts?.[0]?.id || null);
    } catch (cause) { setError(cause.message); }
    finally { setLoading(false); }
  }, []);
  React.useEffect(() => { load(); }, [load]);
  const active = drafts.find((item) => item.id === activeId) || null;
  if (loading) return <QueueSkeleton />;
  if (error) return <div className="application-queue-error"><EmptyState title="Application queue unavailable" line={error} /><Button variant="ghost" size="sm" onClick={load}>Try again</Button></div>;
  if (drafts.length === 0) return <div className="application-queue-empty"><EmptyState title="No applications waiting" line="Open a claim with a Ready document package to create a review draft." /><a href="/">Open Claim Map</a></div>;
  return <>
    <div className="application-state-counts" aria-label="Application state counts">{Object.entries(stateCounts).map(([state, count]) => <span key={state}><strong>{count}</strong> {STATE_LABELS[state] || state}</span>)}</div>
    <div className="application-queue-layout">
      <aside className="application-queue-list" aria-label="Application drafts">
        {drafts.map((draft) => <button type="button" key={draft.id} className={draft.id === activeId ? 'is-active' : ''} onClick={() => setActiveId(draft.id)}>
          <span>{draft.employer}</span><strong>{draft.title}</strong><small>{STATE_LABELS[draft.state] || draft.state} / v{draft.version}</small>
        </button>)}
      </aside>
      {active && <DraftReview key={active.id} draft={active} savedAnswers={savedAnswers} qualifications={qualifications} onRefresh={load} />}
    </div>
  </>;
}
