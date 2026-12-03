const fs = require('node:fs');
const { createCipheriv, createDecipheriv, randomBytes, randomInt, randomUUID, scrypt } = require('node:crypto');

// 密码保管: sign-ins for job sites, kept in one file on this computer with each
// password encrypted by the operating system (on Windows, DPAPI, tied to the
// Windows account). A password goes into the login form of its own site in the
// Dayjob browser, and to the Settings page only when the user asks there to see
// the passwords of the open vault: never to the local server or its API, and
// never to Claude.
//
// The vault can also have its own password (开箱密码). It guards the vault in
// Dayjob: while it is locked nothing is listed, shown, changed, imported or
// deleted, but saved passwords are still filled in on their sites, so the lock
// never gets in the way of signing in. It opens with that password and closes
// again when Dayjob quits, the computer locks or sleeps, or the user closes it.
// Neither password is ever stored, only a check value sealed with a key made
// from the vault password (scrypt, AES-256-GCM).
//
// 注册新账户: when the assistant creates an account for the user, Dayjob makes
// the password up here (generatePassword), puts it into the sign-up form and
// keeps it (create). Whoever asked for it never sees it.
//
// Before 0.20.0 a vault password also sealed each saved password with that key
// (wrapped), so a locked vault could fill nothing. Those are opened with it and
// sealed by the system alone the next time the vault is opened.
const MAX_ENTRIES = 2000;
// 6 to 32 letters or digits.
const LOCK_RULE = /^[A-Za-z0-9]{6,32}$/;
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
// After this many wrong vault passwords in a row, the next try waits.
const TRIES = 5;
const WAIT_MS = 30000;
const CHECK = 'dayjob-vault';

class VaultError extends Error {}
const fail = message => { throw new VaultError(message); };

