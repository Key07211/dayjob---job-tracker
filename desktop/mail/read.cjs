const { parse: domainInfo } = require('tldts');
const { parse: html } = require('node-html-parser');
const { json, failure } = require('./authorize.cjs');

const minute = 60_000;
const gmail = 'https://gmail.googleapis.com/gmail/v1/users/me/messages';
const outlook = 'https://graph.microsoft.com/v1.0/me/messages';
const maxText = 120000;

function domain(value) {
  if (typeof value !== 'string' || value.length > 253 || !/^[\w.-]+$/i.test(value)) return '';
  const parsed = domainInfo(value, { allowPrivateDomains: true });
  return parsed.isIp || !(parsed.isIcann || parsed.isPrivate) ? '' : parsed.domain || '';
}

function sender(value) {
  const match = /^(?:[^<>@]*<)?[^<>\s,@]+@([a-z0-9.-]+)>?$/i.exec(String(value || '').trim());
  return match?.[1].toLowerCase() || '';
}

function gmailParts(part, depth = 0) {
  if (!part || depth > 6 || part.filename || part.body?.attachmentId) return [];
  if (part.parts && part.mimeType?.startsWith('multipart/')) {
    return part.parts.slice(0, 20).flatMap(item => gmailParts(item, depth + 1));
  }
  if (!['text/plain', 'text/html'].includes(part.mimeType) || typeof part.body?.data !== 'string') return [];
  return [{ html: part.mimeType === 'text/html', text: Buffer.from(part.body.data, 'base64url').toString('utf8') }];
}

function message(item, google) {
  const headers = google ? item.payload?.headers : item.internetMessageHeaders;
  const header = name => (headers || []).filter(row => row.name?.toLowerCase() === name).map(row => row.value);
  const from = google ? header('from') : [item.from?.emailAddress?.address];
  const host = from.length === 1 ? sender(from[0]) : '';
  const authentication = header('authentication-results')[0] || '';
  const dmarc = authentication.split(';').filter(part => /\bdmarc\s*=/i.test(part));
  const authenticated =
    dmarc.length === 1 &&
    /\bdmarc\s*=\s*pass\b/i.test(dmarc[0]) &&
    /\bheader\.from\s*=\s*([a-z0-9.-]+)(?:\s|$)/i.exec(dmarc[0])?.[1]?.toLowerCase() === host;
  return {
    from: host,
    authenticated,
    subject: String((google ? header('subject')[0] : item.subject) || '').slice(0, 500),
    at: google ? Number(item.internalDate) : Date.parse(item.receivedDateTime),
    parts: google
      ? gmailParts(item.payload)
      : [{ html: item.body?.contentType?.toLowerCase() === 'html', text: item.body?.content || '' }],
  };
}

function contents(mail) {
  const blocks = [mail.subject];
  const anchors = [];
  for (const part of mail.parts) {
    if (typeof part.text !== 'string' || part.text.length > maxText) throw failure('large');
    if (!part.html) {
      blocks.push(part.text);
      continue;
    }
    // Parse text in memory. No browser or remote image request is involved.
    const doc = html(part.text, { comment: false });
    for (const node of doc.querySelectorAll('script,style,head,blockquote,form,[hidden]')) node.remove();
    for (const a of doc.querySelectorAll('a[href]')) anchors.push([a.getAttribute('href'), a.text]);
    blocks.push(doc.structuredText);
  }
  return { text: blocks.join('\n').slice(0, maxText), anchors };
}

function codeFrom(mail, input) {
  const { text } = contents(mail);
  if (resetWords.test(text) && !(input.length === 14 && domain(input.site) === 'ibm.com')) return null;
  const clean = text.replace(/https?:\/\/\S+/gi, ' ');
  const tokens = new Set();
  const label =
    '(?<![A-Za-z])(?:verification code|security code|confirmation code|one[- ]time (?:password|passcode|code)|login code|sign[- ]in code|passcode|OTP|验证码|校验码|动态码|安全码)';
  const value =
    '([0-9]{3}[- ][0-9]{3}|[0-9](?:[ -][0-9]){3,13}|(?=[A-Z0-9]{0,13}[0-9])[A-Z0-9]{4,14})(?![A-Z0-9]|[ -][0-9])';
  for (const expr of [
    label + '(?: is|为|是)?[\\s:：#-]{0,14}' + value + '(?![A-Z0-9])',
    '\\b' + value + '(?: is your | 是您的?)' + label,
  ]) {
    for (const match of clean.matchAll(new RegExp(expr, 'gi'))) {
      const v = match[1].replace(/[ -]/g, '');
      if (/\d/.test(v)) tokens.add(v);
    }
  }
  if (!tokens.size) return null;
  if (tokens.size !== 1) return { status: 'ambiguous' };
  const [code] = tokens;
  const ibm = input.length === 14 && domain(input.site) === 'ibm.com';
  if (
    !(ibm ? /^\d{14}$/ : /^[A-Z0-9]{4,10}$/i).test(code) ||
    (input.length && (input.exact ? code.length !== input.length : code.length > input.length))
  )
    return { status: 'ambiguous' };
  return { status: 'found', code, from: mail.from };
}

