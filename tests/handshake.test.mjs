import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { SYSTEM_PROMPT } from '../server/assistant/prompt.mjs';
import { BROWSER_ACTIONS, browserInput } from '../server/validation.mjs';
import handshake from '../desktop/handshake.cjs';

const { handshakeJob, handshakePage, handshakeSeen } = handshake;

// Handshake 岗位页: the job taken out of what a Handshake job page shows. Every name here is made up.
const JD = ['Larkspur Robotics builds sorting arms for small warehouses.', '', 'What you will do',
  '• Analyse arm telemetry with SQL and Python', '• Build dashboards the operations team reads every morning', '• Present one finding a week to the hardware leads', '',
  'What we look for', '• Coursework in statistics or data science', '• One project with real, untidy data', '',
  'About the employer benefits: lunch on site and a transit pass.', `${'We care about careful work and plain writing. '.repeat(40).trim()}`];
// Noon of this computer's own 29 November, whatever its time zone.
const NOW = new Date(2026, 10, 29, 12);
// The page's text as the reader gives it, in the page's own order. open: the description is unfolded.
function pageText({ open = true, school = false, glance = true } = {}) {
  return ['Skip to content', 'Larkspur Robotics', 'Electrical & Electronic Manufacturing', 'Data Analyst Intern, Summer 2027',
    'Posted 1 week ago∙Apply by December 18, 2026 at 11:59 PM', 'Save', 'Share', 'Apply externally',
    ...(glance ? ['At a glance', '$28–34/hr', 'Onsite, based in Oakland, CA', 'Work from the Oakland lab five days a week', 'Internship', 'Full-time∙From June 1, 2027 to August 20, 2027', 'US work authorization required'] : []),
    'Job description', ...(open ? [...JD, 'Less'] : [JD[0], JD[2], '...', 'More']),
    ...(school ? ['What your school says', 'Redwood State University picked this job for its Career Fair collection.'] : ['What they’re looking for', 'Your major matches: Statistics', 'Graduating in 2027']),
    'About the employer', 'Larkspur Robotics', 'Electrical & Electronic Manufacturing', 'Follow', '51–200 employees', 'Oakland, CA', 'We build sorting arms.', 'More', 'Learn more about Larkspur Robotics',
    'Similar Jobs', 'Cobalt Freight', 'Transportation & Logistics', 'Operations Analyst Intern', '$25–27/hr', 'Save this job: Operations Analyst Intern',
    'Alumni at this employer', 'Avery Quill', 'Class of 2024', 'Follow (Avery Quill)'].join('\n');
}
const MARKS = [{ kind: 'employer', id: '4410', text: 'Larkspur Robotics', before: true }, { kind: 'employer', id: '4410', text: 'Larkspur Robotics', before: true },
  { kind: 'employer', id: '4410', text: 'Electrical & Electronic Manufacturing', before: true }, { kind: 'title', text: 'Data Analyst Intern, Summer 2027' },
  { kind: 'employer', id: '4410', text: 'Learn more about Larkspur Robotics', before: false }, { kind: 'employer', id: '9920', text: 'Cobalt Freight', before: false }];
const seen = (more = {}) => ({ url: 'https://app.joinhandshake.com/jobs/7001', id: '7001', docTitle: 'Data Analyst Intern, Summer 2027 | Larkspur Robotics | Handshake', text: pageText(), marks: MARKS,
  peers: ['What they’re looking for', 'About the employer', 'Similar Jobs', 'Alumni at this employer'], heading: '', described: true, expander: 'open', gate: false, ...more });

test('a Handshake link says which job it is and where the job\'s own page is', () => {
  assert.deepEqual(handshakePage('https://app.joinhandshake.com/job-search/7001?page=1&per_page=25'), { id: '7001', url: 'https://app.joinhandshake.com/jobs/7001', own: false });
  assert.deepEqual(handshakePage('https://app.joinhandshake.com/jobs/7001?searchId=abc'), { id: '7001', url: 'https://app.joinhandshake.com/jobs/7001', own: true });
  assert.deepEqual(handshakePage('https://redwood.joinhandshake.com/stu/jobs/7001/apply'), { id: '7001', url: 'https://redwood.joinhandshake.com/jobs/7001', own: false });
  for (const other of ['https://app.joinhandshake.com/e/4410', 'https://app.joinhandshake.com/job-search', 'https://notjoinhandshake.com/jobs/7001', 'https://joinhandshake.com.evil.example/jobs/7001',
    'https://user:pw@app.joinhandshake.com/jobs/7001', 'javascript:alert(1)', '']) assert.equal(handshakePage(other), null, other);
  assert.equal(handshakePage('http://handshake.localhost:4000/jobs/7001', ['handshake.localhost']).id, '7001', 'the smoke test\'s stand-in');
});

