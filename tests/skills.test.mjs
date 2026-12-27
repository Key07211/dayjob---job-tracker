import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { clock, memoryRepo } from './helpers.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { SKILL_GROUPS, SKILL_WORDS, skillId } from '../server/jobs/skill-words.mjs';
import { createSkills, extract, LEARNED_MIN, matcherFor, MIN_DESCRIPTION, normalWord, requirementsOf, wordList } from '../server/jobs/skills.mjs';
import { settingsPatch } from '../server/validation.mjs';

const matcher = matcherFor(wordList());
const found = text => [...extract(text, matcher).skills.keys()].sort();
const kinds = text => Object.fromEntries(extract(text, matcher).skills);
const has = (text, id) => extract(text, matcher).skills.has(id);

test('K1: the word list is wide, each id once, each entry in a group', () => {
  assert.ok(SKILL_WORDS.length >= 300, `${SKILL_WORDS.length} entries`);
  assert.equal(new Set(SKILL_WORDS.map(entry => entry.id)).size, SKILL_WORDS.length);
  assert.ok(SKILL_WORDS.every(entry => SKILL_GROUPS.includes(entry.group) && entry.aliases.includes(entry.name)));
  for (const name of ['SQL', 'Python', 'R', 'A/B testing', 'Causal inference', 'Spark', 'Airflow', 'Snowflake', 'dbt', 'Tableau']) {
    assert.ok(SKILL_WORDS.some(entry => entry.name === name), `${name} is in the list`);
  }
  // Chinese spellings stand as aliases.
  assert.ok(has('熟练使用 Python 和实验设计', skillId('A/B testing')));
});

test('K1: whole words only', () => {
  assert.ok(has('Advanced Excel and PowerPoint', 'excel'));
  assert.ok(!has('You will excel in an excellent team.', 'excel'));
  assert.ok(has('Experience with Spark and Hive', 'spark'));
  assert.ok(!has('This role sparked our growth; a spark of joy.', 'spark'));
  assert.ok(has('SAS, SPSS or Stata', 'sas'));
  assert.ok(!has('We sell SaaS to banks.', 'sas'));
  assert.ok(!has('Own our go-to-market plan and go to market fast.', 'go'));
  assert.ok(!has('Go to the office twice a week. Go ahead and apply.', 'go'));
});

test('K1: names with signs stay whole', () => {
  assert.deepEqual(found('C++ and C# on .NET with Node.js'), ['c#', 'c++', 'net', 'node-js'].sort());
  assert.ok(has('Design A/B tests for the funnel', skillId('A/B testing')));
  assert.ok(has('Run A / B testing at scale', skillId('A/B testing')));
  assert.ok(!has('Use C++ daily', 'c'), 'C inside C++ is not C');
});

test('K1: short names only as a language', () => {
  assert.ok(has('Python, R and SQL', 'r'));
  assert.ok(has('Strong R programming skills', 'r'));
  assert.ok(has('Proficient in Python or R.', 'r'));
  assert.ok(has('- Python\n- R\n- SQL', 'r'));
  assert.ok(has('Go, Java or Rust', 'go'));
  assert.ok(has('Languages: C, C++ and Python', 'c'));
  assert.ok(!has('Contact R. Smith for details about Python.', 'r'), 'an initial');
  assert.ok(!has('R&D budget across Python teams', 'r'));
  assert.ok(!has('Present to C-suite leaders who use SQL', 'c'));
  assert.ok(!has('(a) design (b) build (c) ship with Python', 'c'));
  assert.ok(!has('r and python', 'r'), 'lower case r is no language');
  assert.ok(!has('Plan A or Plan B', 'r'));
});

test('K1: a name inside a longer one counts for the longer one only', () => {
  assert.deepEqual(found('NoSQL stores'), ['nosql']);
  assert.ok(!has('MySQL and PostgreSQL', 'sql'));
  assert.ok(has('MySQL and PostgreSQL', 'mysql') && has('MySQL and PostgreSQL', 'postgresql'));
  assert.ok(has('MySQL and also SQL', 'sql'));
  assert.ok(!has('Build front ends in JavaScript', 'java'));
  assert.ok(has('Build front ends in JavaScript', 'javascript'));
  assert.ok(has('Java and JavaScript', 'java'));
});

