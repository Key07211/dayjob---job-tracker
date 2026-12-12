// 定时投递 with full access (权限): two of the desktop browser's rules for an application a schedule sends, kept here
// as plain functions (browser.cjs uses them; tests/batch-access.test.mjs drives them).
const { linkAddress } = require('./link-resolve.cjs');

// The local day of a moment, as 2026-12-12.
const localDay = (at = new Date()) => `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;

// A schedule resets a sign-in at most once a local day: by the site and, on a shared portal (one host for many
// employers), the employer's part of it, so that one employer's reset says nothing of another's account. A day is
// spent only once the account's user name is in the reset form (mark), not when the reset was merely allowed.
function createResetDays({ now = () => new Date() } = {}) {
  const done = new Map();
  const key = (site, scope) => (scope ? `${site} ${scope}` : String(site || ''));
  return {
    usedToday: (site, scope = '') => done.get(key(site, scope)) === localDay(now()),
    mark: (site, scope = '') => { done.set(key(site, scope), localDay(now())); },
  };
}

// An address an application a schedule sends asks to open. known: the sites it has been on (its job's own, those a
// click led to, Google's sign-in). Limited access opens only those. Full access opens others too, when they are an
// https page on a public host (no plain http, no localhost, no address inside the user's network, no user or
// password in it; local: the smoke test's stand-in hosts, as for the links from a mail).
//   -> { ok: true, newSite } or { ok: false, why: 'fence' | 'not-public' }
function batchOpen(target, { known, access, local = false }) {
  let host = '';
  try { host = new URL(target).hostname.toLowerCase(); } catch { /* none */ }
  if (host && known.has(host)) return { ok: true, newSite: false, host };
  if (access !== 'full') return { ok: false, why: 'fence', host };
  if (!linkAddress(String(target || ''), { local })) return { ok: false, why: 'not-public', host };
  return { ok: true, newSite: true, host };
}

module.exports = { localDay, createResetDays, batchOpen };
