import { randomBytes } from 'node:crypto';

// One short-lived description of a browser_read for this conversation.
// Never keep field values, body text, choices or attachments here.
export function planPage(read) {
  if (!read?.page?.id || !read.page.url || !Array.isArray(read.elements)) return null;
  const fields = new Map();
  for (const item of read.elements) {
    if (!item.name || !item.ref || item.disabled || item.trap || item.picksFile || item.opens ||
        /^(?:password|file|hidden|submit|button|image|reset)$/i.test(item.type || '')) continue;
    if (!['textbox','spinbutton','select','checkbox','radio'].includes(item.role)) continue;
    if (item.value && (item.role !== 'select' || !/^(select|choose|please|--|—|请选择)/i.test(item.value))) continue;
    const owner = read.formOwners?.[item.ref];
    fields.set(item.ref, { name: item.name, role: item.role, ...(owner ? { owner } : {}),
      ...(item.checked != null ? { checked: item.checked } : {}), ...(item.radioGroup ? { radioGroup: item.radioGroup } : {}) });
  }
  return { page: { id: read.page.id, url: read.page.url, formVersion: read.page.formVersion }, fields, owners: read.formOwners };
}

// Use the existing restricted answer tool only when every target was
// identified exactly. Otherwise leave the complete plan to the helper.
export function localBatch(plan, reading, limit) {
  if (!reading || !plan.fields?.length || plan.fields.length > limit || plan.resume || plan.resumeId ||
      plan.transcript || plan.transcriptIds?.length) return null;
  const seen = new Set(), answers = [], fields = {};
  for (const field of plan.fields) {
    const item = reading.fields.get(field.ref);
    if (!item || seen.has(field.ref) || item.name !== field.label) return null;
    const check = item.role === 'checkbox' || item.role === 'radio';
    if (check ? typeof field.checked !== 'boolean' || (item.role === 'radio' && !field.checked)
      : typeof field.value !== 'string' || !field.value.trim()) return null;
    seen.add(field.ref);
    answers.push(check ? { ref: field.ref, checked: field.checked } : { ref: field.ref, value: field.value });
    fields[field.ref] = item;
  }
  return { answers, guard: { page: reading.page, fields } };
}

// Exact, low-risk fields only. No address guessing, legal names, eligibility,
// consents, free-form questions, files or location searches. The model selects
// refs; only the browser receives their values.
const CONTACTS = new Map([
  ['firstName', /^(?:first name|given name|名)$/],
  ['lastName', /^(?:last name|family name|surname|姓)$/],
  ['fullName', /^(?:full name|姓名)$/],
  ['preferredName', /^(?:preferred first name|preferred name|常用名)$/],
  ['email', /^(?:e-?mail(?: address)?|电子邮箱|邮箱)$/],
  ['confirmEmail', /^(?:confirm (?:your )?e-?mail(?: address)?|确认邮箱)$/],
  ['phone', /^(?:phone(?: number)?|mobile(?: number)?|手机号|电话)$/],
  ['currentCompany', /^(?:current company|current employer|当前公司)$/],
  ['linkedin', /^(?:linkedin(?: profile)?(?: url| link)?|领英链接)$/],
  ['github', /^github(?: profile)?(?: url| link)?$/],
  ['website', /^(?:(?:personal )?website|portfolio url|个人网站)$/],
  ['heardFrom', /^how did you hear about this job\??$/],
]);

function contactValue(key, profile) {
  if (key === 'fullName') return profile.firstName && profile.lastName ? [profile.firstName, profile.lastName].join(' ') : '';
  if (key === 'currentCompany') {
    const employers = profile.experience?.filter(job => job.current) || [];
    return employers.length === 1 ? employers[0].company : '';
  }
  const value = profile[key === 'confirmEmail' ? 'email' : key];
  if (typeof value !== 'string' || /[\r\n]/.test(value)) return '';
  if (['linkedin','github','website'].includes(key) && !/^https?:\/\/[^\s]+$/i.test(value)) return '';
  return value.trim();
}

