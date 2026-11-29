// Handshake 岗位页. What a job's own page on Handshake says, read the way the page is laid out.
//
// The page (app.joinhandshake.com/jobs/<id>, or /job-search/<id> beside a list) shows, top to bottom:
//
//   the employer: links to /e/<employer id>, named with the company (its logo, its name) and then its industry
//   the job's title, "Posted 1 week ago ∙ Apply by December 18, 2026 at 11:59 PM", Save / Share / Apply
//   "At a glance": pay, where and how (Onsite, based in …), the kind of job, hours and dates, work authorization
//   "Job description": folded to its first lines, with "..." and a button named "Show more (…)" that opens it
//   "What they're looking for" or "What your school says", "About the employer", "Similar Jobs", alumni
//
// What a reading of the whole page gets wrong: the description is only its beginning until the button is pressed;
// and the sections below it name other companies (similar jobs), the school, and people (alumni). So the page
// script (browser-page.cjs, handshake) hands over the page's text with the links that say who the employer is,
// the browser opens the description first (browser.cjs), and this file takes the job out of it: plain text work,
// with no page and no browser, so that it can be tested.

const HOSTS = ['joinhandshake.com'];
const JOB_PATH = /^\/(?:stu\/)?(?:jobs|job-search|postings)\/(\d+)/;
// The sections that follow the description. A line that is one of them ends it.
const SECTIONS = ['what they\'re looking for', 'what your school says', 'about the employer', 'similar jobs', 'alumni in similar roles', 'alumni at this employer'];
// What the page's own buttons say, which is no fact about the job.
const BUTTONS = /^(save|saved|share|apply|apply externally|applied|more actions.*|follow|following)$/i;
const MAX_DESCRIPTION = 100000;

const plain = text => String(text ?? '').replace(/[‘’]/g, '\'').replace(/\s+/g, ' ').trim();
const key = text => plain(text).toLowerCase();

// url: any link to a Handshake job. -> { id, url: the job's own page, own: whether the link is that page already },
// or null for anything else. hosts: the sites that are Handshake (the smoke test adds a stand-in).
function handshakePage(url, hosts = HOSTS) {
  let link;
  try { link = new URL(String(url)); } catch { return null; }
  if (!['http:', 'https:'].includes(link.protocol) || link.username || link.password) return null;
  const host = link.hostname.toLowerCase();
  if (!hosts.some(name => host === name || host.endsWith(`.${name}`))) return null;
  const id = JOB_PATH.exec(link.pathname)?.[1];
  return id ? { id, url: `${link.origin}/jobs/${id}`, own: new RegExp(`^/jobs/${id}/?$`).test(link.pathname) } : null;
}

// "1 week ago", "3 days ago", "today", or a date -> YYYY-MM-DD, a day of this computer's calendar (a week is 7
// days back from now, a month 30).
function postedDay(text, now) {
  const said = key(text);
  if (!said) return null;
  const day = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const back = days => day(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days));
  if (/^(today|just now)\b/.test(said) || /\b(second|minute|hour)s? ago\b/.test(said)) return back(0);
  if (/^yesterday\b/.test(said)) return back(1);
  const ago = /^(\d+|an?)\+?\s+(day|week|month|year)s?\s+ago\b/.exec(said);
  if (ago) return back((/^an?$/.test(ago[1]) ? 1 : Number(ago[1])) * { day: 1, week: 7, month: 30, year: 365 }[ago[2]]);
  const time = Date.parse(plain(text));
  return Number.isFinite(time) ? day(new Date(time)) : null;
}

