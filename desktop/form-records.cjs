// 申请页面记录 (form-records): what the application pages Dayjob sees are made of, kept on this computer as test
// data for later. A record is one visit of one tab to one application: its steps (one page, or one set of fields
// on a page that changes in place), the elements of each step, and what was done to them, by whom, and how it went.
//
// Never kept: a value, what was typed, which row was chosen or whether a box ended ticked (those are answers), a
// file's name or bytes, a password, code or card field beyond its kind, a query or hash, cookies, a picture. Every
// text that is kept goes through one scrub first (makeScrub): what the application profile holds, the names of the
// stored and the given files, and anything shaped like an email, a phone number, a long run of digits or a file's
// name become placeholders. No model and no route of Dayjob's reads a record: Settings gets the count only.
//
// The facts kept are named one by one (FACTS and the builders below): nothing is copied from what a page reader
// gave and then pruned, so a fact a reader adds later reaches no record until it is named here.
//
// This file has no Electron in it: browser.cjs calls it with what its readers already read.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { keyFor, pickUploader } = require('./autofill.cjs');

// How much a record may hold and how much of them is kept (the oldest go first). See the plan's R2 and R7.
const CAPS = {
  steps: 30, elements: 300, actions: 400, choices: 10, choiceChars: 120, text: 200, buttons: 40, headings: 6,
  fileBytes: 1024 * 1024, records: 300, totalBytes: 50 * 1024 * 1024,
  // The main process's work for one step (a ceiling, not a target) and the wait before a record is written.
  stepMs: 150, writeMs: 2000,
  // The user's hand: the page is read for it at most once a tab every 5 s and 6 times a minute in all, once it has
  // been still for 800 ms; never in a tab a run holds or that Claude read over MCP in the last 10 minutes.
  idleEveryMs: 5000, idlePerMinute: 6, idleStillMs: 800, claudeQuietMs: 10 * 60 * 1000,
  // What the listeners heard this long around an action of Dayjob's own is Dayjob's, not the user's: Dayjob's
  // presses are trusted events like a person's (sendInputEvent, the debugger).
  ownMarginMs: 1500,
  // A visit ends this long after its last step, or after three looks at pages of another site that are no form.
  idleMs: 45 * 60 * 1000, awayLooks: 3,
};

// The kinds an element is recorded as.
const KINDS = ['text', 'email', 'tel', 'number', 'date', 'long text', 'list', 'list that opens', 'radio group', 'checkbox', 'file field',
  'upload button', 'drop zone', 'way in', 'next', 'send', 'sign in', 'apply elsewhere', 'button', 'human check', 'secret'];
// Where a label came from.
const LABEL_FROM = ['label element', 'aria-label', 'aria-labelledby', 'placeholder', 'title', 'question', 'text', 'text beside it', 'value', 'name attribute', 'none'];
// What was done, and who did it.
const DONE = ['typed', 'chose a row', 'ticked', 'gave a file', 'pressed'];
const HANDS = ['assistant', 'claude', 'autofill', 'user'];
const FILE_KINDS = ['resume', 'letter', 'transcript', 'other'];
// How a step was reached, and how a visit ended.
const REACHED = ['navigation', 'change in place', 'new tab'];
const ENDED = ['sent', 'left', 'closed', 'idle', 'switched off'];
// A refusal is kept as one of these, never in its words (they quote the answer asked for and the rows offered).
const REFUSALS = ['covered', 'missing', 'no option', 'did not open', 'ambiguous', 'disabled', 'human check', 'trap', 'declined', 'stopped', 'other'];
// 自动填写's own reasons for a file it did not give: a fixed list of words of Dayjob's.
const FILE_REASONS = ['no-field', 'other-field', 'already', 'no-resume', 'no-file', 'type', 'failed', 'by-hand', 'prefill-only', 'no-transcript', 'unknown', 'one-only'];
// Labels are matched the way a person would read them: case, a closing star or colon left aside.
const same = (a, b) => String(a || '').toLowerCase().replace(/[\s*:：]+$/, '').trim() === String(b || '').toLowerCase().replace(/[\s*:：]+$/, '').trim();

// ---------- R1: which pages ----------

