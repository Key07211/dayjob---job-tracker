// The signs of a page or a control that is the user's alone, each kept in one place: a check that the visitor is a
// person, a single sign-on of a school or a company, an assessment, and a payment. 申请页面记录 never records such a
// page (form-records.cjs); the Dayjob browser never looks into a human check's frame (browser.cjs); and an
// application a schedule sends (定时投递) ends as "needs you" the moment it meets one of them (browser.cjs, agent).
// A site's own sign-in page (Workday and the like) is none of them: it is the site's, not a school's or a company's.

// A page of another site inside the page that is such a check.
const HUMAN_FRAMES = [[/^https:\/\/challenges\.cloudflare\.com\//i, 'Cloudflare Turnstile'], [/^https:\/\/(www\.)?(google\.com|recaptcha\.net)\/recaptcha\//i, 'reCAPTCHA'],
  [/^https:\/\/([a-z0-9-]+\.)?hcaptcha\.com\//i, 'hCaptcha'], [/^https:\/\/([a-z0-9-]+\.)?(arkoselabs|funcaptcha)\.com\//i, 'Arkose']];
// The words on a control that is such a check, drawn by the page itself ("I'm not a robot", "Verify you are human").
const HUMAN_WORDS = /captcha|turnstile|not a robot|i.?m (a )?human|are you (a )?human|verify (that )?you(.?re| are) (a )?human|human verification|prove (that )?you.?re (a )?human|人机验证|我不是机器人|验证您是真人/i;

// Single sign-on: the school's or the company's own sign-in.
const SSO_HOST = /(^|\.)(okta|oktapreview|onelogin|auth0|duosecurity|pingidentity|pingone)\.(com|net|io)$|^login\.microsoftonline\.com$|^login\.live\.com$|^(sso|idp|adfs|login\.sso)\./i;
const SSO_PATH = /\/(adfs|saml2?|idp|shibboleth|oauth2?\/authorize)(\/|$)|\/cas\/login/i;

// An assessment or a test: the services that hold them, and the words their pages are titled with. (A job's own
// title may hold "assessment", as in "Risk Assessment Analyst": only these phrases count.)
const ASSESSMENT_HOST = /(^|\.)(hackerrank|codility|codesignal|testgorilla|pymetrics|hirevue|harver|shl|criteriacorp|mettl|testdome|coderbyte|karat|vervoe|imocha|plum|cappfinity|arctic-shores|sova)\.(com|io|co|io\.com|co\.uk)$/i;
const ASSESSMENT_WORDS = /online assessment|coding (test|challenge|assessment)|aptitude test|personality (test|assessment|questionnaire)|cognitive (test|assessment)|game.?based assessment|video interview|skills? (test|assessment)|在线测评|笔试|性格测试/i;

// A payment: a checkout page, or a payment service's.
const PAYMENT_PATH = /\/(checkout|payment|billing|pay)(\/|$)/i;
const PAYMENT_HOST = /(^|\.)(checkout\.stripe\.com|paypal\.com|pay\.google\.com|squareup\.com|checkout\.com|braintreegateway\.com|adyen\.com)$/i;

const partsOf = address => {
  try { const url = new URL(address); return { host: url.hostname.toLowerCase(), path: url.pathname }; } catch { return { host: '', path: '' }; }
};
const isSso = address => { const { host, path } = partsOf(address); return SSO_HOST.test(host) || SSO_PATH.test(path); };
const isPayment = address => { const { host, path } = partsOf(address); return PAYMENT_HOST.test(host) || PAYMENT_PATH.test(path); };
const isAssessment = (address, title = '') => ASSESSMENT_HOST.test(partsOf(address).host) || ASSESSMENT_WORDS.test(String(title || ''));
const humanFrame = address => HUMAN_FRAMES.find(([pattern]) => pattern.test(String(address || '')))?.[1] || '';
const humanWords = text => HUMAN_WORDS.test(String(text || ''));

// What stops an application a schedule sends, for a page (its address and title): 'sso', 'assessment', 'payment',
// or '' when nothing does.
function stopSign({ url = '', title = '' } = {}) {
  if (isSso(url)) return 'sso';
  if (isPayment(url)) return 'payment';
  if (isAssessment(url, title)) return 'assessment';
  return '';
}

module.exports = { HUMAN_FRAMES, HUMAN_WORDS, SSO_HOST, SSO_PATH, ASSESSMENT_HOST, ASSESSMENT_WORDS, PAYMENT_PATH, PAYMENT_HOST, isSso, isPayment, isAssessment, humanFrame, humanWords, stopSign };
