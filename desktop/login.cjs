// The Dayjob browser's side of the password vault (vault.cjs). This script
// runs in its own isolated world in the page, which the page's own scripts
// cannot reach. It finds a login form (one password box, with the user name
// box before it) or a sign-up form (a new password typed twice), fills a saved
// sign-in into a login form and, for 自动登录, sends it, and reports a password
// the user typed so that Dayjob can offer to keep it. For an account the
// assistant creates (注册新账户) it puts a password Dayjob made up into the
// sign-up form's password boxes.
// For 邮箱验证码 it finds the box a site shows for a code it sent by mail, and
// puts in the code Dayjob read from the user's mail.
// For 重设登录 (a sign-in the site refused, for an account that is there) it finds
// the form that asks for a reset and puts the account's user name in, and later
// puts a new password Dayjob made up into the form that sets one.
// For 用 Google 注册 it finds the page's "Sign up / in with Google" button.
const { HIDDEN_SOURCE } = require('./page-hidden.cjs');
const { SHADOW_SOURCE } = require('./page-shadow.cjs');
const { CODE_SOURCE } = require('./page-code.cjs');

// makeHidden: page-hidden.cjs, which says what a page keeps away from the person looking at it.
// makeShadow: page-shadow.cjs, the ways through the shadow roots of a page built of web components.
// makeCode: page-code.cjs, which box or row of boxes is the one for a code a site sent.
function installLogin(makeHidden, makeShadow, makeCode) {
  if (globalThis.dayjobLogin) return globalThis.dayjobLogin;
  const hidden = makeHidden();
  // What Dayjob put into each password box, so that it is not offered back.
  const mine = new WeakMap();
  const clean = (value, max = 200) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  const USERISH = /user|email|e-mail|login|account|phone|mobile|账号|用户名|邮箱|手机/i;
  // A button that sends a sign-in, and ones that only look like it (another way to sign in, or to sign up).
  const SENDS = /sign ?in|log ?in|login|continue|next|submit|^go$|登录|登入|继续|下一步|确定|提交/i;
  const ELSEWHERE = /sign ?up|register|create|forgot|reset|google|apple|facebook|microsoft|linkedin|github|sso|passkey|code|magic|subscribe|newsletter|注册|忘记|创建|验证码|订阅/i;
  // What says a form creates an account, and what says it signs in to one.
  const SIGNS_UP = /sign[ -]?up|register|registration|create (an |a |your |my |new )*account|join (us|now)|get started|new (user|account)|注册|创建账[号户]|新用户|新账[号户]/i;
  const SIGNS_IN = /sign[ -]?in|log[ -]?in|登录|登入/i;
  const EMAILISH = /e-?mail|邮箱|电子邮件/i;
  const NAMEISH = /user|login|account|用户名|账号/i;
  // The first step of a two-step sign-in is only filled on a page that says it is about signing in.
  const SIGNIN_PAGE = /log[ _-]?in|sign[ _-]?in|signin|auth|account|identifier|sso|登录|登入/i;
  // 重设登录. What says a page asks which account has lost its password, and what says a form sets a new one.
  const RECOVERS = /forgot|forgotten|reset|recover|can(no|')t (sign|log) ?in|trouble (signing|logging) in|找回|忘记|重置|重设/i;
  const RENEWS = /reset|new password|(change|update|set|choose) (a |your |my |the )?(new )?password|找回密码|重置|重设|新密码|修改密码|设置密码/i;

  // 组件 (page-shadow.cjs). The part of the page a box's form is: its form, else the nearest dialog, section or main
  // around it. A box inside a component's shadow root has the rest of its form outside that root: the boxes around
  // it are looked through, out of the shadow roots, and without one of them the document is the form. What is in
  // such a form is looked for in the shadow roots within it too, and its boxes are put in order by where they are
  // drawn (the order of two boxes in different shadow roots is not the page's to say).
  const shade = makeShadow();
  const { upOf, deepAll, deepText } = shade;
  const PARTS = '[role="form"], [role="dialog"], section, main';
  const shadowed = node => Boolean(node?.getRootNode?.()?.host);
  function scopeOf(box, fallback) {
    if (box.form) return box.form;
    if (!shadowed(box)) return box.closest(PARTS) || fallback;
    for (let node = upOf(box), depth = 0; node && depth < 200; node = upOf(node), depth += 1) if (node.matches?.(`form, ${PARTS}`)) return node;
    return box.ownerDocument;
  }
  function precedes(one, two) {
    if (one.getRootNode() === two.getRootNode()) return Boolean(one.compareDocumentPosition(two) & Node.DOCUMENT_POSITION_FOLLOWING);
    const a = one.getBoundingClientRect();
    const b = two.getBoundingClientRect();
    return a.top < b.top - 2 || (Math.abs(a.top - b.top) <= 2 && a.left < b.left);
  }

  function roots() {
    const found = [];
    const visit = root => {
      found.push(root);
      for (const element of root.querySelectorAll('*')) {
        if (element.shadowRoot) { shade.seen(); visit(element.shadowRoot); }
        if (element.tagName !== 'IFRAME' && element.tagName !== 'FRAME') continue;
        let inner = null;
        try { inner = element.contentDocument; } catch { /* another site's frame is never filled */ }
        if (inner?.documentElement) visit(inner);
      }
    };
    visit(document);
    return found;
  }
  const usable = element => element.isConnected && !element.disabled && !element.readOnly && element.getBoundingClientRect().width > 0
    && element.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) !== false && !hidden(element);
  const describe = element => `${element.name} ${element.id} ${element.placeholder} ${element.getAttribute('aria-label') || ''} ${[...(element.labels || [])].map(label => label.innerText).join(' ')}`;

  function userBox(password, scope) {
    const boxes = deepAll(scope, 'input').filter(input => usable(input) && ['text', 'email', 'tel'].includes(input.type) && precedes(input, password));
    return boxes.find(input => /username|email/.test(input.autocomplete || '')) || boxes.reverse().find(input => USERISH.test(describe(input))) || boxes[0] || null;
  }
  const disabled = element => element.disabled || element.getAttribute('aria-disabled') === 'true';
  const label = element => clean(element.innerText || element.value || element.getAttribute('aria-label') || element.title || deepText(element, 80), 80);
  // On the public TikTok careers sign-in page, one button sits outside
  // the form. Never borrow a button from a different form or from a reset.
  function adjacentSignIn(box) {
    const form = box.form;
    if (!form || box.type !== 'password' || !['https://lifeattiktok.com', 'https://www.lifeattiktok.com'].includes(location.origin)
        || !/^\/login\/?$/i.test(location.pathname) || !SIGNS_IN.test(document.title)) return null;
    const part = form.parentElement;
    if (!part || part.querySelectorAll('form').length !== 1 || form.querySelectorAll('input[type="password"]').length !== 1) return null;
    const matches = [...part.querySelectorAll('button')].filter(b => !b.form && !hidden(b) && b.getBoundingClientRect().width > 0
      && /^(?:sign in|log in|登录|登入)$/i.test(label(b)));
    return matches.length === 1 ? matches[0] : null;
  }
  // The button that sends the form a box is in: the form's own submit button, or one named like signing in.
  function sender(box) {
    const scope = scopeOf(box, box.getRootNode());
    const buttons = deepAll(scope, 'button, input[type="submit"], input[type="image"], [role="button"]')
      .filter(button => button.isConnected && button.getBoundingClientRect().width > 0 && !hidden(button) && !ELSEWHERE.test(label(button)));
    const submits = button => box.form && button.form === box.form && (button.tagName === 'INPUT' || (button.type || 'submit') === 'submit');
    return buttons.find(button => submits(button) && SENDS.test(label(button))) || buttons.find(button => SENDS.test(label(button)))
      || (buttons.filter(submits).length === 1 ? buttons.find(submits) : adjacentSignIn(box));
  }
  // Sends a box's form: its button, or the form itself, or Enter in the box (pressed by Dayjob as real input).
  function send(box) {
    const button = sender(box);
    if (button && disabled(button)) return { waiting: true };
    if (button) { button.click(); return { sent: true }; }
    if (box.form) { box.form.requestSubmit(); return { sent: true }; }
    box.focus({ preventScroll: true });
    return { enter: true };
  }
  // The buttons that send the form a password box is in, and what the form is headed.
  function ownButtons(password, scope) {
    const buttons = deepAll(scope, 'button, input[type="submit"], [role="button"]').filter(button => button.isConnected && button.getBoundingClientRect().width > 0 && !hidden(button));
    const own = buttons.filter(button => !password.form || button.form === password.form).filter(button => button.tagName === 'INPUT' || (button.type || 'submit') === 'submit');
    return (own.length ? own : buttons).map(label).join(' | ') || (adjacentSignIn(password)?.innerText || '').trim();
  }
  const headed = scope => clean([...scope.querySelectorAll('h1, h2, h3, legend')].map(item => item.innerText).join(' ') || document.querySelector('h1')?.innerText || '', 300);
  // Whether a form sets a new password for an account that is there (a reset): its heading, its button or the
  // page says so, and its button does not say it signs in or signs up.
  function renews(password, scope) {
    const says = ownButtons(password, scope);
    if (SIGNS_IN.test(says) || SIGNS_UP.test(says)) return false;
    return RENEWS.test(`${says} ${headed(scope)} ${document.title} ${location.pathname.replace(/[-_/]+/g, ' ')}`);
  }
  // Some recruitment portals deliberately disable browser autofill with
  // new-password on their sign-in page. Require all the independent signals
  // of an existing-account form before overriding that hint.
  function explicitSignIn(password, scope, user) {
    const path = location.pathname.replace(/[-_]+/g, ' ');
    if (!['https://lifeattiktok.com', 'https://www.lifeattiktok.com'].includes(location.origin)) return false;
    if (!user || !SIGNS_IN.test(path) || SIGNS_UP.test(path) || RECOVERS.test(path)) return false;
    const action = ownButtons(password, scope);
    const before = scope.previousElementSibling;
    const heading = headed(scope) || (before?.matches('h1,h2,h3') ? label(before) : '');
    return SIGNS_IN.test(action) && !SIGNS_UP.test(action) && !RENEWS.test(action)
      && !SIGNS_UP.test(heading) && !RENEWS.test(heading)
      && (SIGNS_IN.test(heading) || SIGNS_IN.test(document.title))
      && (user.type === 'email' || USERISH.test(describe(user)));
  }
  // The login or sign-up form on the page, if there is one.
  function form() {
    for (const root of roots()) {
      for (const password of root.querySelectorAll('input[type="password"]')) {
        if (!usable(password)) continue;
        const scope = scopeOf(password, root);
        const boxes = deepAll(scope, 'input[type="password"]').filter(usable);
        if (boxes.length > 2) continue;
        // A form that sets a new password is not a login form, even with one plain box: a saved sign-in is never
        // filled into it, let alone sent.
        const user = userBox(boxes[0], scope);
        const signup = boxes.length === 2 || renews(boxes[0], scope)
          || (password.autocomplete === 'new-password' && !explicitSignIn(password, scope, user));
        return { kind: signup ? 'signup' : 'login', password: boxes[0], again: boxes[1] || null, user };
      }
    }
    return null;
  }
  // 注册新账户. The box of a sign-up form that names the account: its email, else its user name; never a phone
  // number or a person's name, which a sign-up form also asks for.
  function accountBox(password, scope) {
    const boxes = deepAll(scope, 'input').filter(input => usable(input) && ['text', 'email'].includes(input.type) && precedes(input, password));
    return boxes.find(input => /username|email/.test(input.autocomplete || '')) || boxes.find(input => input.type === 'email' || EMAILISH.test(describe(input)))
      || boxes.find(input => NAMEISH.test(describe(input))) || null;
  }
  // Whether a form creates an account. One that asks for the password twice, or calls it new, does. One with a
  // single plain password box does only when its own button says so, or the page does and its button does not
  // say it signs in.
  function creates(found) {
    if (found.kind === 'signup') return true;
    const scope = scopeOf(found.password, found.password.getRootNode());
    const says = ownButtons(found.password, scope);
    if (SIGNS_UP.test(says)) return true;
    if (SIGNS_IN.test(says)) return false;
    const heading = headed(scope);
    const about = `${heading} ${document.title} ${location.pathname}`;
    return SIGNS_UP.test(about) && !SIGNS_IN.test(heading);
  }
  // What Dayjob needs to know before it makes a password up: is this a sign-up form, which account it is for, and
  // how long a password its box takes.
  function signup() {
    const found = form();
    if (!found) return { form: null };
    const user = accountBox(found.password, scopeOf(found.password, found.password.getRootNode()));
    const size = name => { const value = Number(found.password.getAttribute(name)); return Number.isInteger(value) && value > 0 ? value : null; };
    return { form: found.kind, creates: creates(found), userBox: Boolean(user), username: clean(user?.value), min: size('minlength'), max: size('maxlength'), boxes: found.again ? 2 : 1 };
  }
  // Puts the new password into the sign-up form's password box, and the box that asks for it again. renew: into
  // a form that sets a new password for an account that is there (Dayjob has looked at it with renewal()).
  function setNew({ password, renew = false }) {
    const found = form();
    if (!found || (renew ? found.kind !== 'signup' : !creates(found))) return { set: false };
    for (const box of [found.password, found.again].filter(Boolean)) {
      set(box, password);
      mine.set(box, password);
      box.blur();
    }
    return { set: found.password.value === password && (!found.again || found.again.value === password), boxes: found.again ? 2 : 1 };
  }
  // A user name typed on a page without a password box: the first step of a two-step sign-in.
  function loneUser() {
    for (const root of roots()) {
      for (const input of root.querySelectorAll('input')) {
        if (!usable(input) || !['text', 'email', 'tel'].includes(input.type) || !input.value) continue;
        if (/username|email/.test(input.autocomplete || '') || input.type === 'email' || USERISH.test(describe(input))) return clean(input.value);
      }
    }
    return '';
  }
  // The user name box of a two-step sign-in's first step: the only box in its form, asking for a user name or
  // email, with a button to go on, on a page about signing in; never a newsletter or search box.
  function userStep() {
    if (!SIGNIN_PAGE.test(`${location.pathname} ${location.hostname} ${document.title}`)) return null;
    // A page that asks which account has lost its password looks the same, and sending a user name there asks
    // for a reset: never by itself.
    if (recoverBox()) return null;
    const boxes = [...document.querySelectorAll('input')].filter(input => usable(input) && !['hidden', 'checkbox', 'radio', 'submit', 'button', 'image', 'file'].includes(input.type));
    const box = boxes.find(input => /username|email/.test(input.autocomplete || '') || input.type === 'email' || (['text', 'tel'].includes(input.type) && USERISH.test(describe(input))));
    if (!box || /search/i.test(`${box.type} ${describe(box)}`)) return null;
    const scope = box.form || box.closest('[role="form"], [role="dialog"], section, main');
    if (!scope || boxes.filter(input => scope.contains(input)).length !== 1 || !sender(box)) return null;
    return box;
  }
  function probe() {
    const found = form();
    if (!found) {
      const step = userStep();
      return { form: null, user: loneUser(), step: step ? (step.value ? 'typed' : 'empty') : null };
    }
    const { kind, password, again, user } = found;
    const value = password.value;
    const typed = value && mine.get(password) !== value && (!again || again.value === value) ? { username: clean(user?.value), password: value } : null;
    return { form: kind, empty: !value, filledByDayjob: mine.has(password), typed };
  }
  function set(element, value) {
    element.focus({ preventScroll: true });
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')?.set;
    if (setter) setter.call(element, value); else element.value = value;
    element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    try { element.animate([{ boxShadow: '0 0 0 3px rgba(18, 130, 94, 0.55)' }, { boxShadow: '0 0 0 3px rgba(18, 130, 94, 0)' }], { duration: 1800 }); } catch { /* cosmetic */ }
  }
  // Into a login form only; a box that has something in it is left alone
  // unless the user picked this sign-in themselves.
  function fill({ username, password, replace }) {
    const found = form();
    if (!found || found.kind !== 'login' || (found.password.value && !replace)) return { filled: false };
    if (found.user && username && (replace || !found.user.value)) set(found.user, username);
    set(found.password, password);
    mine.set(found.password, password);
    found.password.blur();
    return { filled: true };
  }
  // 自动登录: sends the login form, but only while it still holds the password Dayjob put in.
  function submit() {
    const found = form();
    if (!found || found.kind !== 'login' || !found.password.value || mine.get(found.password) !== found.password.value) return { sent: false };
    return send(found.password);
  }
  // The first step of a two-step sign-in: the user name, then on to the password page.
  function fillUser({ username }) {
    const box = userStep();
    if (!box || box.value || !username) return { filled: false };
    set(box, username);
    return { filled: true };
  }
  function sendUser() {
    const box = userStep();
    return box?.value ? send(box) : { sent: false };
  }
  // ---------- 重设登录 ----------
  // The box of the form that asks for a reset: for the account's email or user name, on a page with no password
  // box whose heading, button or address is about a forgotten password.
  function recoverBox() {
    if (roots().some(root => [...root.querySelectorAll('input[type="password"]')].some(usable))) return null;
    const boxes = roots().flatMap(root => [...root.querySelectorAll('input')]).filter(input => usable(input) && ['text', 'email', 'tel'].includes(input.type));
    const ibm = ['https://www.ibm.com', 'https://login.ibm.com', 'https://ibm.com'].includes(location.origin);
    const box = boxes.find(input => /username|email/.test(input.autocomplete || '') || input.type === 'email' || USERISH.test(describe(input))
      || (ibm && [input.id, input.name].some(id => /^ibmid$/i.test(id))));
    if (!box || /search/i.test(`${box.type} ${describe(box)}`)) return null;
    const scope = box.form || box.closest('[role="form"], [role="dialog"], section, main') || document.body;
    const buttons = [...scope.querySelectorAll('button, input[type="submit"], [role="button"]')].filter(button => button.isConnected && button.getBoundingClientRect().width > 0 && !hidden(button)).map(label).join(' | ');
    const about = `${buttons} ${headed(scope)} ${document.title} ${location.pathname.replace(/[-_/]+/g, ' ')}`;
    return RECOVERS.test(about) && !SIGNS_UP.test(buttons) ? box : null;
  }
  // What Dayjob needs to know before it asks for a reset: is this such a form, and what its box holds.
  function recover() {
    const box = recoverBox();
    return box ? { box: true, value: clean(box.value) } : { box: false };
  }
  // The account's user name goes into the box. Nothing is sent.
  function fillRecover({ username }) {
    const box = recoverBox();
    if (!box || !username) return { filled: false };
    if (box.value !== username) set(box, username);
    box.blur();
    return { filled: box.value === username };
  }
  // What Dayjob needs to know before it makes a new password up for an account that is there: is this a form that
  // sets one (says: its own words say so), does it ask for the account again, and how long a password its box takes.
  function renewal() {
    const found = form();
    if (!found) return { form: null };
    const scope = scopeOf(found.password, found.password.getRootNode());
    const size = name => { const value = Number(found.password.getAttribute(name)); return Number.isInteger(value) && value > 0 ? value : null; };
    return { form: found.kind, says: renews(found.password, scope), signsUp: SIGNS_UP.test(ownButtons(found.password, scope)), min: size('minlength'), max: size('maxlength'), boxes: found.again ? 2 : 1 };
  }
  // ---------- 邮箱验证码 ----------
  // The box for a code a site sent (a "verification code", a "one-time code"): one box, or a row of boxes that
  // take one character each (page-code.cjs says which). A box that only says "code" counts when what stands
  // around it is about verifying; a postal, country or promo code never does.
  const codes = makeCode();
  const { CODE_ABOUT, BY_MAIL, BY_OTHER, LINK_SENT } = codes;
  const around = box => {
    const scope = box.form || box.closest('[role="dialog"], [role="form"], section, main') || document.body;
    return clean(`${scope?.innerText || ''} ${document.querySelector('h1')?.innerText || ''} ${document.title}`, 1500);
  };
  const CODE_TYPES = ['text', 'tel', 'number', '', 'email', 'search'];
  function codeBoxes() {
    const inputs = roots().flatMap(root => [...root.querySelectorAll('input')])
      .filter(input => usable(input) && (CODE_TYPES.includes(input.type) || (input.type === 'password' && (/one-time-code/.test(input.autocomplete || '') || input.maxLength === 1))));
    return codes.find(inputs, { upOf, usable });
  }
  // Whether the page says a code was sent (its words), though no box for it may be on show yet. It reads the first
  // 3000 characters of the page, so a long form that says "verify" somewhere makes codebox wait its few seconds
  // before it answers no-field.
  const codeSent = () => ({ sent: CODE_ABOUT.test(clean(`${document.body?.innerText || ''} ${document.title}`, 3000)) });
  // 邮件里的验证链接: whether the page's words say a mail with a link was sent (LINK_SENT, page-code.cjs).
  const linkSent = () => ({ sent: LINK_SENT.test(clean(`${document.body?.innerText || ''} ${document.title}`, 3000)) });
  // What Dayjob needs to know before it reads the user's mail: is there such a box, how long a code it takes, is
  // it empty, and does the page say the code came by mail (mail) or some other way (other: a phone, an app).
  const ibmResetCode = box => ['https://www.ibm.com', 'https://login.ibm.com', 'https://ibm.com'].includes(location.origin)
    && (box.maxLength === 14 || /\b14[- ]digit\b/i.test(around(box)))
    && /reset|recover|ibmid/i.test(location.pathname + ' ' + around(box));
  let requested = null;
  function code({ requestId } = {}) {
    const found = codeBoxes();
    if (requestId) requested = found ? { requestId, boxes: found.boxes } : null;
    if (!found) return { box: false };
    const about = `${around(found.boxes[0])} ${found.boxes.map(codes.describe).map(box => box.said).join(' ')}`;
    const max = found.kind === 'row' ? found.boxes.length : ibmResetCode(found.boxes[0]) ? 14 : found.boxes[0].maxLength > 0 ? found.boxes[0].maxLength : null;
    return { box: true, kind: found.kind, count: found.boxes.length, length: max, filled: found.boxes.some(box => box.value), mail: BY_MAIL.test(about), other: BY_OTHER.test(about) };
  }
  // Putting the code in goes as a person types it (browser.cjs, codefill): Dayjob's side presses the keys, a
  // character into each box of a row or the whole code into the one box, and this side only says where.
  // codeHold: the boxes are found and held; whether the code fits them (why: no-field, typed, length).
  let held = null;
  function codeHold({ length = 0, digits = false, requestId }) {
    const found = codeBoxes();
    held = null;
    if (!found) return { ok: false, why: 'no-field' };
    if (requestId && (requested?.requestId !== requestId || requested.boxes.length !== found.boxes.length
        || requested.boxes.some((box, index) => box !== found.boxes[index]))) return { ok: false, why: 'no-field' };
    if (found.boxes.some(box => box.value)) return { ok: false, why: 'typed' };
    if (found.kind === 'row' && length !== found.boxes.length) return { ok: false, why: 'length' };
    if (found.kind === 'one') {
      const [box] = found.boxes;
      if (ibmResetCode(box) ? length !== 14 || !digits : length > 10) return { ok: false, why: 'length' };
      if (box.maxLength > 0 && length > box.maxLength) return { ok: false, why: 'length' };
      if (box.type === 'number' && !digits) return { ok: false, why: 'length' };
    }
    requested = null;
    held = found;
    return { ok: true, kind: found.kind, boxes: found.boxes.length };
  }
  // codeFocus: the box the next characters go into is given the keyboard, with what it holds selected (a page
  // that moved the focus on by itself has already given it).
  function codeFocus({ index = 0 }) {
    const box = held?.boxes[index];
    if (!box?.isConnected) return { ok: false };
    if (box.getRootNode().activeElement !== box) box.focus({ preventScroll: true });
    try { box.select(); } catch { /* a number box cannot be selected */ }
    return { ok: box.getRootNode().activeElement === box };
  }
  // codeCheck: whether the boxes together hold the code (a page that drew the row anew is looked at anew), as the
  // page may write it: in capitals, or with spaces or dashes of its own ("123-456"). gone: no box for the code is
  // there any more (a page that took the code at its last character and went on by itself).
  const plainCode = value => String(value || '').replace(/[\s-]+/g, '').toLowerCase();
  function codeCheck({ code: value }) {
    let boxes = held?.boxes.every(box => box.isConnected) ? held.boxes : codeBoxes()?.boxes || [];
    if (held?.kind === 'row' && boxes.length !== held.boxes.length) boxes = [];
    const ok = boxes.length > 0 && plainCode(boxes.map(box => box.value).join('')) === plainCode(value);
    if (ok) {
      boxes[boxes.length - 1].blur();
      for (const box of boxes) { try { box.animate([{ boxShadow: '0 0 0 3px rgba(18, 130, 94, 0.55)' }, { boxShadow: '0 0 0 3px rgba(18, 130, 94, 0)' }], { duration: 1800 }); } catch { /* cosmetic */ } }
    }
    return { ok, boxes: boxes.length, gone: boxes.length === 0 };
  }
  // codeEmpty: what Dayjob typed and the page did not take is taken out again; whether every box is empty.
  function codeEmpty() {
    const boxes = held?.boxes.filter(box => box.isConnected) || [];
    for (const box of boxes) if (box.value) set(box, '');
    for (const box of boxes) box.blur();
    held = null;
    return { empty: boxes.every(box => !box.value) };
  }
  // 用 Google 注册: the page's button that signs up or in with Google, where the mouse would press it (in the
  // page's own measure, frames added up). It is one of:
  //   a button, link or role=button whose words (its text, aria-label or title; an icon's alt) say Google and
  //     signing up, in or continuing with it, in English or Chinese; a button that is only Google's "G" says
  //     Google in its aria-label, title or picture
  //   Google's own button (Sign in with Google, GSI): a frame of accounts.google.com/gsi/ that cannot be read into
  //   a link straight to Google's sign-in (accounts.google.com/o/oauth2)
  // Never: reCAPTCHA's box, "Get it on Google Play", "search with Google", a map, and a button that names other
  // ways too ("Google or Apple"). Hidden and disabled ones are not there.
  // Its words must say the way (sign up, sign in, log in, continue, register with Google, 通过 Google 注册): "with"
  // or "use" alone do not ("Buy with Google Pay", "Join with Google Meet"), and Google followed by a product's name
  // (Pay, Wallet, Meet, Classroom, Drive …) never counts. A button that says only "Google", or is only the G, counts
  // when what is around it says it is a way to sign in: in the same group a sign-in or sign-up form, another
  // provider's button (GitHub, Apple …), or a line such as "or sign up with", "或通过以下方式注册".
  const GOOGLE = /google|谷歌/i;
  const OTHERS = /apple|microsoft|facebook|linkedin|github|twitter|yahoo|amazon|okta/i;
  const NOT_SIGN_IN = /google ?play|play\.google|app ?store|get it on|search|搜索|map|地图|translate|翻译|captcha|recaptcha|calendar|drive|docs|youtube|analytics|tag ?manager|g ?pay\b|review|rate us|评价|share on|分享/i;
  const PRODUCT = /(google|谷歌)\s*(pay|wallet|meet|classroom|drive|play|maps?|calendar|news|chrome|ads|adsense|reviews?|docs|sheets|slides|forms|photos|earth|scholar|translate|cloud|workspace|fonts|analytics|assistant|home|nest|fi|one|keep|lens|shopping|flights|hotels|jamboard|sites|voice|chat|groups|books|arts|tv|store|business|my business|podcasts|lens|tasks|contacts|merchant)\b/i;
  const SAYS_WAY = /\b(sign\s*(up|in|on)|log\s*(in|on)|login|continue|register|create\s+(an\s+|your\s+)?account|get started)\b[^.!?]{0,24}\b(google)\b|\bgoogle\s+(sign\s*(up|in)|log\s*in|login|account)\b|(使用|用|通过|以)\s*(google|谷歌)\s*(帐号|账号|账户|帳號)?\s*(注册|登录|登入|继续|登陆)|(google|谷歌)\s*(帐号|账号|账户|帳號)?\s*(注册|登录|登入|登陆)/i;
  const BARE = text => !String(text || '').replace(/google|谷歌|logo|icon|图标|\bg\b/gi, ' ').replace(/[^\p{L}\p{N}]+/gu, '');
  const AROUND_SIGN = /(sign|log)\s*(up|in|on)|continue with|create (an |your )?account|register|注册|登录|登入|登陆|以下方式|第三方|其他方式/i;
  // hosts: Google's sign-in hosts (accounts.google.com; the smoke test's stand-in Google adds its own).
  const OAUTH = /^\/(o\/oauth2|signin\/oauth)/i;
  const GSI = /^\/gsi\//i;
  const onGoogle = (address, path, hosts) => {
    try {
      const url = new URL(address, globalThis.location?.href || undefined);
      return hosts.includes(url.hostname) && (url.protocol === 'https:' || url.hostname.endsWith('.localhost')) && path.test(url.pathname);
    } catch { return false; }
  };
  // Whether what is around a bare Google button says it is a way to sign in: a few boxes out, a box to sign in or up
  // with, another provider's button, or a line about signing in.
  function signInAround(element, words) {
    for (let box = element.parentElement, depth = 0; box && depth < 4; box = box.parentElement, depth += 1) {
      if (box.querySelectorAll('input[type="password"], input[type="email"], input[autocomplete="username"], input[autocomplete="email"]').length) return true;
      const others = [...box.querySelectorAll('button, a[href], [role="button"]')].filter(other => other !== element && !element.contains(other) && !other.contains(element));
      if (others.some(other => OTHERS.test(clean([other.innerText, other.getAttribute('aria-label'), other.title].filter(Boolean).join(' '))))) return true;
      const said = clean(box.innerText || '', 600).replace(words, ' ');
      if (said.length <= 300 && AROUND_SIGN.test(said)) return true;
    }
    return false;
  }
  function googleButton({ hosts = ['accounts.google.com'] } = {}) {
    const found = [];
    const offset = element => {
      let x = 0, y = 0;
      for (let view = element.ownerDocument.defaultView; view && view !== window; view = view.parent) {
        const frame = view.frameElement;
        if (!frame) break;
        const box = frame.getBoundingClientRect();
        x += box.left; y += box.top;
      }
      return { x, y };
    };
    const seen = element => {
      const box = element.getBoundingClientRect();
      return element.isConnected && box.width > 4 && box.height > 4 && !hidden(element)
        && element.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) !== false;
    };
    for (const root of roots()) {
      for (const element of root.querySelectorAll('button, a[href], [role="button"], [role="link"], input[type="button"], input[type="submit"], iframe')) {
        if (element.disabled || element.getAttribute('aria-disabled') === 'true' || !seen(element)) continue;
        let words;
        let rank = 0;
        if (element.tagName === 'IFRAME') {
          const src = String(element.src || element.getAttribute('src') || '');
          if (!onGoogle(src, GSI, hosts)) continue;
          words = clean(element.title || 'Sign in with Google');
          rank = 3;
        } else {
          const href = element.tagName === 'A' ? String(element.href || '') : '';
          words = clean([element.innerText, element.value, element.getAttribute('aria-label'), element.title,
            ...[...element.querySelectorAll('img, svg title')].map(image => image.alt || image.textContent)].filter(Boolean).join(' '));
          if (onGoogle(href, OAUTH, hosts)) rank = 3;
          else {
            if (!GOOGLE.test(words) || OTHERS.test(words) || NOT_SIGN_IN.test(words) || PRODUCT.test(words)) continue;
            // A link to Google's own sites (its policies, Play, a map) is not a way to sign in.
            if (href && /^https?:\/\/([a-z0-9-]+\.)*(google|goo\.gl|youtube)\.[a-z.]+\//i.test(href) && !onGoogle(href, OAUTH, hosts)) continue;
            if (SAYS_WAY.test(words)) rank = 2;
            else if (BARE(words) && signInAround(element, words)) rank = 1;
            else continue;
          }
        }
        found.push({ element, words, rank });
      }
    }
    if (!found.length) return null;
    found.sort((a, b) => b.rank - a.rank);
    const { element, words } = found[0];
    element.scrollIntoView({ block: 'center', inline: 'center' });
    const box = element.getBoundingClientRect();
    const shift = offset(element);
    return { x: Math.round(shift.x + box.left + box.width / 2), y: Math.round(shift.y + box.top + box.height / 2), name: words.slice(0, 80), frame: element.tagName === 'IFRAME' };
  }
  // 用 Google 注册, on Google's own pages (accounts.google.com only, see desktop/browser.cjs): what the page wants,
  // and where to press for it. Dayjob acts on two of them itself; the assistant learns a status only (never the
  // accounts listed). Checked in this order:
  //   refused   Google will not sign in in this browser ("This browser or app may not be secure")
  //   captcha   a check that the visitor is a person
  //   passkey   a passkey or security key
  //   password  Google's own password
  //   code      2-step verification: a code, a prompt on the phone
  //   sign-in   Google's own sign-in (an email to type): nobody is signed in to Google here yet
  //   consent   what Google will share with the site, and the button that allows it (Continue / Allow)
  //   chooser   the accounts to choose from (rows: each one's address and where to press it)
  //   waiting   none of these yet
  const MAILISH = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
  function googlePage() {
    const text = clean(document.body?.innerText || '', 4000);
    const shown = element => element && element.getBoundingClientRect().width > 0 && element.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) !== false;
    const spot = element => { element.scrollIntoView({ block: 'center' }); const box = element.getBoundingClientRect(); return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) }; };
    const any = selector => [...document.querySelectorAll(selector)].some(shown);
    if (/may not be secure|couldn.t sign you in|this browser or app|浏览器或应用可能不安全|无法让您登录/i.test(text)) return { state: 'refused' };
    if ([...document.querySelectorAll('iframe')].some(frame => /recaptcha|captcha/i.test(frame.src || '')) || any('#captchaimg, input[name="ca"]')
      || /type the text you hear or see|confirm you.re not a robot|人机身份验证|输入您听到或看到的文字/i.test(text)) return { state: 'captcha' };
    if (/passkey|security key|通行密钥|安全密钥/i.test(text)) return { state: 'passkey' };
    if (any('input[type="password"]')) return { state: 'password' };
    if (any('input[autocomplete="one-time-code"], input[name="totpPin"], input[name="idvPin"], input[type="tel"]') || /2-step verification|verify it.s you|两步验证|两步骤验证|验证是您本人/i.test(text)) return { state: 'code' };
    if (any('input[type="email"], input#identifierId')) return { state: 'sign-in' };
    const rows = [];
    for (const element of document.querySelectorAll('[data-identifier], [data-email], li, [role="link"], [role="button"], a, button')) {
      if (!shown(element)) continue;
      const address = (element.getAttribute('data-identifier') || element.getAttribute('data-email') || (MAILISH.exec(element.innerText || '') || [''])[0]).trim().toLowerCase();
      if (!address || !MAILISH.test(address)) continue;
      // The innermost element that names one address is the row (a list holding several is not).
      if ((element.innerText || '').match(new RegExp(MAILISH.source, 'gi'))?.length > 1) continue;
      rows.push({ element, address });
    }
    // Of a row and an element inside it that names the same address, the outer one is pressed (the whole row).
    const outer = rows.filter(row => !rows.some(other => other !== row && other.element.contains(row.element) && other.address === row.address));
    // The consent page names the account it is for (one address at most) and has a button that allows.
    // ("Continue as Mei", "以 Mei 的身份继续" on Google's own button's page is that button too.) accounts: the addresses
    // the page names, for Dayjob to check it is the profile's account (see googleStep); never told to anyone.
    const allow = [...document.querySelectorAll('button, [role="button"], input[type="submit"]')].find(element => shown(element) && !element.disabled
      && /^(continue|allow|继续|允许|continue as\b.{1,60}|以.{1,60}的身份继续)$/i.test(clean(element.innerText || element.value || element.getAttribute('aria-label'))));
    if (allow && outer.length <= 1) {
      const accounts = [...new Set([...outer.map(row => row.address), ...(text.match(new RegExp(MAILISH.source, 'gi')) || []).map(address => address.toLowerCase())])];
      return { state: 'consent', accounts, ...spot(allow) };
    }
    if (outer.length) return { state: 'chooser', rows: outer.map(row => ({ address: row.address, ...spot(row.element) })) };
    return { state: 'waiting' };
  }
  return (globalThis.dayjobLogin = { probe, fill, submit, fillUser, sendUser, signup, setNew, code, codeSent, linkSent, codeHold, codeFocus, codeCheck, codeEmpty, recover, fillRecover, renewal, googleButton, googlePage });
}

const LOGIN_SOURCE = `(${installLogin.toString()})(${HIDDEN_SOURCE}, ${SHADOW_SOURCE}, ${CODE_SOURCE})`;
const loginScript = (method, args) => `${LOGIN_SOURCE}.${method}(${args === undefined ? '' : JSON.stringify(args)})`;

module.exports = { loginScript, installLogin };
