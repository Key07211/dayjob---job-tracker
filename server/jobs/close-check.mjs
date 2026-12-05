// What a check can learn about whether a posting is still open, by where it is listed:
//   'sure'  the site says open or closed (LinkedIn and Indeed job pages; Greenhouse, Lever and Ashby boards)
//   'gone'  only a page that is gone (404 or 410) says closed; anything else says nothing
//   'none'  the page is behind a sign-in, so nothing can be learned without one: not asked at all ("无法自动确认")
export const SURE_SITES = ['linkedin', 'indeed', 'greenhouse', 'lever', 'ashby'];
const SIGNED_IN_SITES = ['handshake'];
const SIGNED_IN_HOSTS = /(^|\.)(joinhandshake\.com|myworkdayjobs\.com|myworkday\.com|workday\.com)$/i;

const hostOf = url => { try { return new URL(url).hostname; } catch { return ''; } };

export function closeCheck(posting) {
  if (!posting) return 'none';
  if (SURE_SITES.includes(posting.site)) return 'sure';
  if (SIGNED_IN_SITES.includes(posting.site) || SIGNED_IN_HOSTS.test(hostOf(posting.jobUrl))) return 'none';
  return 'gone';
}

// A page that sent the request on to a sign-in says nothing about the job, whatever its status.
const SIGN_IN = /(^|[/._-])(login|log-in|signin|sign-in|sign_in|auth|sso|account\/login|authwall|checkpoint)([/._?=-]|$)/i;
export function wentToSignIn(requested, landed) {
  if (!landed || landed === requested) return false;
  try {
    const url = new URL(landed);
    return SIGN_IN.test(`${url.pathname}${url.search}`) || SIGN_IN.test(url.hostname.split('.')[0]);
  } catch { return false; }
}
