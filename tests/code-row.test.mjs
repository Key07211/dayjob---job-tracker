import { gateTest as test } from './engine-gates.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import codeModule from '../desktop/page-code.cjs';
import pageScript from '../desktop/browser-page.cjs';
import loginModule from '../desktop/login.cjs';

const { madeForOne, runsOf, rowOf, oneBox } = codeModule.installCode();
const source = file => readFileSync(new URL(`../desktop/${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
// A box as the page describes it: 40 px wide boxes 8 px apart on one line, 16 px font (room for about 3.6 characters
// once its padding is taken off), no maxlength, no words.
const box = (index, more = {}) => {
  const width = more.width ?? 40;
  return { said: '', keys: '', maxLength: -1, left: 100 + index * (width + 8), top: 200, width, height: 44, chars: 3.6, ...more };
};
const row = (count, more = () => ({})) => Array.from({ length: count }, (_, index) => box(index, more(index)));
const isRow = (boxes, around = '') => runsOf(boxes).some(run => rowOf(run, around));
const VERIFY = 'Verify your email. We sent a 6-digit code to your email.';
const SIX = ['one', 'two', 'three', 'four', 'five', 'six'];

test('rows for a code are seen by more than their maxlength', () => {
  // maxlength 1 (the wrappers and the form, if any, are the page side's to see: no holder is asked for here).
  assert.ok(isRow(row(6, () => ({ maxLength: 1, width: 150, chars: 16 })), VERIFY));
  // No maxlength, but labels that count them; the words about a code only on the boxes.
  assert.ok(isRow(row(6, index => ({ said: `Enter verification code digit ${index + 1} of six.`, width: 56, chars: 5 }))));
  // Names in code that count them.
  assert.ok(isRow(row(6, index => ({ keys: `otp-${index}`, width: 56, chars: 5 })), VERIFY));
  assert.ok(isRow(row(6, index => ({ keys: `code[${index}]`, width: 56, chars: 5 })), VERIFY));
  // Narrow boxes alike, the words only in their aria-labels.
  assert.ok(isRow(row(6, index => ({ said: `Verification code ${SIX[index]}` }))));
  // Four and eight.
  assert.ok(isRow(row(4), VERIFY));
  assert.ok(isRow(row(8), VERIFY));
  // A row wider than the page, its last boxes on the next line.
  const wrapped = row(6, () => ({ maxLength: 1, width: 150, chars: 16 })).map((item, index) => (index < 4 ? item : { ...item, left: 100 + (index - 4) * 158, top: 250 }));
  assert.ok(isRow(wrapped, VERIFY));
});

test('boxes in a row that are not for a code are never taken for one', () => {
  // A date of birth and a phone number in three boxes: three is not a row.
  assert.ok(!isRow(row(3, () => ({ maxLength: 2 })), VERIFY));
  assert.ok(!isRow(row(3, index => ({ said: ['Month', 'Day', 'Year'][index] })), VERIFY));
  // A card number in four boxes of four.
  assert.ok(!isRow(row(4, () => ({ maxLength: 4, width: 72, chars: 7 })), 'Card number. Verify your card.'));
  // Four narrow boxes that speak of no code; a row of nine.
  assert.ok(!isRow(row(4), 'Rate us from one to four'));
  assert.ok(!isRow(row(9), VERIFY));
  // Boxes that say what else they are (a promo code, a phone, a date), even beside a page about verifying.
  assert.ok(!isRow(row(5, () => ({ said: 'Promo code' })), VERIFY));
  assert.ok(!isRow(row(4, index => ({ keys: `phone-${index}` })), VERIFY));
  assert.ok(!isRow(row(8, index => ({ said: `Date digit ${index + 1}` })), VERIFY));
  // Wide boxes that say nothing of one character.
  assert.ok(!isRow(row(6, () => ({ width: 150, chars: 16 })), VERIFY));
  // Boxes of different sizes, or far apart, are not a row.
  assert.ok(!isRow(row(6, index => ({ width: 40 + index * 12 })), VERIFY));
  assert.ok(!isRow(row(6, index => ({ left: 100 + index * 300 })), VERIFY));
  // A code by text message is still a row (codebox then says not-mail).
  assert.ok(isRow(row(6), 'We sent a text message with a 6-digit code to your phone. Verify it.'));
});

test('a box of a row is never the one box, and the one box is told as before', () => {
  assert.equal(madeForOne(box(0, { maxLength: 1, width: 150, chars: 16 })), true);
  assert.equal(madeForOne(box(0, { said: 'Enter verification code digit 1 of six.', width: 56, chars: 5 })), true);
  assert.equal(madeForOne(box(0, { maxLength: 6, said: 'Verification code' })), false);
  for (const item of [box(0, { maxLength: 1, said: 'Verification code' }), box(0, { said: 'Enter verification code digit 1 of six.' })])
    assert.equal(oneBox(item, VERIFY), false, item.said);
  // One wide box, as before: its words, a one-time-code hint, a box that only says "code" on a page about verifying.
  const wide = more => box(0, { width: 300, chars: 30, ...more });
  assert.equal(oneBox(wide({ said: 'Verification code', maxLength: 6 }), ''), true);
  assert.equal(oneBox(wide({ code: true }), ''), true);
  assert.equal(oneBox(wide({ said: 'Code' }), VERIFY), true);
  assert.equal(oneBox(wide({ said: 'Code' }), 'Your order'), false);
  assert.equal(oneBox(wide({ said: 'Promo code' }), VERIFY), false);
  assert.equal(oneBox(wide({ said: 'Email', email: true }), VERIFY), false);
  // For "secret" the hint is set aside: an ordinary box a site marked one-time-code stays one Claude can type in.
  assert.equal(oneBox(wide({ said: 'LinkedIn profile', keys: 'linkedin', code: false }), 'Application questions'), false);
  assert.equal(oneBox(wide({ said: 'Verification code', keys: 'otp', code: false }), 'Application questions'), true);
});

test('the browser types a code key by key, reads it back, and calls a code box secret', () => {
  const browser = source('browser.cjs');
  const fill = browser.slice(browser.indexOf('async codefill('), browser.indexOf('// A cover letter the assistant wrote'));
  assert.match(fill, /keys\(contents, part\)/);
  assert.match(fill, /'codeCheck'/);
  assert.match(fill, /'codeEmpty'/);
  assert.match(fill, /'not-taken'/);
  // The code is never set into a box by the page script, and never said back.
  assert.doesNotMatch(source('login.cjs'), /function setCode/);
  assert.doesNotMatch(fill, /code: code|\.\.\.\{ code \}|code\b(?=[,}]\s*\))/);
  const box = browser.slice(browser.indexOf('async codebox('), browser.indexOf('// codefill:'));
  assert.match(box, /'codeSent'/);
  assert.match(box, /CODE_WAIT/);
  // The page script and the vault's script carry the same rule.
  assert.ok(pageScript.PAGE_SOURCE.includes('function rowOf('));
  assert.match(loginModule.loginScript('codeHold', { length: 6, digits: true }), /function rowOf\(/);
  assert.match(source('browser-page.cjs'), /return codeBox\(element\);/);
  assert.match(source('browser-page.cjs'), /codes\.find\(inputs, \{ upOf, usable, hints: false \}\)/);
  // The tool says not-taken in both languages.
  const tools = readFileSync(new URL('../server/assistant/tools.mjs', import.meta.url), 'utf8');
  assert.match(tools, /'not-taken': \[/);
});

test('boxes that each name something else, and boxes that say what else they are for, are not a code', () => {
  // Hours per weekday: seven narrow number boxes, each named for its day, in a form that says "I verify that ...".
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  assert.ok(!isRow(row(7, index => ({ said: days[index], width: 28, chars: 2.5 })), 'I verify that the information above is true.'));
  // Scores or sizes, each its own name.
  assert.ok(!isRow(row(5, index => ({ said: ['Math', 'Reading', 'Writing', 'Science', 'Art'][index] })), VERIFY));
  // The same counting words in other places still say the same thing.
  assert.ok(isRow(row(6, index => ({ said: `第 ${index + 1} 位验证码` }))));
  assert.ok(isRow(row(6, index => ({ said: index % 2 ? '' : `Digit ${index + 1}` })), VERIFY));
  // Wider boxes that count themselves (64 px, a small font).
  assert.ok(isRow(row(6, index => ({ said: `Digit ${index + 1}`, width: 64, chars: 7.3 })), VERIFY));
  // One box: "verify" alone is not a code; a box for an address, a password, a name or a phone is not one either,
  // unless its words also say code.
  const wide = more => box(0, { width: 300, chars: 30, ...more });
  for (const said of ['Verify email address', 'Confirm email', 'Verify your password', 'Verify phone number', 'Verification'])
    assert.equal(oneBox(wide({ said }), VERIFY), false, said);
  // A one-time-code hint always counts for the box Dayjob types the code in (not for "secret": see browser-page.cjs).
  assert.equal(oneBox(wide({ said: 'Enter the code we sent to your email', code: true }), ''), true);
  for (const said of ['Email verification code', 'Verification code', 'One-time passcode', 'Security code', '邮箱验证码'])
    assert.equal(oneBox(wide({ said, code: false }), ''), true, said);
  // The words around are asked for only when a box says no more than "code".
  let asked = 0;
  const around = () => { asked += 1; return VERIFY; };
  assert.equal(oneBox(wide({ said: 'First name' }), around), false);
  assert.equal(oneBox(wide({ said: 'Verification code' }), around), true);
  assert.equal(asked, 0);
  assert.equal(oneBox(wide({ said: 'Code' }), around), true);
  assert.equal(asked, 1);
});

test('a page that moves on by itself is told apart from one that did not keep the code', () => {
  const browser = source('browser.cjs');
  const fill = browser.slice(browser.indexOf('async codefill('), browser.indexOf('// A cover letter the assistant wrote'));
  assert.match(fill, /check\?\.gone\) return said\('went-on'\)/);
  assert.match(fill, /backspace\(contents\)/);
  assert.match(fill, /'not-cleared'/);
  assert.doesNotMatch(fill, /said\('no-field'\)(?![^\n]*hold)/);
  const login = source('login.cjs');
  assert.match(login, /gone: boxes\.length === 0/);
  assert.match(login, /plainCode\(boxes\.map\(box => box\.value\)\.join\(''\)\) === plainCode\(value\)/);
  const tools = readFileSync(new URL('../server/assistant/tools.mjs', import.meta.url), 'utf8');
  assert.match(tools, /'went-on': \[/);
  assert.match(tools, /'not-cleared': \[/);
});

test('near words must say code; "verify" alone, or words elsewhere in the form, are not enough', () => {
  // A table of hours: narrow boxes with no words of their own, after "Please verify the hours ...".
  assert.ok(!isRow(row(7, () => ({ width: 28, chars: 2.5 })), 'Please verify the hours you can work each day. Mon Tue Wed Thu Fri Sat Sun'));
  assert.ok(!isRow(row(6), 'We sent a message to your email address.'));
  assert.ok(isRow(row(6), 'Enter the code we sent to your email address.'));
  assert.ok(isRow(row(6), 'Enter your verification code'));
  assert.ok(isRow(row(6, index => ({ said: `Code digit ${index + 1}` })), ''));
  const wide = more => box(0, { width: 300, chars: 30, ...more });
  // "Job code" with "I verify that ..." near it is no code box; "Code" after "Enter the code we sent" is one.
  assert.equal(oneBox(wide({ said: 'Job code' }), 'I verify that the information above is true.'), false);
  assert.equal(oneBox(wide({ said: 'Code' }), 'Enter the code we sent to your email.'), true);
  assert.equal(oneBox(wide({ said: 'PIN' }), 'Please verify the hours you can work.'), false);
  // A box whose own words say email and code is the code's; "Verify email address" stays out.
  assert.equal(oneBox(wide({ said: 'Enter the code we sent to your email' }), 'We sent a message to your email address.'), true);
  assert.equal(oneBox(wide({ said: 'Verify email address' }), 'We sent a message to your email address.'), false);
});

test('"code" counts only when the word before it is no other kind of code, and a box by its words comes before a hinted one', () => {
  const { plainCode } = codeModule.installCode();
  for (const said of ['Code', 'Enter code', 'Enter the code we sent to your email', '6-digit code', 'Your code', 'PIN', 'Code digit 1', 'Email code', 'Activation code', 'Reset code', 'We sent you an email. Code'])
    assert.equal(plainCode(said), true, said);
  for (const said of ['Job code', 'Program code', 'Employer code', 'School code character 1', 'Department code', 'Course code', 'Tax code', 'Sort code', 'Company code', 'Product code', 'Please confirm your details below. Program code'])
    assert.equal(plainCode(said), false, said);
  const wide = more => box(0, { width: 300, chars: 30, ...more });
  assert.equal(oneBox(wide({ said: 'Program code' }), 'Please confirm your details below.'), false);
  assert.equal(oneBox(wide({ said: 'Employer code' }), 'Employment verification'), false);
  assert.equal(oneBox(wide({ said: 'Enter code' }), 'We sent a 6-digit code to your email.'), true);
  // A row of boxes that each say "School code character N", with nothing about sending: no code.
  assert.ok(!isRow(row(6, index => ({ said: `School code character ${index + 1}`, maxLength: 1 })), 'Your school'));
  assert.ok(isRow(row(6, index => ({ said: `Code digit ${index + 1}` })), ''));
  // In find, a box that says code comes before a box that only has the hint (see the smoke step codeHintNotFirst).
  const page = source('page-code.cjs');
  assert.match(page, /free\.find\(box => oneBox\(\{ \.\.\.box, code: false \}, near\(box\)\)\)\n\s*\|\| \(hints \? free\.find\(box => box\.code && !misHinted\(box\.said\)/);
});

test('a hinted box that speaks of the code sent is no mis-hint; a name and id joined by a dot name another code', () => {
  const { plainCode, misHinted } = codeModule.installCode();
  // G: the words of a box marked one-time-code that say it is for something else, unless they speak of the code sent.
  assert.equal(misHinted('LinkedIn profile'), true);
  assert.equal(misHinted('Portfolio URL'), true);
  assert.equal(misHinted('Enter the 6 digits we sent to your email'), false);
  assert.equal(misHinted('Enter the 6 digits we sent to your email address'), false);
  assert.equal(misHinted('Code sent to your mobile'), false);
  // H: in a name or an id, the word before "code" names it whatever joins them; in words, only a stop and a space part them.
  assert.equal(plainCode('program.code program:code', { keys: true }), false);
  assert.equal(plainCode('otp.code otp:code', { keys: true }), true);
  assert.equal(plainCode('code', { keys: true }), true);
  assert.equal(plainCode('Program.code'), false);
  assert.equal(plainCode('We sent you an email. Code'), true);
  const wide = more => box(0, { width: 300, chars: 30, ...more });
  assert.equal(oneBox(wide({ said: 'Program', keys: 'program.code program:code' }), 'Please confirm your details below.'), false);
});