test('the job is taken out of the page: the employer, the facts, and the whole description and nothing after it', () => {
  const job = handshakeJob(seen(), { now: NOW });
  assert.equal(job.ok, true);
  assert.deepEqual([job.id, job.company, job.agreed, job.employerId, job.title], ['7001', 'Larkspur Robotics', true, '4410', 'Data Analyst Intern, Summer 2027']);
  assert.deepEqual([job.location, job.isRemote, job.jobType, job.pay, job.applyBy, job.datePosted], ['Oakland, CA', false, 'internship', '$28–34/hr', 'December 18, 2026 at 11:59 PM', '2026-11-22']);
  assert.deepEqual(job.salary, { min: 28, max: 34, interval: 'hourly', currency: 'USD' });
  assert.deepEqual([job.complete, job.bounded], [true, true]);
  // The facts first, then the description from its first line to its last, with its own lines and lists.
  assert.ok(job.description.startsWith('At a glance\n• Apply by December 18, 2026 at 11:59 PM\n• $28–34/hr\n• Onsite, based in Oakland, CA\n'));
  assert.match(job.description, /• US work authorization required\n\nLarkspur Robotics builds sorting arms/);
  assert.ok(job.description.includes('What you will do\n• Analyse arm telemetry with SQL and Python\n• Build dashboards'));
  assert.ok(job.description.endsWith('We care about careful work and plain writing.'), 'the fold\'s own "Less" is not part of it');
  assert.ok(job.description.includes('About the employer benefits: lunch on site'), 'a line that only begins like a section is the description\'s own');
  assert.equal(job.chars, JD.join('\n').length);
  // Nothing of what follows: the match with the user's own profile, the employer's blurb, other companies, people.
  for (const not of ['Your major matches', 'Graduating in 2027', '51–200 employees', 'Learn more about', 'Cobalt Freight', 'Operations Analyst', 'Avery Quill', 'Class of 2024', 'Save', 'Skip to content']) {
    assert.ok(!job.description.includes(not), not);
  }
  // "What your school says" ends it as well, and the school is not taken for the company.
  const school = handshakeJob(seen({ text: pageText({ school: true }), peers: [] }), { now: NOW });
  assert.equal(school.company, 'Larkspur Robotics');
  assert.ok(school.description.endsWith('plain writing.') && !school.description.includes('Redwood State'));
});

test('who the employer is: the link above the description, checked against the tab\'s title', () => {
  // Beside a list (/job-search/<id>) the tab's title names no job: the links decide. A card of another company
  // further up the page, the industry link and the links below the description are not the employer.
  const beside = handshakeJob(seen({ url: 'https://app.joinhandshake.com/job-search/7001?page=1&per_page=25', docTitle: 'Jobs | Handshake',
    marks: [{ kind: 'employer', id: '9920', text: 'Cobalt Freight', before: true }, { kind: 'title', text: 'Cobalt Freight Transportation & Logistics Operations Analyst Intern $25–27/hr' }, ...MARKS] }), { now: NOW });
  assert.deepEqual([beside.company, beside.agreed, beside.employerId, beside.title], ['Larkspur Robotics', false, '4410', 'Data Analyst Intern, Summer 2027']);
  // The logo's link says more than the name: the name the tab's title confirms is the one.
  const logo = handshakeJob(seen({ marks: [{ kind: 'employer', id: '4410', text: 'Larkspur Robotics logo', before: true }, ...MARKS.slice(1)] }), { now: NOW });
  assert.deepEqual([logo.company, logo.agreed], ['Larkspur Robotics', true]);
  // No link read: the tab's title. A title with a bar of its own keeps it.
  const titled = handshakeJob(seen({ marks: [], docTitle: 'Analyst | Data & Insights | Larkspur Robotics | Handshake' }), { now: NOW });
  assert.deepEqual([titled.company, titled.title, titled.agreed, titled.employerId], ['Larkspur Robotics', 'Analyst | Data & Insights', false, null]);
  // The link and the tab's title differ: the link is the page's employer, and the result says they differ.
  const differ = handshakeJob(seen({ docTitle: 'Data Analyst Intern, Summer 2027 | Redwood State University | Handshake' }), { now: NOW });
  assert.deepEqual([differ.company, differ.agreed], ['Larkspur Robotics', false]);
});