export function profileOffer(reading, elements, profile) {
  if (!reading || !profile || !Array.isArray(elements) || !/^https:\/\//.test(reading.page.url)) return null;
  if (/(?:^|[/_-])(?:login|signin|sign-in|register|reset|verify|password|auth|sso|payment)(?:[/_.?#-]|$)/i.test(reading.page.url)
      || elements.some(e => e.type === 'password' || e.secret)) return null;
  const groups = new Map();
  for (const item of elements) {
    const owner = reading.owners?.[item.ref] || /^e0\d{2}/.exec(item.ref)?.[0] || 'main';
    if (!groups.has(owner)) groups.set(owner, []);
    groups.get(owner).push(item);
  }
  const matches = [...groups.values()].map(items => contactsInForm(reading, items, profile)).filter(Boolean);
  if (matches.length !== 1) return null;
  // Retain only the labels for required refs the model has already seen.
  reading.required = new Map();
  for (const item of elements) {
    if (!item.required || !item.name) continue;
    const group = item.radioGroup || item.multiple;
    reading.required.set(item.ref, group?.id === item.ref ? group.label : item.name);
  }
  reading.offer = { id: randomBytes(6).toString('hex'), refs: matches[0] };
  return reading.offer;
}

function contactsInForm(reading, elements, profile) {
  const separateDialCode = elements.some(e => /country|dial(?:ing)? code|calling code|区号|国家/i.test(e.name)
    || /^\+\d{1,3}\b/.test(e.value || '') || e.opens && e.name === 'Search');
  const byKey = new Map();
  for (const item of elements) {
    if (item.role !== 'textbox' || item.opens || item.group || item.type && !/^(text|email|tel|url)$/i.test(item.type)) continue;
    const label = String(item.name || '').trim().toLowerCase().replace(/[\s*:：✱]+$/u, '');
    const key = [...CONTACTS].find(([, pattern]) => pattern.test(label))?.[0];
    if (!key || key === 'phone' && separateDialCode) continue;
    if (item.type === 'email' && !['email', 'confirmEmail'].includes(key)) continue;
    if (item.type === 'tel' && key !== 'phone') continue;
    if (item.type === 'url' && !['linkedin','github','website'].includes(key)) continue;
    byKey.set(key, byKey.has(key) ? null : item.ref);
  }
  // Avoid treating a newsletter, a referral contact or a sign-in as an
  // applicant's contact details. Ambiguous repetitions are deliberately left.
  if (!byKey.get('email') || !(byKey.get('fullName') || (byKey.get('firstName') && byKey.get('lastName')))) return null;
  const refs = {};
  for (const [key, ref] of byKey) {
    if (!ref || !reading.fields.has(ref) || !contactValue(key, profile)) continue;
    refs[ref] = key;
  }
  return Object.keys(refs).length ? refs : null;
}

export function resolveProfile(input, reading, profile, limit) {
  if (!input.profile && !input.profileRefs) return input;
  const { offer } = reading || {};
  const requested = input.profileRefs;
  if (!offer || !input.profile || offer.id !== input.profile || !Array.isArray(requested) || !requested.length ||
      requested.length > limit || new Set(requested).size !== requested.length || input.next || input.fields ||
      input.resume || input.resumeId || input.transcript || input.transcriptIds) return null;
  const fields = [];
  for (const ref of requested) {
    const field = reading.fields.get(ref);
    if (!field || !Object.hasOwn(offer.refs, ref)) return null;
    const value = contactValue(offer.refs[ref], profile);
    if (!value) return null;
    fields.push({ ref, label: field.name, value });
  }
  // Consume before the first await. Two model calls can arrive together.
  delete reading.offer;
  return { fields, fromProfile: true };
}

// Only the one-use profile path has a matching reading. Keep the full check
// for decisions, but don't echo private values or unchanged questions.
export function profileReceipt(result, reading, current) {
  const { differ, requiredEmpty, ...receipt } = result;
  if (differ) receipt.differ = differ.map(({ ref, label, why }) => ({ ref, label, why }));
  const page = reading?.page;
  const same = page && current?.id === page.id && current.url === page.url && current.formVersion === page.formVersion;
  for (const item of requiredEmpty || []) {
    if (same && !item.invalid && item.label && reading.required?.get(item.ref) === item.label) {
      (receipt.requiredEmptyRefs ??= []).push(item.ref);
    } else {
      (receipt.requiredEmpty ??= []).push(item);
    }
  }
  return receipt;
}
