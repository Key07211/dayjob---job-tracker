import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// 冒烟分组: the built-in browser's smoke runs in families (desktop/main.cjs, smokeBrowser), each alone in a process of
// its own on the build machine (scripts/verify-windows-build.ps1, --smoke-part). Splitting it loses no step: every step
// the one smoke required is required by exactly one family, and set in that family's own steps.
// Line ends as git checks the file out (CRLF on Windows) do not matter.
const source = fs.readFileSync(new URL('../desktop/main.cjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

// What the one browser smoke required before it was split (desktop/main.cjs at 93afaa1).
const REQUIRED_BEFORE = [
  'refusesDayjob', 'opened', 'jobPosting', 'typed', 'selected', 'askedFirst', 'submitted', 'screenshot',
  'autofilled', 'autofillRepeat', 'autoSubmitted', 'autoAllowed', 'vaultEncrypted', 'vaultFilled', 'vaultHidden',
  'vaultSubmitted', 'vaultOffered', 'vaultNoSecrets', 'vaultKept', 'vaultClosed', 'vaultClosedFills', 'vaultOpened',
  'vaultImported', 'autoLoggedIn', 'autoNoted', 'autoGuarded', 'autoRetried', 'autoTwoStep', 'vaultCleared',
  'resumeUploaded', 'resumeOnce', 'fileDialogHeld', 'uploadByChooser', 'transcriptByChooser', 'letterByChooser',
  'uploadByDrop', 'uploadByHand', 'letterByHand', 'uploadCopiesCleared', 'resumeNamedInPieces', 'filledAfterUpload',
  'letterNamedInPieces', 'letterAttached', 'letterSaved', 'assistantOnly', 'assistantSignedIn', 'assistantNoRetry',
  'signupNeedsName', 'signupAsks', 'signupDeclined', 'signupSet', 'signupAgain', 'signupSent', 'signupOnlyNew',
  'sharedRefused', 'linkPressedTwice', 'sharedSignup', 'sharedSignedIn', 'sharedOther', 'forgotNotSent',
  'resetNotTried', 'resetAsks', 'resetAsked', 'resetElsewhere', 'resetOpened', 'resetSet', 'resetKept',
  'resetSignedIn', 'resetNotLogin', 'resetOnlyAssistant', 'googleSameTab', 'googlePopup', 'googleDeclined',
  'googleSignIn', 'googleNoForm', 'googleFrame', 'googleFrameZoomed', 'googleFrameStop', 'googlePassword',
  'googleNotGoogle', 'codeAsks', 'codeTyped', 'codeRow', 'codeOnlyMail', 'assistantAsked', 'assistantDeclined',
  'takeover', 'sendWaitedFor', 'sendStillSending', 'sendWaitsOnHuman', 'runsOwnTabs', 'runsWorkUnseen',
  'runsAskTogether', 'runsAnswered', 'runsEnd', 'dialogRecorded', 'redrawn', 'fieldKinds', 'optionsRead',
  'optionsKept', 'typedIntoList', 'typedSuggests', 'workdayRead', 'workdayTrap', 'workdayLists', 'workdayFading',
  'workdayPrompt', 'workdayFurther', 'workdayNoRow', 'workdayLeft', 'workdayOptions', 'jobsRead', 'jobsUnread',
  'jobsTabGone', 'autoRecorded', 'autoRecordedShown', 'userRecorded', 'askedWhichJob', 'namedRecorded',
  'autoTrackSwitch', 'choiceUnderLabel', 'choiceBesideLabel', 'choiceCovered', 'choiceCheckbox', 'choiceRead',
  'plainFieldTyped', 'codeRefused', 'markedRead', 'markedFilled', 'markedBehindDialog', 'widgetsRead',
  'listSearched', 'pointerShown', 'closestRow', 'clickBrought', 'plainList', 'noSuchRow', 'typeahead',
  'drawnChoices', 'hovered', 'clickedWords', 'pointNeedsShot', 'clickedPoint', 'pointAsksFirst', 'pointDeclined',
  'labelsOnce', 'scrolledClick', 'pointerLeaves', 'boxedRead', 'boxedPicked', 'boxedLong', 'boxedSearched',
  'boxedRanked', 'boxedMiss', 'boxedNotFound', 'boxedMulti', 'boxedOptions', 'boxedAnswers', 'boxedAnswersChecked',
  'boxedTyped', 'boxedWeak', 'boxedFallback', 'boxedAsks', 'boxedConfirm', 'boxedAutofill', 'boxedAutofillRepeat',
  'billWritten', 'planFilled', 'planCheck', 'planLongList', 'planPicture', 'recordPdfs', 'recordByHand',
  'shadowOptions', 'shadowSelect', 'shadowKeyboard', 'shadowClick', 'shadowResume', 'shadowAutofill',
  'shadowPrefillOnly', 'shadowMulti', 'shadowKeysStop', 'coverCookie', 'coverChat', 'coverNotice', 'coverFormKept',
  'coverListClosed', 'coverListCleared', 'coverScroll', 'pageAtLaunch', 'pageDocks', 'wideLaidOut', 'wideOtherSite',
  'wideClicks', 'widePicture', 'wideUnseen', 'wideNarrow', 'roomGrows', 'roomShifts', 'roomInside', 'roomPageSteady',
  'roomStillSteady', 'roomSideSteady', 'roomInsideSteady', 'roomArriveSteady', 'roomPageFrames', 'stopHits',
  'stopMidTool', 'sayWhileBusy', 'stoppedPageStill', 'cardClosesOnStop', 'cardClosesOnSay', 'unreadNotSent',,
];

// Steps that only inform: written to the report, never required. Only what is not a yes or no (the keys Autofill
// filled, a time, what was left); every step that is true or false is required by its family.
const INFORM = [
  'autofillKeys', 'shadowMs', 'boxedAutofillKeys', 'boxedAutofillLeft', 'formRecordTimes', 'recordsReplayTimes', 'runWindowMinimized', 'groupRenderers',
];

import { SMOKE_FAMILIES as FAMILIES, SMOKE_REQUIRED as REQUIRED } from '../desktop/smoke/manifest.cjs';
const browserSmoke = source.slice(source.indexOf('async function smokeBrowser('), source.indexOf('async function smokeUpdate('));
const familySteps = name => {
  const start = browserSmoke.indexOf(`\n  async function ${name}Steps() {\n`);
  assert.ok(start >= 0, `the family ${name} has its steps`);
  return browserSmoke.slice(start, browserSmoke.indexOf('\n  }\n', start));
};
const setIn = text => new Set([...text.matchAll(/steps\.(\w+)\s*=(?!=)/g)].map(match => match[1]));

test('the smoke families are the parts that the required steps are kept by', () => {
  assert.deepEqual(Object.keys(REQUIRED), FAMILIES);
  assert.ok(FAMILIES.every(name => browserSmoke.includes(`${name}: ${name}Steps`)), 'every family runs');
});

test('every step required before the split is required by exactly one family', () => {
  const owners = new Map();
  for (const [family, names] of Object.entries(REQUIRED)) {
    for (const name of names) {
      assert.ok(!owners.has(name), `${name} is required by ${owners.get(name)} and ${family}`);
      owners.set(name, family);
    }
  }
  const lost = REQUIRED_BEFORE.filter(name => !owners.has(name));
  assert.deepEqual(lost, [], 'no step is lost');
});

test('a family requires only steps it sets itself, so that it passes alone', () => {
  for (const family of FAMILIES) {
    const own = setIn(familySteps(family));
    assert.deepEqual(REQUIRED[family].filter(name => !own.has(name)), [], `${family} requires what another family sets`);
  }
});

test('every step the browser smoke sets is required or only informs', () => {
  const required = new Set(Object.values(REQUIRED).flat());
  const loose = [...setIn(browserSmoke)].filter(name => !required.has(name) && !INFORM.includes(name) && !['error', 'ok'].includes(name));
  assert.deepEqual(loose, [], 'a new step goes into its family in SMOKE_REQUIRED');
  assert.deepEqual(INFORM.filter(name => required.has(name)), [], 'a step that only informs is not also required');
});

test('smoke failure reports keep the renderer and popup diagnostics used in CI', () => {
  assert.ok(source.includes('smokeLog.push(`${event.message} (${event.sourceId}:${event.lineNumber})`)'));
  assert.match(source, /JSON\.stringify\(\{ byRun, byHand, clicked: clicked\.page, .*handText, note: clicked\.note/);
  assert.match(source, /JSON\.stringify\(\{ page: clicked\.page, text \}\)/);
  assert.match(source, /content: document\.body\.innerText\.slice\(0, 2000\)/);
  assert.doesNotMatch(source, /delete renderer\.content/);
});
