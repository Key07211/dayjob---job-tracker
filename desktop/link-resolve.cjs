// 邮件里的验证链接: what a link from a verification mail may be, and where a link on another host leads.
//
// A site that wants its new account confirmed mails the user a link (browser_mail_link in
// server/assistant/tools.mjs). Many mails send it through a click-tracking host of a mailing service first. Such a
// link is resolved here, never rendered: each hop is asked for its status and its Location header only, from a
// client that keeps nothing and sends nothing of the user's (no cookies, no credentials, no referrer, no cache), and
// that follows no redirect by itself. The first address on the site that sent the mail ends it, unrequested: that
// address is the link, so a link that works only once is not spent here. Anything else (a page on another host, a
// redirect by script, a hop that is not https, too many hops, an error) means the link is not opened.

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const MAX_LENGTH = 2000;
const HOPS = 5;
const HOP_MS = 10000;
const TOTAL_MS = 20000;
const LOCAL = /^(localhost|127\.0\.0\.1)$|\.localhost$/i;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

// Whether a host may be asked for anything: a name on the public internet (no address in digits, no name kept for
// one's own network). local: the smoke test's stand-in hosts (*.localhost, over http) are allowed too.
function publicHost(hostname, { local = false } = {}) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  if (!host) return false;
  if (local && LOCAL.test(host)) return true;
  if (IPV4.test(host) || host.includes(':') || host.startsWith('[')) return false;
  if (!host.includes('.')) return false;
  return !/(^|\.)(localhost|local|internal|intranet|lan|home|corp|test|invalid|example)$/.test(host);
}

// What a link from a mail may be: https (http only for a stand-in host of the smoke test), no user or password in
// it, at most 2000 characters, and a public host. -> a URL, or null.
function linkAddress(raw, { local = false } = {}) {
  if (typeof raw !== 'string' || !raw || raw.length > MAX_LENGTH) return null;
  let url;
  try { url = new URL(raw); } catch { return null; }
  if (url.username || url.password) return null;
  const smoke = local && url.protocol === 'http:' && LOCAL.test(url.hostname);
  if (url.protocol !== 'https:' && !smoke) return null;
  if (!publicHost(url.hostname, { local })) return null;
  return url;
}

const timeout = (ms, outer) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), ms);
  const stop = () => controller.abort(outer.reason || new Error('stopped'));
  if (outer) { if (outer.aborted) stop(); else outer.addEventListener('abort', stop, { once: true }); }
  return { signal: controller.signal, done: () => { clearTimeout(timer); outer?.removeEventListener('abort', stop); } };
};

// Where a link on another host leads. link: the address from the mail; onSite(hostname): whether a host is the
// site's that sent it; fetch: the WHATWG fetch to ask with (Node's, which keeps no cookies). ->
//   { status: 'site', url }        the first address on the site (not requested)
//   { status: 'elsewhere', why }   not-https, not-public, too-many, no-location, landed (a page on another host),
//                                  failed, timeout
// hops: how many requests at most; hopMs, totalMs: time for one, and for all. userAgent: the Dayjob browser's own (what
// a click would have sent), so a tracker that turns other clients away answers as it would to the user.
async function resolveLink(link, { onSite, fetch = globalThis.fetch, local = false, hops = HOPS, hopMs = HOP_MS, totalMs = TOTAL_MS, signal = null, now = () => Date.now(), userAgent = '' } = {}) {
  let url = linkAddress(String(link || ''), { local });
  if (!url) return { status: 'elsewhere', why: 'not-https' };
  const started = now();
  for (let asked = 0; ; asked += 1) {
    if (onSite(url.hostname)) return { status: 'site', url: url.href };
    if (asked >= hops) return { status: 'elsewhere', why: 'too-many' };
    const left = totalMs - (now() - started);
    if (left <= 0) return { status: 'elsewhere', why: 'timeout' };
    const limit = timeout(Math.min(hopMs, left), signal);
    let answer;
    try {
      answer = await fetch(url.href, {
        method: 'GET', redirect: 'manual', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
        headers: { Accept: 'text/html', ...(userAgent ? { 'User-Agent': userAgent } : {}) }, signal: limit.signal,
      });
    } catch (error) {
      limit.done();
      if (signal?.aborted) throw signal.reason || error;
      return { status: 'elsewhere', why: limit.signal.aborted ? 'timeout' : 'failed' };
    }
    limit.done();
    if (now() - started > totalMs) return { status: 'elsewhere', why: 'timeout' };
    // The body is never read: only the status and where it points.
    try { await answer.body?.cancel?.(); } catch { /* already closed */ }
    const location = answer.headers?.get?.('location');
    if (!REDIRECTS.has(answer.status)) return { status: 'elsewhere', why: 'landed' };
    if (!location) return { status: 'elsewhere', why: 'no-location' };
    let next;
    try { next = new URL(location, url); } catch { return { status: 'elsewhere', why: 'no-location' }; }
    const checked = linkAddress(next.href, { local });
    if (!checked) return { status: 'elsewhere', why: next.protocol === 'https:' && !next.username && !next.password ? 'not-public' : 'not-https' };
    url = checked;
  }
}

