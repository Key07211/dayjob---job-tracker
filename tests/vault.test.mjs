import { gateTest as test } from './engine-gates.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCipheriv, randomBytes, scryptSync } from 'node:crypto';
import vaultModule from '../desktop/vault.cjs';
import loginModule from '../desktop/login.cjs';

const { createVault, siteOf, scopeOf, sharedPortal, parseCsv, readPasswordCsv, generatePassword, NEW_PASSWORD } = vaultModule;
const { loginScript } = loginModule;

// Stands in for Electron's safeStorage: the stored text must not be the password.
function fakeSafeStorage(available = true) {
  const flip = text => [...text].map(letter => String.fromCharCode(letter.charCodeAt(0) ^ 0x5a)).join('');
  return {
    isEncryptionAvailable: () => available,
    encryptString: text => Buffer.from(`sealed:${flip(text)}`, 'utf8'),
    decryptString: buffer => flip(buffer.toString('utf8').replace(/^sealed:/, '')),
  };
}
const vaultFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-vault-')), 'vault.json');
let clock = 0;
const now = () => new Date(Date.UTC(2026, 9, 25, 8, 0, clock++));

test('a site is kept as its host name, from a link, a host or a domain', () => {
  assert.equal(siteOf('https://www.linkedin.com/jobs/view/1'), 'linkedin.com');
  assert.equal(siteOf('  Acme.WD5.myworkdayjobs.com '), 'acme.wd5.myworkdayjobs.com');
  assert.equal(siteOf('http://localhost:4377/login'), 'localhost');
  for (const bad of ['', 'not a site', 'file:///C:/secret.txt', 'javascript:alert(1)', 'ftp://example.com', '.com']) assert.equal(siteOf(bad), null, bad);
});

test('passwords are sealed on disk, matched to their site and never listed', () => {
  const file = vaultFile();
  const vault = createVault({ file, safeStorage: fakeSafeStorage(), now });
  const workday = vault.save({ site: 'https://acme.wd5.myworkdayjobs.com/en-US/careers/login', username: ' jane@example.com ', password: 'Hunter2!pass' });
  const linkedin = vault.save({ site: 'linkedin.com', username: 'jane', password: 'linked-secret' });
  assert.deepEqual(Object.keys(workday).sort(), ['createdAt', 'id', 'site', 'updatedAt', 'usedAt', 'username']);
  assert.equal(workday.username, 'jane@example.com');

  const stored = fs.readFileSync(file, 'utf8');
  assert.ok(!stored.includes('Hunter2!pass') && !stored.includes('linked-secret'), 'no password is written as plain text');
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  const { available, entries } = vault.list();
  assert.equal(available, true);
  assert.deepEqual(entries.map(entry => entry.site), ['acme.wd5.myworkdayjobs.com', 'linkedin.com']);
  assert.ok(!JSON.stringify(entries).includes('secret') && !JSON.stringify(entries).includes('Hunter2'), 'the list has no passwords');

  // A domain covers its subdomains, never a look-alike.
  assert.deepEqual(vault.forHost('www.linkedin.com').map(entry => entry.id), [linkedin.id]);
  assert.deepEqual(vault.forHost('linkedin.com.evil.example').map(entry => entry.id), []);
  assert.deepEqual(vault.forHost('evillinkedin.com'), []);
  assert.deepEqual(vault.forHost('acme.wd5.myworkdayjobs.com').map(entry => entry.id), [workday.id]);
  assert.deepEqual(vault.forHost('other.wd5.myworkdayjobs.com'), []);
  assert.equal(vault.password(workday.id), 'Hunter2!pass');

  assert.equal(vault.knows('www.linkedin.com', 'jane', 'linked-secret'), true);
  assert.equal(vault.knows('www.linkedin.com', 'jane', 'a new password'), false);
  assert.equal(vault.knows('www.linkedin.com', 'someone else', 'linked-secret'), false);

  // It is all still there after a restart.
  const again = createVault({ file, safeStorage: fakeSafeStorage(), now });
  assert.equal(again.list().entries.length, 2);
  assert.equal(again.password(linkedin.id), 'linked-secret');
});

