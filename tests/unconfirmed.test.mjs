import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { memoryRepo, clock } from './helpers.mjs';
import { openDatabase } from '../server/jobs/db.mjs';
import { createRepository } from '../server/jobs/repository.mjs';
import { createDashboard } from '../server/jobs/dashboard.mjs';
import { createBills } from '../server/assistant/bill.mjs';
import { createSkills } from '../server/jobs/skills.mjs';
import { createGoals } from '../server/jobs/goals.mjs';
import { posting } from '../server/jobs/normalize.mjs';

function sample(t) {
  const now = clock('2026-10-21T16:00:00Z');
  const { db, repo } = memoryRepo(now);
  t.after(() => db.close());
  const dashboard = createDashboard({ db, now });
  const goals = createGoals({ db, repo, now });
  goals.save('2026-10', [{metric:'applications', target:10}]);
  const job = site => repo.upsertPosting(posting({ site, externalId:'101', title:'Analyst', company:'Example', jobUrl:'https://jobs.example.test/jobs/101', description:'SQL' })).id;
  const id = job('linkedin');
  const duplicate = job('indeed');
  const row = repo.createApplication({ postingId:id, company:'Example', title:'Analyst', toCheck:true, followUpDays:3, source:'auto' });
  return { db, repo, now, dashboard, goals, id, duplicate, row };
}

test('the pending record, timeline, posting and duplicate agree before and after a receipt', t => {
  const { db, repo, now, id, duplicate, row } = sample(t);
  const at = now().toISOString();
  assert.deepEqual([row.status,row.appliedAt,row.toCheckAt,row.nextFollowUpAt], ['unconfirmed',null,at,null]);
  assert.equal(row.events[0].toStatus,'unconfirmed');
  assert.equal(db.prepare('SELECT status FROM applications WHERE id=?').get(row.id).status,'unconfirmed');
  assert.equal(repo.listApplications({open:true}).length,0);
  assert.equal(repo.listApplications({status:'applied'}).length,0);
  assert.equal(repo.listApplications({status:'unconfirmed'}).length,1);
  assert.equal(repo.listPostings({status:'applied'}).total,0);
  assert.equal(repo.listPostings({status:'active'}).total,0);
  assert.equal(repo.listPostings({status:'unconfirmed'}).total,1);
  assert.equal(repo.listPostings({status:'unconfirmed',includeDuplicates:true}).total,2);
  for (const key of [id,duplicate]) {
    const job = repo.getPosting(key);
    assert.equal(job.status,'unconfirmed');
    assert.deepEqual(job.application,{id:row.id,status:'unconfirmed',toCheckAt:at});
  }
  now.advance(86400000);
  const confirmed = repo.confirmApplication(row.id);
  assert.deepEqual([confirmed.status,confirmed.appliedAt,confirmed.toCheckAt], ['applied',at,null]);
  assert.ok(confirmed.nextFollowUpAt);
  assert.equal(repo.listPostings({status:'applied'}).total,1);
  assert.equal(repo.listPostings({status:'unconfirmed'}).total,0);
  assert.equal(repo.getPosting(id).status,'applied');
  assert.equal(repo.getPosting(duplicate).status,'applied');
  assert.equal(repo.confirmApplication(row.id).events.filter(e => e.toStatus==='applied').length,1);
});

test('calendar, goals, response funnel and sites exclude pending rows until confirmed, then count once', t => {
  const { repo, dashboard, goals, now, row } = sample(t);
  for (const confirmed of [false,true]) {
    if (confirmed) { now.advance(86400000); repo.confirmApplication(row.id); }
    const expected = Number(confirmed);
    const stats = repo.stats();
    const report = dashboard.report();
    assert.equal(stats.applications.unconfirmed, 1-expected);
    assert.equal(stats.applications.applied, expected);
    assert.equal(report.statuses.unconfirmed,1-expected);
    assert.equal(report.kpis.unconfirmed,1-expected);
    assert.equal(report.kpis.total,expected);
    assert.equal(report.kpis.open,expected);
    assert.equal(report.kpis.appliedThisWeek,expected);
    assert.equal(report.kpis.appliedThisMonth,expected);
    assert.equal(report.funnel.applied,expected);
    assert.equal(report.sources.reduce((n,site)=>n+site.applied,0),expected);
    assert.equal(report.days.find(d=>d.day==='2026-10-21').applied,expected);
    assert.equal(report.weeks.at(-1).applied,expected);
    assert.equal(stats.week.reduce((a,b)=>a+b),expected);
    assert.equal(goals.report('2026-10').goals[0].done,expected);
  }
});