// The site a sign-in belongs to, as a host name: a pasted link, a host, or a
// domain that also covers its subdomains (linkedin.com covers www.linkedin.com).
function siteOf(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (!text) return null;
  let url;
  try { url = new URL(/^[a-z][\w+.-]*:\/\//.test(text) ? text : `https://${text}`); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol)) return null;
  const host = url.hostname.replace(/^www\./, '');
  return /^[a-z0-9.-]+$/.test(host) && (host.includes('.') || host === 'localhost') && !host.startsWith('.') && !host.endsWith('.') ? host : null;
}
const covers = (site, host) => host === site || host.endsWith(`.${site}`);
// Whether two hosts are one site: the same registered name (careers.example.com and accounts.example.com are;
// example.com and example.org are not). A site often sets a new password on another of its hosts than the one it
// signs in on.
function registeredName(host) {
  const name = String(host ?? '').trim().toLowerCase().replace(/^www\./, '');
  if (!name || /^[\d.]+$/.test(name) || name.includes(':')) return name;
  const parts = name.split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  const tail = /^(co|com|org|net|ac|edu|gov)$/.test(parts[parts.length - 2]) && parts[parts.length - 1].length === 2 ? 3 : 2;
  return parts.slice(-tail).join('.');
}
const sameSite = (one, other) => Boolean(registeredName(one)) && registeredName(one) === registeredName(other);

// 共用网址的招聘门户. Some hiring portals serve every employer from one host and tell them apart by a part of the
// address (SuccessFactors: career4.successfactors.com/career?company=acme). An account there belongs to one
// employer's part of the portal, so the host alone does not say whose sign-in a saved one is: tried on another
// employer's part it is refused, and it would stand in the way of making an account there. A sign-in saved on such
// a page carries the part as its scope ("company=acme"). Only portals known to keep accounts apart are listed: on a
// portal with one account for all employers, a scope would hide the sign-in from the others.
const SHARED_PORTALS = [
  { host: /(^|\.)(successfactors\.(com|eu)|sapsf\.(com|eu|cn))$/, param: 'company' },
  // This computer's own, for the smoke test.
  { host: /^portal\.localhost$/, param: 'company' },
];
const SCOPE = /^[a-z][a-z0-9_]{0,20}=[a-z0-9._~-]{1,60}$/;
const scopeText = value => (typeof value === 'string' && SCOPE.test(value) ? value : '');
// Whether a host is one of those portals, whatever its page's address says.
function sharedPortal(host) {
  const name = String(host || '').toLowerCase().replace(/^www\./, '');
  return SHARED_PORTALS.some(portal => portal.host.test(name));
}
// The employer's part of a shared portal an address is in, or '' (not such a portal, or the address does not say).
function scopeOf(value) {
  let url;
  try { url = new URL(String(value ?? '').trim()); } catch { return ''; }
  if (!['http:', 'https:'].includes(url.protocol)) return '';
  const portal = SHARED_PORTALS.find(item => item.host.test(url.hostname.toLowerCase().replace(/^www\./, '')));
  if (!portal) return '';
  for (const [key, held] of url.searchParams) if (key.toLowerCase() === portal.param) return scopeText(`${portal.param}=${held.trim().toLowerCase()}`);
  return '';
}

// A CSV file as rows of fields: quoted fields may hold commas, line breaks and doubled quotes.
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const source = String(text).replace(/^\uFEFF/, '');
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') { field += '"'; i += 1; } else if (char === '"') quoted = false; else field += char;
    } else if (char === '"' && !field) quoted = true;
    else if (char === ',') { row.push(field); field = ''; }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[i + 1] === '\n') i += 1;
      row.push(field);
      if (row.some(value => value !== '')) rows.push(row);
      row = [];
      field = '';
    } else field += char;
  }
  row.push(field);
  if (row.some(value => value !== '')) rows.push(row);
  return rows;
}
// The sign-ins in a browser's password export: Microsoft Edge and Chrome write name,url,username,password,note;
// Firefox, Safari and password managers name the same columns a little differently.
const COLUMNS = {
  url: ['url', 'origin', 'origin_url', 'website', 'web site', 'login_uri', 'login uri', 'hostname', '网址', '网站'],
  username: ['username', 'user name', 'login', 'login_username', 'user', 'email', '用户名', '账号'],
  password: ['password', 'login_password', '密码'],
};
function readPasswordCsv(text) {
  const [header, ...rows] = parseCsv(text);
  const names = (header || []).map(name => name.trim().toLowerCase());
  const at = Object.fromEntries(Object.entries(COLUMNS).map(([key, options]) => [key, names.findIndex(name => options.includes(name))]));
  if (at.url < 0 || at.password < 0) fail('This file is not a password export from a browser: it needs url and password columns.');
  return rows.map(row => ({ url: row[at.url] ?? '', username: at.username < 0 ? '' : row[at.username] ?? '', password: row[at.password] ?? '' }));
}

