import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openDatabase } from '../server/jobs/db.mjs';
import { createRepository } from '../server/jobs/repository.mjs';
import { createProtection } from '../server/protection.mjs';
import { applicationDay } from '../server/profile/facts.mjs';
import { questions } from '../server/review/questions.mjs';
import { createTools } from '../server/assistant/tools.mjs';
import fill from '../desktop/autofill.cjs';
import eligibility from '../desktop/eligibility.cjs';

const permit = 'Are you authorized to work in the US?';
const present = 'Are you currently authorized to work in the US?';
const sponsor = 'Do you require sponsorship in the US?';
const window = { country: 'US', authorized: 'yes', now: 'no', future: 'yes', indefinite: '',
  validFrom: '2027-05-17', validThrough: '2030-05-17' };
const field = label => ({ label, frame: 0, index: 0, ref: 'one', kind: 'select', type: 'select', options: ['No', 'Yes'], required: true });

function setup(t, mode = 'basic', startDate = '2027-06-01') {
  const { db } = openDatabase(':memory:');
  const repo = createRepository(db);
  repo.updateSettings({ applicant: { startDate } });
  repo.setMeta('applicationReview', { mode });
  let time = new Date('2026-12-30T23:00:00Z');
  const service = createProtection({ db, repo, now: () => time, options: {
    timeZone: 'America/Los_Angeles', dataDir: ':memory:', reviewTransport: async () => { throw Error('unavailable'); },
  } });
  t.after(async () => { await service.close(); db.close(); });
  const save = (value, replace) => service.facts.confirm({ choice: 'save', value, replace,
    baseRevision: service.facts.revision(), changeId: randomUUID() });
  return { ...service, repo, save, at: value => { time = new Date(value); } };
}

test('only clear calendar days and first days of explicit months are usable', () => {
  for (const date of ['June 2027', 'June 1, 2027', '2027年6月', '2027年06月', '2027-06', '2027-06-01'])
    assert.equal(applicationDay(date), '2027-06-01');
  for (const date of ['06/17/2027', '17/06/2027']) assert.equal(applicationDay(date), '2027-06-17');
  for (const input of ['', undefined, 'soon', '06/01/2027', '01/06/2027', '06/06/2027', '19/20/2027',
    '2027-02-29', 'February 30, 2027', 'July 0, 2027', '2027-13', '2027年0月', '2027-6', 'June 2027 or later'])
    assert.equal(applicationDay(input), '');
  assert.equal(applicationDay('2028-02-29'), '2028-02-29');
});

test('local midnight starts and ends inclusive windows without reviving an expired flat answer', t => {
  const { at, facts, profile, save, repo } = setup(t);
  at('2027-05-17T00:00:00Z');
  save(window);
  function check(upcoming, expired, answer) {
    const row = facts.view().confirmed[0];
    assert.deepEqual([row.upcoming, row.expired], [upcoming, expired]);
    assert.equal(facts.current().scopes.length, upcoming || expired ? 0 : 1);
    assert.equal(eligibility.answer(field(present), profile()), answer);
  }
  check(true, false, '');
  at('2027-05-17T07:00:00Z');
  check(false, false, 'yes');
  save(window, facts.view().confirmed[0].id);
  assert.equal(repo.getSettings().applicant.workAuthorized, 'yes');
  at('2030-05-18T06:59:59Z');
  check(false, false, 'yes');
  at('2030-05-18T07:00:00Z');
  check(false, true, '');
  assert.equal(eligibility.answer(field(permit), profile()), '');
  assert.equal(repo.facts.forAssistant().profile.workAuthorized, '');
});