test('a description still folded is told as only its beginning; a page without one gives no job', () => {
  const folded = handshakeJob(seen({ text: pageText({ open: false }), expander: 'closed' }), { now: NOW });
  assert.deepEqual([folded.ok, folded.complete], [true, false]);
  assert.ok(folded.description.endsWith('What you will do'), 'the "..." and the "More" are the fold\'s, not the text\'s');
  // No button was found, but the text ends in the fold's "...": still only a beginning.
  assert.equal(handshakeJob(seen({ text: pageText({ open: false }), expander: 'none' }), { now: NOW }).complete, false);
  // A short description has no fold at all.
  const short = handshakeJob(seen({ text: pageText().replace(`\n${JD.slice(1).join('\n')}\nLess`, ''), expander: 'none' }), { now: NOW });
  assert.deepEqual([short.complete, short.description.split('\n\n').at(-1)], [true, JD[0]]);

  const gate = handshakeJob({ url: 'https://app.joinhandshake.com/login', docTitle: 'Sign in | Handshake', text: 'Sign in\nSchool email', marks: [], peers: [], expander: 'none', gate: true }, { now: NOW });
  assert.deepEqual([gate.ok, gate.why, gate.description], [false, 'gate', '']);
  const list = handshakeJob({ url: 'https://app.joinhandshake.com/job-search', docTitle: 'Jobs | Handshake', text: 'Jobs\nCobalt Freight\nOperations Analyst Intern', marks: [], peers: [], expander: 'none', gate: false });
  assert.deepEqual([list.ok, list.why, list.company], [false, 'no-description', '']);
  assert.equal(handshakeJob(null).ok, false);

  // No section after the description is known: it runs to the end of the page, and the result says so.
  const lines = pageText().split('\n');
  const open = handshakeJob(seen({ text: lines.slice(0, lines.indexOf('Less') + 1).join('\n'), peers: [] }), { now: NOW });
  assert.deepEqual([open.ok, open.bounded, open.complete], [true, false, true]);
});

test('the facts under "At a glance" in their other wordings', () => {
  const withGlance = lines => handshakeJob(seen({ text: pageText().replace('$28–34/hr\nOnsite, based in Oakland, CA\nWork from the Oakland lab five days a week\nInternship\nFull-time∙From June 1, 2027 to August 20, 2027', lines.join('\n')) }), { now: NOW });
  const yearly = withGlance(['$65,000–80,000/yr', 'Hybrid, based in Austin, TX', 'Job', 'Full-time']);
  assert.deepEqual([yearly.salary, yearly.location, yearly.isRemote, yearly.jobType], [{ min: 65000, max: 80000, interval: 'yearly', currency: 'USD' }, 'Austin, TX', null, 'fulltime']);
  const remote = withGlance(['$5K/mo', 'Remote, based in the United States', 'Job', 'Part-time']);
  assert.deepEqual([remote.salary, remote.location, remote.isRemote, remote.jobType], [{ min: 5000, max: 5000, interval: 'monthly', currency: 'USD' }, 'the United States', true, 'parttime']);
  const unpaid = withGlance(['Unpaid', 'Onsite, based in Reno, NV', 'Internship', 'Part-time']);
  assert.deepEqual([unpaid.salary, unpaid.pay, unpaid.jobType], [null, 'Unpaid', 'internship']);
  assert.equal(withGlance(['$65–80K/yr']).salary.max, 80000);
  const bare = handshakeJob(seen({ text: pageText({ glance: false }) }), { now: NOW });
  assert.deepEqual([bare.glance, bare.location, bare.salary], [[], '', null]);
  assert.ok(bare.description.startsWith('At a glance\n• Apply by December 18, 2026 at 11:59 PM\n\nLarkspur'), 'the apply-by date is kept all the same');
  const posted = text => handshakeJob(seen({ text: pageText().replace('Posted 1 week ago', `Posted ${text}`) }), { now: NOW }).datePosted;
  assert.deepEqual(['today', '5 hours ago', 'yesterday', '3 days ago', 'a month ago', 'November 3, 2026'].map(posted), ['2026-11-29', '2026-11-29', '2026-11-28', '2026-11-26', '2026-10-30', '2026-11-03']);
});