// The secret parts of a link from a mail (and of every address it led to). A part of the path (or of the fragment)
// is one when it has 16 or more characters, or 6 or more with a digit in it. A query or fragment value is one when it
// passes the same test, or has 6 or more characters with both an upper-case and a lower-case letter, or stands under
// a key that names a secret (token, code, key, sig, hash, otp, auth, ticket, nonce ...) and has 6 or more characters.
// A plain word under any other key ("?src=careers", "?flow=application") is not, nor is anything shorter: a token
// that short guards nothing, and the words stay readable in every other address.
const SECRET_MIN = 6;
// A key names a secret by one of its words (access_token, authToken, X-Amz-Signature), never by a part of a word
// ("keyword", "postcode" and "author" name none).
const SECRET_KEY = /^(token|code|key|sig|signature|hash|hmac|otp|auth|ticket|nonce|secret|session|jwt)$/;
const keyWords = key => key.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter(Boolean);
const namesSecret = key => keyWords(key).some(word => SECRET_KEY.test(word));
const decoded = text => { try { return decodeURIComponent(text); } catch { return text; } };
const secretLooking = part => part.length >= 16 || (part.length >= SECRET_MIN && /\d/.test(part));
const secretValue = (key, value) => value.length >= SECRET_MIN && (secretLooking(value) || (/[A-Z]/.test(value) && /[a-z]/.test(value)) || namesSecret(key));
function secretParts(address) {
  let url;
  try { url = new URL(address); } catch { return []; }
  const parts = [];
  for (const [key, value] of url.searchParams) if (secretValue(key, value)) parts.push(value);
  for (const part of url.pathname.split('/').map(decoded)) if (secretLooking(part)) parts.push(part);
  const hash = url.hash.replace(/^#/, '');
  if (hash) {
    for (const pair of hash.split(/[&?]/)) {
      const at = pair.indexOf('=');
      if (at > 0 && secretValue(decoded(pair.slice(0, at)), decoded(pair.slice(at + 1)))) parts.push(decoded(pair.slice(at + 1)));
      for (const part of (at > 0 ? pair.slice(0, at) : pair).split('/').map(decoded)) if (secretLooking(part)) parts.push(part);
    }
  }
  return [...new Set(parts)];
}
// An address given back without the secrets: when any part after its host holds one, its query and fragment are
// left out and each part of its path that holds one becomes "…". Any other address is given as it is.
function hideSecrets(address, secrets) {
  if (typeof address !== 'string' || !secrets || !secrets.size) return address;
  let url;
  try { url = new URL(address); } catch { return address; }
  const tail = `${url.pathname}${url.search}${url.hash}`;
  const plain = decoded(tail);
  const holds = text => [...secrets].some(secret => text.includes(secret) || text.includes(encodeURIComponent(secret)));
  if (!holds(tail) && !holds(plain)) return address;
  return `${url.origin}${url.pathname.split('/').map(part => (part && (holds(part) || holds(decoded(part))) ? '…' : part)).join('/')}`;
}

module.exports = { linkAddress, publicHost, resolveLink, secretParts, hideSecrets, LINK_HOPS: HOPS };
