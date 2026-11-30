import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { installOverlays, OVERLAYS_SOURCE } = require('../desktop/page-overlays.cjs');
// The words it goes by need no page.
const overlays = installOverlays();

test('a cookie banner is answered no where it can be: reject, then close, then OK, and Accept only when alone', () => {
  const { consentButton } = overlays;
  assert.equal(consentButton(['Accept all', 'Reject all', 'Cookie settings']), 1);
  assert.equal(consentButton(['Allow all cookies', 'Use necessary cookies only']), 1);
  assert.equal(consentButton(['Accept', 'Only essential cookies']), 1);
  assert.equal(consentButton(['I agree', 'Decline']), 1);
  assert.equal(consentButton(['同意', '拒绝']), 1);
  assert.equal(consentButton(['接受全部', '仅必要 Cookie']), 1);
  // No way to say no: the one that closes it, then the one that only acknowledges it.
  assert.equal(consentButton(['Accept all', 'Manage preferences', '×']), 2);
  assert.equal(consentButton(['Accept all', 'Close']), 1);
  assert.equal(consentButton(['Accept all', 'Got it']), 1);
  assert.equal(consentButton(['知道了']), 0);
  // "Accept" only when it is the only button there is.
  assert.equal(consentButton(['Accept all cookies']), 0);
  assert.equal(consentButton(['Accept all', 'Cookie settings']), -1);
  assert.equal(consentButton([]), -1);
});

test('a notice is left by its plain way out, never by a button that does something', () => {
  const { exitButton, chatCloses, aboutConsent } = overlays;
  assert.equal(exitButton(['Turn on alerts', 'Not now']), 1);
  assert.equal(exitButton(['Sign up', 'No thanks']), 1);
  assert.equal(exitButton(['Continue', 'Maybe later']), 1);
  assert.equal(exitButton(['Upgrade', 'Skip']), 1);
  assert.equal(exitButton(['开启提醒', '稍后']), 1);
  assert.equal(exitButton(['开启提醒', '不用了']), 1);
  assert.equal(exitButton(['Go', '×']), 1);
  // A close button named only by its label.
  assert.equal(exitButton(['Go', 'Close dialog']), 1);
  // Nothing that only leaves: none is pressed.
  assert.equal(exitButton(['Turn on alerts', 'Sign up now']), -1);
  assert.equal(exitButton(['Close my account']), -1);
  // A chat box's own close or minimise button.
  for (const label of ['Close', 'Minimize', 'Minimise chat', 'Hide the messenger', '关闭', '最小化']) assert.ok(chatCloses(label), label);
  assert.equal(chatCloses('Send a message'), false);
  // What a banner says about cookies, in either language.
  assert.ok(aboutConsent('We use cookies to make this site work.'));
  assert.ok(aboutConsent('Your privacy choices'));
  assert.ok(aboutConsent('本网站使用 Cookie'));
  assert.equal(aboutConsent('Get alerts for jobs like this?'), false);
  // A hiring site's own question about the applicant's data is not a cookie banner, and no notice to close.
  assert.equal(aboutConsent('I consent to the processing of my personal data.'), false);
  assert.equal(aboutConsent('Candidate privacy notice: we use cookies and store your application.'), false);
  assert.equal(aboutConsent('应聘者隐私声明：本网站使用 Cookie'), false);
  assert.equal(overlays.asksDecision(['Decline', 'I agree']), true);
  assert.equal(overlays.asksDecision(['同意', '×']), true);
  assert.equal(overlays.asksDecision(['Turn on alerts', 'Not now']), false);
});

test('the page reader carries what clears a cover, and knows the consent tools and chat boxes by their boxes', () => {
  const { PAGE_SOURCE } = require('../desktop/browser-page.cjs');
  assert.ok(PAGE_SOURCE.includes(OVERLAYS_SOURCE), 'the overlay helper is in the page script');
  assert.doesNotThrow(() => new Function(`return ${PAGE_SOURCE}`));
  for (const method of ['cover({ ref, tried', 'unhide()', 'letGo()']) assert.ok(PAGE_SOURCE.includes(method), method);
  for (const known of ['#onetrust-consent-sdk', '#CybotCookiebotDialog', '#truste-consent-track', '.osano-cm-window', '#didomi-host', '#usercentrics-root', '#qc-cmp2-container']) {
    assert.ok(overlays.KNOWN_CONSENT.includes(known), known);
  }
  for (const known of ['#intercom-container', '#drift-widget-container', 'iframe#webWidget', '#hubspot-messages-iframe-container', '#chat-widget-container', '#olark-wrapper', '.tawk-min-container', '#paradox-widget']) {
    assert.ok(overlays.KNOWN_CHAT.includes(known), known);
  }
  // A box the page cut away is checked for the point, not only the boxes that scroll.
  assert.match(OVERLAYS_SOURCE, /overflowX === 'visible' && style\.overflowY === 'visible'/);
});
