import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDatabase, SCHEMA_VERSION } from '../server/jobs/db.mjs';

test('v26 keeps existing companies, including paused boards, without marking them automatic', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dayjob-v25-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const old = openDatabase(dir).db;
  old.exec(`DROP TABLE company_checks;
    ALTER TABLE companies DROP COLUMN added_by;
    INSERT INTO companies VALUES ('existing','Example Co','lever','Example',0,'2026-10-01');
    PRAGMA user_version=25`);
  old.close();
  for (let i = 0; i < 2; i++) {
    const db = openDatabase(dir).db;
    try {
      assert.equal(db.prepare('PRAGMA user_version').get().user_version, 26);
      assert.deepEqual({ ...db.prepare('SELECT * FROM companies').get() },
        { id: 'existing', name: 'Example Co', ats: 'lever', slug: 'Example', enabled: 0, created_at: '2026-10-01', added_by: null });
      assert.deepEqual(db.prepare('SELECT key, result, checked_at FROM company_checks').all(), []);
    } finally { db.close(); }
  }
});

test('a failed index upgrade leaves a usable v20 snapshot, clean upgrade is repeatable', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dayjob-v20-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { db, filename } = openDatabase(dir);
  // Recreate v20 before exercising the real v21–v23 upgrades. A fresh
  // database already has the new columns and index.
  db.exec(`DROP TABLE company_checks;
    ALTER TABLE companies DROP COLUMN added_by;
    DROP INDEX batch_tries_conversation;
    ALTER TABLE assistant_runs DROP COLUMN batch_context;
    ALTER TABLE assistant_runs DROP COLUMN parked;
    ALTER TABLE batch_tries DROP COLUMN parked;
    ALTER TABLE batch_tries DROP COLUMN ready;
    DROP INDEX postings_duplicate_of; PRAGMA user_version=20; INSERT INTO settings VALUES('fixture','42')`);
  db.close();
  const backup = path.join(dir, 'offline.sqlite');
  copyFileSync(filename, backup);
  const failure = new DatabaseSync(filename);
  failure.exec('CREATE TABLE postings_duplicate_of (id TEXT)');
  failure.close();
  assert.throws(() => openDatabase(dir), /already.*postings_duplicate_of/);
  const unchanged = new DatabaseSync(filename);
  assert.equal(unchanged.prepare('PRAGMA user_version').get().user_version, 20);
  unchanged.close();
  copyFileSync(backup, filename);
  for (let i = 0; i < 2; i++) {
    const upgraded = openDatabase(dir).db;
    try {
      assert.equal(upgraded.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
      assert.equal(upgraded.prepare("SELECT value FROM settings WHERE key='fixture'").get().value, '42');
      assert.match(upgraded.prepare('EXPLAIN QUERY PLAN SELECT id FROM postings WHERE duplicate_of=?').get('x').detail, /postings_duplicate_of/);
      assert.deepEqual(upgraded.prepare('PRAGMA foreign_key_check').all(), []);
    } finally { upgraded.close(); }
  }
});
