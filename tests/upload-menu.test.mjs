import { gateTest as test } from './engine-gates.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import autofill from '../desktop/autofill.cjs';
import pageScript from '../desktop/browser-page.cjs';

const { pickSourceItem, pickCloser } = autofill;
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

test('the wider wordings for this computer are taken, and wordings of anything else are not (the review\'s lists)', () => {
  const yes = ['Upload a file', 'Choose files', 'Select files', 'Select a file', 'From computer', 'From device', 'Browse my computer', 'Browse…', 'Local files',
    'Upload from my computer', 'Choose from device', 'Upload document', 'My files', 'File upload', 'Upload a new file', '从本地上传', '本地', 'Add file', 'Add a file',
    'Attach a document', 'Upload file from computer', 'Choose a file from your device', 'This computer', 'Local'];
  for (const words of yes) assert.equal(picked(words), words, words);
  const no = ['Dropbox', 'Google Drive', 'OneDrive', 'Type or Paste Resume', 'Apply With LinkedIn', 'Enter manually', 'Remove file', 'Delete file', 'View file', 'Download file',
    'Replace', 'Add another', 'Select', 'Choose', 'Add', 'Pick', 'Resume', 'Cover letter', 'Upload resume', 'Upload cover letter', 'Files (2)', 'Close', 'Cancel', 'Done', 'Save',
    'Recent files', 'Saved files', 'Previously uploaded', 'File a complaint', 'My documents on Example', 'Device storage', 'Use my profile', 'Add link', 'Select all',
    'Upload later', 'Skip', 'My profile', 'From my profile', 'Use last resume', 'Shared files', 'Cloud files', 'Files on this site', 'Local time',
    'A file from this computer, or one you saved before'];
  for (const words of no) assert.equal(picked(words), null, words);
});

test('a bare Upload or Attach beside the one file field that came is the box\'s own button, not a source', () => {
  const box = ['Cancel', 'Upload'].map(name => item(name));
  assert.equal(pickSourceItem(box), box[1]);
  assert.equal(pickSourceItem(box, { oneField: true }), null);
  assert.equal(pickSourceItem([item('Attach')], { oneField: true }), null);
  // Words that say where the file comes from are still taken beside one field.
  for (const words of ['File', 'Upload a file', 'From my computer', 'Browse']) assert.equal(pickSourceItem([item(words)], { oneField: true })?.name, words, words);
});

test('once a file went in, a menu is shut only by what cannot take it out again', () => {
  const items = ['Dropbox', 'Cancel', 'Done', 'Close'].map(name => item(name));
  // Nothing went in: any way out will do, the first one there.
  assert.equal(pickCloser(items)?.name, 'Cancel');
  // A file went in: only a bare Close or ×, never Cancel, Dismiss, Done, Discard, Remove, Clear, Reset or Back.
  assert.equal(pickCloser(items, { kept: true })?.name, 'Close');
  assert.equal(pickCloser([item('×')], { kept: true })?.name, '×');
  assert.equal(pickCloser([item('icon_close Close')], { kept: true })?.name, 'icon_close Close');
  for (const words of ['Cancel', 'Dismiss', 'Done', 'Discard', 'Remove', 'Clear', 'Reset', 'Back', '取消', 'Close and discard'])
    assert.equal(pickCloser([item(words)], { kept: true }), null, words);
  assert.equal(pickCloser([item('Close', { leaves: true }), item('Close', { disabled: true }), item('Close', { risky: true })]), null);
  assert.equal(pickCloser(null), null);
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
  // After a file went in: shut only the safe ways, and looked at again.
  assert.match(give, /shutMenu\(tab, spot, opened, \{ kept: true \}\)/);
  assert.match(give, /fileShown\(tab, files, 1000\)/);
  // A file that cannot be seen is never followed by a press that could take it out; what stays open is said.
  assert.match(give, /if \(!done\.shown\) \{/);
  assert.match(give, /leftOpen: names/);
  assert.match(browser, /item\?\.leftOpen\)/);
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
