import { samePostingUrl } from '../jobs/posting-url.mjs';
export { samePostingUrl };
import { wentToSignIn } from '../jobs/close-check.mjs';

// Two HTTP failures or one explicit withdrawal from the job's own page.
//
// A sign is
// - the job's page answered 404 or 410, or
// - the page's headline says the job is closed, filled, removed or not found, and the page shows no enabled way to
//   apply. The headline is the page's title, its headings, alerts and status lines, and the start of its main text
//   up to the description (browser-page.cjs headline): never the description itself, which may say anything.
//   Only what is so now or was: never a date to come ("closes on", "apply by").
// Never a sign: a tab that is empty or did not load, a sign-in page, a check that the visitor is a person, 403, 429,
// 5xx, "access denied".
const GONE_WORDS = [
  /\b(this |the )?(job|position|posting|role|vacancy|opening|requisition|listing|opportunity)( posting| listing| ad)?( you('re| are) looking for)? (is|was|has been) (now |permanently )?(closed|filled|removed|withdrawn|deleted|taken down|expired|archived|no longer (available|active|open|accepting applications|listed|posted))\b/i,
  /\b(is|are) no longer accepting (applications|applicants|candidates)\b/i,
  /\bno longer accepting (applications|applicants|candidates)\b/i,
  /\b(job|position|posting|role|vacancy|listing|opportunity) (is |was )?no longer (available|active|open|exists?|listed)\b/i,
  /\b(this |the )?(job|position|posting|listing|vacancy|requisition|opportunity) (has )?expired\b/i,
  /\b(job|position|posting|page|listing|requisition|opportunity) (was )?not found\b/i,
  /\b(posting|job|listing) has been (removed|taken down|deleted|closed|filled)\b/i,
  /\b(applications?|hiring) (is |are |has |have )?(now )?closed\b/i,
  /\bwe('re| are) no longer (hiring|recruiting) for this\b/i,
  /(?:职位|岗位|招聘信息)(?:已(?:经)?(?:关闭|下线|下架|撤下|过期|失效|删除|撤销|招满|停止招聘)|不存在|停止招聘)|已停止招聘|^停止招聘$|^已(?:撤下|下线)$|招聘已结束|已结束招聘|不再接受(?:申请|投递)/,
];
// A short generic notice must stand alone, not refer to a feature or a session.
const BARE = /^(?:(?:oops|sorry)[,!: ]+)?no longer (?:available|active|open)[.!]?$/i;
// Words about a date to come: the job is open until then, so the sentence they stand in is no sign.
const NOT_WITHDRAWN = /\b(?:if|unless|once|when|another|other|previous|might|may|could)\b|如果|若|其他|另一个|尚未|即将|将于|预计|可能|尚在/i;
const FUTURE = /\b(closes|closing|will close|will be closed|close[sd]? on|apply by|deadline|until|after|expires on|will expire|expiring)\b|截止|之前申请/i;
// What a page that is no job page at all says: a sign-in, a person check, refused access.
const NOT_A_SIGN = /\b(access denied|access restricted|request blocked|forbidden|too many requests|rate limit|unusual traffic|sign[ _-]?in|log[ _-]?in|just a moment|security check|verify (?:that )?you are (?:a )?human|verify your (?:identity|email|account)|verification (?:code|step|required)|are you a robot|captcha|unauthori[sz]ed|session (has )?expired|server error|bad gateway|service unavailable)\b|请登录|登录后|请先登录|需要登录|访问被拒绝|请求过于频繁|人机验证|身份验证|输入验证码/i;

// pageFacts also runs on unreadable tabs. Their status may belong to a previous document.
export function blockedPage(fact) {
  if (!fact || fact.read === false || fact.loading || fact.stuck || fact.human || fact.gate) return true;
  const url = String(fact.url || '');
  return !/^https?:/i.test(url) || wentToSignIn('about:blank', url) ||
    NOT_A_SIGN.test(fact.title || '') || NOT_A_SIGN.test(fact.headline || '');
}

// The phrase of a headline that says the job is gone, or ''. Each sentence by itself: one that names a date to come
// says nothing.
export function goneWords(text) {
  for (const sentence of String(text || '').split(/(?<=[.!?。！？])\s*|\n+/)) {
    const line = sentence.trim();
    if (!line || line.length > 400 || FUTURE.test(line)) continue;
    for (const pattern of GONE_WORDS) {
      const found = pattern.exec(line);
      if (found && !NOT_WITHDRAWN.test(line.slice(0, found.index + found[0].length)) && !/[?？]/.test(line)) return found[0].trim();
    }
    const bare = BARE.exec(line);
    if (bare) return bare[0].trim();
  }
  return '';
}

// fact (one page, browser.cjs runPages): { url, status (the main frame's HTTP status, 0 when none), requested (the
// address asked for, when known), title, headline, applyOpen (an enabled control that applies), human (a check that
// the visitor is a person), gate (a password field: a sign-in), loading }.
// -> { kind: 'status' | 'words', why } or null.
export function goneSign(fact) {
  if (blockedPage(fact) || (fact.requested && !samePostingUrl(fact.requested, fact.url))) return null;
  // A page that still shows an enabled way to apply is live, whatever it answered (some sites serve every page
  // through their not-found page).
  if (fact.applyOpen) return null;
  const status = Number(fact.status) || 0;
  if (status === 404 || status === 410) {
    return { kind: 'status', why: `The job's page answered ${status}.` };
  }
  if (status && (status < 200 || status >= 300)) return null;
  const headline = [fact.title, fact.headline].filter(Boolean).join('\n');
  const words = goneWords(headline);
  return words ? { kind: 'words', why: `The page says: "${words.slice(0, 120)}".` } : null;
}

export function ownPages(facts, posting) {
  const requested = posting?.applyUrl || posting?.jobUrl;
  return (facts || []).filter(fact => samePostingUrl(fact.url, requested) &&
    (!fact.requested || samePostingUrl(fact.requested, requested)));
}
// The first sign among the application's own pages, or null.
export function goneOn(facts, posting) {
  for (const fact of ownPages(facts, posting)) {
    const sign = goneSign({ requested: posting?.applyUrl || posting?.jobUrl || '', ...fact });
    if (sign) return sign;
  }
  return null;
}