// A password for a new account: random letters and digits with a few symbols, at least one of each kind, and
// never the same character three times running (rules many sites have). length: 8 to 64. symbols: the ones the
// site allows, '' for none.
const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const DIGITS = '0123456789';
const SYMBOLS = '!@#$%^&*';
const NEW_PASSWORD = { min: 8, max: 64, length: 20 };
function generatePassword({ length = NEW_PASSWORD.length, symbols = SYMBOLS } = {}) {
  const size = Math.min(NEW_PASSWORD.max, Math.max(NEW_PASSWORD.min, Math.floor(Number(length)) || NEW_PASSWORD.length));
  const marks = [...new Set(String(symbols ?? '').replace(/[^!-/:-@[-`{-~]/g, ''))].join('');
  const kinds = [LOWER, UPPER, DIGITS, ...(marks ? [marks] : [])];
  const pick = set => set[randomInt(set.length)];
  for (;;) {
    // One of each kind, a symbol about every seventh place, letters and digits for the rest; then shuffled.
    const chars = kinds.map(pick);
    while (chars.length < size) chars.push(pick(marks && randomInt(7) === 0 ? marks : LOWER + UPPER + DIGITS));
    for (let at = chars.length - 1; at > 0; at -= 1) {
      const other = randomInt(at + 1);
      [chars[at], chars[other]] = [chars[other], chars[at]];
    }
    const made = chars.join('');
    if (!/(.)\1\1/.test(made)) return made;
  }
}

const derive = (password, salt) => new Promise((resolve, reject) => scrypt(password, salt, 32, SCRYPT, (error, key) => (error ? reject(error) : resolve(key))));
function wrap(key, text) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}
function unwrap(key, value) {
  const data = Buffer.from(value, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
  decipher.setAuthTag(data.subarray(12, 28));
  return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8');
}

function createVault({ file, safeStorage, now = () => new Date(), clock = () => Date.now() }) {
  let entries = [];
  // The vault password's salt and a check value sealed with its key.
  let lock = null;
  let key = null;
  let misses = 0;
  let waitUntil = 0;
  try {
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    entries = (Array.isArray(stored.entries) ? stored.entries : []).filter(entry => entry && typeof entry.id === 'string' && siteOf(entry.site) && typeof entry.secret === 'string');
    for (const entry of entries) { if (scopeText(entry.scope)) entry.scope = scopeText(entry.scope); else delete entry.scope; }
    if (typeof stored.lock?.salt === 'string' && typeof stored.lock?.check === 'string') lock = { salt: stored.lock.salt, check: stored.lock.check };
  } catch { /* none saved yet */ }

  function persist() {
    const temporary = `${file}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify({ version: 2, entries, ...(lock ? { lock } : {}) }, null, 1), { mode: 0o600 });
    fs.renameSync(temporary, file);
  }
  const available = () => { try { return safeStorage.isEncryptionAvailable(); } catch { return false; } };
  const locked = () => Boolean(lock) && !key;
  const mustBeOpen = () => { if (locked()) fail('Open the password vault with its password first.'); };
  const seal = text => {
    if (!available()) fail('This computer cannot encrypt saved passwords, so none can be saved.');
    return safeStorage.encryptString(text).toString('base64');
  };
  // The saved password itself; one from before 0.20.0 needs the key it is wrapped in (the open vault's, or one just checked).
  const plain = (entry, withKey = key) => {
    const opened = safeStorage.decryptString(Buffer.from(entry.secret, 'base64'));
    return entry.wrapped ? unwrap(withKey, opened) : opened;
  };
  // made: Dayjob made this password up for a new account (the user never typed it).
  // scope: the employer's part of a shared portal the sign-in was saved on (see scopeOf).
  // google: the account was made with the site's "Sign up with Google" (用 Google 注册): it has no password here, and
  // is signed in to with the site's Google button.
  const shown = ({ id, site, username, createdAt, updatedAt, usedAt, madeAt, scope, via }) => ({ id, site, username, createdAt, updatedAt, usedAt: usedAt || null, ...(madeAt ? { made: true } : {}), ...(scope ? { scope } : {}), ...(via === 'google' ? { google: true } : {}) });
  const byGoogle = entry => entry.via === 'google';
  // The same sign-in: the same site, user name and part of a shared portal.
  const twin = (site, username, scope) => entry => entry.site === site && entry.username === username && (entry.scope || '') === scope;
  // A saved password from before 0.20.0 still sealed with the vault password: it fills only once that has opened it.
  const waiting = entry => entry.wrapped && !key;
  // Opened with the vault password once, every password from before 0.20.0 is sealed by the system alone.
  function release(withKey) {
    const old = entries.filter(entry => entry.wrapped);
    if (!old.length) return;
    old.forEach(entry => { entry.secret = seal(plain(entry, withKey)); delete entry.wrapped; });
    persist();
  }
  const find = id => entries.find(entry => entry.id === id) || fail('No such saved password.');

  // While the vault is closed, not even its sites and user names are listed.
  function list() {
    return { available: available(), lock: Boolean(lock), locked: locked(), count: entries.length,
      entries: locked() ? [] : entries.map(shown).sort((a, b) => a.site.localeCompare(b.site) || a.username.localeCompare(b.username)) };
  }
  // Adds a sign-in, or changes one; an empty password keeps the saved one.
  function save(input) {
    mustBeOpen();
    const site = siteOf(input?.site) || fail('Enter the site as a web address, such as myworkdayjobs.com.');
    const username = typeof input?.username === 'string' ? input.username.trim() : '';
    if (!username || username.length > 200) fail('Enter the user name or email, up to 200 characters.');
    const password = typeof input?.password === 'string' ? input.password : '';
    if (password.length > 500) fail('The password must be 500 characters or fewer.');
    const at = now().toISOString();
    // A sign-in changed in Settings keeps its scope; a new one gets the scope of the page it was typed on, if any.
    const scope = input.id ? find(input.id).scope || '' : scopeText(input?.scope);
    const existing = input.id ? find(input.id) : entries.find(twin(site, username, scope));
    if (existing) {
      if (entries.some(entry => entry !== existing && twin(site, username, scope)(entry))) fail('That site already has a saved password for this user name.');
      // A password typed for an account made with Google makes it an ordinary sign-in.
      if (password) { delete existing.wrapped; delete existing.via; }
      Object.assign(existing, { site, username, updatedAt: at }, password ? { secret: seal(password) } : {});
      persist();
      return shown(existing);
    }
    if (!password) fail('Enter the password.');
    if (entries.length >= MAX_ENTRIES) fail(`Up to ${MAX_ENTRIES} passwords can be saved.`);
    const entry = { id: randomUUID(), site, username, secret: seal(password), createdAt: at, updatedAt: at, usedAt: null, ...(scope ? { scope } : {}) };
    entries.push(entry);
    persist();
    return shown(entry);
  }
  // 注册新账户: the sign-in of an account whose password Dayjob has just made up and put into the site's sign-up
  // form. It is kept whether the vault is open or not: nothing saved is shown or changed by it, because a sign-in
  // the vault already has for that site and user name is never written over. again: the id of a sign-in this
  // made a moment ago, to give it another password (the site did not take the first).
  function create({ site: where, username: who, password, again = null, scope: part = '' } = {}) {
    const site = siteOf(where) || fail('That is not a site a password can be kept for.');
    const username = typeof who === 'string' ? who.trim() : '';
    if (!username || username.length > 200) fail('The account needs a user name or email, up to 200 characters.');
    if (typeof password !== 'string' || !password || password.length > 500) fail('The password must be 1 to 500 characters.');
    const at = now().toISOString();
    const scope = scopeText(part);
    const existing = entries.find(twin(site, username, scope));
    if (existing) {
      if (!again || existing.id !== again) fail('The vault already has a sign-in for this site and user name.');
      delete existing.wrapped;
      Object.assign(existing, { secret: seal(password), updatedAt: at });
      persist();
      return shown(existing);
    }
    if (entries.length >= MAX_ENTRIES) fail(`Up to ${MAX_ENTRIES} passwords can be saved.`);
    const entry = { id: randomUUID(), site, username, secret: seal(password), createdAt: at, updatedAt: at, usedAt: null, madeAt: at, ...(scope ? { scope } : {}) };
    entries.push(entry);
    persist();
    return shown(entry);
  }
  // 用 Google 注册: an account the assistant has just made with the site's "Sign up with Google" (written once the
  // site has the tab back, never before). It has no password: it is kept so that the account is known to be there
  // (no second one is made) and is signed in to with Google. Like create, it works whether the vault is open or
  // not, and never writes over a sign-in the vault has.
  function linkGoogle({ site: where, username: who, scope: part = '' } = {}) {
    const site = siteOf(where) || fail('That is not a site an account can be kept for.');
    const username = typeof who === 'string' ? who.trim() : '';
    if (!username || username.length > 200) fail('The account needs a user name or email, up to 200 characters.');
    const scope = scopeText(part);
    const existing = entries.find(twin(site, username, scope));
    if (existing) {
      if (!byGoogle(existing)) fail('The vault already has a sign-in for this site and user name.');
      return shown(existing);
    }
    if (entries.length >= MAX_ENTRIES) fail(`Up to ${MAX_ENTRIES} passwords can be saved.`);
    const at = now().toISOString();
    const entry = { id: randomUUID(), site, username, secret: '', via: 'google', createdAt: at, updatedAt: at, usedAt: null, madeAt: at, ...(scope ? { scope } : {}) };
    entries.push(entry);
    persist();
    return shown(entry);
  }
  // 重设登录: a site refused a saved sign-in, and Dayjob has just put a new password of its own making into the
  // site's form for setting one. The sign-in gets that password. Like create, it works whether the vault is open
  // or not: the caller (desktop/browser.cjs) only names a sign-in the site sent back, or one Dayjob made itself.
  function renew({ id, password } = {}) {
    const entry = find(id);
    if (byGoogle(entry)) fail('This account signs in with Google: it has no password here to set.');
    if (typeof password !== 'string' || !password || password.length > 500) fail('The password must be 1 to 500 characters.');
    const at = now().toISOString();
    delete entry.wrapped;
    Object.assign(entry, { secret: seal(password), updatedAt: at, madeAt: at });
    persist();
    return shown(entry);
  }
  // A sign-in by its id, as the lists show it (never its password), or null.
  const byId = id => { const entry = entries.find(item => item.id === id); return entry ? shown(entry) : null; };
  // Whether a sign-in is saved for this host and user name (user names of emails are compared without case).
  // scope: on an employer's part of a shared portal, only a sign-in saved for that part counts: one saved for
  // another employer's, or with no part on record, is not an account here.
  function has(host, username, scope = '') {
    const name = String(host || '').toLowerCase();
    const who = String(username || '').trim().toLowerCase();
    const part = scopeText(scope);
    return entries.find(entry => covers(entry.site, name) && entry.username.toLowerCase() === who && (!part || entry.scope === part))?.id || null;
  }
  // Many sign-ins at once, from a browser's export. Each new one is added, a saved one with another password is
  // updated, and the counts say what was left out and why. Only the counts go back.
  function importMany(rows) {
    mustBeOpen();
    if (!available()) fail('This computer cannot encrypt saved passwords, so none can be saved.');
    const result = { added: 0, updated: 0, same: 0, skipped: { site: 0, username: 0, password: 0, full: 0 } };
    const at = now().toISOString();
    for (const row of Array.isArray(rows) ? rows : []) {
      const site = siteOf(row?.url);
      const username = typeof row?.username === 'string' ? row.username.trim() : '';
      const password = typeof row?.password === 'string' ? row.password : '';
      if (!site) { result.skipped.site += 1; continue; }
      if (!username || username.length > 200) { result.skipped.username += 1; continue; }
      if (!password || password.length > 500) { result.skipped.password += 1; continue; }
      const scope = scopeOf(row?.url);
      const existing = entries.find(twin(site, username, scope));
      if (existing) {
        let known = false;
        try { known = plain(existing) === password; } catch { known = false; }
        if (known) { result.same += 1; continue; }
        delete existing.wrapped;
        delete existing.via;
        Object.assign(existing, { secret: seal(password), updatedAt: at });
        result.updated += 1;
      } else if (entries.length >= MAX_ENTRIES) result.skipped.full += 1;
      else {
        entries.push({ id: randomUUID(), site, username, secret: seal(password), createdAt: at, updatedAt: at, usedAt: null, ...(scope ? { scope } : {}) });
        result.added += 1;
      }
    }
    if (result.added || result.updated) persist();
    return result;
  }
  function remove(id) {
    mustBeOpen();
    const entry = find(id);
    entries = entries.filter(item => item !== entry);
    persist();
    return true;
  }
  // 全部删除: every saved password goes; a vault password stays as it is.
  function clear() {
    mustBeOpen();
    entries = [];
    persist();
    return list();
  }
  // 显示密码 in Settings: the open vault's passwords by entry, only when the user asks to see them.
  function reveal() {
    mustBeOpen();
    return Object.fromEntries(entries.map(entry => [entry.id, byGoogle(entry) ? '' : plain(entry)]));
  }
  // Whether the Dayjob browser can fill saved passwords now: always, unless some are from before 0.20.0 and the
  // vault has not been opened since.
  const fillable = () => !entries.some(waiting);
  // The sign-ins for a page's host, the most recently used first. scope: on an employer's part of a shared portal,
  // the ones saved for that part come first, then the ones with no part on record (saved before parts were kept,
  // or typed in by hand); one saved for another employer's part is left out.
  function forHost(host, scope = '') {
    const name = String(host || '').toLowerCase();
    const part = scopeText(scope);
    return entries.filter(entry => covers(entry.site, name) && (!part || !entry.scope || entry.scope === part))
      .sort((a, b) => (part ? Number(b.scope === part) - Number(a.scope === part) : 0) || (b.usedAt || '').localeCompare(a.usedAt || '') || b.updatedAt.localeCompare(a.updatedAt)).map(shown);
  }
  // Only for filling a login form in the Dayjob browser, locked or not.
  function password(id) {
    const entry = find(id);
    if (byGoogle(entry)) fail('This account signs in with Google: it has no password here.');
    if (waiting(entry)) fail('Open the password vault once with its password, so it can fill this one.');
    return plain(entry);
  }
  // Whether this password is already saved for the host, so it is not offered again. One from before 0.20.0 that
  // the vault password has not opened yet counts by its user name.
  function knows(host, username, typed, scope = '') {
    const part = scopeText(scope);
    const same = entries.filter(entry => !byGoogle(entry) && covers(entry.site, host) && entry.username === username && (!part || !entry.scope || entry.scope === part));
    return same.some(entry => { if (waiting(entry)) return true; try { return plain(entry) === typed; } catch { return false; } });
  }

  // The key of the vault password, if this is it.
  async function check(password) {
    if (clock() < waitUntil) fail(`Too many wrong tries. Try again in ${Math.ceil((waitUntil - clock()) / 1000)} seconds.`);
    const candidate = typeof password === 'string' && password.length <= 64 ? await derive(password, Buffer.from(lock.salt, 'base64')) : null;
    let right = false;
    try { right = Boolean(candidate) && unwrap(candidate, lock.check) === CHECK; } catch { right = false; }
    if (!right) {
      misses += 1;
      if (misses >= TRIES) { misses = 0; waitUntil = clock() + WAIT_MS; }
      fail('That is not the vault password.');
    }
    misses = 0;
    return candidate;
  }
  async function unlock(password) {
    if (lock && !key) {
      key = await check(password);
      release(key);
    }
    return list();
  }
  function close() {
    key = null;
    return list();
  }
  // Sets the vault password, or changes it (with the current one). The saved passwords stay sealed by the system.
  async function setLock({ current, next } = {}) {
    if (typeof next !== 'string' || !LOCK_RULE.test(next)) fail('The vault password must be 6 to 32 letters or digits.');
    if (!available()) fail('This computer cannot encrypt saved passwords, so none can be saved.');
    if (lock) release(await check(current));
    const salt = randomBytes(16);
    const newKey = await derive(next, salt);
    lock = { salt: salt.toString('base64'), check: wrap(newKey, CHECK) };
    key = newKey;
    persist();
    return list();
  }
  // Takes the vault password off (with it): the saved passwords stay, sealed by the system.
  async function removeLock(current) {
    if (!lock) return list();
    release(await check(current));
    lock = null;
    key = null;
    persist();
    return list();
  }
  // A forgotten vault password cannot be got back, and nothing sealed with it can be opened: this empties the
  // vault and takes the password off.
  function reset() {
    entries = [];
    lock = null;
    key = null;
    persist();
    return list();
  }
  function used(id) {
    const entry = entries.find(item => item.id === id);
    if (!entry) return;
    entry.usedAt = now().toISOString();
    persist();
  }

  return { available, locked, fillable, list, save, create, linkGoogle, renew, byId, has, importMany, remove, clear, reveal, forHost, password, knows, used, unlock, close, setLock, removeLock, reset };
}

module.exports = { createVault, siteOf, sameSite, registeredName, scopeOf, sharedPortal, parseCsv, readPasswordCsv, generatePassword, NEW_PASSWORD, VaultError, LOCK_RULE };