test('a start month must qualify on the first and an open-ended future window has no cutoff', t => {
  const { save, facts, profile } = setup(t);
  save(window);
  for (const [date, expected] of [['May 2027', ''], ['2027-05-16', ''], ['2027-05-17', 'yes'],
    ['2030-05-17', 'yes'], ['2030-05-18', ''], ['06/01/2027', ''], ['unknown', ''], ['', '']]) {
    facts.saveSettings({ applicant: { startDate: date } }, {}, true);
    assert.equal(eligibility.answer(field(permit), profile()), expected);
  }
  save({ ...window, validThrough: undefined }, facts.view().confirmed[0].id);
  facts.saveSettings({ applicant: { startDate: '2040-01' } }, {}, true);
  assert.equal(eligibility.answer(field(permit), profile()), 'yes');
});

for (const mode of ['basic', 'smart', 'independent']) {
  test(mode + ' uses a dated permit for plain questions only, including scheduled autofill and local review', async t => {
    const { profile, repo, review, save } = setup(t, mode);
    save(window);
    const p = profile();
    assert.equal(p.reviewMode, mode);
    assert.equal(repo.getSettings().applicant.workAuthorized, '');
    assert.equal(repo.getSettings().applicant.needsSponsorship, '');
    const tools = createTools({ repo });
    const snapshot = (await tools.run('get_profile', {}, { run: { own: true } })).result;
    assert.equal(snapshot.profile.workAuthorized, '');
    assert.equal(snapshot.eligibility[0].upcoming, true);
    assert.equal(snapshot.eligibility[0].validFrom, window.validFrom);
    assert.equal(snapshot.eligibility[0].validThrough, window.validThrough);
    assert.match(snapshot.eligibilityNote, /not started yet/);
    for (const [label, answer] of [[permit, 'yes'], [sponsor, 'no'], ['Will you require sponsorship in the future in the US?', 'yes'],
      ['Do you need sponsorship now or in the future in the US?', ''], ['Are you authorized to work in Canada?', ''],
      ...['currently', 'now', 'at this time', 'at present', 'today'].map(s => ['Are you ' + s + ' authorized to work in the US?', '']),
      ...['目前', '现在', '当前'].map(s => [s + '在美国是否需要公司担保？', ''])]) {
      const f = field(label);
      for (const settings of [p, { ...p, reviewEnabled: false }, { ...p, reviewMode: undefined, reviewEnabled: false }]) {
        assert.equal(eligibility.answer(f, settings), answer);
        assert.deepEqual(fill.planFill([f], settings).fills.map(x => x.option), answer ? [answer === 'yes' ? 1 : 0] : []);
        assert.equal(fill.factVerdict(f, 'Yes', settings)?.missing, !answer);
      }
      const evidence = questions({ fields: [f], country: label.includes('Canada') ? 'CA' : 'US' }, p);
      assert.equal(!!evidence.all[0].answer, !!answer);
      if (answer) assert.equal(evidence.facts[0].upcoming, true);
      else assert.equal(evidence.facts.length, 0);
    }
    const attempt = label => review({ op: 'before', data: { fields: [field(label)], revision: p.revision, epoch: p.epoch,
      country: 'US', batch: true, task: 'test' }, edits: [{ ref: 'one', value: 'Yes' }] });
    await assert.rejects(attempt(present), /FACT_MISSING/);
    assert.equal((await attempt(permit)).local, true);
  });

  test(mode + ' keeps the current country answer when a later confirmation disagrees', t => {
    const { profile, facts, save, at } = setup(t, mode);
    save({ ...window, validFrom: undefined, validThrough: '2027-05-16', authorized: 'no', now: 'yes' });
    save(window, facts.view().confirmed[0].id);
    assert.equal(facts.view().confirmed.length, 2);
    for (const label of [permit, present, sponsor]) {
      const expected = label === sponsor ? 'yes' : 'no';
      assert.equal(eligibility.answer(field(label), profile()), expected);
      const evidence = questions({ fields: [field(label)], country: 'US' }, profile());
      assert.equal(evidence.facts[0].value, expected);
      assert.ok(!evidence.facts[0].upcoming);
    }
    at('2027-05-17T07:00:00Z');
    assert.equal(eligibility.answer(field(present), profile()), 'yes');
    assert.equal(facts.view().confirmed.filter(x => x.expired).length, 1);
  });
}
