import { createHash } from 'node:crypto';
import { BATCH_LIMITS } from '../jobs/schedule-rules.mjs';

export const PARK_KINDS = ['human', 'sso', 'assessment', 'payment', 'missing', 'signup', 'reset', 'signin', 'mail', 'terms'];
export const HUMAN_GRACE_MS = 30000;
const types = new Set(['text','textarea','select','radio','checkbox','date','number','other']);
const keyOf = text => createHash('sha256').update(text).digest('hex').slice(0, 16);

// The API deliberately retains questions only. DOM refs, typed answers and account
// challenges must never travel with the list or the resume prompt.
export function parkedInfo(request, since) {
  if (!PARK_KINDS.includes(request?.kind)) return null;
  const missing = new Map();
  if (request.kind === 'missing') for (const field of request.missing || []) {
    const label = String(field?.label || '').replace(/\s+/g, ' ').replace(/\s*\*\s*$/, '').trim().slice(0, 200);
    if (!label || field.required === false || /password|passcode|\botp\b|verification code|one.time code|captcha|verify you are human|not a robot|密码|验证码|人机验证/i.test(label)) continue;
    const kind = types.has(field.kind) ? field.kind : 'other';
    const id = keyOf(String(field.id || label.toLowerCase()));
    if (!missing.has(id)) missing.set(id, { id, label, kind, required: true });
  }
  return { kind: request.kind, since, tab: 'live', missing: [...missing.values()] };
}

export function waitingReason({kind, missing}, t) {
  const words = {
    human: t('等你完成人机验证', 'Waiting for human verification'),
    sso: t('等你完成单点登录', 'Waiting for single sign-on'),
    assessment: t('等你完成测评', 'Waiting for assessment'),
    payment: t('等你处理付款', 'Waiting for payment'),
    missing: missing.length ? t(`有 ${missing.length} 个必填问题需要你回答`, `${missing.length} required questions need your answers`) : t('有必填问题需要你回答', 'Required answers needed'),
    signup: t('等你注册账号', 'Waiting for account creation'),
    reset: t('等你重置密码', 'Waiting for password reset'),
    signin: t('等你登录', 'Waiting for sign-in'),
    mail: t('等你完成邮件验证', 'Waiting for email verification'),
    terms: t('等你确认必要条款', 'Waiting for required agreements'),
  };
  return words[kind];
}

// A clock belongs to one turn. The next turn continues on the remaining time.
export function workingClock(batch, expire) {
  const start = Date.now();
  const timer = setTimeout(expire, Math.max(0, BATCH_LIMITS.minutes * 60000 - (batch.activeMs || 0)));
  timer.unref?.();
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    batch.activeMs = (batch.activeMs || 0) + Math.max(0, Date.now() - start);
  };
}

// Persist fingerprints rather than page contents. Seeing A, B, A, B is not progress.
export function markProgress(batch, name, input, result) {
  if (!result || !/^(browser_|open_application)/.test(name)) return;
  const page = result.page;
  const remember = value => {
    const key = keyOf(value);
    const seen = batch.visited ||= [];
    if (seen.includes(key) || seen.length >= 1000) return;
    seen.push(key);
    batch.progress = true;
  };
  if (page?.url && !page.loading && !page.stuck) {
    try {
      const url = new URL(page.url);
      batch.page = keyOf(url.origin + url.pathname + (url.searchParams.get('step') || '') + url.hash.split('?')[0]);
      remember(batch.page);
    } catch { /* a missing address carries no progress */ }
  }
  const prefix = batch.page || '';
  if (Array.isArray(result.elements)) {
    const fields = result.elements.filter(f => f.invalid !== undefined || /textbox|radio|checkbox|combobox|listbox/.test(f.role));
    if (fields.length) {
      const form = prefix + keyOf(fields.map(f => f.name || f.role || f.ref).join('|'));
      remember(form);
      const invalid = fields.filter(f => f.invalid).length;
      if (batch.invalid?.form === form && invalid < batch.invalid.count) remember(form + ':' + invalid);
      batch.invalid = {form, count:invalid};
      for (const f of fields) if (f.filled || f.checked || f.selected) remember(form + ':' + (f.name || f.ref));
    }
  }
  if (result.typed || result.selected || result.chosen) remember(prefix + ':field:' + input.ref);
  if (Array.isArray(result.filled)) for (const field of result.filled) remember(prefix + ':field:' + (field.ref || field.label || field));
  for (const row of Array.isArray(result.answers) ? result.answers : []) if (row.ok) remember(prefix + ':field:' + row.ref);
  if (['signed-in','set','opened','filled'].includes(result.status) || result.uploaded || result.resume?.attached) remember(prefix + ':' + name);
}

export function stepLimit(batch) {
  batch.mainSteps = (batch.mainSteps || 0) + 1;
  batch.stagnant = batch.progress ? 0 : (batch.stagnant || 0) + 1;
  batch.progress = false;
  if (batch.mainSteps >= BATCH_LIMITS.steps) return 'steps';
  if (batch.stagnant >= BATCH_LIMITS.stagnantSteps) return 'stagnant';
  return null;
}