test('K1 (review R1): a short name alone after in, with, using, of counts where the sentence ends or a comma or bracket follows', () => {
  for (const text of ['Statistical computing in R.', 'Proficiency in R', 'Hands-on experience with R, Tableau and dashboards', 'Analysis using R (tidyverse).',
    '熟悉R，有建模经验', 'Statistical computing in R. Strong communication skills.']) assert.ok(has(text, 'r'), text);
  assert.ok(has('Firmware written in C.', 'c'));
  assert.ok(has('Back-end services in Go, deployed on Kubernetes.', 'go'));
  // Second review S1: before "and" / "or" with no name of the list behind it, after in / with / using.
  assert.ok(has('Experience with R and a passion for data', 'r'));
  assert.ok(has('Proficiency in R or a similar language', 'r'));
  assert.ok(!has('The history of R and its people', 'r'), 'not after "of"');
  for (const text of ['Lead R&D with us.', 'Partner with R&D teams.', 'Work with R. Smith, our director.', 'Contact R. Smith for details.', 'Present to the C-suite.',
    'Experience with C-suite stakeholders.', 'Go to market with us.', 'A grade of C or better in statistics', 'In R we trust? No.',
    'Experience with R and D teams', 'A grade of C or D']) {
    assert.ok(!['r', 'c', 'go'].some(id => has(text, id)), text);
  }
});

test('K1 (review R3): a name only as written that starts a sentence as an ordinary word does not count', () => {
  for (const [text, id] of [['Excel in a fast-paced environment.', 'excel'], ['Spark new ideas across the team.', 'spark'], ['Swift resolution of customer issues.', 'swift'],
    ['We value ownership. Excel at the details.', 'excel'], ['- Spark the conversation with leaders', 'spark'], ['Excel and grow with us.', 'excel'], ['Rust never sleeps here.', 'rust']]) {
    assert.ok(!has(text, id), text);
  }
  for (const [text, id] of [['Excel, SQL and Tableau', 'excel'], ['Excel (pivot tables)', 'excel'], ['- Excel', 'excel'], ['Excel and SQL', 'excel'], ['Excel skills are a must.', 'excel'],
    ['Spark or Flink', 'spark'], ['- Swift and Kotlin', 'swift'], ['Swift programming for iOS.', 'swift'], ['We build in Swift daily.', 'swift'], ['Advanced Excel in finance.', 'excel'],
    // Second review S2: before a word that speaks of the skill.
    ['- Scala experience preferred', 'scala'], ['- Swift development for iOS', 'swift'], ['Rust experience required.', 'rust'], ['Julia skills a plus', 'julia']]) {
    assert.ok(has(text, id), text);
  }
});

test('K1 (review R5): regression, classification, BI, Oracle, Power Query, Streamlit; Excel by pivot tables and VLOOKUP', () => {
  assert.ok(has('Regression and classification', skillId('Regression analysis')));
  assert.ok(has('Regression and classification', skillId('Classification models')));
  assert.ok(has('熟悉回归和聚类', skillId('Regression analysis')));
  assert.ok(!has('Own regression testing of releases', skillId('Regression analysis')), 'regression testing is its own entry');
  assert.ok(has('Own regression testing of releases', skillId('Regression testing')));
  assert.ok(has('Build BI dashboards', skillId('Business intelligence')));
  assert.ok(has('A business intelligence team', skillId('Business intelligence')));
  assert.ok(!has('Build Power BI dashboards', skillId('Business intelligence')), 'Power BI is Power BI');
  assert.ok(!has('We bi-weekly sync; the obi of the team', skillId('Business intelligence')));
  assert.ok(has('Queries on Oracle and Snowflake', skillId('Oracle Database')));
  assert.ok(!has('Be the oracle of our metrics', skillId('Oracle Database')));
  assert.deepEqual(found('Power Query, Streamlit'), ['power-query', 'streamlit']);
  assert.ok(has('Pivot tables and VLOOKUP', 'excel'));
  assert.ok(has('build pivot tables weekly', 'excel'));
});