test('v24 migrates only explicit pending evidence, preserves confirmed and later stages, and is repeatable', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dayjob-unconfirmed-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const {db} = openDatabase(dir);
  const repo = createRepository(db);
  const rows = ['waiting','confirmed','interview'].map(company => repo.createApplication({company,title:'Analyst',note:'No confirmation yet'}));
  repo.updateApplication(rows[2].id, {status:'interview'});
  db.prepare('UPDATE applications SET to_check_at=created_at WHERE id=?').run(rows[0].id);
  db.exec('DROP TABLE company_checks; ALTER TABLE companies DROP COLUMN added_by; PRAGMA user_version=23');
  db.close();
  for(let attempt=0;attempt<2;attempt++) {
    const {db} = openDatabase(dir);
    try {
      const repo = createRepository(db);
      assert.equal(db.prepare('PRAGMA user_version').get().user_version,26);
      const [held, sent, advanced] = rows.map(row => repo.getApplication(row.id));
      assert.equal(held.status,'unconfirmed');
      assert.equal(held.events[0].toStatus,'unconfirmed');
      assert.equal(held.appliedAt,null);
      assert.equal(sent.status,'applied');
      assert.equal(sent.events[0].toStatus,'applied');
      assert.equal(advanced.status,'interview');
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
    } finally { db.close(); }
  }
});

test('resurfacing and inspecting skills does not turn an unconfirmed job into a confirmed one', t => {
  const { db, repo, now, id, row } = sample(t);
  const raw = posting({site:'linkedin',externalId:'101',title:'Analyst',company:'Example',jobUrl:'https://jobs.example.test/jobs/101',
    description:'Experience required. SQL, Tableau, Python, reporting and analysis. '.repeat(5)});
  assert.equal(repo.upsertPosting(raw).was, 'unconfirmed');
  assert.equal(repo.findSameJob(raw).status,'unconfirmed');
  assert.equal(repo.postingForScoring(id).status,'unconfirmed');
  const skills = createSkills({db,now});
  assert.equal(skills.postings('sql')[0].status,'unconfirmed');
  assert.equal(skills.postings('sql',{state:'applied'}).length,0);
  assert.equal(skills.postings('sql',{state:'unconfirmed'}).length,1);
  repo.confirmApplication(row.id);
  assert.equal(repo.upsertPosting(raw).was,'applied');
  assert.equal(skills.postings('sql',{state:'applied'}).length,1);
  assert.equal(skills.postings('sql',{state:'unconfirmed'}).length,0);
});

test('billing CSV backfill keeps a pending submission distinct from a completed one', t => {
  const {db,repo,id,now} = sample(t);
  const dir = mkdtempSync(path.join(tmpdir(),'dayjob-usage-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  repo.logStep({at:now().toISOString(),conversationId:'pending',replyAt:now().toISOString(),step:1,postingId:id,
    provider:'claude-cli',model:'fixture',tools:['open_application'],usage:{inputTokens:11,outputTokens:12},cost:0.01});
  const bills = createBills({dir,now,english:()=>true});
  assert.equal(bills.backfill({db,repo}),1);
  const csv = readFileSync(path.join(dir,'applications.csv'),'utf8');
  assert.match(csv,/,To check,/);
  assert.doesNotMatch(csv,/,Sent,/);
});

test('a separately confirmed source keeps its own status when another source is marked not sent', t => {
  const {repo, duplicate, row} = sample(t);
  const second = repo.createApplication({postingId:duplicate,company:'Example',title:'Analyst'});
  assert.equal(repo.getPosting(duplicate).application.id, second.id);
  assert.equal(repo.postingForScoring(duplicate).status,'applied');
  repo.deleteApplication(row.id);
  assert.equal(repo.getPosting(duplicate).status,'applied');
  assert.equal(repo.getPosting(duplicate).application.id, second.id);
});