// "$20–30/hr", "$65,000–80,000/yr", "$5K/mo" -> { min, max, interval, currency }; null for "Paid", "Unpaid" or none.
const INTERVALS = { hr: 'hourly', hour: 'hourly', yr: 'yearly', year: 'yearly', mo: 'monthly', month: 'monthly', wk: 'weekly', week: 'weekly', day: 'daily' };
function payOf(line) {
  const found = /\$\s?(\d[\d,]*(?:\.\d+)?)\s*(k)?(?:\s*[–—-]\s*\$?\s?(\d[\d,]*(?:\.\d+)?)\s*(k)?)?(?:\s*(?:\/|per\s+|an?\s+)\s*(hr|hour|yr|year|mo|month|wk|week|day))?/i.exec(String(line || ''));
  if (!found) return null;
  const amount = (digits, thousand) => (digits ? Number(digits.replace(/,/g, '')) * (thousand ? 1000 : 1) : null);
  // "$65–80K" means thousands for both ends.
  const min = amount(found[1], found[2] || (found[3] && found[4]));
  const max = amount(found[3], found[4]) ?? min;
  if (!Number.isFinite(min)) return null;
  return { min, max, interval: INTERVALS[(found[5] || '').toLowerCase()] || null, currency: 'USD' };
}

// seen: what the page script read (browser-page.cjs, handshake): { url, docTitle, text, marks, peers, heading,
// expander, gate }. -> the job:
//   ok           whether a description and a title or a company were found; why: 'gate' | 'no-description' when not
//   company      the employer the page links to; agreed: the tab's title names the same one
//   title, location, isRemote, jobType, salary, pay, datePosted, applyBy, glance (the facts as the page words them)
//   description  the facts and then the whole description, and nothing of what follows it on the page
//   complete     false when the description was still folded (only its beginning was read)
//   bounded      false when no section after the description was found, so its end is the end of the page
function handshakeJob(seen, { now = new Date() } = {}) {
  const lines = String(seen?.text || '').replace(/\r/g, '').split('\n').map(line => line.replace(/[ \t ]+/g, ' ').trim());
  const start = lines.findIndex(line => key(line) === 'job description');
  const header = start < 0 ? lines : lines.slice(0, start);
  const headerKeys = new Set(header.map(key));
  const marks = Array.isArray(seen?.marks) ? seen.marks : [];

  // Who: the employer link nearest above the description (its logo and its name are both named with the company,
  // and a third link with the industry), checked against the tab's title, "<Job> | <Company> | Handshake".
  const parts = plain(seen?.docTitle).split(' | ');
  const named = parts.length >= 3 && key(parts.at(-1)) === 'handshake' ? { title: plain(parts.slice(0, -2).join(' | ')), company: plain(parts.at(-2)) } : null;
  const employers = marks.filter(mark => mark?.kind === 'employer' && mark.before !== false && plain(mark.text));
  const employerId = employers.at(-1)?.id || null;
  const group = employers.filter(mark => mark.id === employerId).map(mark => plain(mark.text));
  const times = text => group.filter(item => key(item) === key(text)).length;
  const linked = group.find(text => named && key(text) === key(named.company)) || group.slice().sort((a, b) => times(b) - times(a))[0] || '';
  const company = (linked || named?.company || '').slice(0, 160);
  const agreed = Boolean(linked && named && key(linked) === key(named.company));

  // What: the tab's title on the job's own page; else the link to this job that stands as a line of its own
  // above the description (a card in a list runs company, title and pay together, and is no such line).
  const candidates = [...marks.filter(mark => mark?.kind === 'title').map(mark => plain(mark.text)), plain(seen?.heading)].filter(Boolean);
  const title = (named?.title || candidates.find(text => text.length <= 240 && headerKeys.has(key(text)) && key(text) !== key(company)) || '').slice(0, 240);

  // The facts: the line under the title, and "At a glance".
  const postedLine = header.find(line => /^posted\b/i.test(line)) || '';
  const posted = /^posted\s+(.+?)(?:\s*[∙·•|]|$)/i.exec(postedLine)?.[1] || '';
  const applyBy = plain(/\bapply by\s+(.+?)\s*$/i.exec(header.find(line => /\bapply by\b/i.test(line)) || '')?.[1] || '').slice(0, 80);
  const glanceAt = header.findIndex(line => key(line) === 'at a glance');
  const glance = glanceAt < 0 || start < 0 ? [] : header.slice(glanceAt + 1).filter(line => line && !BUTTONS.test(line)).slice(0, 14).map(line => line.slice(0, 240));
  const pay = glance.find(line => /\$\s?\d/.test(line)) || glance.find(line => /^(paid|unpaid)$/i.test(line)) || '';
  const mode = glance.find(line => /^(onsite|on-site|in[- ]person|hybrid|remote)\b/i.test(line)) || '';
  const location = plain(/\bbased in\s+(.+)$/i.exec(mode)?.[1] || '').slice(0, 160);
  const isRemote = /^remote\b/i.test(mode) ? true : /^(onsite|on-site|in[- ]person)\b/i.test(mode) ? false : null;
  const kind = glance.find(line => /^(internship|co-?op|job|fellowship|part-time job|on[- ]campus student employment|volunteer|experiential learning)$/i.test(line)) || '';
  const hours = glance.find(line => /^(full|part)[- ]time\b/i.test(line)) || '';
  const jobType = /^(intern|co-?op)/i.test(kind) ? 'internship' : /^part/i.test(hours) || /^part/i.test(kind) ? 'parttime' : /^full/i.test(hours) ? 'fulltime' : null;

  const job = { id: String(seen?.id || '') || null, title, company, agreed, employerId,
    location, isRemote, jobType, salary: payOf(pay), pay, datePosted: postedDay(posted, now), applyBy, glance };
  if (start < 0) return { ok: false, why: seen?.gate ? 'gate' : 'no-description', ...job, description: '', chars: 0, complete: false, bounded: false };

  // The description: from its heading to the next section, without the button that folds it.
  const ends = new Set([...SECTIONS, ...(Array.isArray(seen?.peers) ? seen.peers.map(key).filter(Boolean) : [])]);
  const end = lines.findIndex((line, index) => index > start && ends.has(key(line)));
  const body = lines.slice(start + 1, end < 0 ? lines.length : end);
  let cut = false;
  while (body.length) {
    const last = key(body.at(-1));
    if (!last || /^(show )?less( \(.*\))?$/.test(last)) { body.pop(); continue; }
    if (/^(show )?more( \(.*\))?$/.test(last) || /^(\.{3}|…)$/.test(last)) { cut = true; body.pop(); continue; }
    break;
  }
  while (body.length && !body[0]) body.shift();
  const text = body.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const complete = Boolean(text) && (seen?.expander === 'open' || (seen?.expander !== 'closed' && !cut));
  const facts = [applyBy ? `Apply by ${applyBy}` : '', ...glance].filter(Boolean);
  const description = [facts.length && text ? `At a glance\n${facts.map(line => `• ${line}`).join('\n')}` : '', text].filter(Boolean).join('\n\n').slice(0, MAX_DESCRIPTION);
  const ok = Boolean(text && (title || company));
  return { ok, ...(ok ? {} : { why: 'no-description' }), ...job, description, chars: text.length, complete, bounded: end >= 0 };
}

// The job in the shape the other readings of a job page have (browser-page.cjs, job), with what Handshake's page
// adds under `handshake`. The description goes to Dayjob; the assistant's model is told its length.
const TYPES = { internship: 'INTERN', fulltime: 'FULL_TIME', parttime: 'PART_TIME' };
function handshakeSeen(job) {
  return { title: job.title, company: job.company, location: job.location, remote: job.isRemote === true, datePosted: job.datePosted,
    employmentType: job.jobType ? [TYPES[job.jobType]] : [], description: job.description, structured: job.ok, gate: job.why === 'gate',
    handshake: { ok: job.ok, ...(job.why ? { why: job.why } : {}), id: job.id, employerId: job.employerId, agreed: job.agreed, isRemote: job.isRemote, jobType: job.jobType,
      salary: job.salary, pay: job.pay, applyBy: job.applyBy, glance: job.glance, chars: job.chars, complete: job.complete, bounded: job.bounded } };
}

module.exports = { handshakePage, handshakeJob, handshakeSeen, HANDSHAKE_HOSTS: HOSTS };