test('saving again changes a sign-in, and an empty password keeps the saved one', () => {
  const vault = createVault({ file: vaultFile(), safeStorage: fakeSafeStorage(), now });
  const first = vault.save({ site: 'greenhouse.io', username: 'jane', password: 'one' });
  const same = vault.save({ site: 'https://boards.greenhouse.io', username: 'jane', password: 'two' });
  assert.notEqual(same.id, first.id, 'a different host is a different sign-in');
  const updated = vault.save({ site: 'greenhouse.io', username: 'jane', password: 'three' });
  assert.equal(updated.id, first.id, 'the same site and user name updates the saved one');
  assert.equal(vault.password(first.id), 'three');

  const renamed = vault.save({ id: first.id, site: 'greenhouse.io', username: 'jane.doe', password: '' });
  assert.equal(renamed.username, 'jane.doe');
  assert.equal(vault.password(first.id), 'three', 'an empty password on edit keeps it');

  vault.used(first.id);
  assert.ok(vault.forHost('greenhouse.io')[0].usedAt);
  assert.throws(() => vault.save({ id: same.id, site: 'greenhouse.io', username: 'jane.doe', password: '' }), /already has a saved password/);
  assert.throws(() => vault.save({ site: 'greenhouse.io', username: 'new', password: '' }), /Enter the password/);
  assert.throws(() => vault.save({ site: 'not a site', username: 'a', password: 'b' }), /web address/);
  assert.throws(() => vault.save({ site: 'greenhouse.io', username: '', password: 'b' }), /user name/);
  assert.throws(() => vault.save({ site: 'greenhouse.io', username: 'a', password: 'x'.repeat(501) }), /500/);

  assert.equal(vault.remove(first.id), true);
  assert.deepEqual(vault.list().entries.map(entry => entry.id), [same.id]);
  assert.throws(() => vault.remove(first.id), /No such/);
});

test('nothing is saved when the computer cannot encrypt it', () => {
  const file = vaultFile();
  const vault = createVault({ file, safeStorage: fakeSafeStorage(false), now });
  assert.equal(vault.list().available, false);
  assert.throws(() => vault.save({ site: 'linkedin.com', username: 'jane', password: 'secret' }), /cannot encrypt/);
  assert.equal(fs.existsSync(file), false);
});