// The way in to an application: a button or link whose whole words are one of these.
const WAY_IN = /^(?:(?:easy|quick)\s+)?apply(?:\s+now)?$|^apply\s+(?:for|to)\s+this\s+(?:job|position|role)$|^apply\s+(?:manually|externally)$|^apply\s+on\s+(?:the\s+)?company(?:'s)?\s+(?:site|website)$|^autofill\s+with\s+(?:my\s+)?r[eé]sum[eé]$|^start\s+(?:your\s+|an\s+)?application$|^continue\s+(?:your\s+)?application$|^(?:立即|一键|快速)?(?:申请|投递)(?:职位|简历)?$/i;
const APPLY_ELSEWHERE = /\b(apply|sign\s*(in|up)|log\s*in|continue|connect|import|autofill|fill)\s+(with|using|via|from|through)\s+(linkedin|indeed|seek|xing|glassdoor|monster|ziprecruiter|dice|google)\b|(用|通过)\s*(linkedin|领英|indeed)\s*(申请|填写|导入)/i;
const NEXT = /^(next|continue|save (and|&) continue|next step|proceed|下一步|继续|保存并继续)$/i;
const SEND = /\b(submit|send)\b(\s+(my\s+)?application)?|^apply$|^finish$|^complete( application)?$|^review and submit$|提交|投递申请|发送申请/i;
const SIGN_IN = /^(sign\s*in|log\s*in|sign\s*up|create (an )?account|register|登录|注册|创建账户)$/i;
const BUTTON_ROLES = new Set(['button', 'link', 'clickable', 'menuitem', 'tab']);
const say = item => String(item?.name || '').replace(/\s+/g, ' ').trim();

// A button or link that leads into an application, on a page that is not itself a form.
const wayIn = item => BUTTON_ROLES.has(item.role) && WAY_IN.test(say(item));

// The key 自动填写 gives a field (its name, `email`, never the answer). Search boxes and the like get none.
const keyOf = (label, extra = {}) => { try { return keyFor({ label, name: '', id: '', placeholder: '', autocomplete: '', ...extra }) || null; } catch { return null; } };
// What a place for a file takes, as autofill.cjs's picker names it, and as the record says it.
const FILE_WANTS = [['resume', 'resume'], ['coverLetter', 'letter'], ['transcript', 'transcript']];
const takenForOf = spots => FILE_WANTS.find(([want]) => { try { return Boolean(pickUploader(spots, want)); } catch { return false; } })?.[1] || null;
const fieldRole = item => ['textbox', 'combobox', 'select', 'searchbox', 'spinbutton'].includes(item.role);

// Whether a page is an application form: what 自动收录 already calls one (three fields or more, with a file field or
// an email beside a name or phone), or two fields 自动填写 has an answer for, or one with a place for a file, or a place
// for a file 自动填写 would give a resume, letter or transcript. One field alone is no form (a newsletter box under a
// job list asks for an email).
function isForm({ watched = false, keyed = 0, fileField = false, spots = [] } = {}) {
  if (watched) return true;
  if (keyed >= 2) return true;
  if (keyed >= 1 && (fileField || spots.length)) return true;
  return Boolean(spots.length) && FILE_WANTS.some(([want]) => { try { return Boolean(pickUploader(spots, want)); } catch { return false; } });
}

// ---------- the scrub ----------

const CJK = /[぀-ヿ㐀-鿿가-힯]/;
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SHAPES = [
  ['email', /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu],
  ['link', /\bhttps?:\/\/[^\s"'<>]+|\b(?:www\.)?(?:linkedin\.com|github\.com)\/[^\s"'<>]+/gi],
  // (A letter or digit before the dot: "(.doc / .docx / .pdf)" in an upload's hint is no file's name.)
  ['file', /[^\s/\\"'<>]{0,119}[\p{L}\p{N}]\.(?:pdf|docx?|rtf|txt|odt|pages|png|jpe?g|gif|heic|webp|zip)\b/giu],
  ['phone', /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?)?\d{3,4}[\s.-]\d{3,4}(?:[\s.-]\d{2,4})?\b/g],
  ['digits', /\d{5,}/g],
];
// The profile's parts that say who the user is, and the placeholder each becomes. A name is matched part by part.
const PROFILE_PARTS = { firstName: 'name', lastName: 'name', preferredName: 'name', email: 'email', phone: 'phone', address: 'street', city: 'city', state: 'state',
  postalCode: 'postal', linkedin: 'link', github: 'link', website: 'link', salary: 'answer', startDate: 'answer' };
const ENTRY_PARTS = { education: { school: 'school', major: 'school' }, experience: { company: 'employer', title: 'title', location: 'city' } };

// profile: the application profile; files: names of files (stored ones, and ones given during the visit).
// Returns scrub(text) → text, and add(category, value) for names heard later. The same value gets the same
// placeholder inside one scrub (one record): «email-1», «name-2».
function makeScrub(profile = {}, files = []) {
  const terms = new Map();
  const add = (category, value) => {
    const text = String(value ?? '').replace(/\s+/g, ' ').trim();
    if (text.length < 2 || terms.has(text.toLowerCase())) return;
    terms.set(text.toLowerCase(), { text, category });
    pattern = null;
  };
  let pattern = null;
  for (const [key, category] of Object.entries(PROFILE_PARTS)) {
    const value = profile?.[key];
    if (typeof value !== 'string' || !value.trim()) continue;
    add(category, value);
    if (category === 'name' || category === 'street') for (const part of value.split(/[\s,.-]+/)) if (part.length >= 2) add(category, part);
    if (category === 'link') add(category, value.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/+$/, ''));
  }
  for (const [list, parts] of Object.entries(ENTRY_PARTS)) {
    for (const entry of Array.isArray(profile?.[list]) ? profile[list] : []) {
      for (const [key, category] of Object.entries(parts)) if (typeof entry?.[key] === 'string') add(category, entry[key]);
    }
  }
  for (const name of files) {
    add('file', name);
    add('file', String(name || '').replace(/\.[a-z0-9]{1,5}$/i, ''));
  }
  const given = new Map();
  const counts = {};
  const placeholder = (category, value) => {
    const seen = `${category}\n${value.toLowerCase()}`;
    if (!given.has(seen)) { counts[category] = (counts[category] || 0) + 1; given.set(seen, `«${category}-${counts[category]}»`); }
    return given.get(seen);
  };
  const build = () => {
    // Longest first, so "Jane Doe" is one placeholder and not two.
    const list = [...terms.values()].sort((a, b) => b.text.length - a.text.length);
    const words = list.filter(item => !CJK.test(item.text)).map(item => escape(item.text));
    const plain = list.filter(item => CJK.test(item.text)).map(item => escape(item.text));
    const parts = [];
    if (words.length) parts.push(`(?<![\\p{L}\\p{N}])(?:${words.join('|')})(?![\\p{L}\\p{N}])`);
    if (plain.length) parts.push(`(?:${plain.join('|')})`);
    pattern = parts.length ? new RegExp(parts.join('|'), 'giu') : /(?!)/g;
  };
  function scrub(value, max = CAPS.text) {
    let text = String(value ?? '').replace(/\s+/g, ' ').trim();
    if (!text) return '';
    if (!pattern) build();
    text = text.replace(pattern, match => placeholder(terms.get(match.toLowerCase())?.category || 'name', match));
    for (const [category, shape] of SHAPES) text = text.replace(shape, match => (/«[a-z]+-\d+»/.test(match) ? match : placeholder(category, match)));
    // A text that shows a file's name is kept as the placeholder alone: a name with spaces may run on before what
    // its shape or the list caught ("Offer from Thistle Bank signed.pdf" shown as it was chosen).
    const file = /«file-\d+»/.exec(text);
    if (file) return file[0];
    return text.slice(0, max);
  }
  return { scrub, add };
}

// A path, without its query and hash, its ids and tokens put out of sight: a segment that is a UUID, has 5 or more
// digits, or is over 20 characters of letters and digits mixed. Each segment goes through the scrub as well.
const UUID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;
function cleanPath(address, scrub = text => text) {
  let pathname = '/';
  try { pathname = new URL(address).pathname || '/'; } catch { return '/'; }
  return pathname.split('/').map(segment => {
    let part = segment;
    try { part = decodeURIComponent(segment); } catch { /* left as it is */ }
    if (!part) return '';
    if (UUID.test(part) || /\d{5,}/.test(part) || (part.length > 20 && /\d/.test(part) && /[a-z]/i.test(part))) return '«id»';
    return scrub(part, 80);
  }).join('/').slice(0, 300) || '/';
}

// ---------- refusals ----------

// A refusal's words (browser.cjs, and what an assistant action failed with) as one of REFUSALS.
const REFUSAL_WORDS = [
  ['declined', /declined|did not allow|said no|not allowed by the user|the user (pressed|chose) (no|cancel)/i],
  ['stopped', /stopped the reply|was stopped|wrote to you|have not read it yet/i],
  // A box put there to catch robots, left empty on purpose.
  ['trap', /to catch robots|leave it empty|label says to leave/i],
  ['human check', /captcha|human check|turnstile|a person\b|not a robot/i],
  ['covered', /covered|lies over|in the way|\bbehind (a|another|the)\b(?! .{0,12}button)|out of reach|could not be reached/i],
  ['no option', /no (option|row|choice) (like|for|that)|not (one of|among) the (options|rows)|options:/i],
  ['did not open', /did not open|no list (opened|showed)|list .*not open|nothing opened/i],
  ['ambiguous', /more than one|ambiguous|which one|several (rows|options|fields) (match|fit)/i],
  ['disabled', /disabled|read-?only|cannot be (changed|typed)/i],
  ['missing', /not found|no (such )?(field|element|ref)|no form|nowhere to attach|no place for|is gone|no longer (there|on the page)|read the page again|missing/i],
];
const refusalCode = (message = '') => REFUSAL_WORDS.find(([, words]) => words.test(String(message)))?.[0] || 'other';

// ---------- elements ----------

// The fixed choices of a list: how many, and the first few (scrubbed). Lists whose rows come from what was typed are
// counted only: an address list repeats the address.
function choicesOf(options, scrub) {
  const list = Array.isArray(options) ? options : [];
  return { count: list.length, first: list.slice(0, CAPS.choices).map(option => scrub(option, CAPS.choiceChars)) };
}

// One snapshot item (browser-page.cjs describe) and its facts (recordFacts) as a recorded element. Only what is
// named here is taken.
function elementOf(item, fact = {}, { scrub, handshake = false } = {}) {
  // What a field draws for a value it holds (a chip, its "Remove …" button) is the answer, not an element.
  if (fact.ofValue) return null;
  // A dropdown named by what it shows (its choice) has no label of its own: the label beside it, or none.
  const label = fact.noLabel ? String(fact.beside || '') : say(item);
  const role = String(item.role || '');
  let kind = null;
  let opens = null;
  if (fact.secret) kind = 'secret';
  else if (fact.human) kind = 'human check';
  else if (role === 'file' || item.picksFile) kind = 'file field';
  else if (fact.upload) kind = 'upload button';
  else if (role === 'select') kind = 'list';
  else if (role === 'radio') kind = 'radio group';
  else if (role === 'checkbox' || role === 'switch') kind = 'checkbox';
  else if (item.opens === 'list' || item.opens === 'suggestions' || role === 'combobox') { kind = 'list that opens'; opens = item.opens === 'suggestions' ? 'suggestions' : 'fixed rows'; }
  else if (role === 'textbox' || role === 'searchbox' || role === 'spinbutton') {
    const type = String(item.type || '');
    kind = fact.tag === 'TEXTAREA' ? 'long text' : ['email', 'tel', 'number', 'date'].includes(type) ? type : 'text';
  } else if (BUTTON_ROLES.has(role)) {
    if (APPLY_ELSEWHERE.test(label)) kind = 'apply elsewhere';
    else if (WAY_IN.test(label)) kind = 'way in';
    else if (NEXT.test(label)) kind = 'next';
    else if (SIGN_IN.test(label)) kind = 'sign in';
    else if (SEND.test(label) && role !== 'link') kind = 'send';
    else if (role !== 'link' && !handshake) kind = 'button';
  }
  if (!kind) return null;
  const element = { ref: String(item.ref || ''), kind };
  // A secret field: its kind only. A human check: its vendor only.
  if (kind === 'secret') return element;
  if (kind === 'human check') return { ...element, vendor: scrub(fact.human, 40) };
  if (opens) element.opens = opens;
  element.label = scrub(item.group && kind === 'radio group' ? item.group : label, kind === 'button' ? 60 : CAPS.text);
  element.labelFrom = LABEL_FROM.includes(fact.labelFrom) ? fact.labelFrom : 'none';
  if (item.required === true) element.required = true;
  if (item.disabled === true) element.disabled = true;
  if (item.offscreen === true) element.offscreen = true;
  if (item.trap === true) element.trap = true;
  // filled: only that an answer is there, and never for a single checkbox, where it is the answer.
  if (kind !== 'checkbox' && !['file field', 'upload button', 'drop zone', 'way in', 'next', 'send', 'sign in', 'apply elsewhere', 'button'].includes(kind)) {
    element.filled = kind === 'radio group' ? item.checked === true : Boolean(item.value);
  }
  if (kind === 'list' || kind === 'radio group' || (kind === 'list that opens' && opens === 'fixed rows')) {
    if (Array.isArray(item.options) && item.options.length) element.choices = choicesOf(item.options, scrub);
  } else if (kind === 'list that opens' && Array.isArray(item.options)) element.suggestions = item.options.length;
  if (Number.isInteger(fact.shadow) && fact.shadow > 0) element.shadow = Math.min(fact.shadow, 20);
  if (fact.frame === 'same site') element.frame = 'same site';
  // The part of the form it is in, by that part's caption.
  if (fact.section) element.section = scrub(fact.section, 60);
  if (kind === 'file field' && fact.file) element.file = { accept: scrub(fact.file.accept || '', 120), multiple: fact.file.multiple === true, hidden: fact.file.hidden === true };
  if (fieldRole(item) && kind !== 'secret') {
    const key = keyOf(label);
    if (key) element.key = key;
  }
  return element;
}

// Radio buttons are one element: the group, by its question, with its choices.
function groupRadios(items) {
  const out = [];
  const groups = new Map();
  for (const item of items) {
    if (item.role !== 'radio' || !item.group) { out.push(item); continue; }
    const group = groups.get(item.group);
    if (group) {
      group.options.push(say(item));
      if (item.checked === true) group.checked = true;
      continue;
    }
    const first = { ...item, options: [say(item)], checked: item.checked === true };
    groups.set(item.group, first);
    out.push(first);
  }
  return out;
}

// A step's fingerprint: its kinds and labels, so a form that changes in place is a new step and the same page read
// twice is not.
const stepPrint = elements => crypto.createHash('sha1').update(elements.filter(item => !['button', 'way in'].includes(item.kind))
  .map(item => `${item.kind}|${item.label || ''}`).sort().join('\n')).digest('hex').slice(0, 8);

// ---------- the recorder ----------

// Single sign-on: the school's or the company's own sign-in, never recorded (R6).
const SSO_HOST = /(^|\.)(okta|oktapreview|onelogin|auth0|duosecurity|pingidentity|pingone)\.(com|net|io)$|^login\.microsoftonline\.com$|^login\.live\.com$|^(sso|idp|adfs|login\.sso)\./i;
const SSO_PATH = /\/(adfs|saml2?|idp|shibboleth|oauth2?\/authorize)(\/|$)|\/cas\/login/i;

const dayOf = at => { const date = new Date(at); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`; };
const hostOf = address => { try { return new URL(address).hostname.toLowerCase(); } catch { return ''; } };
const safeHost = host => host.replace(/[^a-z0-9.-]+/g, '-').slice(0, 80) || 'page';

// dir: <data>/form-records; enabled(): the switch; profile(): the application profile; storedFiles(): the names of
// the resumes, letters and transcripts Dayjob keeps; google(host) and handshake(host): such pages.
function createRecorder({ dir, enabled = () => true, profile = () => ({}), storedFiles = () => [], google = () => false, handshake = () => false,
  log = () => {}, now = Date.now, caps = CAPS } = {}) {
  const visits = new Map();
  let counted = null;
  let writing = Promise.resolve();
  let warnedTime = false;
  // Visits with something not yet written, ended ones too (they have left `visits`).
  const dirty = new Set();
  // Names of files given in a tab before a visit there began: they join its scrub when it does.
  const pendingNames = new Map();

  function open(tabId, address, at) {
    let visit = visits.get(tabId);
    const host = hostOf(address);
    if (visit && !visit.ended) return visit;
    const { scrub, add } = makeScrub(profile() || {}, [...(storedFiles() || []), ...(pendingNames.get(tabId) || [])]);
    pendingNames.delete(tabId);
    visit = { tabId, id: crypto.randomUUID().slice(0, 8), host, started: at, last: at, steps: [], scrub, addName: add, prints: new Set(), away: 0,
      cut: [], ended: null, sources: new Set(), timer: null, written: false, actions: 0 };
    visit.folder = path.join(dir, `${dayOf(at)}_${safeHost(host)}_${visit.id}`);
    visits.set(tabId, visit);
    return visit;
  }
  // The step whose page was read last: a step seen again (Back to an earlier page of the form) is the current one.
  const currentStep = visit => visit?.current || visit?.steps.at(-1) || null;
  // Names of files the user gave in a tab: into its scrub before any step there is built again (browser.cjs hands
  // them over before it reads the page).
  function given(tabId, names = []) {
    const list = (Array.isArray(names) ? names : []).map(name => String(name || '')).filter(Boolean).slice(0, 20);
    if (!list.length) return;
    const visit = visits.get(tabId);
    if (visit && !visit.ended) {
      for (const name of list) { visit.addName('file', name); visit.addName('file', name.replace(/\.[a-z0-9]{1,5}$/i, '')); }
    } else pendingNames.set(tabId, [...(pendingNames.get(tabId) || []), ...list].slice(-20));
  }

  // R6: pages never recorded at all (Google, single sign-on, payment).
  const PAYMENT = /\/(checkout|payment|billing|pay)(\/|$)/i;
  const neverRecorded = (address, facts) => {
    const host = hostOf(address);
    let where = '';
    try { where = new URL(address).pathname; } catch { /* none */ }
    return google(host) || SSO_HOST.test(host) || SSO_PATH.test(where) || PAYMENT.test(where) || (facts || []).some(fact => fact?.card);
  };

  // A page read (by the assistant, Claude over MCP, or for the user's hand): a new step when its elements are a
  // structure not seen in this visit. reading: { url, title, headings, items, facts: { ref: fact }, zones, watched,
  // spots, reached }. Returns the step, or null.
  function saw(tabId, reading, by) {
    if (!enabled()) return null;
    const began = Date.now();
    try {
      const address = String(reading?.url || '');
      if (!/^https?:/i.test(address)) return null;
      const factList = Object.values(reading.facts || {});
      if (neverRecorded(address, factList)) return null;
      const host = hostOf(address);
      const onHandshake = handshake(host);
      const visit = visits.get(tabId);
      // (A row named by its own words in sight: a "Selected" only the chosen row has is no part of its choice.)
      const named = (Array.isArray(reading.items) ? reading.items : []).slice(0, caps.elements * 2)
        .map(item => { const words = reading.facts?.[item.ref]?.rowWords; return typeof words === 'string' && words ? { ...item, name: words } : item; });
      const items = groupRadios(named);
      const keyed = items.filter(item => fieldRole(item) && !reading.facts?.[item.ref]?.secret && keyOf(say(item))).length;
      const fileField = items.some(item => item.role === 'file' || item.picksFile) || (Array.isArray(reading.files) && reading.files.length > 0);
      const form = isForm({ watched: reading.watched === true, keyed, fileField, spots: Array.isArray(reading.spots) ? reading.spots : [] });
      const entrance = !form && items.some(wayIn);
      if (!form && !entrance) {
        if (visit && !visit.ended && host !== visit.host && (visit.away += 1) >= caps.awayLooks) end(tabId, 'left');
        return null;
      }
      // One visit, one application: the way in to another after a form was filled in starts a visit of its own.
      if (entrance && visit && !visit.ended && visit.steps.some(step => !step.wayInOnly && !step.skipped)) end(tabId, 'left');
      const at = now();
      const live = open(tabId, address, at);
      live.away = 0;
      if (live.steps.length >= caps.steps) { if (!live.cut.includes('steps')) live.cut.push('steps'); return null; }
      const { scrub } = live;
      // The elements, by the facts named in elementOf; on a page that is no form yet, its way in only.
      let elements = [];
      for (const item of entrance ? items.filter(wayIn) : items) {
        const element = elementOf(item, reading.facts?.[item.ref] || {}, { scrub, handshake: onHandshake });
        if (element) elements.push(element);
      }
      if (!entrance) {
        // Drop zones, file fields the page keeps out of sight, and checks that the visitor is a person.
        for (const [index, zone] of (Array.isArray(reading.drops) ? reading.drops.slice(0, 12) : []).entries()) {
          const takenFor = takenForOf([{ ref: null, name: zone.label || '', about: zone.about || '' }]);
          elements.push({ ref: `z${index + 1}`, kind: 'drop zone', label: scrub(zone.label || ''), labelFrom: 'text beside it', ...(zone.shadow > 0 ? { shadow: Math.min(zone.shadow, 20) } : {}),
            ...(takenFor ? { file: { takenFor } } : {}) });
        }
        for (const [index, field] of (Array.isArray(reading.files) ? reading.files.slice(0, 12) : []).entries()) {
          const label = scrub(field.label || '');
          if (field.ref && elements.some(item => item.ref === field.ref)) {
            const element = elements.find(item => item.ref === field.ref);
            if (element.kind === 'file field') element.file = { accept: scrub(field.accept || '', 120), multiple: field.multiple === true, hidden: field.hidden === true };
            continue;
          }
          if (elements.some(item => item.kind === 'file field' && item.label === label && label)) continue;
          elements.push({ ref: field.ref || `f${index + 1}`, kind: 'file field', label, labelFrom: 'none', file: { accept: scrub(field.accept || '', 120), multiple: field.multiple === true, hidden: field.hidden === true },
            ...(field.shadow > 0 ? { shadow: Math.min(field.shadow, 20) } : {}), ...(field.frame === 'same site' ? { frame: 'same site' } : {}) });
        }
        for (const [index, vendor] of (Array.isArray(reading.humans) ? reading.humans.slice(0, 3) : []).entries()) {
          elements.push({ ref: `h${index + 1}`, kind: 'human check', vendor: scrub(vendor, 40) });
        }
      }
      // Plain buttons only beside a field that is recorded, at most 40, and none on Handshake.
      let buttons = 0;
      elements = elements.filter(element => element.kind !== 'button' || (!entrance && !onHandshake && (buttons += 1) <= caps.buttons));
      // (The fingerprint is of every element, so a step cut short is still told from the next.)
      const print = stepPrint(elements);
      let cut = false;
      if (elements.length > caps.elements) { elements = elements.slice(0, caps.elements); cut = true; }
      if (live.prints.has(print)) {
        live.current = live.steps.find(step => step.fingerprint === print) || live.current;
        return null;
      }
      // The upload places the page has: what 自动填写 would give each (from its own picker), by its words.
      for (const spot of Array.isArray(reading.spots) ? reading.spots : []) {
        const takenFor = takenForOf([spot]);
        const element = spot.ref ? elements.find(item => item.ref === spot.ref) : null;
        if (element && takenFor) element.file = { ...(element.file || {}), takenFor };
      }
      const previous = currentStep(live);
      const step = {
        n: live.steps.length + 1, ms: at - live.started, path: cleanPath(address, scrub), frame: 'top', ...(host !== live.host ? { host } : {}),
        reached: REACHED.includes(reading.reached) ? reading.reached : previous && previous.path === cleanPath(address, scrub) ? 'change in place' : 'navigation',
        ...(previous?.lastPressed ? { via: previous.lastPressed } : {}),
        ...(onHandshake ? {} : { title: scrub(reading.title || '', 120), headings: (Array.isArray(reading.headings) ? reading.headings : []).slice(0, caps.headings).map(text => scrub(text, 120)).filter(Boolean) }),
        ...(factList.some(fact => fact?.password) ? { signIn: true } : {}),
        ...(entrance ? { wayInOnly: true } : {}),
        ...(cut ? { cut: 'elements' } : reading.cut === 'time' ? { cut: 'time' } : {}),
        fingerprint: print, elements, actions: [],
      };
      if (Date.now() - began > caps.stepMs) {
        if (!warnedTime) { warnedTime = true; log('[dayjob] form record: a step took too long to build and was skipped'); }
        live.steps.push({ n: live.steps.length + 1, ms: at - live.started, skipped: 'time' });
        live.current = null;
        schedule(live);
        return null;
      }
      live.prints.add(print);
      live.steps.push(step);
      live.current = step;
      live.last = at;
      if (HANDS.includes(by)) live.sources.add(by);
      schedule(live);
      return step;
    } catch (error) { log(`[dayjob] form record: ${error.message}`); return null; }
  }

  // What 自动填写 read of the page (autofill.cjs scan): its fields join the step's elements, matched by kind and label,
  // with the key it gives each; a field the reading did not list is added with a ref of its own (a3.12: frame 3,
  // field 12). files: its file fields (accept, multiple, which one it takes for the resume).
  const BOXES = new Set(['text', 'email', 'tel', 'number', 'date', 'long text', 'list', 'list that opens']);
  const SCAN_KIND = { text: 'text', select: 'list', checkbox: 'checkbox', file: 'file field', combo: 'list that opens', radio: 'radio group' };
  function scanned(tabId, { url, fields = [], files = [], resumeField = null, title = '', headings = [] }) {
    if (!enabled()) return null;
    try {
      if (!/^https?:/i.test(String(url || '')) || neverRecorded(url, [])) return null;
      if (!isForm({ keyed: fields.filter(field => keyOf(field.label || '', field)).length, fileField: files.length > 0 })) return null;
      const at = now();
      const visit = open(tabId, url, at);
      visit.sources.add('autofill');
      let step = currentStep(visit);
      const { scrub } = visit;
      if (!step || step.skipped || step.path !== cleanPath(url, scrub)) {
        if (visit.steps.length >= caps.steps) return null;
        step = { n: visit.steps.length + 1, ms: at - visit.started, path: cleanPath(url, scrub), frame: 'top', reached: 'navigation',
          ...(handshake(hostOf(url)) ? {} : { title: scrub(title, 120), headings: headings.slice(0, caps.headings).map(text => scrub(text, 120)).filter(Boolean) }),
          fingerprint: '', elements: [], actions: [] };
        visit.steps.push(step);
        visit.current = step;
      }
      const refs = [];
      for (const field of [...fields, ...files.map(file => ({ ...file, kind: 'file' }))].slice(0, caps.elements)) {
        const kind = field.kind === 'text' && ['email', 'tel', 'number', 'date'].includes(field.type) ? field.type : field.kind === 'text' && field.type === 'textarea' ? 'long text' : SCAN_KIND[field.kind];
        if (!kind) { refs.push(null); continue; }
        const label = scrub(field.label || field.name || field.placeholder || '');
        // The same box may be read as another kind by each reader (a Workday prompt is a text box to 自动填写 and a
        // list that opens to the page reader): one element, by its label.
        let element = step.elements.find(item => item.kind === kind && same(item.label, label) && !item.matched)
          || (BOXES.has(kind) ? step.elements.find(item => BOXES.has(item.kind) && same(item.label, label) && !item.matched) : null);
        if (!element && step.elements.length < caps.elements) {
          element = { ref: `a${Number(field.frame) || 0}.${Number(field.index) || 0}`, kind, label, labelFrom: 'none' };
          if (field.required === true) element.required = true;
          if (kind === 'list' && Array.isArray(field.options)) element.choices = choicesOf(field.options, scrub);
          if (Number(field.frame) > 0) element.frame = 'other site';
          step.elements.push(element);
        }
        if (!element) { refs.push(null); continue; }
        element.matched = true;
        const key = kind === 'file field' ? null : keyOf(field.label || '', field);
        if (key) element.key = key;
        if (kind === 'file field') {
          element.file = { ...(element.file || {}), accept: scrub(field.accept || '', 120), ...(field.multiple === true ? { multiple: true } : {}),
            ...(resumeField && resumeField.index === field.index && resumeField.frame === field.frame ? { takenFor: 'resume' } : {}) };
        }
        refs.push(element.ref);
      }
      for (const element of step.elements) delete element.matched;
      step.fingerprint = stepPrint(step.elements);
      visit.prints.add(step.fingerprint);
      schedule(visit);
      return refs;
    } catch (error) { log(`[dayjob] form record: ${error.message}`); return null; }
  }

  // What was done: { by, ref, did, ok, code, file, after }. ref may be null (a list a page drew of divs, whose owner
  // the page does not say). code: a refusal's words, made one of REFUSALS here.
  function did(tabId, entry) {
    if (!enabled()) return;
    const visit = visits.get(tabId);
    const step = currentStep(visit);
    if (!visit || visit.ended || !step || step.skipped) return;
    if (!HANDS.includes(entry.by) || !DONE.includes(entry.did)) return;
    if (visit.actions >= caps.actions) { if (!visit.cut.includes('actions')) visit.cut.push('actions'); return; }
    visit.actions += 1;
    visit.sources.add(entry.by);
    let element = entry.ref ? step.elements.find(item => item.ref === entry.ref) || null : null;
    const file = entry.did === 'gave a file' ? (FILE_KINDS.includes(entry.file) ? entry.file : 'other') : null;
    // A file given with no ref: the place the page has for that file, when there is one.
    if (!element && file && file !== 'other') {
      const places = step.elements.filter(item => item.file?.takenFor === file);
      if (places.length === 1) element = places[0];
    }
    // What a press or typing was, by what it was done to: a box ticked, a row of a list chosen.
    let what = entry.did;
    if (element && what === 'pressed' && element.kind === 'checkbox') what = 'ticked';
    else if (element && what === 'pressed' && element.kind === 'radio group') what = 'chose a row';
    else if (element && what === 'typed' && (element.kind === 'list' || (element.kind === 'list that opens' && element.opens === 'fixed rows'))) what = 'chose a row';
    const action = { i: step.actions.length + 1, ms: now() - visit.started, by: entry.by, ref: element ? element.ref : null, did: what };
    if (file) action.file = file;
    if (entry.by !== 'user') {
      action.ok = entry.ok === true;
      if (!action.ok) action.refusal = REFUSALS.includes(entry.code) ? entry.code : FILE_REASONS.includes(entry.reason) ? entry.reason : refusalCode(entry.message);
    }
    // The user's own hand after a refusal of Dayjob's on the same element: what a later test expects.
    if (entry.by === 'user' && action.ref) {
      const failed = [...step.actions].reverse().find(item => item.by !== 'user' && item.ref === action.ref && item.ok === false);
      if (failed) action.after = failed.i;
    }
    step.actions.push(action);
    if (entry.did === 'pressed' && action.ref) step.lastPressed = action.ref;
    visit.last = now();
    schedule(visit);
  }

  // The user's own hand, as the page's listeners heard it: [{ at, what, label, kind, files }]. Whatever was heard
  // during an action of Dayjob's (spans: [[from, to]]) or that was no trusted event is dropped before this. The
  // names of files given are taken into the scrub and never kept.
  const HEARD_KIND = { text: ['text', 'email', 'tel', 'number', 'date', 'long text'], select: ['list'], list: ['list that opens', 'list'], radio: ['radio group'],
    checkbox: ['checkbox'], file: ['file field', 'upload button', 'drop zone'], button: ['button', 'next', 'send', 'sign in', 'way in', 'apply elsewhere', 'upload button'] };
  function heard(tabId, events = [], spans = []) {
    if (!enabled()) return;
    const visit = visits.get(tabId);
    if (!visit || visit.ended) return;
    for (const event of events.slice(0, 50)) {
      given(tabId, Array.isArray(event?.files) ? event.files.slice(0, 10) : []);
      const at = Number(event?.at) || 0;
      if (spans.some(([from, to]) => at >= from - 100 && at <= to + caps.ownMarginMs)) continue;
      const step = currentStep(visit);
      if (!step || step.skipped) continue;
      const label = visit.scrub(event.label || '');
      const kinds = HEARD_KIND[event.kind] || [];
      const matches = label ? step.elements.filter(item => kinds.includes(item.kind) && same(item.label, label)) : [];
      const what = { typed: 'typed', chose: 'chose a row', ticked: 'ticked', file: 'gave a file', pressed: 'pressed' }[event.what];
      if (!what) continue;
      did(tabId, { by: 'user', ref: matches.length === 1 ? matches[0].ref : null, did: what, ...(what === 'gave a file' ? { file: 'other' } : {}) });
    }
  }

  function end(tabId, how) {
    const visit = visits.get(tabId);
    if (!visit || visit.ended) return;
    visit.ended = ENDED.includes(how) ? how : 'left';
    visits.delete(tabId);
    if (how === 'closed') pendingNames.delete(tabId);
    schedule(visit, true);
  }
  // A visit with no new step for 45 minutes is over.
  function sweep() {
    for (const [tabId, visit] of visits) if (now() - visit.last > caps.idleMs) end(tabId, 'idle');
  }

  // ---------- writing ----------

  function recordOf(visit) {
    return { version: 1, started: dayOf(visit.started), host: visit.host, ...(visit.ended ? { ended: visit.ended } : {}),
      source: HANDS.filter(hand => visit.sources.has(hand)), ...(visit.cut.length ? { cut: visit.cut } : {}),
      steps: visit.steps.map(({ lastPressed, ...step }) => step) };
  }
  function schedule(visit, soon = false) {
    dirty.add(visit);
    clearTimeout(visit.timer);
    visit.timer = setTimeout(() => queue(visit), soon ? 0 : caps.writeMs);
    visit.timer.unref?.();
  }
  function queue(visit) {
    dirty.delete(visit);
    writing = writing.then(() => write(visit)).catch(error => log(`[dayjob] form record: ${error.message}`));
    return writing;
  }
  async function write(visit) {
    // Switched off: nothing more is written, not even the end of a visit already open.
    if (!enabled()) return;
    if (!visit.steps.some(step => !step.skipped)) return;
    let text = JSON.stringify(recordOf(visit), null, 1);
    // Too large: the last steps go, and the record says so.
    while (Buffer.byteLength(text) > caps.fileBytes && visit.steps.length > 1) {
      visit.steps.pop();
      if (!visit.cut.includes('size')) visit.cut.push('size');
      text = JSON.stringify(recordOf(visit), null, 1);
    }
    if (Buffer.byteLength(text) > caps.fileBytes) return;
    await fs.promises.mkdir(visit.folder, { recursive: true });
    const file = path.join(visit.folder, 'record.json');
    await fs.promises.writeFile(`${file}.tmp`, text);
    await fs.promises.rename(`${file}.tmp`, file);
    if (!visit.written) { visit.written = true; counted = null; await prune(); }
  }
  // The oldest records go once there are more than 300 or they take more than 50 MB.
  async function prune() {
    let folders = [];
    try { folders = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
    const records = [];
    for (const item of folders) {
      if (!item.isDirectory()) continue;
      const file = path.join(dir, item.name, 'record.json');
      try { const stat = await fs.promises.stat(file); records.push({ folder: path.join(dir, item.name), at: stat.mtimeMs, bytes: stat.size }); } catch { /* not a record */ }
    }
    records.sort((a, b) => a.at - b.at);
    let total = records.reduce((sum, item) => sum + item.bytes, 0);
    const live = new Set([...visits.values()].map(visit => visit.folder));
    while (records.length > caps.records || total > caps.totalBytes) {
      const oldest = records.shift();
      if (!oldest) break;
      if (live.has(oldest.folder)) continue;
      total -= oldest.bytes;
      await fs.promises.rm(oldest.folder, { recursive: true, force: true });
    }
    counted = null;
  }
  function count() {
    if (counted !== null) return counted;
    try { counted = fs.readdirSync(dir, { withFileTypes: true }).filter(item => item.isDirectory() && fs.existsSync(path.join(dir, item.name, 'record.json'))).length; } catch { counted = 0; }
    return counted;
  }
  // Everything waiting is written now (tests, and Dayjob quitting).
  async function flush() {
    for (const visit of [...dirty]) { clearTimeout(visit.timer); queue(visit); }
    await writing;
  }
  // Switched off: what is open ends, and nothing more is read or written.
  function stop() { for (const tabId of [...visits.keys()]) end(tabId, 'switched off'); pendingNames.clear(); }

  return { saw, scanned, did, heard, given, end, sweep, count, flush, stop, open: tabId => visits.get(tabId) || null };
}

module.exports = { createRecorder, makeScrub, cleanPath, refusalCode, elementOf, groupRadios, isForm, wayIn, stepPrint, CAPS, KINDS, REFUSALS, DONE, HANDS, LABEL_FROM };
