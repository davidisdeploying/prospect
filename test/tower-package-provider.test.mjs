import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TowerMcpClient, TowerPackageProvider } from '../server/towerPackageProvider.js';

test('Tower MCP client initializes Streamable HTTP and calls tools without external network', async () => {
  const calls = [];
  const fakeFetch = async (_url, options) => {
    const body = JSON.parse(options.body); calls.push({ body, headers: options.headers });
    if (body.method === 'notifications/initialized') return new Response(null, { status: 202, headers: { 'mcp-session-id': 'fixture-session' } });
    const result = body.method === 'initialize'
      ? { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 'fixture', version: '1' } }
      : { content: [{ type: 'text', text: JSON.stringify({ status: 'complete', response_token_match: true }) }] };
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), { status: 200, headers: { 'content-type': 'application/json', 'mcp-session-id': 'fixture-session' } });
  };
  const client = new TowerMcpClient({ url: 'http://127.0.0.1.invalid/mcp', fetchImpl: fakeFetch });
  await client.initialize();
  const result = await client.callTool('status', { token: 'fixture-token' });
  assert.equal(result.response_token_match, true);
  assert.deepEqual(calls.map((call) => call.body.method), ['initialize', 'notifications/initialized', 'tools/call']);
  assert.equal(calls[2].body.params.name, 'status');
  assert.equal(calls[2].headers['mcp-session-id'], 'fixture-session');
});

