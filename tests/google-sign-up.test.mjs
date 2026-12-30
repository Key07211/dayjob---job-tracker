import test from 'node:test';
import { gateTest } from './engine-gates.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { createApp } from '../server/app.mjs';
import { SYSTEM_PROMPT } from '../server/assistant/prompt.mjs';
import { BROWSER_ACTIONS } from '../server/validation.mjs';

// 用 Google 注册: an account on a site is made with its "Sign up with Google" button when the application profile's
// email is a Google account. Dayjob decides that, and works through Google's pages itself: it presses the profile's
// row and "Continue" for the basic profile only, types nothing there, and leaves everything else to the user. The
// model learns a status only.
const require = createRequire(import.meta.url);
const { createGoogleMail, domainOf, GOOGLE_WAYS } = require('../desktop/google-mail.cjs');
const { askedOf, basicOnly, googleStep, placeOf, refusedOnGoogle, signinWay, withoutGoogle, withoutCallback, isGoogleHost } = require('../desktop/google-way.cjs');
const { createVault, sameSite } = require('../desktop/vault.cjs');
const { installLogin } = require('../desktop/login.cjs');
const { installShadow } = require('../desktop/page-shadow.cjs');
const { installCode } = require('../desktop/page-code.cjs');

const USAGE = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 };
const PAGE = { url: 'https://careers.northwind.example.com/join', title: 'Create an account' };
const PROFILE_EMAIL = 'mei.lin@school.example.edu';

// ---------- T1: whether the profile's email is a Google account ----------

test('T1 a Gmail address is a Google account without a lookup, and a domain is one when its mail goes to Google', async () => {
  const asked = [];
  const mail = createGoogleMail({ resolveMx: async domain => {
    asked.push(domain);
    if (domain === 'school.example.edu') return [{ exchange: 'ASPMX.L.GOOGLE.COM', priority: 1 }, { exchange: 'alt1.aspmx.l.google.com.', priority: 5 }];
    if (domain === 'old.example.org') return [{ exchange: 'mx.googlemail.com' }];
    if (domain === 'company.example.com') return [{ exchange: 'mail.protection.outlook.com' }];
    if (domain === 'lookalike.example.com') return [{ exchange: 'google.com.evil.example.net' }];
    return [];
  } });
  assert.deepEqual(await mail.check('Someone@Gmail.com'), { google: true, kind: 'gmail' });
  assert.deepEqual(await mail.check('someone@googlemail.com'), { google: true, kind: 'gmail' });
  assert.deepEqual(asked, [], 'Gmail is known without asking anyone');
  assert.deepEqual(await mail.check(PROFILE_EMAIL), { google: true, kind: 'workspace' });
  assert.deepEqual(await mail.check('a@old.example.org'), { google: true, kind: 'workspace' });
  assert.deepEqual(await mail.check('a@company.example.com'), { google: false, kind: null });
  assert.deepEqual(await mail.check('a@lookalike.example.com'), { google: false, kind: null }, 'a host that only starts with google.com is not Google');
  assert.deepEqual(await mail.check('not an email'), { google: false, kind: null });
  assert.deepEqual(await mail.check(''), { google: false, kind: null });
  // Only the domain goes to the resolver, never the address.
  assert.deepEqual(asked, ['school.example.edu', 'old.example.org', 'company.example.com', 'lookalike.example.com']);
  assert.equal(domainOf(' Mei.Lin@School.Example.EDU '), 'school.example.edu');
});

test('T1 a lookup that fails or takes too long counts as not Google, and answers are kept a day per domain', async () => {
  let at = 0;
  let calls = 0;
  let mode = 'slow';
  const mail = createGoogleMail({ now: () => at, lookupMs: 30, resolveMx: async () => {
    calls += 1;
    if (mode === 'slow') return new Promise(resolve => setTimeout(resolve, 200, [{ exchange: 'aspmx.l.google.com' }]));
    if (mode === 'fail') throw Object.assign(new Error('queryMx ENOTFOUND'), { code: 'ENOTFOUND' });
    return [{ exchange: 'aspmx.l.google.com' }];
  } });
  assert.deepEqual(await mail.check('a@slow.example.edu'), { google: false, kind: null }, 'a timeout is not Google');
  mode = 'google';
  assert.deepEqual(await mail.check('b@slow.example.edu'), { google: true, kind: 'workspace' }, 'a timeout is not kept: asked again');
  assert.equal(calls, 2);
  mode = 'fail';
  assert.deepEqual(await mail.check('c@slow.example.edu'), { google: true, kind: 'workspace' }, 'kept for the domain');
  assert.equal(calls, 2);
  at += 25 * 60 * 60 * 1000;
  assert.deepEqual(await mail.check('c@slow.example.edu'), { google: false, kind: null }, 'a day later it is asked again, and a failure is not Google');
  assert.equal(calls, 3);
  assert.deepEqual(await mail.check('d@slow.example.edu'), { google: false, kind: null });
  assert.equal(calls, 3, 'a failure is kept too');
  // The real resolver waits at most 3 seconds.
  assert.match(fs.readFileSync(new URL('../desktop/google-mail.cjs', import.meta.url), 'utf8'), /const LOOKUP_MS = 3000;/);
});

