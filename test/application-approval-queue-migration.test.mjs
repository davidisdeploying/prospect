import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { loadVecExtension } from '../server/vecExtension.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const schema = fs.readFileSync(path.join(root, 'schema.sql'), 'utf8');
const migration = fs.readFileSync(path.join(root, 'migrations/033_application_approval_queue.sql'), 'utf8');

function v32Schema() {
  return schema.replace('PRAGMA user_version = 33;', 'PRAGMA user_version = 32;')
    .replace(/\n-- Application approval queue \(migration 033\)[\s\S]*$/, '\n');
}

test('migration 033 preserves schema-32 rows and creates no manufactured approvals or answers', () => {
  const database = new Database(':memory:'); loadVecExtension(database); database.exec(v32Schema());
  database.prepare("INSERT INTO listings (id,source,company,role) VALUES (1,'test','Example','Engineer')").run();
  database.prepare("INSERT INTO claims (id,listing_id,stage,next_action) VALUES (1,1,'Showings','Review')").run();
  database.prepare("INSERT INTO claim_notes (claim_id,body) VALUES (1,'preserve me')").run();
  database.exec(migration);
  assert.equal(database.pragma('user_version', { simple: true }), 33);
  assert.equal(database.prepare('SELECT stage FROM claims WHERE id=1').get().stage, 'Showings');
  assert.equal(database.prepare('SELECT body FROM claim_notes WHERE claim_id=1').get().body, 'preserve me');
  for (const table of ['application_answer_revisions', 'application_drafts', 'application_draft_events',
    'application_approvals', 'application_approval_events', 'application_execution_attempts', 'application_execution_events']) {
    assert.equal(database.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n, 0, table);
  }
  assert.deepEqual(database.pragma('foreign_key_check'), []);
  database.close();
});

test('scratch migration backup reconstructs the untouched pre-migration database', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prospect-approval-migration-'));
  const dbPath = path.join(dir, 'scratch.db'); const backupPath = path.join(dir, 'before-v33.db');
  let database = new Database(dbPath); loadVecExtension(database); database.exec(v32Schema());
  database.prepare("INSERT INTO listings (id,source,company,role) VALUES (7,'test','Preserved Co','Operator')").run();
  database.prepare("INSERT INTO claims (id,listing_id,stage) VALUES (9,7,'Staked')").run();
  database.close(); fs.copyFileSync(dbPath, backupPath);
  database = new Database(dbPath); loadVecExtension(database); database.exec(migration);
  assert.equal(database.pragma('user_version', { simple: true }), 33); database.close();
  fs.copyFileSync(backupPath, dbPath);
  database = new Database(dbPath); loadVecExtension(database);
  assert.equal(database.pragma('user_version', { simple: true }), 32);
  assert.deepEqual(database.prepare('SELECT id,listing_id,stage FROM claims').all(), [{ id: 9, listing_id: 7, stage: 'Staked' }]);
  assert.equal(database.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type='table' AND name='application_drafts'").get().n, 0);
  database.close(); fs.rmSync(dir, { recursive: true, force: true });
});

test('fresh and migrated schema expose the same application queue columns', () => {
  const fresh = new Database(':memory:'); loadVecExtension(fresh); fresh.exec(schema);
  const migrated = new Database(':memory:'); loadVecExtension(migrated); migrated.exec(v32Schema()); migrated.exec(migration);
  for (const table of ['application_answer_revisions', 'application_drafts', 'application_draft_events',
    'application_approvals', 'application_approval_events', 'application_execution_attempts', 'application_execution_events']) {
    assert.deepEqual(migrated.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name),
      fresh.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name), table);
  }
  fresh.close(); migrated.close();
});