test('Tower package provider accepts done only with exit zero and exact response token proof', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prospect-tower-provider-'));
  const stagingPath = path.join(dir, 'draft.json');
  const calls = [];
  const client = {
    async initialize() {},
    async callTool(name, args) {
      calls.push({ name, args });
      if (name === 'dispatch') {
        fs.writeFileSync(stagingPath, JSON.stringify({ fixture: true }));
        return { ok: true };
      }
      return { status: 'done', exit_code: 0, response_token_match: true, provider: 'codex', model: 'gpt-5.6-sol' };
    },
  };
  assert.equal(new TowerPackageProvider({ client }).targetHost, 'charlie');
  const provider = new TowerPackageProvider({
    client, pollMs: 0, maxPolls: 1, targetHost: 'charlie',
  });
  const result = await provider.draft({ job: { id: 7 }, packageRow: { id: 4, brief_markdown: 'fixture' }, stagingPath });
  assert.equal(result.responseTokenMatch, true);
  assert.equal(result.draft.fixture, true);
  assert.equal(calls.find((call) => call.name === 'dispatch').args.max_runtime_seconds, 1800);
  assert.equal(calls.find((call) => call.name === 'dispatch').args.target_host, 'charlie');
  assert.equal(calls.find((call) => call.name === 'dispatch').args.target_scope, `path:${dir}`);
  assert.match(calls.find((call) => call.name === 'dispatch').args.content, /empty evidence_claim_ids array is invalid/);
  assert.match(calls.find((call) => call.name === 'dispatch').args.content, /"projects":\[\{"name"/);
  assert.match(calls.find((call) => call.name === 'dispatch').args.content, /Employment belongs only in resume.experience/);
  assert.match(calls.find((call) => call.name === 'dispatch').args.content, /coursework and exposure qualifiers/);
  assert.match(calls.find((call) => call.name === 'dispatch').args.content, /Do not mention Loupe by name/);
  assert.match(calls.find((call) => call.name === 'dispatch').args.content, /brief's education_selection/);
  assert.match(calls.find((call) => call.name === 'dispatch').args.content, /ONE Python and SQLite application/);
  assert.match(calls.find((call) => call.name === 'dispatch').args.content, /Do not transfer that full bundle/);
  assert.match(calls.find((call) => call.name === 'dispatch').args.content, /canonical held title, not an unsourced target-role identity/);
  assert.match(calls.find((call) => call.name === 'dispatch').args.content, /corresponding canonical employment record/);
  assert.match(calls.find((call) => call.name === 'dispatch').args.content, /Do not expand coursework into a blanket labs claim in either document/);

  fs.writeFileSync(stagingPath, '{invalid json');
  const failed = new TowerPackageProvider({
    client: { callTool: async () => ({ status: 'done', exit_code: 9, response_token_match: true }) },
    pollMs: 0, maxPolls: 1,
  });
  await assert.rejects(failed.waitForCompletion('fixture-failed', stagingPath), /did not exit successfully: 9/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Tower package provider fails fast for rejected dispatches and missing runs', async () => {
  const dispatchCalls = [];
  const rejected = new TowerPackageProvider({
    client: {
      async initialize() {},
      async callTool(name) {
        dispatchCalls.push(name);
        return { ok: false, error: 'no eligible cloud provider' };
      },
    },
    pollMs: 0,
    maxPolls: 100,
  });
  await assert.rejects(
    rejected.draft({ job: { id: 8 }, packageRow: { id: 5, brief_markdown: 'fixture' }, stagingPath: '/tmp/unused-prospect-draft.json' }),
    (error) => error.retryWithFreshToken === true
      && error.providerPhase === 'dispatch'
      && /no eligible cloud provider/.test(error.message),
  );
  assert.deepEqual(dispatchCalls, ['dispatch'], 'a rejected dispatch is never polled');

  let statusCalls = 0;
  const missing = new TowerPackageProvider({
    client: {
      async callTool() {
        statusCalls += 1;
        return { ok: false, status: 'missing' };
      },
    },
    pollMs: 0,
    maxPolls: 100,
  });
  await assert.rejects(
    missing.waitForCompletion('FLEET-BUILD-20260901-missing-fixture', '/tmp/unused-prospect-draft.json'),
    (error) => error.retryWithFreshToken === true
      && error.providerPhase === 'status'
      && /run is missing/.test(error.message),
  );
  assert.equal(statusCalls, 1, 'a missing run is terminal instead of consuming the poll window');
});


test('independent claim reviewer dispatches a distinct bounded run and resumes without refiring', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prospect-review-provider-'));
  const stagingPath = path.join(dir, 'claim-review-response.json'); const calls = [];
  const client = { async initialize() {}, async callTool(name, args) {
    calls.push({ name, args });
    if (name === 'dispatch') { fs.writeFileSync(stagingPath, JSON.stringify({ version: 'fixture' })); return { ok: true }; }
    return { status: 'done', exit_code: 0, response_token_match: true, provider: 'codex', model: 'gpt-5.6-sol' };
  } };
  const provider = new TowerPackageProvider({ client, pollMs: 0, maxPolls: 1 }); let stagedToken;
  const result = await provider.review({ input: { version: 'application-claim-review-v1', input_sha256: 'a'.repeat(64), package_id: 9, units: [], qualifications: [] }, stagingPath, onToken: (m) => { stagedToken = m.token; } });
  assert.equal(result.token, stagedToken); assert.match(stagedToken, /^FLEET-RECON-.*prospect-claim-review-9-/);
  const dispatch = calls[0].args;
  assert.equal(dispatch.seat, 'auto'); assert.equal(dispatch.provider, 'auto'); assert.equal(dispatch.target_host, 'charlie'); assert.equal(dispatch.target_scope, `path:${dir}`); assert.equal(dispatch.max_runtime_seconds, 1800);
  assert.equal(dispatch.content.split('\n')[0], stagedToken); assert.equal(dispatch.content.split('\n').at(-1), stagedToken);
  assert.match(dispatch.content, /any actual displayed classification assertion still requires explicit canonical support/);
  assert.match(dispatch.content, /scope=mixed/); assert.match(dispatch.content, /never qualification evidence/); assert.match(dispatch.content, /Missing evidence is a finding/); assert.match(dispatch.content, /For EACH input unit/); assert.match(dispatch.content, /old resume or generic skill cannot establish/);
  assert.match(dispatch.content, /course\/lab\/capstone evidence never establishes vendor certification/);
  const resumed = await provider.resumeReview({ token: stagedToken, stagingPath });
  assert.equal(resumed.responseTokenMatch, true); assert.equal(calls.filter((c) => c.name === 'dispatch').length, 1);
});
