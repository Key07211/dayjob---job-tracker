import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDatabase, SCHEMA_VERSION } from '../server/jobs/db.mjs';
import { createLedger } from '../server/review/ledger.mjs';

function sample(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'dayjob-snapshot-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const filename = path.join(dir, 'dayjob.sqlite');
  const db = new DatabaseSync(filename);
  db.exec(`PRAGMA user_version=21;
    CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE companies(id TEXT PRIMARY KEY, name TEXT, ats TEXT, slug TEXT);
    INSERT INTO settings VALUES ('fixture','retained');
    CREATE TABLE postings(id TEXT PRIMARY KEY, title TEXT, company TEXT);
    INSERT INTO postings VALUES('role-41','Sample role','Sample company');
    CREATE TABLE applications(id TEXT PRIMARY KEY, status TEXT, to_check_at TEXT, next_follow_up_at TEXT);
    CREATE TABLE application_events(application_id TEXT, type TEXT, from_status TEXT, to_status TEXT);
    CREATE TABLE assistant_runs(id TEXT PRIMARY KEY, state TEXT);
    CREATE TABLE batch_tries(id INTEGER PRIMARY KEY, conversation_id TEXT);
    INSERT INTO assistant_runs VALUES('past','done');
    INSERT INTO batch_tries VALUES(1,'past');
    INSERT INTO applications(id,status) VALUES('previous-record','applied');`);
  db.close();
  return { dir, filename, backup: filename + '.before-22-v21' };
}
function retained(filename, version) {
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, version);
    assert.equal(db.prepare("SELECT value FROM settings WHERE key='fixture'").get().value, 'retained');
    assert.equal(db.prepare('SELECT id FROM applications').get().id, 'previous-record');
    assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
  } finally {
    db.close();
  }
}

test('before upgrading from v21 take a consistent new snapshot even after an old failed upgrade', t => {
  const { dir, filename, backup } = sample(t);
  writeFileSync(backup, 'incomplete earlier file');
  const { db } = openDatabase(dir);
  let intent;
  try {
    assert.equal(db.prepare("SELECT state FROM assistant_runs WHERE id='past' AND parked IS NULL AND batch_context IS NULL").get().state, 'done');
    assert.equal(db.prepare("SELECT ready FROM batch_tries WHERE conversation_id='past' AND parked IS NULL").get().ready, 0);
    intent = createLedger(db).reserve({ postingId: 'role-41' });
  } finally {
    db.close();
  }
  assert.equal(readFileSync(backup, 'utf8'), 'incomplete earlier file');
  const copies = readdirSync(dir).filter(x => x.startsWith(path.basename(backup) + '.') && !x.endsWith('.tmp'));
  assert.equal(copies.length, 1);
  retained(path.join(dir, copies[0]), 21);
  retained(filename, SCHEMA_VERSION);
  for (let i = 0; i < 2; i++) {
    const { db } = openDatabase(dir);
    try {
      const ledger = createLedger(db);
      assert.equal(ledger.status().pending[0].id, intent);
      assert.throws(() => ledger.reserve({ postingId: 'role-41' }), /SEND_UNKNOWN/);
    } finally {
      db.close();
    }
  }
});
test('a disk full error during backup leaves v21 untouched and removes only our partial snapshot', t => {
  const { dir, filename } = sample(t);
  const prepare = DatabaseSync.prototype.prepare;
  const mocked = t.mock.method(DatabaseSync.prototype, 'prepare', function (sql, ...args) {
    if (!sql.startsWith('VACUUM INTO')) return prepare.call(this, sql, ...args);
    return {
      run(file) {
        writeFileSync(file, 'partial');
        throw new Error('SQLITE_FULL');
      },
    };
  });
  assert.throws(() => openDatabase(dir), /SQLITE_FULL/);
  mocked.mock.restore();
  retained(filename, 21);
  assert.equal(readdirSync(dir).filter(f => f.endsWith('.tmp')).length, 0);
  openDatabase(dir).db.close();
  retained(filename, SCHEMA_VERSION);
});
test('an interruption mid migration cannot leave partial review tables or advance the schema', t => {
  const { dir, filename, backup } = sample(t);
  const exec = DatabaseSync.prototype.exec;
  const mocked = t.mock.method(DatabaseSync.prototype, 'exec', function (sql, ...args) {
    if (!sql.includes('CREATE TABLE IF NOT EXISTS profile_changes')) return exec.call(this, sql, ...args);
    exec.call(this, sql.slice(0, sql.indexOf('CREATE TABLE IF NOT EXISTS submission_attempts')));
    throw new Error('synthetic interruption');
  });
  assert.throws(() => openDatabase(dir), /synthetic interruption/);
  mocked.mock.restore();
  retained(backup, 21);
  retained(filename, 21);
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    assert.equal(db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='profile_facts'").get().n, 0);
  } finally {
    db.close();
  }
  openDatabase(dir).db.close();
  retained(filename, SCHEMA_VERSION);
});