test('the login script for the page is plain script text with its arguments quoted', () => {
  const script = loginScript('fill', { username: 'a"b', password: '</script>\'x' });
  assert.match(script, /\.fill\(\{"username":"a\\"b","password":"<\/script>'x"\}\)$/);
  assert.doesNotThrow(() => new Function(script));
  assert.match(loginScript('probe'), /\.probe\(\)$/);
  assert.match(loginScript('submit'), /\.submit\(\)$/);
  assert.doesNotThrow(() => new Function(loginScript('fillUser', { username: 'two@example.com' })));
});

test('a CSV file keeps quoted commas, quotes and line breaks in their fields', () => {
  assert.deepEqual(parseCsv('﻿name,url\r\n"a, b","say ""hi"""\r\n\r\n"two\nlines",x\n,\nlast,row'), [
    ['name', 'url'], ['a, b', 'say "hi"'], ['two\nlines', 'x'], ['last', 'row']]);
  assert.deepEqual(parseCsv(''), []);
});

test('password exports from Edge, Chrome and Firefox are read by their column names', () => {
  const edge = readPasswordCsv('name,url,username,password,note\r\nacme,https://acme.example.com/login,ana@example.com,"p,w",\r\n');
  assert.deepEqual(edge, [{ url: 'https://acme.example.com/login', username: 'ana@example.com', password: 'p,w' }]);
  const firefox = readPasswordCsv('"url","username","password","httpRealm","formActionOrigin","guid"\n"https://jobs.example.org","ana","fx-pass","","https://jobs.example.org",""');
  assert.deepEqual(firefox, [{ url: 'https://jobs.example.org', username: 'ana', password: 'fx-pass' }]);
  for (const bad of ['', 'a,b,c\n1,2,3', 'url,username\nhttps://x.example.com,ana']) assert.throws(() => readPasswordCsv(bad), /not a password export/, bad);
});

test('an import adds new sign-ins, updates changed ones, leaves the same ones and counts what it skipped', async () => {
  const file = vaultFile();
  const vault = createVault({ file, safeStorage: fakeSafeStorage(), now });
  const kept = vault.save({ site: 'linkedin.com', username: 'jane', password: 'linked-secret' });
  const changed = vault.save({ site: 'acme.wd5.myworkdayjobs.com', username: 'jane@example.com', password: 'old-pass' });
  const rows = readPasswordCsv(['name,url,username,password,note',
    'linkedin,https://www.linkedin.com/login,jane,linked-secret,',
    'workday,https://acme.wd5.myworkdayjobs.com/en-US/careers/login,jane@example.com,new-pass,',
    'greenhouse,https://boards.greenhouse.io/acme,ana@example.com,gh-pass,',
    'app,android://key@com.example.app/,ana,app-pass,',
    'nouser,https://nouser.example.com,,lonely-pass,',
    'empty,https://empty.example.com,ana,,',
    `long,https://long.example.com,ana,${'x'.repeat(501)},`].join('\r\n'));
  const result = vault.importMany(rows);
  assert.deepEqual(result, { added: 1, updated: 1, same: 1, skipped: { site: 1, username: 1, password: 2, full: 0 } });
  assert.ok(!/linked-secret|new-pass|gh-pass|app-pass|lonely-pass/.test(JSON.stringify(result) + JSON.stringify(vault.list()) + fs.readFileSync(file, 'utf8')),
    'only counts come back, and the file keeps the passwords sealed');
  assert.equal(vault.password(kept.id), 'linked-secret');
  assert.equal(vault.password(changed.id), 'new-pass');
  const greenhouse = vault.forHost('boards.greenhouse.io')[0];
  assert.equal(greenhouse.username, 'ana@example.com');
  assert.equal(vault.password(greenhouse.id), 'gh-pass');
  assert.deepEqual(vault.importMany(rows), { added: 0, updated: 0, same: 3, skipped: { site: 1, username: 1, password: 2, full: 0 } }, 'importing again changes nothing');

  // With a vault password, a closed vault takes nothing in; what an open one takes in fills once it is closed again.
  await vault.setLock({ next: 'Lock1234' });
  vault.close();
  assert.throws(() => vault.importMany(rows), /Open the password vault/);
  await vault.unlock('Lock1234');
  vault.importMany([{ url: 'https://lever.co', username: 'ana', password: 'lever-pass' }]);
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(stored.entries.every(entry => !entry.wrapped) && !fs.readFileSync(file, 'utf8').includes('lever-pass'));
  vault.close();
  assert.equal(vault.password(vault.forHost('jobs.lever.co')[0].id), 'lever-pass');
});

test('an import stops adding at the limit and says how many did not fit', () => {
  const vault = createVault({ file: vaultFile(), safeStorage: fakeSafeStorage(), now });
  const rows = Array.from({ length: 2003 }, (_, index) => ({ url: `https://site${index}.example.com`, username: 'ana', password: `pass-${index}` }));
  const result = vault.importMany(rows);
  assert.deepEqual([result.added, result.skipped.full, vault.list().count], [2000, 3, 2000]);
  assert.throws(() => vault.save({ site: 'one-more.example.com', username: 'ana', password: 'x' }), /Up to 2000 passwords/);
});

test('a vault password guards listing, showing and changes, and the locked vault still fills', async () => {
  const file = vaultFile();
  const safeStorage = fakeSafeStorage();
  let time = 0;
  const clock = () => time;
  const vault = createVault({ file, safeStorage, now, clock });
  const linkedin = vault.save({ site: 'linkedin.com', username: 'jane', password: 'linked-secret' });
  const workday = vault.save({ site: 'acme.wd5.myworkdayjobs.com', username: 'jane@example.com', password: 'Hunter2!pass' });
  for (const bad of ['abc12', 'x'.repeat(33), 'with space1', 'símbolo123', 'pass-word1']) await assert.rejects(vault.setLock({ next: bad }), /6 to 32 letters or digits/, bad);

  assert.deepEqual(await vault.setLock({ next: 'Lock1234' }).then(list => [list.lock, list.locked, list.entries.length]), [true, false, 2]);
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(!JSON.stringify(stored).includes('Lock1234'), 'the vault password is not stored');
  assert.deepEqual(stored.entries.map(entry => [Boolean(entry.wrapped), safeStorage.decryptString(Buffer.from(entry.secret, 'base64'))]).sort(),
    [[false, 'Hunter2!pass'], [false, 'linked-secret']], 'each password stays sealed by the system');

  // Locked: nothing is listed, shown, changed or deleted, but every saved password still fills its site.
  assert.deepEqual([vault.close().locked, vault.list().entries, vault.list().count], [true, [], 2]);
  assert.equal(vault.fillable(), true);
  assert.deepEqual([vault.password(linkedin.id), vault.password(workday.id)], ['linked-secret', 'Hunter2!pass']);
  assert.throws(() => vault.save({ site: 'greenhouse.io', username: 'a', password: 'b' }), /Open the password vault/);
  assert.throws(() => vault.remove(linkedin.id), /Open the password vault/);
  assert.throws(() => vault.reveal(), /Open the password vault/);
  assert.throws(() => vault.clear(), /Open the password vault/);
  assert.equal(vault.knows('www.linkedin.com', 'jane', 'linked-secret'), true);
  assert.equal(vault.knows('www.linkedin.com', 'jane', 'a new password'), false);

  // It starts locked after a restart, and opens only with its password; too many wrong tries make it wait.
  const again = createVault({ file, safeStorage, now, clock });
  assert.deepEqual([again.locked(), again.password(workday.id)], [true, 'Hunter2!pass']);
  await assert.rejects(again.unlock('Wrong1234'), /not the vault password/);
  for (let i = 0; i < 4; i += 1) await assert.rejects(again.unlock('Wrong1234'), /not the vault password/);
  await assert.rejects(again.unlock('Lock1234'), /Too many wrong tries\. Try again in 30 seconds/);
  time += 30000;
  assert.equal((await again.unlock('Lock1234')).locked, false);
  const added = again.save({ site: 'greenhouse.io', username: 'jane', password: 'green-secret' });

  // Changing it needs the current one; the passwords carry over.
  await assert.rejects(again.setLock({ current: 'Wrong1234', next: 'NewLock99' }), /not the vault password/);
  await again.setLock({ current: 'Lock1234', next: 'NewLock99' });
  const third = createVault({ file, safeStorage, now, clock });
  await assert.rejects(third.unlock('Lock1234'), /not the vault password/);
  await third.unlock('NewLock99');
  assert.deepEqual([third.password(linkedin.id), third.password(added.id)], ['linked-secret', 'green-secret']);

  // Taking it off keeps the passwords under the system's encryption.
  await assert.rejects(third.removeLock('Lock1234'), /not the vault password/);
  assert.equal((await third.removeLock('NewLock99')).lock, false);
  const plain = createVault({ file, safeStorage, now, clock });
  assert.deepEqual([plain.locked(), plain.password(workday.id)], [false, 'Hunter2!pass']);
  assert.ok(!JSON.parse(fs.readFileSync(file, 'utf8')).lock);
});

test('the open vault shows its passwords when asked, and deletes them all at once', async () => {
  const file = vaultFile();
  const vault = createVault({ file, safeStorage: fakeSafeStorage(), now });
  const linkedin = vault.save({ site: 'linkedin.com', username: 'jane', password: 'linked-secret' });
  const workday = vault.save({ site: 'acme.wd5.myworkdayjobs.com', username: 'jane@example.com', password: 'Hunter2!pass' });
  assert.deepEqual(vault.reveal(), { [linkedin.id]: 'linked-secret', [workday.id]: 'Hunter2!pass' });
  assert.ok(!JSON.stringify(vault.list()).includes('linked-secret'), 'the list itself still has no passwords');

  await vault.setLock({ next: 'Lock1234' });
  vault.close();
  assert.throws(() => vault.clear(), /Open the password vault/);
  assert.equal(vault.list().count, 2);
  await vault.unlock('Lock1234');
  assert.deepEqual([vault.clear().count, vault.list().lock], [0, true], 'the vault password stays');
  const after = createVault({ file, safeStorage: fakeSafeStorage(), now });
  assert.deepEqual([after.locked(), after.list().count], [true, 0]);
  assert.ok(!/secret|Hunter2|jane/.test(fs.readFileSync(file, 'utf8')));
});

test('passwords a vault password sealed before 0.20.0 fill once the vault has been opened', async () => {
  // A vault as 0.19 and earlier wrote it: each password sealed with the vault password's key under the system's.
  const safeStorage = fakeSafeStorage();
  const salt = randomBytes(16);
  const key = scryptSync('Lock1234', salt, 32, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const seal = text => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
  };
  const at = now().toISOString();
  const old = (id, site, username, password) => ({ id, site, username, secret: safeStorage.encryptString(seal(password)).toString('base64'), wrapped: true, createdAt: at, updatedAt: at, usedAt: null });
  const file = vaultFile();
  fs.writeFileSync(file, JSON.stringify({ version: 2, entries: [old('a', 'linkedin.com', 'jane', 'linked-secret'), old('b', 'greenhouse.io', 'ana', 'green-secret')],
    lock: { salt: salt.toString('base64'), check: seal('dayjob-vault') } }));

  const vault = createVault({ file, safeStorage, now });
  assert.deepEqual([vault.locked(), vault.fillable()], [true, false]);
  assert.throws(() => vault.password('a'), /Open the password vault once/);
  assert.equal(vault.knows('www.linkedin.com', 'jane', 'anything'), true, 'a saved user name is not offered again while it waits');

  await vault.unlock('Lock1234');
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(stored.entries.every(entry => !entry.wrapped));
  assert.deepEqual(stored.entries.map(entry => safeStorage.decryptString(Buffer.from(entry.secret, 'base64'))), ['linked-secret', 'green-secret']);
  vault.close();
  assert.deepEqual([vault.locked(), vault.fillable(), vault.password('a'), vault.password('b')], [true, true, 'linked-secret', 'green-secret']);
  const restarted = createVault({ file, safeStorage, now });
  assert.deepEqual([restarted.locked(), restarted.password('b')], [true, 'green-secret']);
});

test('a forgotten vault password empties the vault', async () => {
  const file = vaultFile();
  const vault = createVault({ file, safeStorage: fakeSafeStorage(), now });
  vault.save({ site: 'linkedin.com', username: 'jane', password: 'linked-secret' });
  await vault.setLock({ next: 'Lock1234' });
  vault.close();
  assert.deepEqual(vault.reset(), { available: true, lock: false, locked: false, count: 0, entries: [] });
  const after = createVault({ file, safeStorage: fakeSafeStorage(), now });
  assert.deepEqual([after.locked(), after.list().count], [false, 0]);
  assert.ok(!fs.readFileSync(file, 'utf8').includes('secret'));
});

test('a password Dayjob makes up has every kind of character, the asked length and only the allowed symbols', () => {
  assert.deepEqual(NEW_PASSWORD, { min: 8, max: 64, length: 20 });
  const seen = new Set();
  for (let round = 0; round < 200; round += 1) {
    const made = generatePassword();
    seen.add(made);
    assert.equal(made.length, 20);
    assert.match(made, /^[A-Za-z0-9!@#$%^&*]+$/);
    for (const kind of [/[a-z]/, /[A-Z]/, /[0-9]/, /[!@#$%^&*]/]) assert.match(made, kind);
    assert.doesNotMatch(made, /(.)\1\1/, 'no character three times running');
  }
  assert.equal(seen.size, 200, 'never the same twice');
  // A site's own rules: how long, and which symbols (or none).
  for (let round = 0; round < 50; round += 1) {
    assert.match(generatePassword({ length: 12, symbols: '-_' }), /^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])(?=.*[-_])[A-Za-z0-9_-]{12}$/);
    assert.match(generatePassword({ length: 16, symbols: '' }), /^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])[A-Za-z0-9]{16}$/);
    // Letters, digits and spaces are not symbols: what is left of the list is used.
    assert.match(generatePassword({ symbols: 'a1 #' }), /^[A-Za-z0-9#]{20}$/);
  }
  assert.equal(generatePassword({ length: 3 }).length, 8);
  assert.equal(generatePassword({ length: 500 }).length, 64);
  assert.equal(generatePassword({ length: 'many' }).length, 20);
  assert.equal(generatePassword({ length: 10.9 }).length, 10);
});

test('the sign-in of a new account is kept even while the vault is closed, and never over a saved one', async () => {
  const file = vaultFile();
  const safeStorage = fakeSafeStorage();
  const vault = createVault({ file, safeStorage, now });
  const own = vault.save({ site: 'linkedin.com', username: 'Jane@Example.com', password: 'typed-by-hand' });
  await vault.setLock({ next: 'Lock1234' });
  vault.close();

  const made = vault.create({ site: 'https://jobs.example.com/signup', username: ' jane@example.com ', password: 'Made-Up-0n-This-PC!' });
  assert.deepEqual(Object.keys(made).sort(), ['createdAt', 'id', 'made', 'site', 'updatedAt', 'usedAt', 'username']);
  assert.deepEqual([made.site, made.username, made.made], ['jobs.example.com', 'jane@example.com', true]);
  assert.ok(!fs.readFileSync(file, 'utf8').includes('Made-Up-0n-This-PC!'), 'sealed on disk like any other');
  assert.deepEqual([vault.locked(), vault.list().entries, vault.list().count], [true, [], 2], 'the closed vault stays closed and lists nothing');
  assert.equal(vault.password(made.id), 'Made-Up-0n-This-PC!');

  // has: by host (a domain covers its subdomains) and user name, whatever the case of the email.
  assert.equal(vault.has('jobs.example.com', 'JANE@example.com'), made.id);
  assert.equal(vault.has('www.linkedin.com', 'jane@example.com'), own.id);
  assert.equal(vault.has('jobs.example.com', 'someone@example.com'), null);
  assert.equal(vault.has('example.com', 'jane@example.com'), null);

  // A sign-in the vault has is never written over, the user's own or one made earlier,
  assert.throws(() => vault.create({ site: 'linkedin.com', username: 'Jane@Example.com', password: 'Another-0ne!' }), /already has a sign-in/);
  assert.throws(() => vault.create({ site: 'jobs.example.com', username: 'jane@example.com', password: 'Another-0ne!' }), /already has a sign-in/);
  assert.throws(() => vault.create({ site: 'linkedin.com', username: 'Jane@Example.com', password: 'Another-0ne!', again: made.id }), /already has a sign-in/);
  assert.equal(vault.password(own.id), 'typed-by-hand');
  // except the one just made, when the site did not take its first password.
  const redone = vault.create({ site: 'jobs.example.com', username: 'jane@example.com', password: 'Second-Try-22', again: made.id });
  assert.deepEqual([redone.id, redone.made, vault.password(made.id)], [made.id, true, 'Second-Try-22']);
  assert.equal(vault.list().count, 2);

  for (const bad of [{ site: 'not a site', username: 'a', password: 'b' }, { site: 'example.com', username: ' ', password: 'b' }, { site: 'example.com', username: 'a', password: '' },
    { site: 'example.com', username: 'a' }, { site: 'example.com', username: 'a', password: 'x'.repeat(501) }]) assert.throws(() => vault.create(bad), bad.site);

  // It survives a restart and, once the vault is open, is listed as one Dayjob made; the user's own is not.
  const later = createVault({ file, safeStorage, now });
  await later.unlock('Lock1234');
  assert.deepEqual(later.list().entries.map(entry => [entry.site, entry.made === true]), [['jobs.example.com', true], ['linkedin.com', false]]);
  assert.equal(later.password(made.id), 'Second-Try-22');

  // A computer that cannot encrypt keeps none.
  const none = createVault({ file: vaultFile(), safeStorage: fakeSafeStorage(false), now });
  assert.throws(() => none.create({ site: 'example.com', username: 'a', password: 'b' }), /cannot encrypt/);
});

test('the page script for a sign-up form is plain script text with the password quoted', () => {
  assert.match(loginScript('signup'), /\.signup\(\)$/);
  const script = loginScript('setNew', { password: 'a"b</script>\'x' });
  assert.match(script, /\.setNew\(\{"password":"a\\"b<\/script>'x"\}\)$/);
  assert.doesNotThrow(() => new Function(script));
});

test('a portal many employers share is told by its address, and its employer by company=', () => {
  assert.equal(scopeOf('https://career4.successfactors.com/career?company=AcmeCo&career_ns=job_listing'), 'company=acmeco');
  assert.equal(scopeOf('https://career2.successfactors.eu/sfcareer/jobreqcareer?jobId=7&Company=acme_T1'), 'company=acme_t1');
  // An address of the portal that does not name the employer says nothing; nor does any other site's.
  assert.equal(scopeOf('https://career4.successfactors.com/career?_s.crb=abc'), '');
  assert.equal(scopeOf('https://jobs.example.com/apply?company=acme'), '');
  assert.equal(scopeOf('https://notsuccessfactors.com/career?company=acme'), '');
  assert.equal(scopeOf('https://career4.successfactors.com/career?company=' + 'x'.repeat(80)), '');
  assert.equal(scopeOf('https://career4.successfactors.com/career?company=a%20b'), '');
  for (const none of ['', null, 'career4.successfactors.com', 'javascript:alert(1)', 'ftp://career4.successfactors.com/?company=acme']) assert.equal(scopeOf(none), '');
  assert.deepEqual(['career4.successfactors.com', 'www.successfactors.com', 'performancemanager.sapsf.eu', 'example.com', 'successfactors.com.example.org'].map(sharedPortal),
    [true, true, true, false, false]);
});

test('on a shared portal a sign-in belongs to one employer: another employer gets its own beside it', async () => {
  const file = vaultFile();
  const safeStorage = fakeSafeStorage();
  const vault = createVault({ file, safeStorage, now });
  const host = 'career4.successfactors.com';
  // Saved before employers were kept apart: no scope on record.
  const old = vault.save({ site: host, username: 'jane@example.com', password: 'first-employer' });
  assert.equal(old.scope, undefined);

  // That is no account at Acme: one can be made there under the same email, and is kept beside the old one.
  assert.equal(vault.has(host, 'jane@example.com'), old.id);
  assert.equal(vault.has(host, 'jane@example.com', 'company=acme'), null);
  const acme = vault.create({ site: host, username: 'jane@example.com', password: 'Made-For-Acme-1!', scope: 'company=acme' });
  assert.deepEqual([acme.scope, acme.made, vault.list().count], ['company=acme', true, 2]);
  assert.equal(vault.has(host, 'JANE@example.com', 'company=acme'), acme.id);
  assert.equal(vault.has(host, 'jane@example.com', 'company=other'), null);
  assert.throws(() => vault.create({ site: host, username: 'jane@example.com', password: 'Again-1!', scope: 'company=acme' }), /already has a sign-in/);
  assert.deepEqual([vault.password(old.id), vault.password(acme.id)], ['first-employer', 'Made-For-Acme-1!']);

  // At Acme its own sign-in comes first, then the one with no employer on record. Another employer's part is not
  // given Acme's; a page that does not say whose it is gets them all, as before.
  vault.used(old.id);
  assert.deepEqual(vault.forHost(host, 'company=acme').map(entry => entry.id), [acme.id, old.id]);
  assert.deepEqual(vault.forHost(host, 'company=other').map(entry => entry.id), [old.id]);
  assert.deepEqual(vault.forHost(host).map(entry => entry.id).sort(), [acme.id, old.id].sort());
  assert.deepEqual(vault.forHost(host, 'not a scope').map(entry => entry.id).sort(), [acme.id, old.id].sort());

  // A password typed at another employer is kept for that employer; one already known there is not offered again.
  assert.equal(vault.knows(host, 'jane@example.com', 'first-employer', 'company=other'), true);
  assert.equal(vault.knows(host, 'jane@example.com', 'Made-For-Acme-1!', 'company=other'), false);
  const other = vault.save({ site: host, username: 'jane@example.com', password: 'typed-at-other', scope: 'company=other' });
  assert.deepEqual([other.scope, vault.list().count], ['company=other', 3]);
  assert.deepEqual(vault.forHost(host, 'company=other').map(entry => entry.id), [other.id, old.id]);
  // Changed in Settings, a sign-in keeps its employer.
  const edited = vault.save({ id: other.id, site: host, username: 'jane@example.com', password: 'changed-by-hand' });
  assert.deepEqual([edited.id, edited.scope, vault.password(other.id), vault.list().count], [other.id, 'company=other', 'changed-by-hand', 3]);

  // A browser's export names the employer in its address: its sign-in is kept for that employer.
  const imported = vault.importMany([
    { url: 'https://career4.successfactors.com/career?company=Globex&x=1', username: 'jane@example.com', password: 'from-export' },
    { url: 'https://career4.successfactors.com/career?company=acme', username: 'jane@example.com', password: 'Made-For-Acme-1!' },
  ]);
  assert.deepEqual([imported.added, imported.same, imported.updated], [1, 1, 0]);
  assert.equal(vault.password(vault.has(host, 'jane@example.com', 'company=globex')), 'from-export');

  // The scope is kept on disk as it is, and nothing else is: no password, and a scope that is not one is dropped.
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(stored.entries.map(entry => entry.scope || '').sort(), ['', 'company=acme', 'company=globex', 'company=other']);
  assert.ok(!/first-employer|Made-For-Acme|typed-at-other|from-export/.test(fs.readFileSync(file, 'utf8')));
  stored.entries.find(entry => entry.id === acme.id).scope = '<script>';
  fs.writeFileSync(file, JSON.stringify(stored));
  const later = createVault({ file, safeStorage, now });
  assert.equal(later.list().entries.find(entry => entry.id === acme.id).scope, undefined);
  assert.equal(later.list().entries.find(entry => entry.id === other.id).scope, 'company=other');
});
