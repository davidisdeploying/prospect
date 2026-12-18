import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const queue = fs.readFileSync(path.join(root, 'app/src/ApplicationQueue.jsx'), 'utf8');
const detail = fs.readFileSync(path.join(root, 'app/src/ClaimDetail.jsx'), 'utf8');
const api = fs.readFileSync(path.join(root, 'app/src/api.js'), 'utf8');
const app = fs.readFileSync(path.join(root, 'app/src/App.jsx'), 'utf8');
const css = fs.readFileSync(path.join(root, 'app/src/app-shell.css'), 'utf8');
const server = fs.readFileSync(path.join(root, 'server/index.js'), 'utf8');

test('application queue is navigable and has explicit loading, empty, error, review and lifecycle states', () => {
  assert.match(app, /pathname === '\/applications'/);
  for (const phrase of ['Loading application queue', 'No applications waiting', 'Application queue unavailable',
    'Approve this application', 'Start browser handoff', 'Resume browser handoff', 'Opening this address does not submit']) {
    assert.match(queue, new RegExp(phrase));
  }
  for (const state of ['draft', 'needs_review', 'approved', 'in_progress', 'submitted', 'uncertain', 'revoked', 'superseded']) {
    assert.match(queue, new RegExp(state));
  }
});

test('Claim Detail adds the current Ready package to the queue without stage or submission language', () => {
  assert.match(detail, /Add to Application Queue/);
  assert.match(detail, /Nothing was submitted/);
  assert.match(detail, /does not change the claim stage/);
  assert.match(api, /createApplicationDraft/);
  assert.doesNotMatch(detail, /auto.?submit|submit application/i);
});

test('review surface exposes exact documents, provenance, blockers, answer revisions and revocation', () => {
  for (const phrase of ['Ready documents', 'Approval readiness', 'Questions and answers', 'Exact application destination',
    'Use or revise a saved answer', 'Eligible canonical qualification', 'Needs review before approval or handoff', 'Revoke approval',
    'Use reviewed saved answer', 'Technical evidence and hashes', 'Application state counts']) {
    assert.match(queue, new RegExp(phrase));
  }
  assert.match(queue, /content_sha256/);
  assert.match(queue, /document_manifest/);
  assert.match(queue, /package_review_receipt/);
});

test('queue CSS has explicit desktop and phone layouts plus accessible focus and error states', () => {
  assert.match(css, /\.application-queue-layout\s*\{[\s\S]*grid-template-columns:/);
  assert.match(css, /@media \(max-width: 640px\)[\s\S]*\.application-queue-layout\s*\{\s*grid-template-columns: minmax\(0, 1fr\)/);
  assert.match(css, /\.application-queue-list button:focus-visible/);
  assert.match(css, /\.application-inline-error/);
  assert.match(css, /\.application-queue-skeleton/);
});

test('server exposes lifecycle and handoff APIs but no application submission endpoint', () => {
  for (const route of ['/api/application-queue', '/api/application-drafts', '/approve', '/revoke', '/handoff',
    '/api/application-attempts', '/reconcile', '/api/application-qualification-catalog']) assert.ok(server.includes(route), route);
  assert.doesNotMatch(server, /app\.(?:post|put|patch)\('\/api\/application[^']*submit/i);
});

test('UI invokes owned attempt lifecycle, observed confirmation and explicit reconciliation APIs', () => {
  for (const symbol of ['startApplicationAttempt', 'updateApplicationAttempt', 'reconcileApplicationAttempt',
    'Record observed confirmation', 'Mark outcome uncertain', 'Record reconciliation', 'confirmed_not_submitted',
    'confirmed_submitted', 'attempt_id', 'owner_token']) assert.match(queue, new RegExp(symbol));
  for (const symbol of ['getApplicationAnswerBank', 'getApplicationQualificationCatalog']) assert.match(queue, new RegExp(symbol));
  assert.match(api, /x-application-attempt-owner/);
});