test('K2: degree, years and work authorization', () => {
  assert.equal(requirementsOf("Bachelor's degree in Statistics; Master's preferred").degree, 'bachelor');
  assert.equal(requirementsOf('MS or PhD in Computer Science').degree, 'master');
  assert.equal(requirementsOf('Ph.D. in a quantitative field').degree, 'phd');
  assert.equal(requirementsOf('Expert in MS Excel').degree, 'none', 'MS Excel is no degree');
  assert.equal(requirementsOf('本科及以上学历').degree, 'bachelor');
  assert.equal(requirementsOf('No degree named here.').degree, 'none');
  // Review R2: "master" that is no degree.
  for (const text of ['Scrum Master certification is a plus', 'Master data management (MDM) experience', 'A master plan for growth', 'Lean Six Sigma Master Black Belt',
    'Scrum Master in an agile team']) assert.equal(requirementsOf(text).degree, 'none', text);
  for (const text of ["Master's degree in Statistics", 'Masters in data science', 'Master of Science in Economics', 'A master degree', 'Master in statistics or a related field',
    'MSc or MBA', 'M.S. in Computer Science', 'Graduate degree in a quantitative field', '硕士及以上学历', '研究生学历']) assert.equal(requirementsOf(text).degree, 'master', text);

  assert.equal(requirementsOf('3+ years of experience in analytics').years, '2-3');
  assert.equal(requirementsOf('At least five years of relevant work experience').years, '4-5');
  assert.equal(requirementsOf('5-7 years experience, or 2 years with a PhD experience').years, '2-3', 'the smallest one');
  assert.equal(requirementsOf('1 year of experience with SQL').years, '0-1');
  assert.equal(requirementsOf('8+ yrs of hands-on industry experience').years, '6+');
  assert.equal(requirementsOf('3年以上数据分析经验').years, '2-3');
  assert.equal(requirementsOf('We have been around for 20 years.').years, 'none', 'years not of experience');
  assert.equal(requirementsOf('Founded 10 years ago').years, 'none');

  assert.deepEqual(requirementsOf('We are unable to sponsor visas.').auth, ['no-sponsorship']);
  assert.deepEqual(requirementsOf('Must be a U.S. citizen with an active security clearance.').auth, ['citizen', 'clearance']);
  assert.deepEqual(requirementsOf('Sponsorship is available for this role.').auth, []);
  assert.deepEqual(requirementsOf('Candidates must be authorized to work without sponsorship.').auth, ['no-sponsorship']);
});

test('K3: words the scores keep finding missing become entries, merge and add follow', () => {
  assert.equal(normalWord('  Looker Studios. '), 'looker studio');
  assert.equal(normalWord('Pandas'), 'panda', 'a plural s goes');
  assert.equal(normalWord('Business'), 'business', 'a double s stays');
  const many = (word, n) => Array.from({ length: n }, () => [word]);
  const missing = [...many('Quantexa', LEARNED_MIN), ...many('Zorblat', LEARNED_MIN - 1), ...many('SQL', 9), ...many('5 years experience', 9)];
  const learned = wordList({}, missing).filter(entry => entry.learned).map(entry => entry.id);
  assert.deepEqual(learned, ['learned:quantexa'], 'five scores make an entry; four do not; known words and years never');
  assert.ok(has('Experience with Quantexa and SQL', 'sql'));
  const withLearned = matcherFor(wordList({}, missing));
  assert.ok(extract('Experience with Quantexa and SQL', withLearned).skills.has('learned:quantexa'));

  const merged = wordList({ merged: [{ from: 'learned:quantexa', to: 'sql' }] }, missing);
  assert.ok(!merged.some(entry => entry.id === 'learned:quantexa'));
  assert.ok(extract('We use Quantexa daily', matcherFor(merged)).skills.has('sql'), 'its spellings join the entry');

  const added = wordList({ added: [{ name: 'Flumox', aliases: ['FMX'] }] });
  const entry = added.find(item => item.id === 'added:flumox');
  assert.equal(entry.group, 'other');
  assert.ok(extract('FMX pipelines', matcherFor(added)).skills.has('added:flumox'));
});

test('K3: settings keep the user\'s words, checked', () => {
  assert.deepEqual(settingsPatch({ skills: { added: [{ name: 'Flumox', aliases: ['FMX', 'FMX'] }], hidden: ['excel', 'excel'], line: 10 } }).skills,
    { added: [{ name: 'Flumox', aliases: ['FMX'] }], hidden: ['excel'], line: 10 });
  assert.throws(() => settingsPatch({ skills: { line: 7 } }), /3, 5, 10/);
  assert.throws(() => settingsPatch({ skills: { merged: [{ from: 'sql', to: 'sql' }] } }), /itself/);
  assert.throws(() => settingsPatch({ skills: { added: [{ name: 'A' }, { name: 'a' }] } }), /twice/);
  assert.throws(() => settingsPatch({ skills: { hidden: 'excel' } }), /list/);
});

