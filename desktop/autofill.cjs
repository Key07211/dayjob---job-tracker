const eligibility = require('./eligibility.cjs');
const { sameAnswer, keepsWords } = require('./review-values.cjs');
// 自动填写 (autofill) for application forms in the Dayjob browser. A small
// script lists each frame's form fields with their labels; the matching to the
// user's application profile happens here, outside the page, and each frame
// is sent only the values for its own matched fields.

const { HIDDEN_SOURCE } = require('./page-hidden.cjs');
const { DATE_SOURCE } = require('./page-date.cjs');
const { SHADOW_SOURCE } = require('./page-shadow.cjs');

// Runs in the top document or a supported application frame's isolated
// world. Same-origin frames and open shadow roots are reached from there.
// Each run has its own short-lived registry of fields.
// makeHidden: page-hidden.cjs, which says what a page keeps away from the person looking at it.
// makeShadow: page-shadow.cjs, the ways through the shadow roots of a page built of web components.
// A control that leads out to the employer's own site, or to what was sent before, is never a send, whatever its
// words ("Apply externally" says apply, and Handshake then says "Application submitted!" for its own click-through).
const WAY_OUT = /\bapply\s+(externally|(on|at|via|through)\s+(the\s+)?(company|employer|external)(['’]?s)?(\s+(career\s+|careers\s+)?(site|website|page|portal))?)\b|\bexternal\s+application\b|\bview\s+(the\s+|your\s+|my\s+)?application\b|\bcontinue\s+to\b|外部申请|前往申请|跳转申请/i;
const isWayOut = text => WAY_OUT.test(String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 80));

function installAutofill(name, makeHidden, makeShadow, WAY_OUT, dateSegment, keepsWords) {
  if (globalThis[name]) return globalThis[name];
  const hidden = makeHidden();
  let registry = [];
  let uploads = [];
  let receipt = null;
  const clean = (value, max = 200) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  // 组件 (page-shadow.cjs): the ways through open shadow roots. shade.seen(): the page has one (see roots).
  const shade = makeShadow();
  const { upOf, around, byId, deepAll, deepText } = shade;
  const deepHas = (box, selector) => deepAll(box, selector, 1).length > 0;
  const textOf = node => clean(node?.innerText || node?.textContent || '', 300) || deepText(node, 300);
  const SUBMIT = /\b(submit|send)\b.*\b(application|applications)?\b|\bapply( now)?\b|提交|投递/i;
  const BUTTON_TYPES = ['submit', 'button', 'reset', 'image'];

  function roots() {
    const found = [];
    const visit = root => {
      found.push(root);
      for (const element of root.querySelectorAll('*')) {
        if (element.shadowRoot) { shade.seen(); visit(element.shadowRoot); }
        if (element.tagName !== 'IFRAME' && element.tagName !== 'FRAME') continue;
        let inner = null;
        try { inner = element.contentDocument; } catch { /* another site: scanned on its own */ }
        if (inner?.documentElement) visit(inner);
      }
    };
    visit(document);
    return found;
  }
  function visible(element) {
    if (element.type === 'hidden' || hidden(element)) return false;
    if (!element.checkVisibility?.({ visibilityProperty: true })) {
      // Custom radios and checkboxes hide the input and show its label.
      const label = element.labels?.[0];
      if (!label || !label.checkVisibility?.({ visibilityProperty: true })) return false;
    }
    return true;
  }
  const disabled = element => Boolean(element.disabled || element.readOnly || element.getAttribute('aria-disabled') === 'true');

  // The text a person reads as the field's question.
  function ownLabel(element) {
    const parts = [];
    const labelledBy = element.getAttribute('aria-labelledby');
    if (labelledBy) parts.push(labelledBy.split(/\s+/).map(id => textOf(byId(element, id))).join(' '));
    if (element.labels?.length) parts.push([...element.labels].map(textOf).join(' '));
    if (element.getAttribute('aria-label')) parts.push(element.getAttribute('aria-label'));
    return clean(parts.filter(Boolean).join(' '));
  }
  // The nearest container that holds only this field (or this group) and some text.
  function containerText(element, group) {
    let node = upOf(element);
    for (let depth = 0; node && depth < 5; depth += 1, node = upOf(node)) {
      const fields = deepAll(node, 'input, select, textarea').filter(field => field.type !== 'hidden');
      if (fields.some(field => !group.includes(field))) break;
      const legend = node.tagName === 'FIELDSET' ? textOf(node.querySelector('legend')) : '';
      if (legend) return legend;
      let text = textOf(node);
      for (const field of group) for (const label of field.labels || []) text = text.replace(textOf(label), ' ');
      text = clean(text);
      if (text) return text;
    }
    return '';
  }
  // A label just before the field, or before the box that holds only this
  // field, that is not tied to another control.
  function nearbyLabel(element) {
    let node = element;
    for (let depth = 0; node && depth < 3; depth += 1) {
      for (let sibling = node.previousElementSibling, step = 0; sibling && step < 3; sibling = sibling.previousElementSibling, step += 1) {
        if (sibling.matches('input, select, textarea, button') || deepHas(sibling, 'input, select, textarea')) return '';
        if (sibling.tagName === 'LABEL') return sibling.control && sibling.control !== element ? '' : textOf(sibling);
        if (/[*?:：？]\s*$/.test(textOf(sibling))) return textOf(sibling);
      }
      const parent = upOf(node);
      if (!parent || deepAll(parent, 'input, select, textarea').some(field => field !== element && field.type !== 'hidden')) return '';
      node = parent;
    }
    return '';
  }
  // The heading of the part of the form a field is in, such as "Education" or
  // "Work Experience 2": the nearest heading before it, or a named group around it.
  const HEADING = 'h1, h2, h3, h4, h5, h6, legend, [role="heading"]';
  const TITLE_BOX = '[class*="header" i], [class*="heading" i], [class*="section-title" i]';
  function sectionOf(element) {
    let node = element;
    for (let depth = 0; upOf(node) && depth < 10; depth += 1) {
      if (/^(group|region)$/.test(node.getAttribute('role') || '')) {
        const by = node.getAttribute('aria-labelledby');
        const named = node.getAttribute('aria-label') || (by ? by.split(/\s+/).map(id => textOf(byId(node, id))).join(' ') : '');
        if (clean(named)) return clean(named, 80);
      }
      for (let sibling = node.previousElementSibling, step = 0; sibling && step < 15; sibling = sibling.previousElementSibling, step += 1) {
        // (A legend inside an earlier box names that box's fields only: the "Phone" over a number and its
        // country code is no heading for the questions that follow.)
        const heading = sibling.matches(HEADING) ? sibling : [...sibling.querySelectorAll(HEADING)].filter(item => item.tagName !== 'LEGEND').pop();
        if (heading) return clean(textOf(heading), 80);
        // A part's title drawn as plain text: a short line in a box that calls itself a header, with no field in it.
        if (sibling.matches(TITLE_BOX) && !deepHas(sibling, 'input, select, textarea, button')) {
          const said = clean(textOf(sibling), 80);
          if (said && said.length <= 40) return said;
        }
      }
      node = upOf(node);
    }
    return '';
  }
  function describe(element, group = [element]) {
    const own = group.length > 1 ? '' : ownLabel(element) || nearbyLabel(element);
    const question = group.length > 1 || !own ? containerText(element, group) : '';
    return {
      label: clean(own || question || element.getAttribute('placeholder') || element.getAttribute('title') || '').replace(/\s*\*$/, ''),
      section: sectionOf(element),
      name: clean(element.getAttribute('name') || ''), id: clean(element.id || ''),
      placeholder: clean(element.getAttribute('placeholder') || ''), autocomplete: clean(element.getAttribute('autocomplete') || '', 60),
      required: group.some(field => field.required || field.getAttribute('aria-required') === 'true') || /\*\s*$/.test(own || question),
    };
  }
  // A box that suggests as you type and keeps a row of its list (a dropdown drawn as a box to type in): what is
  // typed into it and left is dropped, so it is chosen from, not filled (see pickFor in browser.cjs).
  const combo = element => element.tagName === 'INPUT' && !element.readOnly && element.getAttribute('data-uxi-widget-type') !== 'selectinput'
    && (element.getAttribute('role') === 'combobox' || /^(list|both)$/.test(element.getAttribute('aria-autocomplete') || '')
      || /^(listbox|tree|grid)$/.test(element.getAttribute('aria-haspopup') || '') || Boolean(around(upOf(element), '[role="combobox"]')));
  const placeholderOption = option => !option.value || /^(select|choose|please|--|—|-)/i.test(clean(option.text));

  function scan() {
    registry = [];
    const fields = [];
    const groups = new Map();
    for (const root of roots()) {
      for (const element of root.querySelectorAll('input, select, textarea')) {
        if (!visible(element) || disabled(element)) continue;
        const type = element.tagName === 'INPUT' ? (element.type || 'text').toLowerCase() : element.tagName.toLowerCase();
        if (BUTTON_TYPES.includes(type) || ['password', 'range', 'color', 'search'].includes(type)) continue;
        if (/^cc-|one-time-code|new-password|current-password/.test(element.autocomplete || '')) continue;
        if (type === 'radio') {
          const key = `${element.form ? 'form' : 'doc'}:${element.name || Math.random()}`;
          if (!groups.has(key)) {
            groups.set(key, []);
            fields.push({ group: key });
          }
          groups.get(key).push(element);
          continue;
        }
        const index = registry.push([element]) - 1;
        const item = { index, kind: type === 'select' ? 'select' : type === 'checkbox' ? 'checkbox' : type === 'file' ? 'file' : type === 'text' && combo(element) ? 'combo' : 'text', type, ...describe(element) };
        const segment = dateSegment(element);
        if (segment) {
          item.label = segment.label;
          item.segment = segment.part;
          item.filled = Boolean(segment.read());
        } else if (type === 'select') {
          item.options = [...element.options].map(option => clean(option.text, 120));
          item.filled = element.selectedIndex >= 0 && !placeholderOption(element.options[element.selectedIndex]);
          if (item.filled && /phone.?country|phone (number )?country|mobile country/i.test(item.name + ' ' + item.label)) item.selected = element.selectedIndex;
        } else if (type === 'checkbox') item.filled = element.checked;
        else if (type === 'file') {
          item.filled = element.files?.length > 0;
          // Named as files() names it: by the line over its box when its own name says nothing.
          const over = clean(uploadLabel(element)).replace(/\s*\*$/, '');
          if (over) item.label = over;
        } else {
          item.filled = Boolean(clean(element.value));
          // ADP displays just the dialing prefix before the first digit is
          // entered. Keep masks and local-number controls separate.
          if (type === 'tel' && /^\+[1-9]\d{0,2}$/.test(element.value.trim()) &&
              element.value === element.defaultValue && element.closest('.PhoneInput')?.querySelector('select[name="phoneCountry"]')) {
            item.dialPrefix = element.value.trim();
            item.filled = false;
          }
        }
        // A visible value can still be a rejected autocomplete query. Keep
        // it marked filled to preserve the user's input on the next pass.
        if (item.filled && ['text', 'combo', 'select'].includes(item.kind)
            && (element.getAttribute('aria-invalid') === 'true' || element.validity?.valid === false)) item.invalid = true;
        fields.push(item);
      }
    }
    return fields.map(item => {
      if (!item.group) return item;
      const group = groups.get(item.group);
      const index = registry.push(group) - 1;
      return { index, kind: 'radio', type: 'radio', ...describe(group[0], group), options: group.map(radio => clean(ownLabel(radio) || radio.value, 120)), filled: group.some(radio => radio.checked) };
    });
  }

  // Hands fields over to the page reader (browser-page.cjs), which runs beside this script in the frame's
  // isolated world: it gives each a ref, so that Dayjob's mouse can work a dropdown the way it does for Claude.
  function hand(indexes) {
    globalThis.dayjobHanded = indexes.map(index => registry[index]?.[0] || null);
    return { handed: globalThis.dayjobHanded.length };
  }

  const setter = element => Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')?.set;
  const glow = element => { try { element.animate([{ boxShadow: '0 0 0 3px rgba(18, 130, 94, 0.55)' }, { boxShadow: '0 0 0 3px rgba(18, 130, 94, 0)' }], { duration: 1800 }); } catch { /* cosmetic */ } };
  function fill(items) {
    let filled = 0;
    const refused = [];
    for (const item of items) {
      const group = registry[item.index];
      const element = group?.[0];
      const changed = () => item.proof && (!globalThis.dayjobPage?.stillApproved(item.proof) || !element.isConnected);
      if (!element?.isConnected) { refused.push(item.index); continue; }
      if (changed()) { refused.push(item.index); continue; }
      if (typeof item.value === 'string') {
        const segment = dateSegment(element);
        if (segment) {
          if (segment.write(item.value)) filled += 1;
          else refused.push(item.index);
          continue;
        }
        element.focus({ preventScroll: true });
        if (changed()) { refused.push(item.index); continue; }
        const set = setter(element);
        if (set) set.call(element, item.value); else element.value = item.value;
        element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: item.value }));
        element.dispatchEvent(new Event('change', { bubbles: true }));
        element.dispatchEvent(new FocusEvent('blur'));
        element.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
        glow(element);
        filled += 1;
      } else if (Number.isInteger(item.option) && element.tagName === 'SELECT' && element.options[item.option]) {
        element.selectedIndex = item.option;
        element.dispatchEvent(new Event('input', { bubbles: true }));
        element.dispatchEvent(new Event('change', { bubbles: true }));
        glow(element);
        filled += 1;
      } else if (item.check === true && element.type === 'checkbox') {
        if (!element.checked) element.click();
        glow(element.labels?.[0] || element);
        filled += 1;
      } else if (Number.isInteger(item.option) && group[item.option]?.type === 'radio') {
        group[item.option].click();
        glow(group[item.option].labels?.[0] || group[item.option]);
        filled += 1;
      } else refused.push(item.index);
    }
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur?.();
    return { filled, refused };
  }

  // The button that sends the form most of the fields belong to.
  function submitButton() {
    const counts = new Map();
    for (const [element] of registry) if (element.form) counts.set(element.form, (counts.get(element.form) || 0) + 1);
    const form = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
    const candidates = [];
    for (const root of roots()) {
      for (const button of root.querySelectorAll('button, input[type="submit"], input[type="image"], [role="button"]')) {
        if (!visible(button) || disabled(button)) continue;
        const name = clean(button.innerText || button.value || button.getAttribute('aria-label') || '', 80);
        const submits = (button.tagName === 'BUTTON' && (button.type || 'submit') === 'submit') || button.tagName === 'INPUT';
        const score = (form && button.form === form ? 4 : 0) + (submits ? 2 : 0) + (SUBMIT.test(name) && !WAY_OUT.test(name) ? 3 : 0);
        if (score >= 3) candidates.push({ button, name, score });
      }
    }
    return candidates.sort((a, b) => b.score - a.score)[0] || null;
  }
  function submit({ reviewed, inspect } = {}) {
    const found = submitButton();
    if (reviewed && found && (WAY_OUT.test(found.name) || !reviewed.some(x =>
      x.ref === globalThis.dayjobPage?.reviewRef(found.button) && x.label === found.name &&
      !x.disabled && (x.advance || SUBMIT.test(found.name))))) return { error: 'changed' };
    if (!found) return { error: 'no-button' };
    if (inspect) return { ref: globalThis.dayjobPage.reviewRef(found.button) };
    found.button.scrollIntoView({ block: 'center', behavior: 'instant' });
    found.button.click();
    return { clicked: found.name };
  }
  function confirmation() {
    const text = (document.body?.innerText || '').slice(0, 20000);
    return /thank(s| you)[^.]{0,60}(appl|submi|interest)|application (has been |was )?(submitted|received|sent)|we('ve| have) received your application|successfully (submitted|applied)|申请已(提交|收到)|投递成功|感谢您的申请/i.test(text);
  }
  // 自动收录: what this frame shows of an application. form: fields a person applying fills in (a resume upload,
  // or an email beside a name or phone, among three fields or more). confirmed: the page says an application went
  // through, in words a job page or a rejection would not use.
  const APPLIED = /thank(s| you)[^.\n]{0,60}(appl|submi)|application (has been |was |is )?(successfully )?(submitted|received|sent|complete)|(we('ve| have)|successfully) (received|submitted) your application|you('ve| have) (successfully )?applied|successfully (submitted|applied)|申请已(成功)?(提交|收到|发送)|(投递|申请)成功|已成功(投递|申请)|感谢(您|你)的(申请|投递)/i;
  // When the person last sent a form in this frame: a form's own submit, or a click on a button that reads like one.
  const SENDS = /\b(submit|send|apply|finish|complete)\b|提交|投递|发送|完成|申请/i;
  const heard = new WeakSet();
  let sentAt = 0;
  // Where that send was made, and whether the page already said an application went through: a job's own page that
  // says so from the start (one applied to before) is not a new application.
  let sentFrom = '';
  let saidBefore = false;
  const place = () => `${location.origin}${location.pathname}`;
  // 申请页面记录 (form-records.cjs): what the user's own hand does on the page. Only trusted events count (what a
  // script fills in, the page's or Dayjob's, is none); Dayjob's own presses are trusted too, and browser.cjs drops
  // what was heard while it was acting. Kept here until watch({ take: true }) hands it over: what was done and to
  // which control, by its name; never a value, and a file's name only so that it can be put out of sight.
  const hands = [];
  const handled = new WeakSet();
  // Put in only once the recorder asks (its switch is on), and quiet again when it is turned off.
  const handRoots = new WeakSet();
  let handsOn = false;
  let lastTyped = null;
  let handAt = 0;
  // A control's name, in the order the page reader (browser-page.cjs name) takes them.
  function handName(element) {
    if (!element?.getAttribute) return '';
    const aria = element.getAttribute('aria-label');
    if (aria?.trim()) return clean(aria);
    const labelledBy = element.getAttribute('aria-labelledby');
    if (labelledBy) {
      const joined = labelledBy.split(/\s+/).map(id => textOf(byId(element, id))).filter(Boolean).join(' ');
      if (joined) return clean(joined);
    }
    if (element.labels?.length) {
      const joined = [...element.labels].map(textOf).filter(Boolean).join(' ');
      if (joined) return clean(joined);
    }
    if (element.tagName === 'INPUT' && BUTTON_TYPES.includes(element.type)) return clean(element.value || element.type);
    // (Never the words of something typed in: what a box holds is what was typed.)
    if (!['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName) && !element.isContentEditable && element.getAttribute('role') !== 'textbox') { const own = textOf(element); if (own) return own; }
    return clean(element.getAttribute('placeholder') || element.getAttribute('title') || element.getAttribute('name') || '');
  }
  // The question a radio button answers, as the page reader groups them.
  function handGroup(element) {
    const box = around(element, 'fieldset, [role="radiogroup"], [role="group"]');
    if (!box) return '';
    if (box.getAttribute('aria-label')?.trim()) return clean(box.getAttribute('aria-label'), 160);
    const by = box.getAttribute('aria-labelledby');
    if (by) { const joined = by.split(/\s+/).map(id => textOf(byId(box, id))).filter(Boolean).join(' '); if (joined) return clean(joined, 160); }
    return box.tagName === 'FIELDSET' ? clean(textOf(box.querySelector(':scope > legend')), 160) : '';
  }
  function heardHand(what, kind, label, files = []) {
    if (!handsOn) return;
    handAt = Date.now();
    if (hands.length >= 50) return;
    hands.push({ at: handAt, what, kind, label: clean(label, 200), ...(files.length ? { files: files.slice(0, 10).map(file => clean(file, 200)) } : {}) });
  }
  // The control a row of a list the page draws belongs to: the one that names the list, that says the row is its
  // active one, or the one being typed in. None when the page does not say.
  function ownerOf(row) {
    const list = row.closest('[role="listbox"], [role="menu"], [role="tree"], [role="grid"]');
    const root = row.getRootNode();
    const by = (attribute, id) => { if (!id) return null; try { return root.querySelector(`[${attribute}~="${CSS.escape(id)}"]`) || document.querySelector(`[${attribute}~="${CSS.escape(id)}"]`); } catch { return null; } };
    const named = by('aria-controls', list?.id) || by('aria-owns', list?.id) || by('aria-activedescendant', row.id);
    if (named) return named;
    let focused = document.activeElement;
    while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
    return focused && focused !== document.body && focused.matches?.('input, [role="combobox"], [aria-haspopup]') ? focused : null;
  }
  const TEXT_TYPES = ['text', 'email', 'tel', 'number', 'url', 'search', 'date', 'password', ''];
  function heardOnce(event) {
    if (!event.isTrusted || handled.has(event)) return null;
    handled.add(event);
    return event.composedPath?.()[0] || event.target;
  }
  function listenHand(root) {
    if (handRoots.has(root)) return;
    handRoots.add(root);
    const passive = { capture: true, passive: true };
    root.addEventListener('input', event => {
      const target = heardOnce(event);
      if (!target) return;
      const typed = target.isContentEditable || target.tagName === 'TEXTAREA' || (target.tagName === 'INPUT' && TEXT_TYPES.includes(target.type));
      // One word for a field typed in, however many keys.
      if (!typed || target === lastTyped) return;
      lastTyped = target;
      heardHand('typed', 'text', handName(target));
    }, passive);
    root.addEventListener('change', event => {
      const target = heardOnce(event);
      if (!target) return;
      lastTyped = null;
      if (target.tagName === 'SELECT') heardHand('chose', 'select', handName(target));
      else if (target.type === 'checkbox') heardHand('ticked', 'checkbox', handName(target));
      else if (target.type === 'radio') heardHand('chose', 'radio', handGroup(target) || handName(target));
      else if (target.type === 'file') heardHand('file', 'file', handName(target), [...(target.files || [])].map(file => file.name));
    }, passive);
    root.addEventListener('click', event => {
      const target = heardOnce(event);
      if (!target?.closest) return;
      lastTyped = null;
      const path = event.composedPath?.() || [target];
      const row = path.find(node => node.matches?.('[role="option"], [role="menuitem"], [role="menuitemradio"], [role="treeitem"]'));
      if (row) { const owner = ownerOf(row); heardHand('chose', 'list', owner ? handName(owner) : ''); return; }
      // A click on a field, a label or a box is told by the change it makes.
      const button = path.find(node => node.matches?.('button, input[type="submit"], input[type="button"], input[type="image"], [role="button"], [role="link"], a[href]'));
      if (button) heardHand('pressed', 'button', handName(button));
    }, passive);
    root.addEventListener('drop', event => {
      const target = heardOnce(event);
      if (!target) return;
      heardHand('file', 'file', '', [...(event.dataTransfer?.files || [])].map(file => file.name));
    }, passive);
  }
  const says = () => { let text = ''; for (const root of roots()) text += `${(root.body || root).innerText || ''}\n`; return APPLIED.test(text.slice(0, 30000)); };
  function listen(root) {
    if (heard.has(root)) return;
    heard.add(root);
    // Dayjob hears of it at once (a line on the console under this run's name), since the page may be gone a moment later.
    const sent = () => {
      sentAt = Date.now();
      sentFrom = place();
      try { saidBefore = says(); } catch { saidBefore = false; }
      try { console.debug(`${name}:sent`); } catch { /* it is asked again when the page is next looked at */ }
    };
    root.addEventListener('submit', sent, true);
    root.addEventListener('click', event => {
      const button = event.target?.closest?.('button, input[type="submit"], input[type="image"], [role="button"], a');
      if (!button) return;
      const words = clean(button.innerText || button.value || button.getAttribute('aria-label') || '', 80);
      if (WAY_OUT.test(words)) return;
      if ((button.type === 'submit' && button.form) || SENDS.test(words)) sent();
    }, true);
  }
  // say: give the page's words whatever it looks like; forget: what was sent has been dealt with; take: hand over
  // what the user's hand did (申请页面记录), with how long the page has been still.
  function watch({ say = false, forget = false, take = false, handsOff = false } = {}) {
    if (forget) { sentAt = 0; sentFrom = ''; saidBefore = false; }
    if (handsOff) { handsOn = false; hands.splice(0); lastTyped = null; return { hands: [] }; }
    if (take) {
      handsOn = true;
      for (const root of roots()) { listen(root); listenHand(root); }
      return { hands: hands.splice(0), still: handAt ? Date.now() - handAt : null, url: location.href };
    }
    for (const root of roots()) listen(root);
    let fields = 0;
    let file = false;
    let email = false;
    let person = false;
    let text = '';
    for (const root of roots()) {
      text += `${(root.body || root).innerText || ''}\n`;
      for (const element of root.querySelectorAll('input, select, textarea')) {
        const type = element.tagName === 'INPUT' ? (element.type || 'text').toLowerCase() : element.tagName.toLowerCase();
        if (type === 'file') { file = file || !element.disabled; continue; }
        if (BUTTON_TYPES.includes(type) || ['hidden', 'password', 'search', 'range', 'color'].includes(type) || !visible(element)) continue;
        fields += 1;
        const said = `${element.name} ${element.id} ${element.getAttribute('autocomplete') || ''} ${element.getAttribute('placeholder') || ''} ${element.getAttribute('aria-label') || ''} ${element.labels?.[0]?.textContent || ''}`.toLowerCase();
        if (type === 'email' || /e-?mail|邮箱|邮件/.test(said)) email = true;
        if (type === 'tel' || /name|phone|mobile|姓名|名字|电话|手机/.test(said)) person = true;
      }
    }
    const form = fields >= 3 && (file || (email && person));
    const confirmed = APPLIED.test(text.slice(0, 30000));
    // What an application form or the page after it says, for telling which job it was (it stays on this computer).
    const words = say || form || confirmed ? `${document.title}\n${text}`.replace(/\s+/g, ' ').slice(0, 6000).toLowerCase() : '';
    return { form, confirmed, words, url: location.href, sent: sentAt ? Date.now() - sentAt : null,
      // here: the send was made on this very page, which did not yet say an application had gone through.
      here: Boolean(sentAt) && sentFrom === place() && !saidBefore };
  }

  // Every place a file can be attached, hidden ones too: most application forms hide the real field behind a
  // button of their own ("Attach", "Upload resume").
  const LABEL_LIKE = 'label, legend, h1, h2, h3, h4, h5, h6, [role="heading"], [class*="label" i]';
  // The question over such a field: a label, or a line that reads like one, before the field or before the box
  // that holds only it and its button.
  // Words that say how to hand a file over and not what the file is: "Drop or select (.doc / .docx / .pdf)",
  // "Browse", "点击上传". A field whose only label reads like that is named by the line over its box instead.
  const UPLOAD_ACT = /\b(drag|drop|select(ed)?|choose|chosen|browse|upload|attach|click|tap)\b|拖|点击|选择|上传|浏览|添加/i;
  const UPLOAD_HOW = /\.[a-z0-9]{2,5}\b|\b(drag|drop|and|or|select(ed)?|choose|chosen|browse|upload|attach|add|click|tap|paste|here|it|them|to|a|an|the|your|you|from|this|device|computer|files?|documents?|max(imum)?|size|up|mb|kb|only|supported|formats?|types?|pdf|docx?|rtf|txt|no|none|not|yet|is|are|\d+)\b|拖放|拖拽|拖入|拖到|点击|选择|上传|浏览|添加|文件|文档|或者?|此处|这里|格式|支持|大小|不超过|没有|尚未|未|被|已|将|请|到/gi;
  const howOnly = text => UPLOAD_ACT.test(text || '') && !text.replace(UPLOAD_HOW, ' ').replace(/[^\p{L}]+/gu, '');
  // A name a page's own code gave the field, the same on every upload of the form: "file-input", "Upload",
  // "Attachment". It says no more than a label that only says how.
  const UPLOAD_THING = /\b(inputs?|fields?|uploader|picker|control|box|zone|area|dropzone|buttons?|attachments?)\b|附件|上传栏|文件框/gi;
  const nameless = text => howOnly(text) || !String(text || '').replace(UPLOAD_HOW, ' ').replace(UPLOAD_THING, ' ').replace(/[^\p{L}]+/gu, '');
  // What a line beside the field says once its buttons are left out: "Choose file" and "No file selected" are
  // the field's own works, not its question.
  function besides(sibling) {
    let text = textOf(sibling);
    for (const button of sibling.querySelectorAll('button, [role="button"]')) text = text.replace(textOf(button), ' ');
    return clean(text);
  }
  // What an upload says about how it stands, for people who cannot see it: "Total 0 file selected", "No file
  // chosen", "2 files attached", "未选择任何文件". It is written beside the field, often between the field and its
  // question, and is never the question.
  const UPLOAD_STATE = /^[\s\p{P}\p{S}]*(?:(?:total[\s\p{P}]+)?(?:\d+|no|none|zero|one)\s+(?:files?|documents?|attachments?|items?)(?:\s+(?:is|are|was|were|has been|have been|currently))?\s+(?:selected|chosen|attached|uploaded|added)\b|(?:nothing|none|not)\s+(?:selected|chosen|attached|uploaded)\b|(?:尚未|未|没有|还没有?)(?:选择|上传|添加)|没有文件|已?(?:选择|上传)了?\s*\d+\s*个文件)/iu;
  const stateOnly = (text, node) => UPLOAD_STATE.test(text || '') || Boolean(node?.matches?.('[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"], [role="log"], output, progress'));
  const byIds = (element, ids) => String(ids || '').split(/\s+/).filter(Boolean).map(id => byId(element, id)).filter(Boolean);
  // What the field is called by the names tied to it: its own, and those of the label around it, which some pages
  // name in pieces (aria-labelledby on the label: a line that says how many files are chosen, then the question).
  // The pieces that say only how to hand a file over, or how the field stands, are left out.
  function uploadName(element) {
    const parts = [];
    const add = (text, node) => { const said = clean(text); if (said && !nameless(said) && !stateOnly(said, node) && !parts.includes(said)) parts.push(said); };
    for (const node of byIds(element, element.getAttribute('aria-labelledby'))) add(textOf(node), node);
    for (const label of [...(element.labels || [])]) {
      for (const node of byIds(label, label.getAttribute('aria-labelledby'))) add(textOf(node), node);
      add(label.getAttribute('aria-label'));
      add(textOf(label));
    }
    add(element.getAttribute('aria-label'));
    return clean(parts.join(' '));
  }
  function uploadLabel(element) {
    const own = ownLabel(element);
    const named = uploadName(element);
    if (named) return named;
    for (let node = element, depth = 0; node && depth < 5; depth += 1) {
      for (let sibling = node.previousElementSibling, step = 0; sibling && step < 4; sibling = sibling.previousElementSibling, step += 1) {
        if (sibling.matches('input:not([type="hidden"]), select, textarea') || deepHas(sibling, 'input:not([type="hidden"]), select, textarea')) break;
        if (sibling.matches('style, script, template')) continue;
        const text = besides(sibling);
        if (!text || text.length > 80 || howOnly(text) || stateOnly(text, sibling) || sibling.matches('button, [role="button"]')) continue;
        if (sibling.tagName === 'LABEL' && sibling.control && sibling.control !== element) break;
        if (sibling.matches(LABEL_LIKE) || /[*:：]\s*$/.test(text)) return text;
        // Under a label that only says how, the line over the box is the question even when nothing marks it as one.
        if (own && text.length <= 40) return text;
      }
      const parent = upOf(node);
      if (!parent || deepAll(parent, 'input, select, textarea').some(field => field !== element && field.type !== 'hidden')) break;
      node = parent;
    }
    return stateOnly(own) ? '' : own;
  }
  // What the page's own code calls the field: its marks for tests and scripts (data-testid="input-resume",
  // data-automation-id, name, id), on the field, on the label around it and on the boxes that hold nothing else
  // to fill in. Read only to tell which file goes where, never shown.
  const CODE_MARKS = ['data-testid', 'data-test-id', 'data-test', 'data-qa', 'data-cy', 'data-automation-id', 'data-automation', 'data-field', 'data-name', 'data-kind', 'data-type', 'name', 'id', 'for'];
  function uploadHint(element) {
    const said = [];
    const read = node => { for (const mark of CODE_MARKS) { const value = node.getAttribute?.(mark); if (value && value.length <= 80) said.push(value); } };
    read(element);
    for (const label of [...(element.labels || [])]) read(label);
    for (let node = upOf(element), depth = 0; node && depth < 4; depth += 1, node = upOf(node)) {
      if (node.matches('form, body, main, fieldset') || deepAll(node, 'input, select, textarea').some(field => field !== element && field.type !== 'hidden')) break;
      read(node);
    }
    return clean([...new Set(said)].join(' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2'), 240);
  }
  // The words of the part of the form a file field is in: the boxes around it, as far out as they hold no other
  // field and stay short (a form's "Easy Apply" box, with its "autocomplete your application", around the field
  // that only reads a resume to fill the form in). Read only to tell what the field is for.
  function uploadArea(element) {
    let said = '';
    for (let node = upOf(element), depth = 0; node && depth < 6; depth += 1, node = upOf(node)) {
      if (node.matches('form, body, main, fieldset') || deepAll(node, 'input, select, textarea').some(field => field !== element && field.type !== 'hidden')) break;
      const text = textOf(node);
      if (text.length > 280) break;
      said = text;
    }
    return clean(said, 300);
  }
  function files() {
    uploads = [];
    const found = [];
    for (const root of roots()) {
      for (const element of root.querySelectorAll('input[type="file"]')) {
        if (element.disabled || element.closest('[inert]')) continue;
        const index = uploads.push(element) - 1;
        const over = uploadLabel(element);
        const said = describe(element);
        found.push({ index, ...said, label: clean(over).replace(/\s*\*$/, '') || (stateOnly(said.label) ? '' : said.label), hint: uploadHint(element), area: uploadArea(element), required: said.required || /\*\s*$/.test(over),
          accept: clean(element.getAttribute('accept') || ''), multiple: element.multiple, filled: element.files?.length > 0,
          shown: Boolean(element.checkVisibility?.({ visibilityProperty: true })) });
      }
    }
    return found;
  }
  // Puts a file into a file field, as choosing it in the file dialog would. data is the file in base64. A field
  // that takes several files can be given several at once (more: [{ name, mime, data }]).
  function attach({ index, name: fileName, mime, data, more = [], replace }) {
    const element = uploads[index];
    if (!element?.isConnected || element.disabled || element.closest('[inert]')) return { error: 'missing' };
    if (replace) {
      const current = Array.from(element.files || [], file => [file.name, file.size, file.lastModified]);
      if (JSON.stringify(current) !== JSON.stringify(replace)) return { error: 'changed' };
    } else if (element.files?.length) return { error: 'missing' };
    try {
      const transfer = new DataTransfer();
      let size = 0;
      for (const item of [{ name: fileName, mime, data }, ...more]) {
        const binary = atob(item.data);
        const bytes = new Uint8Array(binary.length);
        for (let at = 0; at < binary.length; at += 1) bytes[at] = binary.charCodeAt(at);
        size += bytes.length;
        transfer.items.add(new File([bytes], item.name, { type: item.mime, lastModified: Date.now() }));
      }
      const doc = element.ownerDocument;
      const before = fileText(doc);
      receipt = { element, doc, expected: [...transfer.files].map(({ name, size }) => ({ name, size, prior: before.includes(name.normalize('NFC')) })) };
      element.files = transfer.files;
      const attached = element.files?.length === 1 + more.length && [...element.files].reduce((sum, file) => sum + file.size, 0) === size;
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
      if (element.checkVisibility?.({ visibilityProperty: true })) glow(element);
      return { attached };
    } catch (error) { return { error: String(error?.message || error).slice(0, 200) }; }
  }

  // Check after the site's change handlers and network activity settle. A widget
  // may replace the picker with a receipt, or clear it after a rejected upload.
  // Previously displayed filenames and files in other fields are not receipts.
  const fileText = doc => (doc.body?.innerText || '').normalize('NFC');
  function fileKept({ index, probe = false }) {
    if (!receipt || receipt.element !== uploads[index]) return false;
    const { element, doc, expected } = receipt;
    if (!probe) receipt = null;
    if (!doc.defaultView || doc.defaultView.document !== doc) return false;
    if (element.isConnected) {
      if (element.getAttribute('aria-invalid') === 'true' || element.validity?.customError) return false;
      const files = element.files;
      if (files?.length) return files.length === expected.length && expected.every(({ name, size }, i) =>
        files[i].name === name && files[i].size === size);
    }
    const after = fileText(doc);
    return expected.every(({ name, prior }) => !prior && after.includes(name.normalize('NFC')));
  }
  function textKept({ index, text, completion = false }) {
    const box = registry[index]?.[0];
    if (!box?.isConnected || box.tagName !== 'TEXTAREA') return false;
    return completion ? keepsWords(text, box.value) : box.value === text.replace(/\r\n?/g, '\n');
  }
  function references() {
    const identify = item => item?.isConnected ? globalThis.dayjobPage?.reviewRef(item) : null;
    return { fields:registry.map(group => group.map(identify)), uploads:uploads.map(identify) };
  }
  return (globalThis[name] = { references, scan, hand, fill, submit, confirmation, watch, files, attach, fileKept, textKept });
}

// Outside the page. A removed picker can leave a gap before a filename
// appears. Only repeat the read, never the upload. The final read consumes
// the receipt, even if the site dropped it or the time ran out.
const TAKEN = { least: 600, calm: 500, most: 6000, plain: 1500 };
async function waitForUpload({ net, receipt, active, delay, now = Date.now }) {
  const from = now();
  const until = from + TAKEN.most;
  const earliest = from + (net.heard ? TAKEN.least : TAKEN.plain);
  let since = null;
  const stable = at => since !== null && at - since >= TAKEN.calm;
  while (active() && now() < until) {
    await delay(Math.min(100, until - now()));
    if (!active()) return false;
    if (receipt) since = await receipt(true) ? since ?? now() : null;
    const at = now();
    if (at >= earliest && !net.open() && at - net.last() >= TAKEN.calm && (!receipt || stable(at))) break;
  }
  return active() && (!receipt || (await receipt(false) && stable(Math.min(now(), until))));
}

// ---------- matching, outside the page ----------

const US_STATES = { AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware',
  DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas',
  KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi',
  MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York',
  NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina',
  SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia',
  WI: 'Wisconsin', WY: 'Wyoming' };
const COUNTRY_NAMES = [
  ['united states', 'united states of america', 'usa', 'us', 'u.s.', 'u.s.a.', 'america', '美国'],
  ['china', "people's republic of china", 'prc', 'mainland china', '中国'],
  ['united kingdom', 'uk', 'u.k.', 'great britain', 'england', '英国'],
  ['canada', '加拿大'], ['india', '印度'], ['hong kong', 'hong kong sar', '香港'], ['taiwan', '台湾'], ['singapore', '新加坡'],
];

// Which profile entry a field asks for. Earlier rules win, so the specific
// ones ("email address", "preferred name") come before the general ones.
const RULES = [
  ['email', /e-?mail|邮箱|电子邮件/],
  ['phone', /phone|mobile|telephone|\bcell\b|手机|电话/],
  ['linkedin', /linked ?in/],
  ['github', /git ?hub/],
  ['website', /website|portfolio|personal (site|url|page|link)|\bblog\b|个人网站|作品集/],
  ['preferredName', /preferred (first )?name|nick ?name/],
  ['firstName', /first name|given name|forename|^f ?name$|名字/],
  ['lastName', /last name|family name|surname|^l ?name$|姓氏/],
  ['fullName', /full name|legal name|your name|^name\b|姓名/],
  ['postalCode', /\bzip\b|postal|post code|邮编/],
  ['address', /street|address line|^address\b|mailing address|home address|地址/],
  ['city', /\bcity\b|\btown\b|城市/],
  ['state', /\bstate\b|province|\bregion\b|省份/],
  ['country', /country|国家/],
  ['location', /location|where (are you|do you) (currently )?(located|based|live)|currently (located|based|reside)|所在地/],
  // (Self-identification comes before the school rules: such a question may speak of "major life activities".)
  ['eeoVeteran', /veteran/],
  ['eeoDisability', /disabilit/],
  ['gpa', /\bgpa\b|grade point|绩点/],
  ['school', /school|university|college|institution|学校|大学/],
  ['degree', /degree|学位|学历/],
  ['major', /\bmajor\b|field of study|discipline|concentration|专业/],
  ['graduation', /graduat|毕业/],
  ['currentCompany', /current (company|employer)|most recent (company|employer)|现(在的)?公司/],
  ['company', /^(company|employer)( name)?$/],
  ['currentTitle', /current (job )?(title|role|position)|most recent (job )?(title|role)/],
  ['title', /^(job )?title$|职位|职称/],
  ['yearsExperience', /years? of (professional |relevant |work |industry )?experience|how many years|工作年限/],
  ['authorizedWithoutSponsorship', /without (the need for |requiring |needing )?(visa )?sponsor/],
  ['needsSponsorship', /sponsor/],
  ['workAuthorized', /authori[sz]ed to work|work authori[sz]ation|eligible to work|right to work|legally (able|permitted|allowed) to work|工作许可/],
  ['willingToRelocate', /relocat|搬迁/],
  ['salary', /salary|compensation|pay (expectation|range|requirement)|desired pay|薪资|薪酬|期望工资/],
  ['startDate', /start date|available to start|availability|notice period|when (can|could) you (start|begin)|earliest start|入职/],
  ['heardFrom', /how did you (hear|find|learn|come across)|where did you (hear|find|learn|see)|referral source|从哪里(得知|了解)/],
  ['coverLetter', /cover letter|求职信/],
  ['eeoGender', /gender|\bsex\b|sexual orientation|性别|性取向/],
  ['eeoRace', /\brace\b|racial|ethnic|hispanic|latin[ox]/],
];
// Inside a form's Education or Work Experience part, its fields are about
// one school or job each; the nth such part takes the nth entry.
const EDUCATION_PART = /education|academic|学历|教育/;
const EXPERIENCE_PART = /experience|employment|work history|job history|career history|工作经历|工作经验|实习经历/;
const PART_RULES = {
  education: [
    ['gpa', /\bgpa\b|grade point|grade average|绩点/],
    ['school', /school|university|college|institution|学校|大学|院校/],
    ['degree', /degree|学位|学历/],
    ['major', /major|field of study|discipline|concentration|subject|专业/],
    ['eduStart', /\bfrom\b|start|begin|入学|开始/],
    ['graduation', /\bto\b|\bend\b|graduat|until|complet|毕业|结束/],
  ],
  experience: [
    ['workSummary', /descri|responsibilit|summary|achievement|duties|accomplishment|职责|工作内容|描述/],
    ['company', /company|employer|organi[sz]ation|公司|单位/],
    ['title', /title|position|role|职位|职称|岗位/],
    ['workLocation', /location|city|地点|城市/],
    ['workStart', /\bfrom\b|start|begin|开始|入职/],
    ['workEnd', /\bto\b|\bend\b|until|离职|结束/],
  ],
};
const DATE_KEYS = ['eduStart', 'graduation', 'workStart', 'workEnd'];
const ENTRY_KEYS = { school: 'education', degree: 'education', major: 'education', gpa: 'education', eduStart: 'education', graduation: 'education',
  company: 'experience', title: 'experience', workLocation: 'experience', workStart: 'experience', workEnd: 'experience', workSummary: 'experience', workCurrent: 'experience' };

// A field that says it is there to catch robots, should a page leave one where people can see it: nobody is
// meant to fill it in, so it is not one of the fields left for the user either.
const TRAP = /robots? only|if you.?(a)?re (a )?human|leave (this|the) (field|box|one|input) (blank|empty)|do not fill (in |out )?this (field|box)|honey ?pot|(此栏|此处|这里|本栏|此项|请)留空|请勿填写|不要填写/;
const isTrap = field => field.kind === 'text' && TRAP.test(String(field.label || '').toLowerCase());
// Fields about someone else, or ones Dayjob should never guess.
const SKIP = new RegExp(`emergency|reference|referee|recruiter|hiring manager|\\breferr(er|ed)\\b|referral('?s)? (name|email|phone)|employee('?s)? (name|email)|captcha|password|signature|签名|${TRAP.source}`);
const scopedRules = RULES.filter(([key]) => !eligibility.keys.includes(key));
const YES_NO_KEYS = ['needsSponsorship', 'workAuthorized', 'willingToRelocate', 'authorizedWithoutSponsorship'];
// Answers that are a choice by nature. In a box that suggests (kind 'combo') they are chosen from its list; any
// other answer is typed into such a box as before.
const PICK_KEYS = ['country', 'state', 'city', 'location', 'school', 'degree', 'major', 'eduStart', 'graduation', 'workStart', 'workEnd', 'workLocation', 'yearsExperience',
  'heardFrom', 'needsSponsorship', 'workAuthorized', 'willingToRelocate', 'authorizedWithoutSponsorship', 'eeoGender', 'eeoRace', 'eeoVeteran', 'eeoDisability'];
// Of those, the ones whose list is searched by typing when it does not show the answer by itself.
const SEARCH_KEYS = ['country', 'state', 'city', 'location', 'school', 'degree', 'major', 'workLocation'];
const PLACE_KEYS = ['city', 'location', 'workLocation'];
const DECLINE = /decline|prefer not|don.?t wish|do not wish|not wish to|rather not|choose not|not to (answer|disclose|say|self.?identify)|i don.?t want|不愿|不透露/;

const words = value => String(value || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_\-[\]().:*?]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
const norm = value => words(value).replace(/[^\p{L}\p{N} ]/gu, '').trim();

// The Education or Work Experience part of a form a field is in, if any.
function partOf(field, review) {
  const caption = review ? words(field.label) : '';
  if (/^(?:education|university|school) (?:from|to|start|end)\b/.test(caption)) return 'education';
  if (/^work (?:from|to|start|end)\b/.test(caption)) return 'experience';
  const where = words(`${field.section || ''} ${field.name} ${field.id}`);
  return EDUCATION_PART.test(where) ? 'education' : EXPERIENCE_PART.test(where) ? 'experience' : null;
}

// Beside a phone number a form may ask for its country code, its extension or what kind of phone it is. None of
// them is the number: 'code', 'extension' or 'type' for such a field, else null.
const PHONE_WORDS = /phone|mobile|telephone|\bcell\b|\btel\b|手机|电话/;
function phonePart(field) {
  const autocomplete = (field.autocomplete || '').toLowerCase().split(/\s+/).pop();
  if (autocomplete === 'tel-country-code') return 'code';
  if (autocomplete === 'tel-extension') return 'extension';
  for (const text of [words(field.label), words(`${field.name} ${field.id} ${field.placeholder}`)]) {
    if (!text || !PHONE_WORDS.test(text)) continue;
    if (/\bext(ension)?\b|分机/.test(text)) return 'extension';
    if (/\b(country|area|dial(ing)?|calling) (phone )?code\b|\bphone code\b|\bprefix\b|区号|国家代码/.test(text)) return 'code';
    if (field.kind === 'select' && /\b(?:phone|mobile|telephone) (?:number )?country\b/.test(text)) return 'country';
    if (/\b(phone|device|number) type\b|\btype of (phone|number)\b|电话类型|号码类型/.test(text)) return 'type';
    return null;
  }
  return null;
}
// The country a phone number's code stands for, for the country asked beside the number (which is the code's,
// not where the person lives). Only the codes Dayjob knows a name for; +1 is Canada for a profile that says so.
const PHONE_CODES = [['852', 'Hong Kong'], ['886', 'Taiwan'], ['86', 'China'], ['44', 'United Kingdom'], ['91', 'India'], ['65', 'Singapore'], ['1', 'United States']];
function phoneCountry(phone, country = '') {
  const digits = /^\s*\+\s*([\d\s().-]+)/.exec(String(phone || ''))?.[1].replace(/\D/g, '');
  if (!digits) return '';
  const found = PHONE_CODES.find(([code]) => digits.startsWith(code))?.[1] || '';
  return found === 'United States' && norm(country) === 'canada' ? 'Canada' : found;
}
// The number without its country code, for a form that asks for the code in a field of its own.
function nationalNumber(value) {
  const text = String(value || '').trim();
  const split = /^\+\d{1,3}(?:[\s.-]+(.+)|(\(.+))$/.exec(text);
  if (split) return (split[1] || split[2]).trim();
  const digits = /^\+(\d+)$/.exec(text.replace(/[\s().-]/g, ''))?.[1];
  return digits && digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : text;
}

function keyFor(field, review = true) {
  const rules = review ? scopedRules : RULES;
  const autocomplete = (field.autocomplete || '').toLowerCase().split(/\s+/).pop();
  const byAutocomplete = { 'given-name': 'firstName', 'family-name': 'lastName', name: 'fullName', nickname: 'preferredName', email: 'email', tel: 'phone',
    'tel-national': 'phone', 'street-address': 'address', 'address-line1': 'address', 'address-level2': 'city', 'address-level1': 'state',
    'postal-code': 'postalCode', country: 'country', 'country-name': 'country', organization: 'company', 'organization-title': 'title', url: 'website' }[autocomplete];
  const label = words(field.label);
  const attributes = words(`${field.name} ${field.id} ${field.placeholder}`);
  if (SKIP.test(label) || (!label && SKIP.test(attributes))) return null;
  const right = eligibility.question(field.label || field.name || field.placeholder);
  if (right && (review || right.meaning === 'withoutFuture')) return right.key;
  if (review && /\b(?:salary|pay|compensation|wages?|income)\b|薪资|薪酬|工资/.test(label)
      && /current|present|last|prior|previous|history|past|earning|目前|当前|现在|上份|原先/.test(label)) return null;
  // These need a separate answer. A name is not its pronunciation and
  // a second website or alternate legal name cannot be inferred.
  if (/\bpronounc|\bpronunciation\b|\bphonetic\b|姓名读音|拼音/.test(label)
      || /\bname\b.*\bif (?:it is )?different\b|^other (?:website|portfolio)\b/.test(label)) return null;
  // Ask the eligibility rules first, even when the question also says
  // "in the country" or "at this location".
  if (/\b(?:country|location)\b/.test(label)) {
    const priority = rules.find(([key, pattern]) => YES_NO_KEYS.includes(key) && pattern.test(label));
    if (priority) return priority[0];
  }
  // The profile has only a street line, never a unit, a second address or
  // an employer's address. Some sites mark *both* lines street-address.
  const addressHint = label + ' ' + attributes;
  if (/^address-line[23]$/.test(autocomplete) || /\b(?:street |address ?(?:line ?)?|line )[23]\b|\b(?:second|third|additional) (?:street |address)|\b(?:apt|apartment|suite|unit)\b|\baddress (?:lookup|finder|search)\b|地址(行)?[二三23]|公寓号/.test(addressHint)) return null;
  if (/\b(?:address|street)\b/.test(addressHint) && /\b(?:billing|shipping|previous|former|employer|emergency)\b/.test(addressHint + ' ' + words(field.section))) return null;
  const phone = phonePart(field);
  if (phone) return phone === 'country' ? 'country' : null;
  const part = partOf(field, review);
  if (field.segment && (!part || field.segment === 'day')) return null;
  if (field.kind === 'checkbox') {
    return part === 'experience' && /current|presently|still (work|employed)|work here|至今|在职/.test(`${label} ${attributes}`) ? 'workCurrent' : null;
  }
  if (part) {
    for (const text of [label, attributes]) {
      if (!text) continue;
      const rule = PART_RULES[part].find(([key, pattern]) => pattern.test(text) && !(DATE_KEYS.includes(key) && field.type === 'textarea'));
      if (rule) return rule[0];
    }
  }
  if (byAutocomplete) return byAutocomplete;
  for (const text of [label, attributes]) {
    if (!text) continue;
    const rule = rules.find(([, pattern]) => pattern.test(text));
    if (rule) return rule[0];
  }
  return null;
}

// A LinkedIn handle, or a link typed without https, as the profile's link;
// anything else (such as the name on the profile) as written.
function linkedinLink(value) {
  const text = String(value || '').trim();
  if (/linkedin\.com\//i.test(text)) return /^https?:\/\//i.test(text) ? text : `https://${text.replace(/^\/+/, '')}`;
  const handle = /^@?([\w-]{3,100})\/?$/.exec(text)?.[1];
  return handle ? `https://www.linkedin.com/in/${handle}` : text;
}

// The profile's answer for a key, as text; n picks the school or job.
function answerFor(key, profile, n = 0) {
  const join = (...parts) => parts.filter(Boolean).join(' ');
  const school = (profile.education || [])[n] || {};
  const job = (profile.experience || [])[n] || {};
  const latest = (profile.experience || []).find(item => item.current) || (profile.experience || [])[0] || {};
  switch (key) {
    case 'linkedin': return linkedinLink(profile.linkedin);
    case 'school': case 'degree': case 'major': case 'gpa': return school[key] ?? '';
    case 'eduStart': return school.start ?? '';
    case 'graduation': return school.end ?? '';
    case 'company': case 'title': return job[key] ?? '';
    case 'workLocation': return job.location ?? '';
    case 'workStart': return job.start ?? '';
    case 'workEnd': return job.current ? '' : job.end ?? '';
    case 'workSummary': return job.summary ?? '';
    case 'workCurrent': return job.current ? 'yes' : '';
    case 'currentCompany': return latest.company ?? '';
    case 'currentTitle': return latest.title ?? '';
    case 'fullName': return join(profile.firstName, profile.lastName);
    case 'preferredName': return profile.preferredName || profile.firstName;
    case 'location': return [profile.city, profile.state].filter(Boolean).join(', ') || profile.country;
    case 'eeoGender': case 'eeoRace': case 'eeoVeteran': case 'eeoDisability': return profile.declineEeo ? 'decline' : '';
    default: return profile[key] ?? '';
  }
}

const range = text => {
  const numbers = (String(text).match(/\d+(\.\d+)?/g) || []).map(Number);
  if (!numbers.length) return null;
  if (/less than|under|fewer|<|以下|以内/.test(text)) return [0, numbers[0] - 0.001];
  if (/\+|more|over|above|or more|以上/.test(text)) return [numbers[0], Infinity];
  return [numbers[0], numbers[1] ?? numbers[0]];
};

const byValue = key => key === 'salary' || key === 'startDate';
const hasDigit = text => /\p{Nd}/u.test(text);

// Which option answers the question, or -1.
function optionFor(key, answer, options, review = true, country) {
  const list = options.map(option => norm(option));
  const pick = test => list.findIndex((option, index) => option && test(option, index));
  if (review && eligibility.keys.includes(key)) return eligibility.optionIndex(key, answer, options, country);
  if (YES_NO_KEYS.includes(key)) {
    if (answer === 'yes') return pick(option => /^(yes|是)\b/.test(option) || option === '是');
    if (answer === 'no') return pick(option => /^(no|否)\b/.test(option) || option === '否');
    return -1;
  }
  if (key.startsWith('eeo')) return answer === 'decline' ? pick(option => DECLINE.test(option)) : -1;
  const value = norm(answer);
  if (!value) return -1;
  // A discipline is not a parent category or a related programme.
  // "Industrial Engineering Technology" is not "Industrial Engineering".
  if (key === 'major') return pick(option => option === value);
  if (key === 'country') {
    const names = COUNTRY_NAMES.find(group => group.includes(value)) || [value];
    const exact = pick(option => names.includes(option));
    return exact >= 0 ? exact : pick(option => names.some(name => name.length > 3 && option.includes(name)));
  }
  if (key === 'state') {
    const upper = answer.trim().toUpperCase();
    const full = norm(US_STATES[upper] || answer);
    const code = Object.keys(US_STATES).find(item => norm(US_STATES[item]) === full)?.toLowerCase();
    return pick(option => option === full || option === code || option.startsWith(`${full} `) || (code && option.startsWith(`${code} `)));
  }
  if (key === 'yearsExperience') {
    const years = Number(answer);
    if (!Number.isFinite(years)) return -1;
    return pick((option, index) => { const span = range(options[index]); return span && years >= span[0] && years <= span[1]; });
  }
  if (key === 'degree') {
    const same = pick(option => option === value);
    if (same >= 0) return same;
    // A list may hold a level's special degrees beside the plain one ("Master of Business Administration
    // (M.B.A.)" before "Master's Degree", "Doctor of Medicine" before "Doctor of Philosophy"): a special one is
    // the answer only to a degree that is of its kind.
    const special = [/business administration|\bm ?b ?a\b/, /medicine|\bm ?d\b/, /juris|\bj ?d\b|doctor of laws?/];
    const own = special.find(pattern => pattern.test(value));
    const of = own ? pick(option => own.test(option)) : -1;
    if (of >= 0) return of;
    const kinds = [/ph ?d|doctor|博士/, /master|mba|\bm ?eng\b|\bm ?sc?\b|硕士|研究生/, /bachelor|ba\b|bs\b|undergrad|本科|学士/, /associate|专科/, /high school|高中/];
    const kind = kinds.find(pattern => pattern.test(value));
    if (kind) {
      const plain = pick(option => kind.test(option) && !special.some(pattern => pattern.test(option)));
      return plain >= 0 ? plain : pick(option => kind.test(option));
    }
  }
  if (DATE_KEYS.includes(key)) {
    // A month on its own (from dateAnswer) picks January…December or 1…12; otherwise the year.
    if (/^\d{1,2}$/.test(answer)) {
      const month = Number(answer);
      return pick(option => option.startsWith(MONTH_NAMES[month - 1].slice(0, 3)) || option === String(month) || option === answer.padStart(2, '0') || option === `${month}月`);
    }
    const year = /\b(19|20)\d\d\b/.exec(answer)?.[0];
    return year ? pick(option => option === year) : -1;
  }
  const exact = byValue(key) ? options.findIndex(option => sameAnswer(option, answer)) : pick(option => option === value);
  if (exact >= 0) return exact;
  // "Immediately available" can match "Immediately". Never infer an
  // amount, band or date from a substring of a numeric answer or row.
  if (value.length < 3 || (byValue(key) && hasDigit(answer))) return -1;
  return pick((option, index) => option.length >= 3 && (!byValue(key) || !hasDigit(options[index])) &&
    (option.includes(value) || value.includes(option)));
}

const MONTH_NAMES = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
// Which part of a date a field asks for, from its label and placeholder.
function datePart(field, review) {
  if (!review && !field.segment) {
    const hint = words(`${field.label} ${field.placeholder}`);
    const month = /\bmonth\b|^mm$|月份?$/.test(hint) || words(field.placeholder) === 'mm';
    const year = /\byear\b|^yyyy$|年份?$/.test(hint) || words(field.placeholder) === 'yyyy';
    return month && !year ? 'month' : year && !month ? 'year' : 'full';
  }
  if (field.segment) return field.segment;
  const hint = words(`${field.label || ''} ${field.placeholder || ''}`);
  const month = /\b(?:month|mm)\b|月份?$/.test(hint) || words(field.placeholder) === 'mm';
  const year = /\b(?:year|yyyy)\b|年份?$/.test(hint) || words(field.placeholder) === 'yyyy';
  return month && !year ? 'month' : year && !month ? 'year' : 'full';
}
// A profile date (2024-08 or 2024) as the field wants it: the month or the
// year alone, YYYY-MM for a month input, or as its placeholder shows (MM/YYYY
// when it does not say).
function dateAnswer(value, field, review) {
  const [year, month] = String(value).split('-');
  const part = datePart(field, review);
  if (part === 'year') return year;
  if (part === 'month') return month || '';
  if (field.kind !== 'text') return value;
  if (field.type === 'month') return month ? `${year}-${month}` : '';
  if (field.type !== 'text') return '';
  if (!month) return year;
  const shape = /(yyyy)([-/. ]?)(mm)|(mm)([-/. ]?)(yyyy)/i.exec(field.placeholder || '');
  if (shape?.[1]) return `${year}${shape[2]}${month}`;
  return `${month}${shape?.[5] ?? '/'}${year}`;
}

// Which row of a list of places is the one meant. Places share names (San Jose in California and in Costa Rica),
// so a row counts only when it holds the city and agrees with what else is known: the state or the country, by
// name or by code. Nothing else known: the one row there is, or the one that reads just like the city.
// place: { city, state, country } -> the row's index, or -1.
function placeRow(options, place) {
  const city = norm(place.city);
  if (!city) return -1;
  const has = (row, text) => Boolean(text) && ` ${row} `.includes(` ${text} `);
  const rows = options.map(option => norm(String(option).replace(/,/g, ' ')));
  const held = rows.map((row, index) => (has(row, city) ? index : -1)).filter(index => index >= 0);
  if (!held.length) return -1;
  const state = String(place.state || '').trim();
  const stateNames = state ? [...new Set([norm(US_STATES[state.toUpperCase()] || state), norm(Object.keys(US_STATES).find(code => norm(US_STATES[code]) === norm(state)) || state)])].filter(Boolean) : [];
  const country = norm(place.country);
  const countryNames = country ? COUNTRY_NAMES.find(group => group.map(norm).includes(country))?.map(norm) || [country] : [];
  const shortest = list => list.reduce((best, index) => (best < 0 || rows[index].length < rows[best].length ? index : best), -1);
  if (!stateNames.length && !countryNames.length) return held.length === 1 ? held[0] : shortest(held.filter(index => rows[index] === city));
  const score = index => (stateNames.some(name => has(rows[index], name)) ? 2 : 0) + (countryNames.some(name => has(rows[index], name)) ? 1 : 0);
  const best = Math.max(...held.map(score));
  // A row that names another state than the one known is out even when the country fits.
  if (best < (stateNames.length ? 2 : 1)) return -1;
  return shortest(held.filter(index => score(index) === best));
}
// A place as written in one line ("San Jose, CA", "Berlin, Germany") in its parts.
function placeOf(text) {
  const [city, ...rest] = String(text || '').split(',').map(part => part.trim()).filter(Boolean);
  const second = rest[0] || '';
  const isState = Boolean(US_STATES[second.toUpperCase()]) || Object.values(US_STATES).some(name => norm(name) === norm(second));
  return { city: city || '', state: isState ? second : '', country: isState ? rest[1] || '' : second };
}
// What to look for in a list that is searched, and which of the rows it then shows is the answer.
// pick: { key, answer, place? } as planFill gives it.
const searchFor = pick => (pick.place ? pick.place.city : pick.answer);
function rowFor(pick, options) {
  if (pick.place) return placeRow(options, pick.place);
  const index = optionFor(pick.key, pick.answer, options, pick.reviewEnabled, pick.eligibilityCountry);
  if (index >= 0 || pick.key === 'major' || !SEARCH_KEYS.includes(pick.key)) return index;
  // A school or a subject is listed in the list's own way ("University of California - Berkeley"): the row
  // that holds every word of the answer.
  const said = norm(pick.answer).split(' ').filter(Boolean);
  const rows = options.map(norm);
  const held = rows.map((row, at) => (said.length > 1 && said.every(word => ` ${row} `.includes(` ${word} `)) ? at : -1)).filter(at => at >= 0);
  return held.reduce((best, at) => (best < 0 || rows[at].length < rows[best].length ? at : best), -1);
}

// Whether an answer goes into a box as words.
function typed(field, key, answer) {
  // Yes / no and self-identification answers only go into choices.
  if (YES_NO_KEYS.includes(key) || key.startsWith('eeo')) return false;
  if (field.type === 'number' && !/^\d+(\.\d+)?$/.test(answer)) return false;
  if (field.type === 'month' && !/^\d{4}-\d\d$/.test(answer)) return false;
  if (['date', 'datetime-local', 'time', 'week'].includes(field.type)) return false;
  if (field.type === 'email' && key !== 'email') return false;
  if (key === 'coverLetter' && field.type !== 'textarea') return false;
  if (field.type === 'url' && !/^https?:\/\//i.test(answer)) return false;
  return true;
}

// What to put in each field: [{ frame, index, value } | { frame, index, option }
// | { frame, index, check }] plus which profile entry each filled field took,
// for the summary. picks: the boxes that suggest (kind 'combo') whose answer is chosen from their list, for Dayjob's
// mouse: [{ frame, index, ref, key, answer, place?, label }]. The nth field of a kind for schools or jobs (counting
// filled ones, so a second pass lines up) takes the nth entry. Inside an
// Education or Work Experience part, a field that comes after the start of a
// later entry belongs to that entry.
// 定时投递: the facts of the user a form may ask (work authorisation, sponsorship, relocation, pay, when they can
// start, their degree and its dates, their experience, and the self-identification questions). In an application a
// schedule sends, the browser lets only what autofill itself would put into such a field go into it: an answer the
// application profile does not give is never made up (browser.cjs, factGate).
const FACT_KEYS = [...YES_NO_KEYS, 'salary', 'startDate', 'degree', 'graduation', 'gpa', 'yearsExperience', 'eeoGender', 'eeoRace', 'eeoVeteran', 'eeoDisability'];
// Whether `value` may go into `field` (as the page reader tells it: label, name, id, placeholder, autocomplete,
// section, kind, type, options) in such an application: null when the field is no fact of the user (or one autofill
// cannot tell); else { key, ok, missing (the profile gives no answer, or none autofill could choose), expected }.
// The legal and personal ones, which Dayjob also reads off the whole page before anything is sent (browser.cjs,
// factCheck). Not the degree, its dates, the GPA or the years of experience: sites fill those from the resume in
// their own words, and the gate on what goes in is enough there.
const SEND_FACT_KEYS = [...YES_NO_KEYS, 'salary', 'startDate', 'eeoGender', 'eeoRace', 'eeoVeteran', 'eeoDisability'];
function scopedQuestion(field, profile) {
  return Boolean(profile.reviewMode || profile.scopes?.some(scope => scope.upcoming))
    && !!eligibility.question(field.label || field.name || field.placeholder);
}
function factVerdict(field, value, profile = {}, { kept = false } = {}) {
  const review = profile.reviewEnabled !== false;
  const strict = review || scopedQuestion(field, profile);
  const key = keyFor(field, strict);
  if (key === 'eligibilityReview') return { key, ok: false, missing: true };
  if (!key || !FACT_KEYS.includes(key)) return null;
  let answer = eligibility.keys.includes(key) ? eligibility.answer(field, profile, key) : String(answerFor(key, profile, 0) || '').trim();
  if (answer && DATE_KEYS.includes(key)) answer = dateAnswer(answer, field, review);
  if (!answer) return { key, ok: false, missing: true };
  if (strict && eligibility.keys.includes(key)) {
    // Picking a row requires an unambiguous pair. A searchable menu can
    // hide either row after the pick, so verify the kept text directly.
    const searchable = field.kind === 'combo' || (field.kind === 'choice' && !field.optionState);
    const options = kept && searchable ? [] : field.options || [];
    const country = eligibility.answerCountry(field, profile);
    const index = options.length ? eligibility.optionIndex(key, answer, options, country) : -1;
    if (options.length && index < 0) return { key, ok: false, missing: true };
    const expected = options[index] || (answer === 'yes' ? 'Yes' : 'No');
    return { key, ok: eligibility.optionValue(value, key, country) === answer, missing: false, expected };
  }
  const given = norm(value);
  const options = Array.isArray(field.options) ? field.options.map(option => String(option || '')) : [];
  if (options.length) {
    const index = optionFor(key, answer, options, review);
    if (index < 0) return { key, ok: false, missing: true };
    const expected = options[index];
    // A numeric prefix can point to a different amount even if unique.
    if (byValue(key)) return { key, ok: sameAnswer(value, expected), missing: false, expected };
    const want = norm(expected);
    // The option itself, or the start of its words when no other option starts so.
    const ok = given === want || (given.length > 0 && want.startsWith(given) && options.filter(option => norm(option).startsWith(given)).length === 1);
    return { key, ok, missing: false, expected };
  }
  if (YES_NO_KEYS.includes(key)) {
    const yes = /^(yes|是)\b/.test(given) || given === '是';
    const no = /^(no|否)\b/.test(given) || given === '否';
    return { key, ok: answer === 'yes' ? yes && !no : no && !yes, missing: false, expected: answer === 'yes' ? 'Yes' : 'No' };
  }
  if (key.startsWith('eeo')) return { key, ok: answer === 'decline' && DECLINE.test(given), missing: false, expected: 'decline to answer' };
  return { key, ok: byValue(key) ? sameAnswer(value, answer) : given === norm(answer), missing: false, expected: answer };
}

function planFill(fields, profile) {
  const review = profile.reviewEnabled !== false;
  const fills = [];
  const picks = [];
  // A form with a field for the country code takes the number without it.
  const codes = new Set(), dialing = new Map(), prefixes = new Map();
  for (const field of fields) {
    const part = phonePart(field);
    if (field.selectedDial) prefixes.set(field.frame + ':' + (field.index + 1), field.selectedDial);
    if (part === 'code') codes.add(field.frame);
    if (part === 'country') dialing.set(field.frame, field);
  }
  const used = [];
  const seen = new Map();
  let streetTaken = false;
  for (const field of fields) {
    if (field.kind === 'file') continue;
    const strict = review || scopedQuestion(field, profile);
    const key = keyFor(field, strict);
    if (!key) continue;
    if (key === 'address') {
      if (streetTaken) continue;
      streetTaken = true;
    }
    let n = 0;
    if (ENTRY_KEYS[key]) {
      const part = partOf(field, review);
      const group = `${ENTRY_KEYS[key]}:${part ? 'part' : 'loose'}`;
      if (!seen.has(group)) seen.set(group, new Map());
      const counts = seen.get(group);
      const slot = DATE_KEYS.includes(key) ? `${key}:${datePart(field, review)}` : key;
      const count = counts.get(slot) || 0;
      n = part ? Math.max(count, Math.max(0, ...counts.values()) - 1) : count;
      counts.set(slot, count + 1);
    }
    if (field.filled) continue;
    let answer = eligibility.keys.includes(key) ? eligibility.answer(field, profile, key) : String(answerFor(key, profile, n) || '').trim();
    if (answer && DATE_KEYS.includes(key)) answer = dateAnswer(answer, field, review);
    // ADP separates the country menu from the national number. Neither
    // guess an unknown international prefix nor overwrite a different country.
    const menu = dialing.get(field.frame);
    if (menu && (field === menu || key === 'phone')) {
      const phone = String(profile.phone || '').trim();
      const international = phone.startsWith('+');
      const country = international ? phoneCountry(phone, profile.country) : profile.country;
      const where = country ? optionFor('country', country, menu.options) : -1;
      if (!phone || where < 0 || (menu.filled && menu.selected !== where)) continue;
      if (field === menu) answer = country;
      else {
        if (!/^[+\d\s().-]+$/.test(phone)) continue;
        const digits = phone.replace(/\D/g, '');
        const code = international && PHONE_CODES.find(([part]) => digits.startsWith(part));
        answer = code ? digits.slice(code[0].length) : digits;
        if (answer.length < 6 || answer.length > 15) continue;
        if (field.dialPrefix) {
          if (code && field.dialPrefix !== '+' + code[0]) continue;
          answer = field.dialPrefix + answer;
          if (answer.length > 16) continue;
        }
      }
    } else if (answer && key === 'phone') {
      const prefix = prefixes.get(field.frame + ':' + field.index);
      if (prefix) {
        if (!answer.startsWith('+') || !answer.startsWith(prefix)) continue;
        answer = answer.slice(prefix.length).trim();
      } else if (codes.has(field.frame)) answer = nationalNumber(answer);
    }
    // The country asked in the phone's own part of the form is the number's.
    if (key === 'country' && PHONE_WORDS.test(words(field.section))) answer = phoneCountry(profile.phone, profile.country) || answer;
    if (!answer) continue;
    const eligibilityCountry = strict && eligibility.keys.includes(key) && eligibility.answerCountry(field, profile);
    if (field.kind === 'checkbox') {
      if (key !== 'workCurrent' || answer !== 'yes') continue;
      fills.push({ frame: field.frame, index: field.index, check: true });
    } else if (field.kind === 'select' || field.kind === 'radio') {
      const list = field.options || [];
      const option = review && (key === 'city' || key === 'location') && list.some(row => String(row).includes(','))
        ? placeRow(list, { city: profile.city, state: profile.state, country: profile.country }) : optionFor(key, answer, list, strict, eligibilityCountry);
      if (option < 0) continue;
      fills.push({ frame: field.frame, index: field.index, option });
    } else if (field.kind === 'combo' && PICK_KEYS.includes(key)) {
      // Chosen with the mouse, where the page reader has given the box a ref. Not counted as filled here.
      // text: what goes into the box as words when its list has no row for the answer and the answer can stand
      // as text (a place, a school): some boxes that suggest keep what is typed (see pickFor in browser.cjs).
      if (!field.ref) continue;
      const place = !PLACE_KEYS.includes(key) ? null : key === 'workLocation' ? placeOf(answer) : { city: profile.city || placeOf(answer).city, state: profile.state || '', country: profile.country || '' };
      const text = SEARCH_KEYS.includes(key) && typed(field, key, answer) ? answer : '';
      picks.push({ frame: field.frame, index: field.index, ref: field.ref, key, answer, ...(eligibilityCountry ? { eligibilityCountry } : {}),
        ...(!strict && eligibility.keys.includes(key) ? { reviewEnabled: false } : {}), ...(place?.city ? { place } : {}), ...(text ? { text } : {}), kind: 'combo', label: field.label || field.name || field.placeholder });
      continue;
    } else {
      if (!typed(field, key, answer)) continue;
      fills.push({ frame: field.frame, index: field.index, value: answer });
    }
    used.push({ label: field.label || field.name || field.placeholder, key, frame: field.frame, index: field.index, kind: field.kind });
  }
  return { fills, used, picks };
}

// ---------- files ----------

// What a file field is for, by the words a person reads on it (its label, or the text beside a hidden field) and
// by its name in the form.
const FILE_WORDS = {
  resume: /r[eé]sum[eé]|\bcv\b|curriculum|vitae|简历|履历/i,
  coverLetter: /cover\s*letter|motivation|求职信|自荐信/i,
  transcript: /transcript|academic record|grade (report|sheet)|成绩/i,
};
const OTHER_FILE = /portfolio|作品|photo|picture|headshot|avatar|头像|照片|certificat|证书|reference|推荐信|writing sample|passport|licen[cs]e|additional|other (file|document)|其他|附加/i;
// Words as they are compared: accents taken off however they were written ("Résumé" as one letter or as two marks),
// and the dashes of a name in code read as spaces.
const plainWords = text => String(text || '').normalize('NFD').replace(/\p{M}+/gu, '').replace(/[_\-[\].]+/g, ' ');
const imagesOnly = accept => Boolean(accept) && accept.split(',').every(item => /^\s*(image\/|\.(png|jpe?g|gif|webp|bmp|svg|heic)\b)/i.test(item));
// 预填框. A place that reads a resume only to fill the form in for the user ("Easy Apply: choose an option to
// autocomplete your application", "Apply with resume", "Import your CV"), beside the form's own resume field. What
// goes in it is not sent with the application, and what it fills in is the site's guess, so Dayjob never puts a
// file there: its words or its code's names saying so make it a place for something else, for every kind of file.
// Only words that say a resume is read to fill the form in count. "Easy Apply" alone does not: many job boards call
// the application itself so (its dialog, the ids and test marks of its fields, its own resume field among them).
const PREFILL = /\bauto\s*(complete|fill|populate)\s+(in\s+)?(your|the|this|my)?\s*(job\s+)?application|\b(pre\s*fill|prefill|pre\s*populate|prepopulate)\b|\bapply\s+with\s+(your\s+|a\s+)?(resume|r[eé]sum[eé]|cv)\b|\b(import|parse)\s+(your\s+|a\s+)?(resume|r[eé]sum[eé]|cv)\b|\b(resume|cv)\s+(pars(e|er|ing)|import)\b|\bfill\s+(in\s+|out\s+)?(the\s+|your\s+)?(form|application)\s+(with|from|using)\s+(your\s+|a\s+)?(resume|cv)\b|用简历(自动)?(填写|填表|申请)|简历(自动)?(解析|填写|导入)|自动填写(申请|表单)/i;
const prefills = (...texts) => texts.some(text => PREFILL.test(plainWords(String(text || '').replace(/([a-z0-9])([A-Z])/g, '$1 $2'))));
// Whether every file field of the page is such a place (and there is one): then nothing on the page takes a file
// for the application yet, and whoever asked is told why.
const prefillOnly = fields => fields.length > 0 && fields.every(field => prefills(field.label, field.name, field.id, field.hint, field.area));
// 别家申请. A button that applies through another site (Apply with LinkedIn, Apply With Indeed): Dayjob never takes
// it for a place to give a file.
const APPLY_ELSEWHERE = /\b(apply|sign\s*(in|up)|log\s*in|continue|connect|import|autofill|fill)\s+(with|using|via|from|through)\s+(linkedin|indeed|seek|xing|glassdoor|monster|ziprecruiter|dice)\b|(用|通过)\s*(linkedin|领英|indeed)\s*(申请|填写|导入)/i;

// The field (from the page's files()) a file of this kind goes into, or null. A field that says it is for
// something else is never taken. When nothing says what a field is for, it is taken to be the resume if it is the
// only one of which that is true: the form's only upload, or the one left beside a cover letter's and such.
function pickFileField(fields, want = 'resume') {
  const wanted = FILE_WORDS[want];
  const others = Object.entries(FILE_WORDS).filter(([key]) => key !== want).map(([, words]) => words);
  let best = null;
  const plain = [];
  // (A place that only reads a resume to fill the form in is no place for any file: see PREFILL.)
  const counted = fields.filter(field => !prefills(field.label, field.name, field.id, field.hint, field.area));
  for (const field of fields) {
    if (imagesOnly(field.accept)) continue;
    const own = plainWords(`${field.label || ''} ${field.name || ''} ${field.id || ''}`);
    // What the page's own code calls it counts when the words a person reads do not say.
    const code = plainWords(field.hint);
    let score = 0;
    if (!counted.includes(field)) score = -5;
    else if (wanted.test(own)) score = 5;
    else if (others.some(words => words.test(own)) || OTHER_FILE.test(own)) score = -5;
    else if (wanted.test(code)) score = 4;
    else if (others.some(words => words.test(code))) score = -5;
    else if (wanted.test(field.section || '')) score = 2;
    if (score === 0) plain.push(field);
    if (score > 0 && score > (best?.score ?? 0)) best = { field, score };
  }
  if (best) return best.field;
  if (want !== 'resume') return null;
  if (counted.length === 1) return plain[0] || null;
  // Beside fields that are for something else: the one left, unless the part of the form it is in is for something else too.
  const left = plain.filter(field => !others.some(words => words.test(field.section || '')) && !OTHER_FILE.test(field.section || ''));
  return left.length === 1 && plain.length === 1 ? left[0] : null;
}

// 上传按钮. The place (from the page's uploaders(): a button that asks for a file, a box that takes a dropped one)
// a file of this kind goes to, or null. The button's own words decide before the words around it, and a place that
// says it is for something else is never taken. loose: a place that says nothing either way is taken for the
// resume when it is the page's only one (asked for by name only; nothing is pressed on a guess while a form is
// being filled in).
function pickUploader(spots, want = 'resume', { loose = false } = {}) {
  const wanted = FILE_WORDS[want];
  const others = Object.entries(FILE_WORDS).filter(([key]) => key !== want).map(([, words]) => words);
  const other = text => others.some(words => words.test(text)) || OTHER_FILE.test(text);
  let best = null;
  const plain = [];
  const counted = (Array.isArray(spots) ? spots : []).filter(spot => !prefills(spot.name, spot.about) && !APPLY_ELSEWHERE.test(plainWords(spot.name)));
  for (const spot of Array.isArray(spots) ? spots : []) {
    const own = plainWords(spot.name);
    const about = plainWords(spot.about);
    let score = 0;
    if (!counted.includes(spot)) score = -5;
    else if (wanted.test(own)) score = 5;
    else if (other(own)) score = -5;
    else if (wanted.test(about) && !other(about)) score = 3;
    else if (other(about) && !wanted.test(about)) score = -5;
    if (score === 0) plain.push(spot);
    if (score > 0 && score > (best?.score ?? 0)) best = { spot, score };
  }
  if (best) return best.spot;
  return loose && want === 'resume' && counted.length === 1 && plain.length === 1 ? plain[0] : null;
}
// 来源菜单. A page's upload button may open a menu of the places a file can come from (this computer, Dropbox, a
// drive, LinkedIn, typing it in) instead of the computer's file dialog. items: what the press brought on show
// ({ name, role, disabled, risky, leaves }: leaves, a link to another page). The one that means "a file from this
// computer", by the whole of its words, or null: never one that names another source or way, never a guess between
// two.
// The words that say it: a bare verb that can only mean a file (Upload, Attach, Browse); a verb with a file or a
// document (Choose files, Upload a file from my computer); a verb from a place (Choose from device); a file or a
// place alone (My files, Local files, File upload, From computer, This device). A kind of file ("Upload resume",
// "Cover letter") is not one: which kind is wanted is not known here.
const SOURCE_VERB = '(?:upload|attach|choose|select|browse|pick|add)';
const SOURCE_DET = '(?:an?|your|my|the|new|a new)';
const SOURCE_NOUN = '(?:files?|documents?)';
const SOURCE_PLACE = '(?:(?:my|your|this|the)\\s+)?(?:computer|device|pc|mac|desktop)';
const SOURCE_YES = new RegExp('^(?:(?:upload|attach|browse)'
  + `|${SOURCE_VERB}(?:\\s+${SOURCE_DET})?\\s+${SOURCE_NOUN}(?:\\s+from\\s+${SOURCE_PLACE})?`
  + `|${SOURCE_VERB}\\s+from\\s+${SOURCE_PLACE}`
  + `|browse\\s+${SOURCE_PLACE}`
  + `|(?:my\\s+|local\\s+)?${SOURCE_NOUN}(?:\\s+upload)?(?:\\s+from\\s+${SOURCE_PLACE})?`
  + `|(?:from\\s+)?${SOURCE_PLACE}`
  + '|local)$');
const SOURCE_YES_CJK = new Set(['本地文件', '本地上传', '从电脑上传', '从本地上传', '我的电脑', '上传文件', '选择文件', '本地', '从设备上传', '浏览文件']);
const SOURCE_ELSEWHERE = /dropbox|google\s*drive|\bdrive\b|one\s*drive|\bbox\b|icloud|linked\s*in|indeed|\burls?\b|\blinks?\b|\bweb\b|camera|photo|scan|paste|\btype\b|write|粘贴|网盘|链接/i;
const sourceWords = text => String(text || '').normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase()
  // An icon's words (an icon font writes its picture's name: "upload_file", "cloud_upload") and a trailing "…".
  .split(/\s+/).filter(word => !word.includes('_')).join(' ').replace(/(\.\.\.|…)\s*$/, '').replace(/\s+/g, ' ').trim();
// oneField: one file field came with the box. Then a bare "Upload" or "Attach" in it is the box's own button that
// takes what was put in the field (Cancel / Upload), not a source, and is not taken: the field gets the file.
const BARE_CONFIRM = /^(upload|attach)$/;
function pickSourceItem(items, { oneField = false } = {}) {
  const yes = (Array.isArray(items) ? items : []).filter(item => {
    const said = String(item?.name || '').replace(/\s+/g, ' ').trim();
    if (!said || said.length > 40 || item.disabled || item.risky || item.leaves) return false;
    if (SOURCE_ELSEWHERE.test(said) || APPLY_ELSEWHERE.test(plainWords(said))) return false;
    const words = sourceWords(said);
    if (oneField && BARE_CONFIRM.test(words)) return false;
    return SOURCE_YES.test(words) || SOURCE_YES_CJK.has(words);
  });
  return yes.length === 1 ? yes[0] : null;
}
// What shuts a menu (its own items: { name, disabled, risky, leaves }), or null. kept: a file went in, and only a
// way that cannot undo that is taken: a bare "Close" or "×". Cancel, Dismiss, Done and the like may take the file
// out again (a dialog whose Cancel throws away what was chosen), so they are taken only when nothing went in.
const CLOSE_ONLY = /^(close|x|×|✕|╳|关闭)$/i;
const CLOSE_ANY = /^(close|cancel|dismiss|done|x|×|✕|╳|关闭|取消|完成)$/i;
function pickCloser(items, { kept = false } = {}) {
  const words = kept ? CLOSE_ONLY : CLOSE_ANY;
  return (Array.isArray(items) ? items : []).find(item => item && !item.disabled && !item.risky && !item.leaves && words.test(sourceWords(item.name))) || null;
}
// A file's name as a file of the computer may be called: what a folder cannot hold is taken out.
function safeFileName(name, fallback = 'file') {
  const text = String(name || '').normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').replace(/ \./g, '.').replace(/^[ .]+|[ .]+$/g, '').slice(-120).trim();
  return text && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(text) ? text : fallback;
}

// Whether a field's accept list (".pdf,.docx,application/pdf", "image/*", or nothing) takes this file.
function acceptsFile(accept, { name = '', mime = '' }) {
  const items = String(accept || '').split(',').map(item => item.trim().toLowerCase()).filter(Boolean);
  if (!items.length) return true;
  const extension = (/\.[a-z0-9]+$/i.exec(name)?.[0] || '').toLowerCase();
  const type = mime.split(';')[0].trim().toLowerCase();
  return items.some(item => (item.startsWith('.') ? item === extension : item.endsWith('/*') ? type.startsWith(item.slice(0, -1)) : item === type));
}

// The code that runs one step in a frame.
function autofillScript(name, method, args) {
  // Only the registry which attached the file can have its receipt. Avoid
  // resending the entire installer on every poll.
  if (method === 'fileKept') return `globalThis[${JSON.stringify(name)}]?.fileKept(${JSON.stringify(args)}) ?? false`;
  return `(${installAutofill.toString()})(${JSON.stringify(name)}, ${HIDDEN_SOURCE}, ${SHADOW_SOURCE}, ${WAY_OUT}, ${DATE_SOURCE}, ${keepsWords}).${method}(${args === undefined ? '' : JSON.stringify(args)})`;
}

module.exports = { autofillScript, waitForUpload, isWayOut, planFill, keyFor, factVerdict, FACT_KEYS, SEND_FACT_KEYS, optionFor, placeRow, rowFor, searchFor, SEARCH_KEYS, pickFileField, pickUploader, pickSourceItem, pickCloser, prefillOnly, safeFileName, acceptsFile, isTrap };