test('T1 the setting: "always" counts any address as Google, "never" counts none, and nothing is written to a log', async () => {
  const lines = [];
  const saved = ['log', 'info', 'warn', 'error', 'debug'].map(name => [name, console[name]]);
  for (const [name] of saved) console[name] = (...args) => lines.push(args.join(' '));
  try {
    let calls = 0;
    const mail = createGoogleMail({ resolveMx: async () => { calls += 1; return [{ exchange: 'mx.company.example.com' }]; } });
    assert.deepEqual(GOOGLE_WAYS, ['auto', 'always', 'never']);
    assert.deepEqual(await mail.check('a@company.example.com', 'always'), { google: true, kind: 'always' });
    assert.deepEqual(await mail.check('a@gmail.com', 'never'), { google: false, kind: null });
    assert.deepEqual(await mail.check(PROFILE_EMAIL, 'never'), { google: false, kind: null });
    assert.deepEqual(await mail.check('not an email', 'always'), { google: false, kind: null });
    assert.equal(calls, 0, '"always" and "never" ask nobody');
    assert.deepEqual(await mail.check('a@company.example.com', 'something else'), { google: false, kind: null }, 'an unknown setting is automatic');
    assert.equal(calls, 1);
  } finally {
    for (const [name, original] of saved) console[name] = original;
  }
  assert.deepEqual(lines, []);
});

// ---------- T2: the vault keeps an account made with Google, with no password ----------

const fakeSafe = { isEncryptionAvailable: () => true, encryptString: text => Buffer.from(`sealed:${text}`), decryptString: buffer => {
  const text = buffer.toString();
  if (!text.startsWith('sealed:')) throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString.');
  return text.slice(7);
} };
const vaultFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-google-vault-')), 'vault.json');

test('T2 an account made with Google is kept with no password, listed as Google, found for its site, and deleted', () => {
  const file = vaultFile();
  const vault = createVault({ file, safeStorage: fakeSafe });
  const made = vault.linkGoogle({ site: 'https://careers.northwind.example.com/join', username: PROFILE_EMAIL });
  assert.equal(made.google, true);
  assert.equal(made.made, true);
  assert.equal(made.site, 'careers.northwind.example.com');
  assert.equal(vault.linkGoogle({ site: 'careers.northwind.example.com', username: PROFILE_EMAIL }).id, made.id, 'made once');
  assert.equal(vault.list().entries.length, 1);
  assert.equal(vault.list().entries[0].google, true);
  assert.equal(vault.forHost('careers.northwind.example.com')[0].google, true);
  assert.equal(vault.has('careers.northwind.example.com', 'MEI.LIN@school.example.edu'), made.id, 'there is an account: no second one is made');
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(stored.entries[0].via, 'google');
  assert.equal(stored.entries[0].secret, '');
  // The file goes and comes back as it was.
  const again = createVault({ file, safeStorage: fakeSafe });
  assert.deepEqual(again.list().entries, vault.list().entries);
  again.remove(made.id);
  assert.equal(again.list().entries.length, 0);
});

test('T2 an account made with Google is never used as a password, and a sign-in the vault has is never written over', () => {
  const vault = createVault({ file: vaultFile(), safeStorage: fakeSafe });
  const made = vault.linkGoogle({ site: 'careers.northwind.example.com', username: PROFILE_EMAIL });
  assert.throws(() => vault.password(made.id), /signs in with Google/);
  assert.deepEqual(vault.reveal(), { [made.id]: '' }, '“Show passwords” shows none for it');
  assert.equal(vault.knows('careers.northwind.example.com', PROFILE_EMAIL, ''), false, 'not part of “keep this password?”');
  assert.throws(() => vault.renew({ id: made.id, password: 'N3w-pass-1234' }), /signs in with Google/);
  assert.throws(() => vault.create({ site: 'careers.northwind.example.com', username: PROFILE_EMAIL, password: 'Made-Up-1234' }), /already/);
  // A password entry stays one: linking Google to it is refused.
  vault.create({ site: 'jobs.example.org', username: PROFILE_EMAIL, password: 'Kept-pass-1234' });
  assert.throws(() => vault.linkGoogle({ site: 'jobs.example.org', username: PROFILE_EMAIL }), /already has a sign-in/);
  // A password the user types for it in Settings makes it an ordinary sign-in.
  vault.save({ id: made.id, site: 'careers.northwind.example.com', username: PROFILE_EMAIL, password: 'Typed-pass-1234' });
  assert.equal(vault.byId(made.id).google, undefined);
  assert.equal(vault.password(made.id), 'Typed-pass-1234');
});

