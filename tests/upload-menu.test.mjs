import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import autofill from '../desktop/autofill.cjs';
import pageScript from '../desktop/browser-page.cjs';

const { pickSourceItem } = autofill;
const item = (name, extra = {}) => ({ ref: `e${name.length}`, name, role: 'button', ...extra });
const picked = (...names) => pickSourceItem(names.map(name => (typeof name === 'string' ? item(name) : name)))?.name ?? null;
// Source text as the tests read it: a Windows checkout has CRLF line ends.
const source = file => readFileSync(new URL(`../desktop/${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('the menu item for a file from this computer is told by the whole of its words', () => {
  const yes = ['File', 'Files', 'Upload', 'Upload file', 'Upload files', 'Browse', 'Browse files', 'Choose file', 'Select file', 'Attach', 'Attach file',
    'Computer', 'My computer', 'My device', 'This device', 'Device', 'Local file', 'From my computer', 'From your computer', 'From this computer',
    'From my device', 'From your device', 'From this device', 'Upload from computer', 'Upload from device', '本地文件', '本地上传', '从电脑上传', '我的电脑',
    '上传文件', '选择文件'];
  for (const words of yes) assert.equal(picked(words), words, words);
  // Case, spaces, an icon's words and a trailing "…" do not matter.
  for (const words of ['FILE', '  my   Computer ', 'Browse files…', 'Choose file...', 'upload_file File', 'cloud_upload Upload from device', 'Local File'])
    assert.equal(picked(words), words, words);
});

test('an item that names another source or another way is never taken', () => {
  const never = ['Dropbox', 'Google Drive', 'Drive', 'OneDrive', 'Box', 'iCloud', 'LinkedIn', 'Indeed', 'URL', 'Link', 'Web', 'Camera', 'Photo', 'Scan',
    'Paste', 'Type', 'Write', '粘贴', '网盘', '链接', 'Type or Paste Resume', 'Apply With LinkedIn', 'Upload from Dropbox', 'File from Google Drive',
    'Upload from URL', 'Take a photo', 'Files from OneDrive', 'Upload from my Box', 'Import from LinkedIn', 'Write it here', 'Paste resume text'];
  for (const words of never) assert.equal(picked(words), null, words);
  // Nor a link that leaves the page, a control that sends or deletes, or one that is switched off.
  assert.equal(picked(item('File', { leaves: true })), null);
  assert.equal(picked(item('File', { risky: true })), null);
  assert.equal(picked(item('File', { disabled: true })), null);
});

test('the item is picked beside the other sources, and never guessed between two', () => {
  // The menu of the form that started this (an applicant tracking system many employers share).
  assert.equal(picked('Dropbox', 'File', 'Type or Paste Resume', 'Close', 'Apply With LinkedIn'), 'File');
  assert.equal(picked('Upload from Dropbox'), null);
  assert.equal(picked('My computer', 'Browse'), null);
  assert.equal(picked('Files (2)'), null);
  assert.equal(picked(`From my computer ${'and more words '.repeat(2)}`), null);
  assert.equal(picked('A file from this computer, or one you saved before'), null);
  assert.equal(picked('Dropbox', 'Type or Paste Resume', 'Close'), null);
  assert.equal(picked(), null);
  assert.equal(pickSourceItem(null), null);
});

test('the browser follows an upload button that opens a menu one step deeper, and leaves the page as found', () => {
  for (const method of ['menuBefore(', 'menuAfter(', 'menuState(', 'menuField(']) assert.ok(pageScript.PAGE_SOURCE.includes(method), method);
  const browser = source('browser.cjs');
  const give = browser.slice(browser.indexOf('async function giveFile('), browser.indexOf('// 上传成绩单.'));
  // (a) the item for this computer, pressed with the chooser held; (b) the one file field that came; then the menu shut.
  assert.match(give, /pickSourceItem\(/);
  assert.match(give, /via: 'field'/);
  assert.match(give, /DOM\.setFileInputFiles/);
  assert.match(give, /shutMenu\(/);
  // Two file fields that came are never chosen between.
  assert.match(give, /fields\.length === 1/);
  // The by-hand words name both presses.
  assert.match(browser, /then “\$\{outcome\.item\}”/);
  // How it went is worded for whoever asked.
  assert.ok(browser.includes("field: 'the file field the page\\'s own upload button showed'"));
});

test('no function of the browser is declared twice in one scope (a second one silently replaces the first)', () => {
  for (const file of ['browser.cjs', 'browser-page.cjs', 'autofill.cjs']) {
    const names = [...source(file).matchAll(/^ {2}(?:async )?function ([A-Za-z0-9_$]+)\(/gm)].map(match => match[1]);
    const twice = names.filter((name, at) => names.indexOf(name) !== at);
    assert.deepEqual(twice, [], `${file}: ${twice.join(', ')}`);
  }
});
