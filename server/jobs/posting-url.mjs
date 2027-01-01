import { wentToSignIn } from './close-check.mjs';

const requisition = /^(?:req_?id|requisition(?:_?(?:id|number))?|jobreqid|career_job_req_id)$/i;
const boardId = /^(?:gh_jid|job_?id|job|jk|positionid|j|ashby_jid|currentJobId)$/i;

// Ignore tracking parameters. Keep the employer and job selectors of embedded forms.
function destination(address) {
  if (typeof address !== 'string' || !address) return null;
  let link;
  try { link = new URL(address); } catch { return null; }
  if (!/^https?:$/.test(link.protocol) || link.username || link.password || wentToSignIn('', address)) return null;
  const path = (link.pathname + (/^#!?\//.test(link.hash) ? link.hash : '')).replace(/\/+$/, '');
  const embedded = path === '/embed/job_app' && link.hostname.endsWith('.greenhouse.io');
  const params = [...link.searchParams].filter(([key]) => boardId.test(key) || requisition.test(key)
    || (embedded && ['for', 'token'].includes(key)) || (/^id$/i.test(key) && /job|position|posting|apply/i.test(path)));
  if (!path && !params.length) return null;
  const query = new URLSearchParams(params.sort()).toString();
  const host = link.host.replace(/^www\./, '');
  return { key: host + path + '?' + query, host, path, query, params, origin: link.origin };
}

export const postingUrlKey = address => destination(address)?.key || '';
export function samePostingUrl(one, other) {
  const first = postingUrlKey(one);
  return !!first && first === postingUrlKey(other);
}

// Only a job-specific link or a requisition scoped to its employer is a
// cross-import identity. The ID of a different board is never a requisition.
export function jobKeys(address, company, { legacy, transient } = {}) {
  const dest = destination(address);
  if (!dest) return [];
  const { host, path, query, params } = dest;
  const base = path.replace(/\/(?:apply|application|submit|review|step[-_]?\d+)$/i, '');
  if (!query && (!base || /^\/(?:jobs?|careers?|positions?|roles?|apply|posting|search|login)(?:\/(?:search|view|list))?$/i.test(base))) return [];
  const stable = query || /\/(?:jobs?|positions?|view|posting|requisition|careers?|roles?)\/[^/]+|\/(?:\d{4,}|[a-f0-9-]{20,})\b/i.test(base);
  if (transient && !stable) return [];
  const keys = ['link:https://' + host + base + '?' + query];
  // 0.89 stored the original origin and used path: for named routes.
  if (legacy) keys.push(stable ? 'link:' + dest.origin + base + '?' + query : 'path:' + dest.origin + base);
  const refs = params.filter(([name]) => requisition.test(name)).map(([, id]) => id);
  for (const match of path.matchAll(/(?:^|[_/])(R(?:EQ)?-?\d{4,})(?=\/|$)/gi)) refs.push(match[1]);
  const org = String(company || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
    .replace(/\b(?:inc|llc|ltd|corp|corporation|co|company)$/, '').trim();
  if (org && refs[0] && /^(?=.{3,60}$)(?=.*\d)[\w.-]+$/.test(refs[0])) {
    const ids = [...refs, ...params.filter(([k]) => boardId.test(k)).map(([, id]) => id)];
    for (const match of path.matchAll(/\/(?:jobs?|posting|positions?|roles?)\/(\d+)(?=\/|$)/gi)) ids.push(match[1]);
    if (new Set(ids.map(id => id.toLowerCase().replace(/^r(?:eq)?-?(?=\d)/, ''))).size === 1)
      keys.push('req:' + org + ':' + refs[0].toLowerCase());
  }
  return keys;
}
