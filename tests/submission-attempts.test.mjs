import { createHash } from 'node:crypto';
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
  for (const url of [undefined, false, 'about:blank', 'https://example.test/', 'broken']) {
    assert.equal(ledger.recordedElsewhere({ url }), false);
    const anonymous = ledger.reserve({ url });
    assert.equal(ledger.previous({ url }), undefined);
    ledger.confirmed(anonymous);
  }
});

test('even a legacy quarantine cannot block concurrent applications', () => {
  const { db } = openDatabase(':memory:');
  try {
    const ledger = createLedger(db);
    db.prepare("INSERT INTO rule_incidents VALUES('sponsorship','REVIEW_MISMATCH',1,1,'')").run();
    const lanes = Array.from({ length: 5 }, (_, i) => () => ledger.reserve({ postingId: 'position-' + i }));
    assert.ok(lanes[0]());
    ledger.incident('sponsorship', 'REVIEW_MISMATCH');
    for (const next of lanes.slice(1)) assert.ok(next());
    assert.equal(ledger.status().pending.length, lanes.length);
    assert.equal(ledger.status().incidents[0].hits, 2);
    assert.deepEqual(ledger.status().blocked, []);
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

test('0.89 link and path receipts survive normalization and shared form steps do not cross jobs', t => {
  const { db } = openDatabase(':memory:');
  t.after(() => db.close());
  const ledger = createLedger(db);
  for (const [url, key] of [['https://www.site.test/jobs/82/', 'link:https://www.site.test/jobs/82?'],
    ['https://site.test/join/design/review', 'path:https://site.test/join/design']]) {
    const old = createHash('sha256').update(key).digest('hex');
    db.prepare("INSERT INTO submission_attempts VALUES(?,?,'confirmed','','',NULL)").run(old, old);
    db.prepare('INSERT INTO submission_aliases VALUES(?,?)').run(old, old);
    assert.throws(() => ledger.reserve({ url }), /ALREADY_SENT/);
  }
  const url = 'https://common.test/form/wizard';
  for (const id of ['1','2']) ledger.confirmed(ledger.reserve({ url, postingId:id, applyUrl:'https://common.test/jobs/'+id }));
});
