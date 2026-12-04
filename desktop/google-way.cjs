// 用 Google 注册 / 用 Google 登录: what Dayjob does on Google's own sign-in pages, decided apart from the Electron
// browser that does it (desktop/browser.cjs), so that every case can be checked on its own.
//
// Dayjob acts only on accounts.google.com (the smoke adds a stand-in of its own, under the smoke flag alone), and
// does two things there: it presses the one account row whose address is the application profile's email, and
// "Continue" when the site asks for the basic profile only. Everything else is the user's. It types nothing there.

const GOOGLE_HOSTS = ['accounts.google.com'];
// What Google may share for Dayjob to press "Continue" itself: the basic profile only.
const BASIC_SCOPE = /^(openid|email|profile|https:\/\/www\.googleapis\.com\/auth\/userinfo\.(email|profile))$/;
// A site's callback from Google carries these in its address; the page is not read until it has moved on.
const GOOGLE_CALLBACK = /[?&#](code|id_token|state)=/;
// Google's pages that are the user's alone (googlePage in desktop/login.cjs says which).
const USERS = ['captcha', 'passkey', 'password', 'code', 'sign-in'];

const isGoogleHost = (address, hosts = GOOGLE_HOSTS) => { try { return hosts.includes(new URL(address).hostname); } catch { return false; } };

// What the site asked Google for, gathered from the addresses Google's pages went by: its scopes, and whether it
// is Google's own button (GSI), whose ID token is the basic profile. Google keeps the first request in a
// "continue" address on the pages after it.
function askedOf(address, asked, hosts = GOOGLE_HOSTS, depth = 0) {
  if (!isGoogleHost(address, hosts)) return asked;
  let url;
  try { url = new URL(address); } catch { return asked; }
  if (url.pathname.startsWith('/gsi/')) asked.gsi = true;
  const scope = url.searchParams.get('scope');
  if (scope) asked.scopes = scope.split(/[\s+]+/).filter(Boolean);
  const next = url.searchParams.get('continue');
  if (next && depth < 2) askedOf(next, asked, hosts, depth + 1);
  return asked;
}
// Scopes not read at all, or any beyond the basic profile, are not Dayjob's to allow.
const basicOnly = asked => (asked.scopes ? asked.scopes.length > 0 && asked.scopes.every(item => BASIC_SCOPE.test(item)) : asked.gsi === true);

// One look at a page of Google's (seen: googlePage's answer) and what Dayjob does about it:
//   { act: 'press', at }    press there (the profile's row, or Continue)
//   { act: 'leave', why }   the user's: password, code, captcha, passkey, sign-in, choose, scope
//   { act: 'refused' }      Google will not sign in in this browser
//   { act: 'wait' }         nothing to do yet
function googleStep(seen, { email = '', asked = { scopes: null, gsi: false } } = {}) {
  const state = seen?.state || 'waiting';
  if (state === 'refused') return { act: 'refused' };
  if (USERS.includes(state)) return { act: 'leave', why: state };
  if (state === 'chooser') {
    const address = String(email || '').trim().toLowerCase();
    const mine = (Array.isArray(seen.rows) ? seen.rows : []).filter(row => address && String(row?.address || '').toLowerCase() === address);
    return mine.length === 1 ? { act: 'press', at: { x: mine[0].x, y: mine[0].y } } : { act: 'leave', why: 'choose' };
  }
  if (state === 'consent') {
    // Continue only for the profile's own account: Google skips the chooser when one account is signed in, and that
    // one may be another (a private Gmail beside the school address). The page must name one address, and it.
    const address = String(email || '').trim().toLowerCase();
    const named = (Array.isArray(seen.accounts) ? seen.accounts : []).map(item => String(item || '').trim().toLowerCase()).filter(Boolean);
    if (!address || named.length !== 1 || named[0] !== address) return { act: 'leave', why: 'choose' };
    return basicOnly(asked) ? { act: 'press', at: { x: seen.x, y: seen.y } } : { act: 'leave', why: 'scope' };
  }
  return { act: 'wait' };
}

// Nobody's tools read, press, type into or picture Google's sign-in pages, or open them: the way through them is
// browser_sign_up / browser_sign_in's (Dayjob's), or the user's. standing: the address of the tab the action is for.
const GOOGLE_FREE = new Set(['tabs', 'signin', 'signup', 'navigate', 'open']);
const GOOGLE_PAGE = 'This tab is on Google\'s own sign-in page, which is the user\'s and Dayjob\'s alone: it is not read, clicked, typed into or pictured. Use browser_sign_up with "google" or browser_sign_in, or ask the user to finish it in the Dayjob window.';
function refusedOnGoogle(action, standing, input, hosts = GOOGLE_HOSTS) {
  if (!GOOGLE_FREE.has(action) && isGoogleHost(standing || '', hosts)) return GOOGLE_PAGE;
  if (action === 'open' && isGoogleHost(input?.url || '', hosts)) return GOOGLE_PAGE;
  return null;
}
// What goes back about a tab on Google's sign-in pages is that it is there, never where (its address carries the
// request, and its title may name the account).
function withoutGoogle(result, hosts = GOOGLE_HOSTS) {
  if (!result || typeof result !== 'object') return result;
  const hide = item => {
    if (!item || typeof item !== 'object' || !isGoogleHost(item.url, hosts)) return item;
    return { ...item, url: `${new URL(item.url).origin}/`, title: 'Google' };
  };
  return { ...result, ...(result.page ? { page: hide(result.page) } : {}), ...(Array.isArray(result.tabs) ? { tabs: result.tabs.map(hide) } : {}),
    ...(typeof result.site === 'string' && hosts.includes(result.site) ? { site: 'Google' } : {}) };
}
// Where the way through Google stands, by an address: Google's own page, the site (the same registrable site as
// the page it started on), a blank page between two, or a third site: on the way back (the site's own sign-in
// service) or a school's or a company's own sign-in, which is the user's once the way rests there.
function placeOf(address, siteHost, { hosts = GOOGLE_HOSTS, sameSite } = {}) {
  if (isGoogleHost(address, hosts)) return 'google';
  if (!address || /^about:/.test(address)) return 'blank';
  let name = '';
  try { name = new URL(address).hostname; } catch { return 'blank'; }
  return sameSite(name, siteHost) ? 'site' : 'third';
}
// A site's callback address with its code or token taken out (the query and the fragment), for a page read before
// it moved on.
function withoutCallback(address) {
  if (!GOOGLE_CALLBACK.test(String(address || ''))) return address;
  try { const url = new URL(address); return `${url.origin}${url.pathname}`; } catch { return ''; }
}
// Dayjob's sign-in on a page (signin in browser.cjs), by what the page shows and what the vault has for the site.
// An account made with Google has no password to fill: its way in is the page's Google button, also on a page
// with no login form (a landing page that only offers Google) and while the saved passwords wait for the vault
// password. 'google?' means: through Google if the page has a Google button, else the answer after the slash.
//   form, firstStep  a login form, or its first step (a user name box), is on the page
//   recent           Dayjob sent a sign-in for this site a moment ago
//   fillable         the vault can fill saved passwords now
//   entry, google    a saved password for the site, a sign-in the user made with Google there
function signinWay({ form, firstStep, recent, fillable, entry, google }) {
  if (!form && !firstStep) return recent ? 'signed-in' : google ? 'google?/no-form' : 'no-form';
  if (!fillable) return google ? 'google?/locked' : 'locked';
  if (!entry) return google ? 'google' : 'no-saved';
  return 'password';
}

module.exports = { GOOGLE_HOSTS, BASIC_SCOPE, GOOGLE_CALLBACK, isGoogleHost, askedOf, basicOnly, googleStep, placeOf, refusedOnGoogle, signinWay, withoutGoogle, withoutCallback };