// A stand-in for the Dayjob browser: `pages` says what the page of each Handshake job shows (keyed by its number),
// read the way browser.cjs reads it; anything else it is asked for is no Handshake job.
function fakeBrowser(pages) {
  const calls = [];
  return { calls,
    async run(action, input, context) {
      calls.push({ action, input, context });
      if (action !== 'jobs') return { page: { url: 'https://app.joinhandshake.com/job-search', title: 'Jobs' } };
      return { jobs: input.items.map(item => {
        const refs = { e7: 'https://app.joinhandshake.com/job-search/7002?page=1' };
        const asked = item.url || refs[item.ref] || (item.handshake ? `https://app.joinhandshake.com/jobs/${item.handshake}` : 'https://app.joinhandshake.com/jobs/7001');
        const link = handshakePage(asked);
        if (!link) return input.only === 'handshake' ? { url: asked, error: 'not-handshake' } : { url: asked, error: 'not-loaded' };
        const page = pages[link.id];
        if (!page) return { url: link.url, error: 'not-loaded' };
        if (page.signIn) return { ...handshakeSeen(handshakeJob({ text: 'Sign in', marks: [], gate: true })), gate: true, structured: false, url: 'https://app.joinhandshake.com/login', asked };
        return { ...handshakeSeen(handshakeJob({ ...seen(), url: link.url, id: link.id, ...page }, { now: NOW })), url: link.url, asked };
      }) };
    },
    endRun() {} };
}
async function start(t, pages) {
  const browser = fakeBrowser(pages);
  const scored = [];
  const app = await createApp({ dataDir: ':memory:', startScheduler: false, distDir: fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-dist-')), notify: () => {}, log: () => {},
    detectJobspy: async () => ({ available: false }),
    providers: { 'claude-cli': { id: 'claude-cli', status: async () => ({ available: true, detail: 'test' }), score: async () => { scored.push(1); throw new Error('No scoring in these tests.'); } } }, browser });
  t.after(() => app.close());
  const run = (name, input, context = { run: { key: 'c1', own: false, job: '' } }) => app.assistant.tools.run(name, input, context);
  return { app, repo: app.repo, browser, run, today: () => app.repo.listPostings({ status: 'new' }).items };
}
const SECOND = { docTitle: 'Operations Analyst | Cobalt Freight | Handshake', marks: [{ kind: 'employer', id: '9920', text: 'Cobalt Freight', before: true }],
  text: ['Cobalt Freight', 'Operations Analyst', 'Posted 3 days ago∙Apply by January 9, 2027 at 11:59 PM', 'At a glance', '$70,000–82,000/yr', 'Hybrid, based in Reno, NV', 'Job', 'Full-time',
    'Job description', 'You plan lanes for a regional carrier and report on cost per mile.', 'Less', 'About the employer', 'Cobalt Freight'].join('\n') };