test('K4: must and nice to have', () => {
  const text = '## Requirements\n- SQL\n- Python\n## Nice to have\n- Spark\n- dbt\n## Responsibilities\n- Build dashboards in Tableau';
  assert.deepEqual(kinds(text), { sql: 'asked', python: 'asked', spark: 'preferred', dbt: 'preferred', dashboards: 'asked', tableau: 'asked' });
  assert.deepEqual(kinds('Experience with Airflow is a plus. Strong SQL. And Python'), { airflow: 'preferred', sql: 'asked', python: 'asked' });
  assert.deepEqual(kinds('Bonus: Kafka\nMust have: Java'), { kafka: 'preferred', java: 'asked' });
  assert.deepEqual(kinds('Preferred qualifications:\n- Looker\nBasic qualifications:\n- Excel'), { looker: 'preferred', excel: 'asked' });
  assert.deepEqual(kinds('熟悉 Python，有 Spark 经验者优先'), { python: 'asked', spark: 'preferred' }, 'only the Chinese clause with 优先 is preferred (review R4)');
  assert.equal(kinds('Nice to have: SQL\nRequired: SQL').sql, 'asked', 'asked anywhere wins');
});

// A description of at least 200 characters around the given skills.
const describe = (...skills) => `About the role. We are a small team that turns data into decisions for the whole company. You will work closely with partners in product and finance. What you will use: ${skills.join(', ')}. We offer a friendly place to grow and learn every day.`;

function world() {
  const now = clock('2026-10-21T16:00:00Z');
  const { db, repo } = memoryRepo(now);
  const da = repo.addResume({ name: 'DA.pdf', mime: 'text/plain', size: 1, text: 'Data analyst. SQL, Excel, Tableau dashboards.' });
  const ds = repo.addResume({ name: 'DS.pdf', mime: 'text/plain', size: 1, text: 'Data scientist. Python, machine learning, statistics.' });
  let n = 0;
  const add = (resume, description, fields = {}) => {
    n += 1;
    const id = repo.upsertPosting(posting({ site: 'linkedin', externalId: String(n), title: fields.title || `Role ${n}`, company: `Co ${n}`, description, jobUrl: `https://example.com/jobs/${n}` })).id
      || db.prepare('SELECT id FROM postings WHERE external_id = ?').get(String(n)).id;
    db.prepare('UPDATE postings SET resume_id = ?, first_seen_at = ?, duplicate_of = ? WHERE id = ?').run(resume.id, fields.seen || now().toISOString(), fields.duplicateOf || null, id);
    if (fields.status) repo.setPostingStatus(id, fields.status);
    if (fields.closed) db.prepare('UPDATE postings SET closed_at = ? WHERE id = ?').run(now().toISOString(), id);
    if (fields.score !== undefined) repo.saveScore(id, resume.id, { score: fields.score, verdict: 'good', summary: 'ok', provider: 'claude-cli', missingKeywords: fields.missing || [] });
    return id;
  };
  return { now, db, repo, da, ds, add, skills: createSkills({ db, settings: () => repo.getSettings(), now }) };
}

test('K4 (review R4): with Chinese text a comma ends a piece too', () => {
  assert.deepEqual(kinds('熟练使用SQL和Python，了解机器学习，有数据分析经验，Tableau优先。'),
    { sql: 'asked', python: 'asked', [skillId('Machine learning')]: 'asked', tableau: 'preferred' });
  assert.deepEqual(kinds('熟悉SQL，Python，有Spark经验优先'), { sql: 'asked', python: 'asked', spark: 'preferred' });
  assert.deepEqual(kinds('Strong SQL, Python, and Tableau; Spark is a plus.'), { sql: 'asked', python: 'asked', tableau: 'asked', spark: 'preferred' }, 'an English comma ends nothing');
});