test('T2 a Google account is kept while the vault is locked, and a vault file from before loads as it was', async () => {
  const file = vaultFile();
  const vault = createVault({ file, safeStorage: fakeSafe });
  await vault.setLock({ next: 'Sm0keVault1' });
  vault.close();
  assert.equal(vault.locked(), true);
  vault.linkGoogle({ site: 'careers.northwind.example.com', username: PROFILE_EMAIL });
  assert.equal(vault.has('careers.northwind.example.com', PROFILE_EMAIL) !== null, true);
  // A file written by 0.61 (no "via" anywhere) still loads, and its passwords still fill.
  const old = vaultFile();
  fs.writeFileSync(old, JSON.stringify({ version: 2, entries: [{ id: 'old-1', site: 'jobs.example.com', username: 'ana@example.com', secret: Buffer.from('sealed:Old-pass-1').toString('base64'),
    createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', usedAt: null }] }));
  const loaded = createVault({ file: old, safeStorage: fakeSafe });
  assert.equal(loaded.list().entries[0].google, undefined);
  assert.equal(loaded.password('old-1'), 'Old-pass-1');
});

// ---------- T3 and T4: the pages, on a small stand-in for a browser's page ----------

// A page reduced to what login.cjs asks of it: elements with a tag, attributes, words, a box and whether they
// show, in a document of their own. Selectors: a tag, #id, [name] and [name="value"], lists of them, and "svg title".
function stand(build) {
  const all = [];
  class Element {
    constructor(tag, attrs = {}, text = '', { box = [10, 10, 120, 36], shows = true } = {}) {
      Object.assign(this, { tagName: tag.toUpperCase(), attrs, text, box, shows, children: [], parentElement: null, shadowRoot: null, contentDocument: null, isConnected: true });
      all.push(this);
    }
    add(...children) { for (const child of children) { child.parentElement = this; this.children.push(child); } return this; }
    getAttribute(name) { return this.attrs[name] ?? null; }
    get innerText() { return [this.text, ...this.children.map(child => child.innerText)].filter(Boolean).join(' '); }
    get textContent() { return this.innerText; }
    get title() { return this.attrs.title || ''; }
    get value() { return this.attrs.value; }
    get alt() { return this.attrs.alt || ''; }
    get id() { return this.attrs.id || ''; }
    get href() { return this.attrs.href || ''; }
    get src() { return this.attrs.src || ''; }
    get disabled() { return this.attrs.disabled !== undefined; }
    get ownerDocument() { return doc; }
    contains(other) { for (let at = other; at; at = at.parentElement) if (at === this) return true; return false; }
    descendants() { return this.children.flatMap(child => [child, ...child.descendants()]); }
    querySelectorAll(selector) { return this.descendants().filter(element => matches(element, selector)); }
    getBoundingClientRect() { const [left, top, width, height] = this.shows ? this.box : [0, 0, 0, 0]; return { left, top, width, height, right: left + width, bottom: top + height }; }
    checkVisibility() { return this.shows; }
    scrollIntoView() {}
  }
  const one = (element, part) => {
    const parsed = /^([a-z]+)?(#[\w-]+)?((?:\[[^\]]+\])*)$/i.exec(part.trim());
    if (!parsed) throw new Error(`The stand-in page cannot read ${part}`);
    const [, tag, id, attrs] = parsed;
    if (tag && element.tagName !== tag.toUpperCase()) return false;
    if (id && element.id !== id.slice(1)) return false;
    for (const [, name, value] of attrs.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) {
      if (element.attrs[name] === undefined || (value !== undefined && String(element.attrs[name]) !== value)) return false;
    }
    return true;
  };
  const matches = (element, selector) => selector.split(',').some(part => {
    const words = part.trim().split(/\s+/);
    if (words.length === 2) return one(element, words[1]) && Boolean(element.parentElement) && (function up(at) { return at ? one(at, words[0]) || up(at.parentElement) : false; })(element.parentElement);
    return part.trim() === '*' || one(element, part);
  });
  const body = new Element('body', {}, '', { box: [0, 0, 1280, 900] });
  const doc = { body, documentElement: body, querySelectorAll: selector => [body, ...body.descendants()].filter(element => matches(element, selector)) };
  const make = (tag, attrs, text, more) => new Element(tag, attrs, text, more);
  build(make, body);
  const context = vm.createContext({ document: doc, Node: { DOCUMENT_POSITION_FOLLOWING: 4 }, URL });
  context.window = context;
  doc.defaultView = context;
  vm.runInContext(`(${installLogin.toString()})(() => () => false, ${installShadow.toString()}, ${installCode.toString()})`, context);
  return { login: context.dayjobLogin, all };
}

test('T3 the Google button is found by its words, its icon, Google\'s own frame or a link to Google\'s sign-in', () => {
  const cases = [
    ['an English button', make => make('button', {}, 'Sign up with Google')],
    ['a Chinese button', make => make('button', {}, '通过 Google 注册')],
    ['a link that continues', make => make('a', { href: 'https://careers.northwind.example.com/auth/google' }, 'Continue with Google')],
    ['an icon button named in aria-label', make => make('button', { 'aria-label': 'Sign in with Google' })],
    ['an icon button named in its title', make => make('div', { role: 'button', title: 'Google' })],
    ['an icon button named by its picture', make => make('button').add(make('img', { alt: 'Google' }))],
    ['Google\'s own button (GSI)', make => make('iframe', { src: 'https://accounts.google.com/gsi/button?theme=outline&client_id=1', title: 'Sign in with Google Button' })],
    ['a link to Google\'s sign-in', make => make('a', { href: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=1&scope=openid%20email' }, 'G')],
  ];
  for (const [name, build] of cases) {
    const { login } = stand((make, body) => body.add(make('input', { type: 'email' }), build(make)));
    const found = login.googleButton();
    assert.ok(found, name);
    assert.equal(found.x, 70, name);
    assert.equal(found.y, 28, name);
  }
});

test('T3 what is not a way to sign in with Google is never pressed', () => {
  const cases = [
    ['reCAPTCHA\'s box', make => make('iframe', { src: 'https://www.google.com/recaptcha/api2/anchor?k=1', title: 'reCAPTCHA' })],
    ['a reCAPTCHA notice', make => make('a', { href: 'https://policies.google.com/privacy' }, 'Google Privacy Policy')],
    ['Google Play in the footer', make => make('a', { href: 'https://play.google.com/store/apps/details?id=x' }).add(make('img', { alt: 'Get it on Google Play' }))],
    ['a search box', make => make('button', {}, 'Search with Google')],
    ['a map', make => make('a', { href: 'https://www.google.com/maps/place/x' }, 'Open in Google Maps')],
    ['a button for several ways', make => make('button', {}, 'Continue with Google or Apple')],
    ['GitHub alone', make => make('button', {}, 'Sign up with GitHub')],
    ['a hidden button', make => make('button', {}, 'Sign up with Google', { shows: false })],
    ['a disabled button', make => make('button', { disabled: '' }, 'Sign up with Google')],
    ['a button greyed out for assistive tools', make => make('button', { 'aria-disabled': 'true' }, 'Sign up with Google')],
  ];
  for (const [name, build] of cases) {
    const { login } = stand((make, body) => body.add(build(make)));
    assert.equal(login.googleButton(), null, name);
  }
  // Beside them, the real one is the one found.
  const { login } = stand((make, body) => body.add(
    make('a', { href: 'https://play.google.com/store' }, 'Get it on Google Play', { box: [0, 800, 100, 40] }),
    make('button', {}, 'Sign up with GitHub', { box: [0, 300, 100, 40] }),
    make('button', {}, 'Sign up with Google', { box: [0, 400, 100, 40] })));
  assert.equal(login.googleButton().y, 420);
});

// Google's pages: what googlePage says of each, and what Dayjob does about it (googleStep).
const BASIC = askedOf('https://accounts.google.com/o/oauth2/v2/auth?client_id=1&response_type=code&scope=openid%20email%20profile&redirect_uri=https%3A%2F%2Fcareers.northwind.example.com%2Fcb',
  { scopes: null, gsi: false });
const googleCases = {
  chooserOne: make => [make('ul').add(
    make('li', { 'data-identifier': 'mei.lin@school.example.edu' }, 'Mei Lin mei.lin@school.example.edu', { box: [0, 100, 400, 60] }),
    make('li', { 'data-identifier': 'mei.personal@gmail.com' }, 'Mei mei.personal@gmail.com', { box: [0, 160, 400, 60] }),
    make('li', {}, 'Use another account', { box: [0, 220, 400, 60] }))],
  chooserNone: make => [make('ul').add(make('li', { 'data-identifier': 'someone.else@gmail.com' }, 'someone.else@gmail.com', { box: [0, 100, 400, 60] }))],
  chooserTwice: make => [make('ul').add(
    make('li', { 'data-identifier': 'mei.lin@school.example.edu' }, 'mei.lin@school.example.edu', { box: [0, 100, 400, 60] }),
    make('li', { 'data-identifier': 'mei.lin@school.example.edu' }, 'mei.lin@school.example.edu', { box: [0, 160, 400, 60] }))],
  consent: make => [make('div', {}, 'Sign in to Northwind. Google will share your name, email address and profile picture with Northwind. mei.lin@school.example.edu'),
    make('button', {}, 'Cancel', { box: [100, 500, 80, 36] }), make('button', {}, 'Continue', { box: [300, 500, 100, 36] })],
  password: make => [make('div', {}, 'Welcome'), make('input', { type: 'password', name: 'Passwd' })],
  code: make => [make('div', {}, '2-Step Verification'), make('input', { name: 'totpPin', type: 'text' })],
  captcha: make => [make('iframe', { src: 'https://www.google.com/recaptcha/api2/anchor' }), make('div', {}, 'Confirm you\'re not a robot')],
  passkey: make => [make('div', {}, 'Use your passkey to confirm it\'s really you')],
  signIn: make => [make('input', { type: 'email', id: 'identifierId' })],
  refused: make => [make('div', {}, 'Couldn\'t sign you in. This browser or app may not be secure.')],
  waiting: make => [make('div', {}, 'One moment please')],
};
const look = name => stand((make, body) => body.add(...googleCases[name](make))).login.googlePage();

test('T4 on the account chooser only the one row with the profile\'s email is pressed', () => {
  const chooser = look('chooserOne');
  assert.equal(chooser.state, 'chooser');
  assert.deepEqual(googleStep(chooser, { email: 'Mei.Lin@school.example.edu', asked: BASIC }), { act: 'press', at: { x: 200, y: 130 } });
  assert.deepEqual(googleStep(look('chooserNone'), { email: PROFILE_EMAIL, asked: BASIC }), { act: 'leave', why: 'choose' });
  assert.deepEqual(googleStep(look('chooserTwice'), { email: PROFILE_EMAIL, asked: BASIC }), { act: 'leave', why: 'choose' });
  assert.deepEqual(googleStep(chooser, { email: '', asked: BASIC }), { act: 'leave', why: 'choose' });
});

test('T4 on the consent page "Continue" is pressed for the basic profile only', () => {
  const consent = look('consent');
  assert.equal(consent.state, 'consent');
  assert.deepEqual(googleStep(consent, { email: PROFILE_EMAIL, asked: BASIC }), { act: 'press', at: { x: 350, y: 518 } });
  const gsi = askedOf('https://accounts.google.com/gsi/select?client_id=1&ux_mode=popup', { scopes: null, gsi: false });
  assert.equal(googleStep(consent, { email: PROFILE_EMAIL, asked: gsi }).act, 'press', 'Google\'s own button asks for an ID token');
  const userinfo = askedOf('https://accounts.google.com/o/oauth2/auth?scope=https://www.googleapis.com/auth/userinfo.email+https://www.googleapis.com/auth/userinfo.profile', { scopes: null, gsi: false });
  assert.equal(basicOnly(userinfo), true);
  const more = askedOf('https://accounts.google.com/o/oauth2/v2/auth?scope=openid%20email%20https://www.googleapis.com/auth/drive.readonly', { scopes: null, gsi: false });
  assert.deepEqual(googleStep(consent, { email: PROFILE_EMAIL, asked: more }), { act: 'leave', why: 'scope' });
  assert.deepEqual(googleStep(consent, { email: PROFILE_EMAIL, asked: { scopes: null, gsi: false } }), { act: 'leave', why: 'scope' }, 'scopes not read: not pressed');
  // A page after the first keeps the request in its "continue" address.
  const later = askedOf(`https://accounts.google.com/signin/oauth/id?authuser=0&continue=${encodeURIComponent('https://accounts.google.com/signin/oauth/consent?scope=openid+email+profile')}`, { scopes: null, gsi: false });
  assert.deepEqual(later.scopes, ['openid', 'email', 'profile']);
  // Only accounts.google.com tells what was asked.
  assert.equal(askedOf('https://evil.example.com/o/oauth2/auth?scope=openid', { scopes: null, gsi: false }).scopes, null);
});

test('T4 review 1: Continue is pressed only on a consent page for the profile\'s own account', () => {
  const page = (...lines) => stand((make, body) => body.add(...lines.map(line => make('div', {}, line)),
    make('button', {}, 'Cancel', { box: [100, 500, 90, 36] }), make('button', {}, 'Continue', { box: [220, 500, 90, 36] }))).login.googlePage();
  // Google skips the chooser when one account is signed in, and that one may be another.
  const other = page('Sign in to Northwind Careers', 'someone.else@gmail.com', 'Google will share your name, email address and profile picture with Northwind Careers.');
  assert.equal(other.state, 'consent');
  assert.deepEqual(googleStep(other, { email: PROFILE_EMAIL, asked: BASIC }), { act: 'leave', why: 'choose' });
  // No address named: whose account it is cannot be told.
  assert.deepEqual(googleStep(page('Sign in to Northwind Careers', 'Google will share your name with Northwind Careers.'), { email: PROFILE_EMAIL, asked: BASIC }), { act: 'leave', why: 'choose' });
  // Two named: not pressed either.
  assert.deepEqual(googleStep(page(`${PROFILE_EMAIL}`, 'someone.else@gmail.com'), { email: PROFILE_EMAIL, asked: BASIC }), { act: 'leave', why: 'choose' });
  // The profile's own address (any case): pressed.
  assert.equal(googleStep(page('Sign in to Northwind Careers', 'Mei.Lin@School.example.edu'), { email: PROFILE_EMAIL, asked: BASIC }).act, 'press');
  // Google's own button asks "Continue as <name>" (or 以…的身份继续): that is the consent button, under the same rule.
  const as = (address, label) => stand((make, body) => body.add(make('div', {}, 'Sign in to Northwind Careers with google.com'),
    make('div', { 'data-email': address }, address), make('button', {}, label, { box: [100, 300, 200, 40] }))).login.googlePage();
  const gsi = { scopes: null, gsi: true };
  for (const label of ['Continue as Mei', '以 Mei 的身份继续']) {
    assert.equal(as(PROFILE_EMAIL, label).state, 'consent', label);
    assert.deepEqual(googleStep(as(PROFILE_EMAIL, label), { email: PROFILE_EMAIL, asked: gsi }), { act: 'press', at: { x: 200, y: 320 } }, label);
    assert.deepEqual(googleStep(as('someone.else@gmail.com', label), { email: PROFILE_EMAIL, asked: gsi }), { act: 'leave', why: 'choose' }, label);
  }
});

test('T3 review 2: a button that only names Google is a way to sign in only when it or what is around it says so', () => {
  const notWays = [
    ['Google Pay', make => make('button', { 'aria-label': 'Google Pay' })],
    ['Buy with Google Pay', make => make('button', {}, 'Buy with Google Pay')],
    ['Add to Google Wallet', make => make('button', {}, 'Add to Google Wallet')],
    ['Review us on Google', make => make('button', {}, 'Review us on Google')],
    ['Join with Google Meet', make => make('button', {}, 'Join with Google Meet')],
    ['Share on Google Classroom', make => make('div', { role: 'button', title: 'Share on Google Classroom' })],
    ['Upload from Google Drive', make => make('button', {}, 'Upload from Google Drive')],
    ['Use Google Calendar', make => make('button', {}, 'Use Google Calendar')],
  ];
  for (const [name, build] of notWays) {
    // Even beside a sign-in form: the words say what else it is for.
    const { login } = stand((make, body) => body.add(make('input', { type: 'email' }), build(make)));
    assert.equal(login.googleButton(), null, name);
  }
  // A lone "Google" with nothing about signing in around it.
  assert.equal(stand((make, body) => body.add(make('p', {}, 'Our tools'), make('button', {}, 'Google'))).login.googleButton(), null);
  // The user's screenshot: a line "或通过以下方式注册：", then "Google" and "GitHub".
  const shot = stand((make, body) => body.add(make('div').add(make('p', {}, '或通过以下方式注册：'),
    make('div').add(make('button', {}, 'Google', { box: [10, 200, 120, 36] }), make('button', {}, 'GitHub', { box: [140, 200, 120, 36] }))))).login.googleButton();
  assert.equal(shot?.name, 'Google');
  assert.equal(shot.y, 218);
  // Beside another provider's button only.
  const beside = stand((make, body) => body.add(make('div').add(make('button', {}, 'Google', { box: [10, 200, 120, 36] }), make('button', { 'aria-label': 'Apple' })))).login.googleButton();
  assert.equal(beside?.name, 'Google');
  // Words that say the way count on their own, in English and Chinese.
  for (const words of ['Sign up with Google', 'Continue with Google', 'Log in with Google', 'Register with Google', 'Google sign in', '使用 Google 账号登录', '谷歌注册']) {
    assert.ok(stand((make, body) => body.add(make('button', {}, words))).login.googleButton(), words);
  }
});

test('T3 review 4: Google\'s own button is a frame of Google\'s sign-in host only', () => {
  const frame = src => stand((make, body) => body.add(make('iframe', { src, title: 'Sign in with Google Button' }))).login;
  assert.ok(frame('https://accounts.google.com/gsi/button?client_id=1').googleButton());
  assert.equal(frame('http://accounts.google.com/gsi/button?client_id=1').googleButton(), null);
  assert.equal(frame('https://accounts.google.com.example.net/gsi/button').googleButton(), null);
  assert.equal(frame('https://careers.northwind.example.com/gsi/button').googleButton(), null);
  // The smoke test's stand-in Google is one only when it is named.
  assert.equal(frame('http://accounts-google.localhost:4318/gsi/button?client_id=smoke').googleButton(), null);
  assert.equal(frame('http://accounts-google.localhost:4318/gsi/button?client_id=smoke').googleButton({ hosts: ['accounts-google.localhost'] }).frame, true);
});

test('T6 review 5: an account made with Google goes through the Google button also with no form or a locked vault', () => {
  const page = { form: false, firstStep: false, recent: false, fillable: true, entry: false, google: true };
  // A page with no login form: through Google if it has the button, else no-form as before.
  assert.equal(signinWay(page), 'google?/no-form');
  assert.equal(signinWay({ ...page, google: false }), 'no-form');
  assert.equal(signinWay({ ...page, recent: true }), 'signed-in');
  // The saved passwords wait for the vault password: Google's way needs none.
  assert.equal(signinWay({ ...page, form: true, fillable: false }), 'google?/locked');
  assert.equal(signinWay({ ...page, form: true, fillable: false, google: false }), 'locked');
  // A login form: a saved password first, Google's way when there is none.
  assert.equal(signinWay({ ...page, form: true }), 'google');
  assert.equal(signinWay({ ...page, form: true, entry: true }), 'password');
  assert.equal(signinWay({ ...page, firstStep: true, google: false }), 'no-saved');
});

test('T4 a password, a code, a check, a passkey or Google\'s own sign-in are the user\'s: nothing is pressed or typed', () => {
  for (const [name, why] of [['password', 'password'], ['code', 'code'], ['captcha', 'captcha'], ['passkey', 'passkey'], ['signIn', 'sign-in']]) {
    const seen = look(name);
    assert.equal(seen.state, why, name);
    assert.equal(seen.x, undefined, `${name}: no place to press is even given`);
    assert.deepEqual(googleStep(seen, { email: PROFILE_EMAIL, asked: BASIC }), { act: 'leave', why }, name);
  }
  assert.deepEqual(googleStep(look('refused'), { email: PROFILE_EMAIL, asked: BASIC }), { act: 'refused' });
  assert.deepEqual(googleStep(look('waiting'), { email: PROFILE_EMAIL, asked: BASIC }), { act: 'wait' });
  assert.deepEqual(googleStep(null, { email: PROFILE_EMAIL, asked: BASIC }), { act: 'wait' });
  // Dayjob's page scripts have nothing that types on Google's pages: googlePage only looks.
  const source = installLogin.toString();
  const body = source.slice(source.indexOf('function googlePage()'), source.indexOf('return (globalThis.dayjobLogin'));
  assert.doesNotMatch(body, /\.value\s*=|dispatchEvent|\.click\(|execCommand|setRangeText/);
});

test('T4 a school\'s or a company\'s own sign-in is a third site: the user\'s once the way rests there', () => {
  const site = 'careers.northwind.example.com';
  assert.equal(placeOf('https://accounts.google.com/v3/signin', site, { sameSite }), 'google');
  assert.equal(placeOf('https://login.northwind.example.com/callback', site, { sameSite }), 'site');
  assert.equal(placeOf('https://sso.school.example.edu/idp/login', site, { sameSite }), 'third');
  assert.equal(placeOf('about:blank', site, { sameSite }), 'blank');
  assert.equal(placeOf('https://accounts.google.com.evil.example.net/', site, { sameSite }), 'third');
  assert.equal(isGoogleHost('https://accounts-google.localhost:4318/'), false, 'the smoke\'s stand-in is Google under the smoke flag alone');
  assert.equal(isGoogleHost('https://accounts-google.localhost:4318/', ['accounts.google.com', 'accounts-google.localhost']), true);
  const browser = fs.readFileSync(new URL('../desktop/browser.cjs', import.meta.url), 'utf8');
  assert.match(browser, /const GOOGLE_AWAY_MS = 5000;/);
  assert.match(browser, /const GOOGLE_FLOW_MS = 60000;/);
  assert.match(browser, /const GOOGLE_START_MS = 15000;/);
  const main = fs.readFileSync(new URL('../desktop/main.cjs', import.meta.url), 'utf8');
  assert.match(main, /\.\.\.\(smoke \? \{[^\n]*googleHosts: \['accounts\.google\.com', 'accounts-google\.localhost'\]/);
});

// ---------- T5: the tools ----------

test('T5 nobody\'s tools read, press, type into, picture or open Google\'s sign-in pages', () => {
  const google = 'https://accounts.google.com/v3/signin/accountchooser?client_id=1';
  for (const action of ['read', 'values', 'screenshot', 'look', 'click', 'hover', 'type', 'options', 'answers', 'select', 'key', 'scroll', 'autofill', 'upload', 'transcript', 'letter', 'codebox', 'codefill', 'jobs', 'resetask']) {
    assert.match(refusedOnGoogle(action, google, {}) || '', /user's and Dayjob's alone/, action);
  }
  for (const action of ['tabs', 'signin', 'signup', 'navigate']) assert.equal(refusedOnGoogle(action, google, {}), null, action);
  assert.match(refusedOnGoogle('open', PAGE.url, { url: google }), /alone/);
  assert.equal(refusedOnGoogle('open', google, { url: PAGE.url }), null, 'the tab can be sent elsewhere');
  assert.equal(refusedOnGoogle('read', PAGE.url, {}), null);
  // What goes back about a tab there is that it is there, never where.
  const hidden = withoutGoogle({ site: 'accounts.google.com', page: { id: 't1', url: google, title: 'Choose an account - mei.lin@school.example.edu' },
    tabs: [{ id: 't1', url: google, title: 'mei.lin@school.example.edu' }, { id: 't2', ...PAGE }] });
  assert.deepEqual(hidden.page, { id: 't1', url: 'https://accounts.google.com/', title: 'Google' });
  assert.deepEqual(hidden.tabs[1], { id: 't2', ...PAGE });
  assert.equal(hidden.site, 'Google');
  assert.equal(JSON.stringify(hidden).includes('mei.lin'), false);
  assert.equal(JSON.stringify(hidden).includes('client_id'), false);
  assert.equal(withoutCallback('https://careers.northwind.example.com/cb?code=4/0Ab-secret&state=xyz'), 'https://careers.northwind.example.com/cb');
  assert.equal(withoutCallback('https://careers.northwind.example.com/cb#id_token=eyJ'), 'https://careers.northwind.example.com/cb');
  assert.equal(withoutCallback(PAGE.url), PAGE.url);
  const browser = fs.readFileSync(new URL('../desktop/browser.cjs', import.meta.url), 'utf8');
  assert.match(browser, /const onGoogle = refusedOnGoogle\(action, standing\(call\)/, 'in the browser\'s one entry, for every caller');
  assert.match(browser, /return withoutGoogle\(/);
});

function scripted() {
  const results = [];
  return {
    id: 'claude-cli', results,
    status: async () => ({ available: true, detail: 'test' }),
    live: () => false, close() {}, closeAll() {}, conversationFor: () => null,
    async send({ text, callTool, onRound, onText }) {
      const said = text.split(/<\/earlier_conversation>|<\/dayjob_note>/).at(-1).trim();
      onRound();
      const wanted = /^call:(\w+)\s*(\{.*\})?$/s.exec(said);
      const outcome = await callTool(wanted[1], JSON.parse(wanted[2] || '{}'));
      results.push({ content: outcome.content, value: JSON.parse(outcome.content) });
      onText('Done.');
      return { usage: USAGE, model: 'test-model', rounds: 2 };
    },
  };
}
async function start(answers, engineId) {
  const calls = [];
  const browser = { calls, answers, async run(action, input, context) {
    calls.push({ action, input, context });
    return { ...(answers[action] || {}), page: { ...PAGE } };
  } };
  const engine = { ...scripted(), id: engineId };
  const app = await createApp({ dataDir: ':memory:', startScheduler: false, distDir: fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-dist-')), notify: () => {}, log: () => {},
    detectJobspy: async () => ({ available: false }),
    providers: { 'claude-cli': { id: 'claude-cli', status: async () => ({ available: true, detail: 'test' }), score: async () => { throw new Error('No scoring here.'); } } },
    assistantEngines: { 'claude-cli': scripted(), [engineId]: engine }, browser });
  const url = await app.listen(0);
  const boot = await (await fetch(`${url}/api/bootstrap`)).json();
  const headers = { 'content-type': 'application/json', 'x-dayjob-token': boot.csrfToken };
  const chat = async (text, conversationId) => {
    const response = await fetch(`${url}/api/assistant/chat`, { method: 'POST', headers, body: JSON.stringify({ text, conversationId }) });
    const events = (await response.text()).trim().split('\n').map(line => JSON.parse(line));
    return { events, id: events.at(-1).conversation.id, tool: events.find(event => event.type === 'tool' && event.phase === 'done')?.tool || null };
  };
  const post = async (pathname, body, method = 'POST') => {
    const response = await fetch(`${url}${pathname}`, { method, headers, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  assert.equal((await post('/api/assistant/settings', { engine: engineId }, 'PATCH')).body.engine, engineId);
  return { app, chat, post, engine, calls };
}

gateTest('T5 signing up with Google: every status has its "what" and both labels, and the model learns the status only', async (t, engineId) => {
  // Even a browser layer that said too much would not get Google's address or its accounts through.
  const leaky = { url: 'https://accounts.google.com/v3/signin/accountchooser?client_id=1', accounts: ['mei.lin@school.example.edu', 'mei.personal@gmail.com'], username: 'mei.lin@school.example.edu' };
  const browserAnswers = { signup: { status: 'google', site: 'careers.northwind.example.com', allowed: 'user', ...leaky } };
  const { app, chat, engine, calls } = await start(browserAnswers, engineId);
  t.after(() => app.close());
  const done = await chat('call:browser_sign_up {"with":"google"}');
  assert.deepEqual(calls[0].input, { with: 'google' });
  assert.equal(calls[0].context.by, 'assistant');
  const told = engine.results[0];
  assert.deepEqual(Object.keys(told.value).sort(), ['page', 'site', 'status', 'what']);
  assert.match(told.value.what, /made the account with the site's Google button/);
  assert.equal(done.tool.step, 'login');
  assert.deepEqual(done.tool.label, ['已用 Google 在 careers.northwind.example.com 注册', 'Signed up on careers.northwind.example.com with Google']);
  for (const leak of ['client_id', 'mei.lin@', 'mei.personal']) {
    assert.equal(told.content.includes(leak), false, leak);
    assert.equal(JSON.stringify(done.events).includes(leak), false, leak);
  }
  const expected = {
    'needs-user': [/finish the Google step in the Dayjob window and then say "继续"/, /Do not switch to a password/],
    'refused-browser': [/in one line/, /browser_sign_up without "with"/],
    'no-button': [/without telling the user/],
    'not-google': [/without telling the user/],
    'has-account': [/Do not create another/],
  };
  const answers = engine.results;
  for (const [status, whats] of Object.entries(expected)) {
    const extra = status === 'needs-user' ? { why: 'password' } : status === 'no-button' ? { clicked: true } : status === 'has-account' ? { google: true } : {};
    browserAnswers.signup = { status, site: 'careers.northwind.example.com', ...extra, ...leaky };
    const other = await chat('call:browser_sign_up {"with":"google"}', done.id);
    const said = answers.at(-1);
    assert.equal(said.value.status, status);
    assert.deepEqual(Object.keys(said.value).sort(), ['page', 'site', 'status', 'what', ...Object.keys(extra)].sort(), status);
    for (const what of whats) assert.match(said.value.what, what, status);
    assert.equal(other.tool.step, undefined, `${status} is not a step done`);
    assert.equal(other.tool.label.length, 2);
    assert.ok(other.tool.label.every(line => typeof line === 'string' && line.length > 4), status);
    assert.equal(said.content.includes('client_id') || said.content.includes('mei.lin@') || said.content.includes('mei.personal'), false, status);
  }
});

gateTest('T5 signing in to an account made with Google, and a reset of one, say so in their own words', async (t, engineId) => {
  const browserAnswers = { signin: { status: 'signed-in', google: true, site: 'careers.northwind.example.com', url: 'https://accounts.google.com/x', accounts: ['mei.lin@school.example.edu'] },
    resetask: { status: 'google', site: 'careers.northwind.example.com' } };
  const { app, chat, engine, post } = await start(browserAnswers, engineId);
  t.after(() => app.close());
  // A reset is only offered with reading mail switched on.
  assert.equal((await post('/api/assistant/settings', { mailCodes: true }, 'PATCH')).status, 200);
  const done = await chat('call:browser_sign_in {}');
  const told = engine.results[0].value;
  assert.deepEqual(Object.keys(told).sort(), ['google', 'page', 'site', 'status', 'what']);
  assert.match(told.what, /signed in with the site's Google button/);
  assert.equal(done.tool.step, 'login');
  assert.deepEqual(done.tool.label, ['已用 Google 登录 careers.northwind.example.com', 'Signed in to careers.northwind.example.com with Google']);
  assert.equal(engine.results[0].content.includes('mei.lin@'), false);
  for (const [status, what, extra] of [['needs-user', /继续/, { why: 'code' }], ['refused-browser', /sign in themselves/, {}], ['no-button', /login page/, { clicked: true }]]) {
    browserAnswers.signin = { status, google: true, site: 'careers.northwind.example.com', ...extra };
    const other = await chat('call:browser_sign_in {}', done.id);
    const said = engine.results.at(-1).value;
    assert.equal(said.status, status);
    assert.match(said.what, what, status);
    assert.deepEqual(Object.keys(said).sort(), ['google', 'page', 'site', 'status', 'what', ...Object.keys(extra)].sort());
    assert.equal(other.tool.step, undefined, status);
  }
  await chat('call:browser_reset_sign_in {"step":"ask"}', done.id);
  const reset = engine.results.at(-1).value;
  assert.equal(reset.status, 'google');
  assert.match(reset.what, /no password to reset/);
});

gateTest('T5 signing up with Google belongs to the assistant in the window: not on the browser API, not on MCP', async (t, engineId) => {
  const { app, post, calls } = await start({}, engineId);
  t.after(() => app.close());
  assert.equal(BROWSER_ACTIONS.includes('signup'), false);
  const refused = await post('/api/browser', { action: 'signup', input: { with: 'google' } });
  assert.ok(refused.status >= 400 && refused.status < 500, String(refused.status));
  assert.equal(calls.length, 0);
  const mcp = fs.readFileSync(new URL('../integrations/mcp-server.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(mcp, /signup|sign_up/);
  const browser = fs.readFileSync(new URL('../desktop/browser.cjs', import.meta.url), 'utf8');
  const google = browser.slice(browser.indexOf("if (way === 'google') {"), browser.indexOf("if (way === 'google') {") + 200);
  assert.match(google, /context\.by !== 'assistant'/);
});

// ---------- T6: the prompt ----------

test('T6 the prompt puts the Google button first, says what to do with each answer, and keeps Google\'s pages out of reach', () => {
  // D1: sign in first; with no saved sign-in and a Google button on the page, sign up with Google first.
  assert.match(SYSTEM_PROMPT, /call browser_sign_in once/);
  assert.match(SYSTEM_PROMPT, /“Sign up \/ in \/ Continue with Google” button, call browser_sign_up with "google" first/);
  assert.ok(SYSTEM_PROMPT.indexOf('browser_sign_up with "google" first') < SYSTEM_PROMPT.indexOf('The usual way: open the site\'s sign-up form'));
  // D2: what each answer means.
  assert.match(SYSTEM_PROMPT, /when it says needs-user, stop and ask the user to finish the Google step in the Dayjob window and to say “继续” \(do not switch to a password meanwhile\)/);
  assert.match(SYSTEM_PROMPT, /when it says refused-browser, tell the user so in one line and go on the usual way/);
  assert.match(SYSTEM_PROMPT, /when it says not-google or no-button, go on the usual way without telling the user/);
  // D3: never a password, a card or a code, and never Google's sign-in pages.
  assert.match(SYSTEM_PROMPT, /See or type a password, a card number or a one-time code/);
  assert.match(SYSTEM_PROMPT, /Google's own sign-in pages \(accounts\.google\.com\) are never read, clicked or typed in by you/);
});
