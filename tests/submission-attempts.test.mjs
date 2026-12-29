import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDatabase } from '../server/jobs/db.mjs';
import { createLedger } from '../server/review/ledger.mjs';

test('five senders, changed query, a lost reply and two restarts share one pending send', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pending-send-'));
  let { db } = openDatabase(dir);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let ledger = createLedger(db);
  const job = { postingId: 'role-123', url: 'https://jobs.example.test/jobs/91?src=search' };
  let received = 0;
  const results = await Promise.allSettled(
    Array.from({ length: 5 }, async () => {
      const id = ledger.reserve(job);
      received++;
      return id;
    })
  );
  assert.equal(received, 1);
  const id = results.find(x => x.status === 'fulfilled').value;
  assert.throws(() => ledger.reserve({ url: 'https://jobs.example.test/jobs/91?utm_source=saved' }), /SEND_UNKNOWN/);
  for (let n = 0; n < 2; n++) {
    db.close();
    db = openDatabase(dir).db;
    ledger = createLedger(db);
    assert.throws(() => ledger.reserve({ ...job, url: 'https://board.example/view/7' }), /SEND_UNKNOWN/);
    assert.equal(ledger.status().pending[0].id, id);
  }
  assert.equal(ledger.status().pending[0].url, undefined);
  ledger.reconcile(id, 'not-sent');
  const second = ledger.reserve(job);
  assert.notEqual(second, id);
  ledger.confirmed(second);
  assert.throws(() => ledger.reconcile(second, 'not-sent'), /SEND_UNKNOWN/);
  assert.throws(() => ledger.reserve(job), /ALREADY_SENT/);
  assert.throws(() => ledger.reserve({ url: 'https://example.test/' }), /TARGET_UNKNOWN/);
});

test('a severe rule incident immediately invalidates all same-rule checks', () => {
  const { db } = openDatabase(':memory:');
  try {
    const ledger = createLedger(db);
    const lanes = Array.from({ length: 5 }, () => () => ledger.check(['sponsorship']));
    lanes[0]();
    ledger.incident('sponsorship', 'REVIEW_MISMATCH');
    for (const next of lanes) assert.throws(next, /RULE_QUARANTINED/);
    ledger.check(['email']);
    ledger.clear('sponsorship');
    lanes[1]();
  } finally {
    db.close();
  }
});

test('a pending send shows the right posting without disclosing its URL, and protects known aliases', t => {
  const { db } = openDatabase(':memory:');
  t.after(() => db.close());
  const ledger = createLedger(db);
  db.prepare(
    `INSERT INTO postings(id,site,external_id,title,company,job_url,first_seen_at,last_seen_at)
    VALUES ('role-1','example','001','Test role','Test team','https://site.test/jobs/1?private=never-show','1','2')`
  ).run();
  ledger.reserve({
    postingId: 'role-1',
    applyUrl: 'https://apply.example.test/jobs/2',
    url: 'https://site.test/jobs/1?private=never-show',
  });
  assert.throws(() => ledger.reserve({ url: 'https://apply.example.test/jobs/2/apply' }), /SEND_UNKNOWN/);
  assert.equal(ledger.status().pending[0].title, 'Test role');
  assert.equal(ledger.status().pending[0].company, 'Test team');
  assert.doesNotMatch(JSON.stringify(ledger.status()), /never-show|site\.test|role-1/);
  db.prepare("DELETE FROM postings WHERE id='role-1'").run();
  assert.equal(ledger.status().pending.length, 1);
  assert.throws(() => ledger.reserve({ postingId: 'role-1' }), /SEND_UNKNOWN/);
});