test('K5 and K6: groups by resume, every state counted, short and twin descriptions left out', () => {
  const { da, ds, add, skills, db, now } = world();
  add(da, describe('SQL', 'Excel', 'Tableau'), { status: 'dismissed', score: 90 });
  add(da, describe('SQL', 'Excel', 'Looker'), { status: 'applied', score: 70 });
  add(da, describe('SQL', 'Python'), { closed: true, score: 50 });
  add(da, describe('SQL', 'Power BI'), { status: 'saved', seen: new Date(now().getTime() - 60 * 864e5).toISOString() });
  add(da, 'SQL and Excel, short.');
  const twin = add(da, describe('SQL', 'Excel', 'Tableau'));
  add(da, describe('Kafka'), { duplicateOf: twin });
  add(ds, describe('Python', 'PyTorch', 'SQL'), { score: 88 });
  add(ds, describe('Python', 'Spark'), { score: 66 });

  const report = skills.report({ resumes: [da.id] });
  const group = report.groups[0];
  assert.equal(group.id, da.id);
  assert.equal(group.name, 'DA.pdf');
  assert.equal(group.size, 4, 'four counted: the twin and the duplicate fold, the short one is left out');
  assert.equal(group.leftOut, 1);
  const row = id => group.skills.find(item => item.id === id);
  assert.deepEqual([row('sql').count, row('sql').share], [4, 100]);
  assert.deepEqual([row('excel').count, row('excel').share], [2, 50]);
  assert.deepEqual([row('tableau').count, row('tableau').share], [1, 25]);
  assert.equal(row('kafka'), undefined, 'a duplicate posting is not counted');
  assert.equal(row('pytorch'), undefined, 'another resume\'s postings are not counted');
  assert.equal(row('sql').inResume, true);
  assert.equal(row('python').inResume, false, 'the tick reads the resume\'s own text');
  assert.ok(group.skills.every((item, index, all) => index === 0 || all[index - 1].count >= item.count), 'most asked first');

  // "All" is every posting once; the page opens on the resume with the most postings.
  assert.equal(skills.report({ resumes: ['all'] }).groups[0].size, 6);
  assert.equal(skills.report({}).groups[0].id, da.id);
  assert.deepEqual(skills.report({}).resumes.map(item => [item.name, item.postings]), [['DS.pdf', 2], ['DA.pdf', 6]]);

  // Filters: state, days, score band (which leaves the unscored out).
  assert.equal(skills.report({ resumes: [da.id], state: 'dismissed' }).groups[0].size, 1);
  assert.equal(skills.report({ resumes: [da.id], state: 'applied' }).groups[0].size, 1);
  assert.equal(skills.report({ resumes: [da.id], state: 'closed' }).groups[0].size, 1);
  assert.equal(skills.report({ resumes: [da.id], days: 30 }).groups[0].size, 3);
  assert.equal(skills.report({ resumes: [da.id], minScore: 65 }).groups[0].size, 2);
  assert.equal(skills.report({ resumes: [da.id], minScore: 64 }).filters.minScore, 0, 'only the offered bands');

  // Compare: two groups.
  const both = skills.report({ resumes: [da.id, ds.id] });
  assert.deepEqual(both.groups.map(item => item.size), [4, 2]);
  assert.equal(both.groups[1].skills.find(item => item.id === 'python').share, 100);
  assert.equal(skills.report({ resumes: ['nobody'] }).groups[0].id, 'all', 'an unknown resume falls back to all');

  // The requirement blocks.
  assert.deepEqual(group.requirements.degree, [{ id: 'none', count: 4, share: 100 }]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM postings').get().n, 9, 'read only');
});

test('K6: a skill counts once per posting; shares round to whole percents', () => {
  const { da, add, skills } = world();
  add(da, `${describe('SQL')} SQL SQL SQL`);
  add(da, describe('SQL', 'Excel'));
  add(da, describe('Python'));
  const group = skills.report({ resumes: [da.id] }).groups[0];
  const sql = group.skills.find(item => item.id === 'sql');
  assert.deepEqual([sql.count, sql.share], [2, 67]);
  assert.equal(group.skills.find(item => item.id === 'excel').share, 33);
});

test('K4 and K3 on the page: preferred only, hidden, merged, the line', () => {
  const { da, add, skills, repo } = world();
  add(da, `${describe('SQL')}\nNice to have:\n- Spark`);
  add(da, `${describe('SQL', 'Spark')}`);
  const group = () => skills.report({ resumes: [da.id] }).groups[0];
  assert.equal(group().skills.find(item => item.id === 'spark').preferredOnly, 1);
  assert.equal(group().skills.find(item => item.id === 'sql').preferredOnly, 0);
  repo.updateSettings(settingsPatch({ skills: { hidden: ['spark'], line: 10 } }));
  assert.equal(group().skills.find(item => item.id === 'spark'), undefined, 'a hidden entry leaves the page at once');
  const report = skills.report({ resumes: [da.id] });
  assert.equal(report.line, 10);
  assert.deepEqual(report.words.hidden, [{ id: 'spark', name: 'Spark' }]);
  repo.updateSettings(settingsPatch({ skills: { hidden: [], added: [{ name: 'Teamwork stuff', aliases: ['friendly place'] }] } }));
  assert.equal(group().skills.find(item => item.id === 'added:teamwork stuff').share, 100, 'an added entry counts at once');
});

test('K3 on the page: learned words come from the scores', () => {
  const { da, add, skills } = world();
  for (let index = 0; index < LEARNED_MIN; index += 1) add(da, describe('SQL', 'Quantexa'), { score: 70, missing: ['Quantexa'] });
  const row = skills.report({ resumes: [da.id] }).groups[0].skills.find(item => item.id === 'learned:quantexa');
  assert.deepEqual([row.share, row.learned], [100, true]);
});

test('K7: postings of a skill, the home card, and the time limits', () => {
  const { da, ds, add, skills } = world();
  const best = add(da, describe('SQL', 'Excel'), { score: 95, title: 'Analyst A' });
  add(da, describe('SQL'), { score: 60, title: 'Analyst B' });
  add(ds, describe('SQL', 'statistics'), { title: 'Scientist' });
  const list = skills.postings('sql', { resume: da.id });
  assert.deepEqual(list.map(item => item.title), ['Analyst A', 'Analyst B'], 'best score first');
  assert.deepEqual(Object.keys(list[0]).sort(), ['closed', 'company', 'id', 'preferred', 'score', 'status', 'title']);
  assert.equal(list[0].id, best);
  assert.equal(skills.postings('sql', { resume: 'all' }).length, 3);
  assert.deepEqual(skills.postings('nothing-like-this', { resume: da.id }), []);
  const top = skills.top({ count: 5 });
  assert.equal(top.resume, da.id);
  assert.deepEqual(top.skills.map(item => [item.name, item.share]), [['SQL', 100], ['Excel', 50]]);
});

test('K7: 1500 descriptions of 5 KB: cold within 3 s, warm within 300 ms', () => {
  const { db, da, skills } = world();
  const pool = SKILL_WORDS.map(entry => entry.name);
  const insert = db.prepare(`INSERT INTO postings (id, site, external_id, title, job_url, first_seen_at, last_seen_at, description, resume_id)
    VALUES (?, 'linkedin', ?, 'Role', 'https://example.com', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z', ?, ?)`);
  let seed = 7;
  const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let index = 0; index < 1500; index += 1) {
    let text = `Posting ${index}. `;
    while (text.length < 5000) text += `We need ${pool[Math.floor(random() * pool.length)]} and strong communication across teams; nice to have ${pool[Math.floor(random() * pool.length)]}.\n`;
    insert.run(`p${index}`, `e${index}`, text, da.id);
  }
  let start = performance.now();
  const cold = skills.report({ resumes: [da.id] });
  const coldMs = performance.now() - start;
  assert.equal(cold.groups[0].size, 1500);
  start = performance.now();
  skills.report({ resumes: [da.id] });
  const warmMs = performance.now() - start;
  assert.ok(coldMs < 3000, `cold ${Math.round(coldMs)} ms`);
  assert.ok(warmMs < 300, `warm ${Math.round(warmMs)} ms`);
});

test('no model and no network: the feature reads only the database', async () => {
  const source = ['../server/jobs/skills.mjs', '../server/jobs/skill-words.mjs',
    '../server/jobs/text-batches.mjs', '../server/jobs/skill-worker.mjs'].map(file => fs.readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n')).join('\n');
  const imports = [...source.matchAll(/^import .* from '([^']+)';$/gm)].map(match => match[1]);
  assert.deepEqual(imports, ['./text-batches.mjs', './skill-words.mjs', './skill-model.mjs',
    'node:worker_threads', 'node:events', 'node:worker_threads', './skills.mjs'], 'only local skill logic and worker transport');
  const code = source.replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!/\bfetch\s*\(|\bimport\s*\(|scorer|provider|https?:/i.test(code), 'no call out');
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (...args) => { calls.push(args); throw new Error('no network'); };
  try {
    const { da, add, skills } = world();
    add(da, describe('SQL'));
    skills.report({});
    skills.postings('sql', {});
    skills.top();
  } finally { globalThis.fetch = original; }
  assert.deepEqual(calls, []);
  assert.ok(MIN_DESCRIPTION === 200);
});