test('handshake_jobs reads Handshake jobs into Today: company, facts and the whole description from each job\'s page', async t => {
  const { app, repo, browser, run, today } = await start(t, { 7001: {}, 7002: SECOND, 7003: { signIn: true } });
  const tool = app.assistant.tools.get('handshake_jobs');
  assert.match(tool.description, /You pass no title, company or text/);
  assert.deepEqual(Object.keys(tool.shape), ['jobs', 'onlyMatching']);
  const outcome = await run('handshake_jobs', { jobs: [{ url: 'https://app.joinhandshake.com/job-search/7001?page=1&per_page=25' }, { ref: 'e7' }, { id: '7003' }, { id: '7999' },
    { url: 'https://careers.example.com/jobs/5' }] });
  assert.equal(outcome.ok, true, outcome.error);
  // Dayjob was asked for Handshake's reading only, each job by what the model had of it.
  assert.deepEqual(browser.calls.at(-1).input, { only: 'handshake', items: [{ url: 'https://app.joinhandshake.com/job-search/7001?page=1&per_page=25' }, { ref: 'e7' }, { handshake: '7003' }, { handshake: '7999' },
    { url: 'https://careers.example.com/jobs/5' }] });
  const { result } = outcome;
  assert.deepEqual([result.site, result.added, result.updated, result.already, result.skipped, result.failed], ['Handshake', 2, 0, 0, 0, 3]);
  const [first, second, gated, gone, elsewhere] = result.jobs;
  assert.deepEqual([first.state, first.company, first.title, first.location, first.pay, first.applyBy], ['added', 'Larkspur Robotics', 'Data Analyst Intern, Summer 2027', 'Oakland, CA', '$28–34/hr', 'December 18, 2026 at 11:59 PM']);
  assert.deepEqual(first.description, { characters: JD.join('\n').length, complete: true });
  assert.equal(first.note, undefined);
  assert.deepEqual([second.state, second.company, second.title], ['added', 'Cobalt Freight', 'Operations Analyst']);
  assert.match(gated.note, /sign in/i);
  assert.match(gated.note, /the user's to do/);
  assert.deepEqual([gated.state, gone.state, elsewhere.state], ['failed', 'failed', 'failed']);
  assert.match(elsewhere.note, /add_postings/);
  assert.ok(!JSON.stringify(result).includes('Analyse arm telemetry'), 'the description itself does not pass through the model');

  // What is kept: Handshake's own posting by the job's number, with the facts as fields and the whole description.
  const kept = repo.getPosting('handshake-7001');
  assert.deepEqual([kept.site, kept.externalId, kept.jobUrl, kept.company, kept.title], ['handshake', '7001', 'https://app.joinhandshake.com/jobs/7001', 'Larkspur Robotics', 'Data Analyst Intern, Summer 2027']);
  assert.deepEqual([kept.companyUrl, kept.location, kept.isRemote, kept.jobType, kept.datePosted], ['https://app.joinhandshake.com/e/4410', 'Oakland, CA', false, 'internship', '2026-11-22']);
  assert.deepEqual([kept.salary.min, kept.salary.max, kept.salary.interval], [28, 34, 'hourly']);
  assert.ok(kept.description.includes('• US work authorization required') && kept.description.endsWith('plain writing.') && !kept.description.includes('Avery Quill'));
  assert.equal(repo.getPosting('handshake-7002').salary.interval, 'yearly');
  assert.equal(today().length, 2);

  // Read again with nothing new: there already, and nothing to take back.
  const again = await run('handshake_jobs', { jobs: [{ id: '7001' }] });
  assert.deepEqual([again.result.already, again.result.jobs[0].state, again.result.jobs[0].id], [1, 'already', 'handshake-7001']);
  // No jobs named: the job on the page that is open.
  await run('handshake_jobs', {});
  assert.deepEqual(browser.calls.at(-1).input, { only: 'handshake', items: [{}] });
  // Taking the first call back removes what it added.
  outcome.undo();
  assert.equal(today().length, 0);
});

test('a Handshake job Dayjob already has is read again: the page\'s description and company replace what was kept', async t => {
  const { repo, run } = await start(t, { 7001: {}, 7002: { ...SECOND, text: SECOND.text.replace('Less', '...\nMore'), expander: 'closed' } });
  // As an older reading left them: the page's whole text with other companies and people in it, and a card's company.
  const chrome = 'Skip to content Larkspur Robotics Data Analyst Intern Job description Larkspur Robotics builds... More Similar Jobs Cobalt Freight Alumni at this employer Avery Quill';
  repo.addResume({ name: 'cv', mime: 'text/plain', size: 1, text: `Jane Doe\n${'Python, SQL, dashboards, statistics. '.repeat(12)}` });
  const old = repo.upsertPosting(posting({ site: 'handshake', externalId: '7001', jobUrl: 'https://app.joinhandshake.com/job-search/7001', title: 'Data Analyst Intern, Summ…',
    company: 'Larkspur Robotics Electrical & Electronic Manufacturing', location: 'Bay Area', description: chrome }));
  repo.setPostingStatus(old.id, 'saved');
  repo.saveScore(old.id, repo.getPosting(old.id).resumeId, { score: 55, verdict: 'stretch', summary: 's', strengths: [], gaps: [], missingKeywords: [], provider: 'claude-cli' });
  const part = repo.upsertPosting(posting({ site: 'handshake', externalId: '7002', jobUrl: 'https://app.joinhandshake.com/jobs/7002', title: 'Operations Analyst', company: 'Cobalt Freight',
    description: 'You plan lanes for a regional carrier and report on cost per mile. The whole text, kept earlier.' }));

  const outcome = await run('handshake_jobs', { jobs: [{ id: '7001' }, { id: '7002' }] });
  const [first, second] = outcome.result.jobs;
  assert.deepEqual([outcome.result.updated, outcome.result.added, first.state, first.status, first.replaced], [1, 0, 'updated', 'saved', ['description', 'company', 'title']]);
  assert.match(first.note, /score it again/);
  const now = repo.getPosting(old.id);
  assert.deepEqual([now.company, now.title, now.status, now.jobUrl, now.location], ['Larkspur Robotics', 'Data Analyst Intern, Summer 2027', 'saved', 'https://app.joinhandshake.com/job-search/7001', 'Bay Area'],
    'it stays saved, keeps its link and the place it had, and gains what it lacked');
  assert.deepEqual([now.jobType, now.salary.max], ['internship', 34]);
  assert.ok(now.description.endsWith('plain writing.') && !now.description.includes('Avery Quill') && !now.description.includes('Skip to content'));
  // A reading that is only a beginning does not take the place of a description; the result says it was folded.
  assert.deepEqual([second.state, second.description.complete], ['already', false]);
  assert.match(second.note, /folded/);
  assert.match(repo.getPosting(part.id).description, /kept earlier/);

  // Taken back: the posting has what it had.
  outcome.undo();
  const back = repo.getPosting(old.id);
  assert.deepEqual([back.company, back.title, back.description, back.status], ['Larkspur Robotics Electrical & Electronic Manufacturing', 'Data Analyst Intern, Summ…', chrome, 'saved']);
});

test('only what the searches keep; add_postings on a Handshake link gets the same reading; the assistant is told', async t => {
  const { repo, run, today, app } = await start(t, { 7001: {}, 7002: SECOND });
  repo.saveSearch({ name: 'Analyst interns', keywords: 'data analyst', location: '', sites: ['linkedin'], jobType: 'internship' });
  const matching = await run('handshake_jobs', { jobs: [{ id: '7001' }, { id: '7002' }], onlyMatching: true });
  assert.deepEqual(matching.result.jobs.map(job => job.state), ['added', 'skipped']);
  assert.equal(matching.result.jobs[0].search, 'Analyst interns');
  matching.undo();
  assert.equal(today().length, 0);

  // The model used add_postings with what a Handshake card ran together: the page's own company and title stand.
  const added = await run('add_postings', { jobs: [{ title: 'Data Analyst Intern, Summ…', company: 'Larkspur Robotics Electrical & Electronic Manufacturing', url: 'https://app.joinhandshake.com/job-search/7001?page=1' }] });
  assert.equal(added.result.added, 1, JSON.stringify(added));
  const kept = repo.getPosting('handshake-7001');
  assert.deepEqual([kept.company, kept.title, kept.jobUrl, kept.salary.min], ['Larkspur Robotics', 'Data Analyst Intern, Summer 2027', 'https://app.joinhandshake.com/jobs/7001', 28]);
  assert.ok(kept.description.endsWith('plain writing.') && !kept.description.includes('Cobalt Freight'));

  assert.ok(app.assistant.tools.groups().apply.tools.includes('handshake_jobs'));
  assert.match(SYSTEM_PROMPT, /On Handshake use handshake_jobs, not add_postings/);
  assert.match(SYSTEM_PROMPT, /Do not sign in to a school's or a company's single sign-on for them/);
  // The local API reads a Handshake job page too (it keeps nothing), for checking a real page without a model.
  assert.ok(BROWSER_ACTIONS.includes('handshake'));
  assert.deepEqual(browserInput('handshake', {}), { url: null });
  assert.deepEqual(browserInput('handshake', { url: 'https://app.joinhandshake.com/jobs/7001' }), { url: 'https://app.joinhandshake.com/jobs/7001' });
  assert.throws(() => browserInput('handshake', { url: 'file:///etc/hosts' }));
});
