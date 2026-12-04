const dns = require('node:dns').promises;

// 用 Google 注册: whether the application profile's email is a Google account, so that an account on a site can be
// made with the site's "Sign up with Google" instead of a password. Dayjob decides it, never the model:
//   gmail.com or googlemail.com                     a Google account
//   the domain's mail goes to Google's servers      a school's or a company's Google Workspace account
//   the user's setting "always"                     a mailbox whose mail passes a filter service first, so that its
//                                                    MX records do not show Google
//   the user's setting "never"                      never
// Only the domain goes to this computer's resolver, never the address, and nothing here is logged. A lookup that
// fails or takes more than 3 seconds counts as "not Google".
const GMAIL = new Set(['gmail.com', 'googlemail.com']);
const GOOGLE_MX = /(^|\.)(google\.com|googlemail\.com)\.?$/i;
const LOOKUP_MS = 3000;
const KEEP_MS = 24 * 60 * 60 * 1000;
const GOOGLE_WAYS = ['auto', 'always', 'never'];

function domainOf(email) {
  const match = /^[^\s@]+@([a-z0-9.-]+\.[a-z]{2,})$/i.exec(String(email || '').trim());
  return match ? match[1].toLowerCase() : '';
}

const wayOf = value => (GOOGLE_WAYS.includes(value) ? value : 'auto');

// resolveMx, now: stand-ins in the tests.
function createGoogleMail({ resolveMx = name => dns.resolveMx(name), now = () => Date.now(), lookupMs = LOOKUP_MS } = {}) {
  const known = new Map();
  // kind: 'gmail', 'workspace', 'always', or null (not a Google account, or not an address at all).
  async function check(email, setting = 'auto') {
    const way = wayOf(setting);
    const domain = domainOf(email);
    if (!domain || way === 'never') return { google: false, kind: null };
    if (GMAIL.has(domain)) return { google: true, kind: 'gmail' };
    if (way === 'always') return { google: true, kind: 'always' };
    const kept = known.get(domain);
    if (kept && now() - kept.at < KEEP_MS) return { google: kept.google, kind: kept.google ? 'workspace' : null };
    let timer;
    const records = await Promise.race([
      Promise.resolve().then(() => resolveMx(domain)).catch(() => null),
      new Promise(resolve => { timer = setTimeout(resolve, lookupMs, undefined); }),
    ]).finally(() => clearTimeout(timer));
    // No answer in time is "not Google" this time, and is asked again the next time.
    if (records === undefined) return { google: false, kind: null };
    const google = Array.isArray(records) && records.some(record => GOOGLE_MX.test(String(record?.exchange || '')));
    known.set(domain, { google, at: now() });
    return { google, kind: google ? 'workspace' : null };
  }
  return { check };
}

module.exports = { createGoogleMail, domainOf, GOOGLE_WAYS };