const resetWords =
  /reset(?:ting)? (?:your )?password|password (?:reset|recovery)|forgot (?:your )?password|重置密码|密码重置/i;
const verifyWords =
  /(?:verif(?:y|ication)|confirm|activate|activation)(?:\b|[_-])|确认邮箱|验证邮箱|激活(?:邮件|账号|账户)/i;

function linkFrom(mail, input) {
  const { text, anchors } = contents(mail);
  const reset = input.type === 'reset';
  if (reset !== resetWords.test(text) || (!reset && !verifyWords.test(text))) return null;
  const candidates = [
    ...anchors,
    ...(text.match(/https?:\/\/[^\s<>"']+/gi) || []).map(href => [href.replace(/[).,，。]+$/, ''), '']),
  ];
  const found = new Set();
  const intent = reset ? /reset|recover|forgot|重置/i : /verif|activat|confirm|validate|确认|验证|激活/i;
  for (const [link, label] of candidates) {
    if (!link || link.length > 2000 || /[\r\n\\]/.test(link)) continue;
    let url;
    try {
      url = new URL(link);
    } catch {
      continue;
    }
    if (
      !intent.test(label + ' ' + url.pathname + url.search) ||
      /unsubscribe|privacy|取消订阅|隐私/i.test(label + url.pathname)
    )
      continue;
    if (
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      domain(url.hostname) !== domain(input.site)
    ) {
      return { status: 'elsewhere' };
    }
    // A link that embeds an additional destination needs human inspection.
    if ([...url.searchParams.values(), url.hash].some(value => /\/\/|https?(?:[:%]|%25)|%2f%2f/i.test(value))) {
      return { status: 'elsewhere' };
    }
    found.add(url.href);
  }
  if (found.size !== 1) return { status: 'ambiguous' };
  return { status: 'found', link: [...found][0], from: mail.from, onSite: true };
}

const patterns = {
  rejected:
    /will not be (?:moving|going|proceeding) (?:forward|ahead)|not (?:been )?selected|decided (?:to (?:pursue|move forward with) other|not to proceed)|很遗憾|未通过筛选/i,
  interview:
    /interview invitation|invite you (?:to|for) (?:an? |the )?(?:\w+ )?interview|schedule (?:your |an? )?interview|面试邀请|邀请您.{0,8}面试/i,
  oa: /invited to (?:complete|take) (?:an? |the )?(?:online )?assessment|complete (?:the |your )?online assessment|在线测评邀请/i,
  offer: /(?:pleased|excited|delighted) to offer you (?:a |the )?(?:role|position)|offer of employment|录用通知|聘用通知/i,
};
const normalized = value =>
  String(value || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
function related(mail, jobs) {
  const subject = normalized(mail.subject);
  return jobs.filter(job => {
    const company = normalized(job.company);
    if (company.length < 2 || !subject.includes(company) || Date.parse(job.appliedAt) > mail.at) return false;
    let site;
    try {
      site = domain(new URL(job.jobUrl).hostname);
    } catch {
      return false;
    }
    return site && site === domain(mail.from);
  });
}
function eventsFrom(messages, jobs) {
  const events = new Map();
  for (const mail of messages) {
    const { text } = contents(mail);
    if (
      resetWords.test(text) ||
      /verification code|passcode|验证码|验证链接|one[- ]time password|cancelled|canceled|withdrawn|撤回|取消面试/i.test(
        text
      )
    )
      continue;
    const body = ' ' + normalized(text) + ' ';
    const candidates = related(mail, jobs).filter(job => {
      const title = normalized(job.title);
      return title.length >= 3 && body.includes(' ' + title + ' ');
    });
    if (candidates.length !== 1) continue;
    const { id } = candidates[0];
    const states = Object.keys(patterns).filter(key => patterns[key].test(text));
    if (states.length !== 1 || !id || events.has(id)) continue;
    events.set(id, { id, status: states[0], date: new Date(mail.at).toISOString().slice(0, 10) });
  }
  return [...events.values()];
}

async function readMailbox(input, { source, access }, { request, signal, now }) {
  const updates = input?.type === 'updates';
  const jobs = updates && Array.isArray(input.applications) ? input.applications.slice(0, 60) : [];
  const site = domain(input?.site);
  if (updates ? !jobs.length : !site || !['code', 'verify', 'reset'].includes(input?.type)) throw failure('invalid');
  const google = source === 'gmail';
  const base = google ? gmail : outlook;
  const cutoff = () => now() - (updates ? 30 * 24 * 60 : 15) * minute;
  const expired = () =>
    input.type === 'reset' && (!Number.isFinite(input.since) || input.since < cutoff() || input.since > now());
  if (expired()) return { status: 'unavailable' };
  const since = Math.max(cutoff(), Number(input.since) || 0);
  const get = async url => {
    signal.throwIfAborted();
    if (expired()) throw failure('expired');
    return json(
      await request(url.href, {
        method: 'GET',
        redirect: 'error',
        signal,
        headers: { authorization: 'Bearer ' + access, accept: 'application/json' },
      })
    );
  };
  const url = new URL(base);
  url.search = new URLSearchParams(
    google
      ? {
          q:
            'after:' +
            Math.floor(since / 1000) +
            (updates
              ? ' {subject:application subject:interview subject:assessment subject:offer subject:面试 subject:应聘 subject:录用}'
              : ' from:' + site),
          maxResults: updates ? '24' : '8',
          fields: 'messages(id),nextPageToken',
        }
      : {
          $filter: 'receivedDateTime ge ' + new Date(since).toISOString(),
          $orderby: 'receivedDateTime desc',
          $select: 'id,receivedDateTime,subject,from',
          $top: '50',
        }
  );
  const data = await get(url);
  const rows = google ? data.messages || [] : data.value;
  if (!Array.isArray(rows)) throw failure('service');
  const fresh = mail =>
    mail.at >= Math.max(since, cutoff()) &&
    mail.at <= now() + minute &&
    (updates ? related(mail, jobs).length > 0 : domain(mail.from) === site);
  const candidates = rows.filter(row => google || fresh(message(row, false)));
  const items = candidates.slice(0, updates ? 24 : 8);
  let partial = Boolean(data.nextPageToken || data['@odata.nextLink'] || candidates.length > items.length);
  // Inspect headers before requesting a body for application news.
  async function retrieve(row) {
    if (typeof row.id !== 'string' || !/^[a-z0-9_+=/-]{1,1024}$/i.test(row.id)) return null;
    const url = new URL(base + '/' + encodeURIComponent(row.id));
    if (google && updates) {
      url.search = new URLSearchParams({ format: 'metadata', fields: 'id,internalDate,payload(headers)' });
      for (const key of ['From', 'Subject', 'Authentication-Results']) url.searchParams.append('metadataHeaders', key);
      const header = await get(url);
      if (header.id !== row.id || !fresh(message(header, true))) return null;
    }
    url.search = new URLSearchParams(
      google
        ? { format: 'full', fields: 'id,internalDate,payload' }
        : { $select: 'id,receivedDateTime,subject,from,body,internetMessageHeaders' }
    );
    const detail = await get(url);
    if (detail.id !== row.id) throw failure('service');
    const mail = message(detail, google);
    if (!mail.authenticated && fresh(mail)) partial = true;
    return mail.authenticated && fresh(mail) ? mail : null;
  }
  const messages = [];
  for (let i = 0; i < items.length; i += 3) {
    const batch = await Promise.all(items.slice(i, i + 3).map(retrieve));
    messages.push(...batch.filter(Boolean));
  }
  if (expired()) return { status: 'unavailable' };
  messages.sort((a, b) => b.at - a.at);
  if (updates) return { status: 'read', events: eventsFrom(messages, jobs), ...(partial ? { partial: true } : {}) };
  for (const mail of messages) {
    const value = input.type === 'code' ? codeFrom(mail, input) : linkFrom(mail, input);
    if (value) return value;
  }
  return { status: 'not-found' };
}

module.exports = { readMailbox };
