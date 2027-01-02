// Runs inside web pages opened in the Dayjob browser, in an isolated world that
// the page's own scripts cannot reach. Each link, button and field gets a ref
// (e1, e2, …) that stays the same for the life of the document, so Claude can
// read a page once and then act on what it read.
const { HIDDEN_SOURCE } = require('./page-hidden.cjs');
const { PICK_SOURCE } = require('./page-pick.cjs');
const { OVERLAYS_SOURCE } = require('./page-overlays.cjs');
const { SHADOW_SOURCE } = require('./page-shadow.cjs');
const { CODE_SOURCE } = require('./page-code.cjs');
const { questionKey, sameOptions, matchesProof } = require('./review-fields.cjs');
const { INVENTORY_SOURCE } = require('./review-page.cjs');
const { DATE_SOURCE } = require('./page-date.cjs');

// makeHidden: page-hidden.cjs, which says what a page keeps away from the person looking at it.
// pickOption: page-pick.cjs, which says which row of a list some words mean.
// makeOverlays: page-overlays.cjs, which says what lies over a spot and how it is cleared.
// makeShadow: page-shadow.cjs, the ways through the shadow roots of a page built of web components.
function install(makeHidden, pickOption, makeOverlays, makeShadow, makeCode, dateSegment, makeInventory, matchesProof, prefix = 'e') {
  if (globalThis.dayjobPage && globalThis.dayjobPrefix === prefix) return globalThis.dayjobPage;
  globalThis.dayjobPrefix = prefix;
  const hidden = makeHidden();
  const overlays = makeOverlays();
  const refs = new Map();
  const ids = new WeakMap();
  let next = 0;
  const FIELDS = 'a[href], button, input, select, textarea, summary, [contenteditable=""], [contenteditable="true"], [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="menuitem"], [role="option"], [role="combobox"], [role="textbox"], [role="searchbox"], '
    + '[role="menuitemradio"], [role="menuitemcheckbox"], [role="treeitem"], [role="slider"], [role="spinbutton"], [aria-haspopup]:not([aria-haspopup="false"])';
  // What a page lets people click without saying what it is: something the keyboard reaches, or with a click
  // handler written on it. (Whatever shows the hand counts too; see looseControl.)
  const LOOSE = '[tabindex]:not([tabindex^="-"]), [onclick]';
  // The rows of a list that a dropdown or a menu opens.
  const ROWS = '[role="option"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="treeitem"]';
  const loose = new WeakSet();
  // Labels of actions that send, submit or delete something for the user.
  const RISKY = /\b(submit|send|confirm|finish|complete|pay|purchase|buy|place order|delete|remove|withdraw|unsubscribe)\b|提交|投递|发送|确认|完成|支付|付款|购买|删除|撤回/i;
  const BUTTON_TYPES = ['submit', 'button', 'reset', 'image'];
  const HAS_POPUP = /^(listbox|menu|tree|grid|true)$/;
  const clean = (value, max = 120) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  // 组件 (page-shadow.cjs): the ways through open shadow roots. shade.seen(): the page has one (see roots).
  const shade = makeShadow();
  const { upOf, drawnIn, within, around, byId, deepAll, deepText } = shade;
  const textOf = node => clean(node?.innerText || node?.textContent || '', 200) || deepText(node, 200);

  // This document, same-origin frames and open shadow roots. The desktop
  // independently checks and merges supported cross-site job frames.
  function roots() {
    const found = [];
    const frames = [];
    const visit = root => {
      found.push(root);
      for (const element of root.querySelectorAll('*')) {
        if (element.shadowRoot) { shade.seen(); visit(element.shadowRoot); }
        if (element.tagName !== 'IFRAME' && element.tagName !== 'FRAME') continue;
        let inner = null;
        try { inner = element.contentDocument; } catch { /* another site */ }
        if (inner?.documentElement) visit(inner);
        else {
          const rect = element.getBoundingClientRect();
          if (/^https?:/i.test(element.src) && rect.width * rect.height >= 2500) frames.push(element.src.slice(0, 500));
        }
      }
    };
    visit(document);
    return { found, frames };
  }

  function role(element) {
    const given = element.getAttribute('role');
    if (given) return given;
    const tag = element.tagName;
    if (tag === 'A') return 'link';
    if (tag === 'SELECT') return 'select';
    if (tag === 'TEXTAREA') return 'textbox';
    if (tag === 'BUTTON' || tag === 'SUMMARY') return 'button';
    if (tag === 'INPUT') {
      if (element.type === 'checkbox' || element.type === 'radio') return element.type;
      if (BUTTON_TYPES.includes(element.type)) return 'button';
      if (element.type === 'file') return 'file';
      if (element.type === 'range' || element.type === 'color') return element.type;
      return 'textbox';
    }
    if (element.isContentEditable) return 'textbox';
    if (loose.has(element)) return 'clickable';
    return element.matches('[aria-haspopup]:not([aria-haspopup="false"])') ? 'button' : tag.toLowerCase();
  }

  // Wrapped controls contribute their options or initial answer to innerText.
  // Keep a stable question for the model and for exact read-back matching.
  function labelText(label) {
    if (!label.querySelector('select,textarea,[role="listbox"]')) return textOf(label);
    const copy = label.cloneNode(true);
    for (const choices of copy.querySelectorAll('select,textarea,[role="listbox"]')) choices.remove();
    return clean(copy.textContent, 200);
  }
  // Some career portals identify a question by a generated cards[...] name.
  // Its caption is beside the field, outside the label of each option.
  function applicationLabel(element) {
    if (!/^cards\[[^\]]+\]\[field\d+\]/.test(element.getAttribute('name') || '')) return null;
    const row = element.closest('.application-question');
    const caption = row?.querySelector('.application-label');
    return caption && !hidden(caption) ? caption : null;
  }
  function describeChoices(element, item) {
    if (!['checkbox', 'radio'].includes(element.type)) return;
    const caption = applicationLabel(element);
    if (!caption) return;
    const label = labelText(caption).replace(/[\s*✱]+$/, '');
    if (!label || (element.type === 'checkbox' && (!caption.classList.contains('multiple-select')
      || !/\b(?:select|check|choose) all (?:that )?apply\b/i.test(label)))) return;
    const choices = [...caption.closest('.application-question').querySelectorAll('input')]
      .filter(input => input.type === element.type && input.form === element.form && input.name === element.name);
    if (choices.length < 2) return;
    const group = { id: refFor(choices[0]), label };
    if (element.type === 'radio') item.radioGroup = group;
    else item.multiple = group;
  }
  function name(element) {
    const section = dateSegment(element);
    if (section) return section.label;
    const aria = element.getAttribute('aria-label');
    if (aria?.trim()) {
      // A dropdown that repeats its choice in what it says of itself ("State Select One", "Country Canada Required":
      // Workday's do) is named by its label, so that its name stays the same whatever is chosen.
      const label = element.labels?.length && HAS_POPUP.test(element.getAttribute('aria-haspopup') || '') ? clean([...element.labels].map(labelText).filter(Boolean).join(' ')) : '';
      if (label && clean(aria).toLowerCase().startsWith(label.replace(/[\s*:]+$/, '').toLowerCase())) return label;
      return clean(aria);
    }
    const labelledBy = element.getAttribute('aria-labelledby');
    if (labelledBy) {
      const joined = labelledBy.split(/\s+/).map(id => textOf(byId(element, id))).filter(Boolean).join(' ');
      if (joined) return clean(joined);
    }
    if (element.labels?.length) {
      const joined = [...element.labels].map(labelText).filter(Boolean).join(' ');
      if (joined) return clean(joined);
    }
    const caption = applicationLabel(element);
    if (caption && !choice(element)) return clean(labelText(caption));
    if (element.tagName === 'INPUT' && BUTTON_TYPES.includes(element.type)) return clean(element.value || element.alt || element.type);
    const own = ['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName) ? '' : textOf(element);
    if (own) return clean(own);
    return clean(element.getAttribute('placeholder') || element.getAttribute('title') || element.querySelector?.('img[alt]')?.alt || element.getAttribute('name') || '');
  }

  // Custom checkboxes hide the real input and draw its label instead.
  function clickable(element) {
    const section = dateSegment(element);
    if (section) return section.display;
    const rect = element.getBoundingClientRect();
    const hidden = rect.width < 2 || rect.height < 2 || element.ownerDocument.defaultView.getComputedStyle(element).opacity === '0';
    if (!hidden || !element.labels?.length) return element;
    return [...element.labels].find(label => label.checkVisibility()) || element;
  }

  function shown(element) {
    if (element.type === 'hidden' || hidden(element)) return false;
    const target = clickable(element);
    if (!target.checkVisibility({ visibilityProperty: true })) return false;
    const rect = target.getBoundingClientRect();
    return rect.width >= 1 && rect.height >= 1;
  }

  // Something to click that the page does not call a control: it shows the hand, the keyboard reaches it, or a click
  // handler is written on it. Only the smallest such box counts (a card around a link is not one), and only one
  // with words on it.
  const wholeText = element => String(element.innerText ?? element.textContent ?? '').trim() || deepText(element, 1000);
  function looseControl(element) {
    const view = element.ownerDocument.defaultView;
    if (!view) return false;
    const hand = box => view.getComputedStyle(box).cursor === 'pointer';
    const parent = element.parentElement;
    // The hand is passed down to everything inside, so it counts where it starts.
    if (!element.matches(LOOSE) && !(hand(element) && !(parent && hand(parent)))) return false;
    if (wholeText(element).length > 160) return false;
    if (element.closest(FIELDS) || element.querySelector(`${FIELDS}, ${LOOSE}`)) return false;
    if (element.tagName === 'LABEL' && element.control) return false;
    return Boolean(name(element)) && !namesControl(element);
  }
  // The words beside a checkbox or a radio button take a click too, but they are that control's name and not a
  // second thing to click: they are in its label, or it says it is labelled by them, or the nearest control
  // around reads the same.
  function namesControl(element) {
    if (element.closest('label')?.control) return true;
    const root = element.getRootNode();
    const said = name(element).toLowerCase();
    for (let box = element, depth = 0; box && depth < 6; box = box.parentElement, depth += 1) {
      if (box.id && depth < 3) {
        let named = [];
        try { named = [...root.querySelectorAll(`[aria-labelledby~="${CSS.escape(box.id)}"]`)]; } catch { /* a root that cannot be searched */ }
        if (named.some(control => control.matches(FIELDS))) return true;
      }
      if (box === element) continue;
      const near = box.querySelectorAll(FIELDS);
      if (near.length) return near.length <= 12 && [...near].some(control => name(control).toLowerCase() === said);
    }
    return false;
  }
  // A button that only opens the list of the dropdown box beside it ("Toggle flyout" on every choice of some
  // forms): the box itself opens it, so the button is one more thing to read that says nothing.
  const TOGGLE = /^(toggle|open|show|expand|collapse|close)\b.{0,20}\b(flyout|menu|list|options|dropdown|drop-down|popup|suggestions)$/i;
  function listToggle(element) {
    if (!(element.tagName === 'BUTTON' || element.getAttribute('role') === 'button') || !TOGGLE.test(name(element))) return false;
    for (let box = element.parentElement, depth = 0; box && depth < 4; box = box.parentElement, depth += 1) {
      const near = box.querySelectorAll('input[role="combobox"], input[aria-autocomplete]');
      if (!near.length) continue;
      // The dropdown's own box holds little else: a bar with a search box, links and a menu button is no dropdown.
      return near.length === 1 && !box.querySelector('a[href]') && box.querySelectorAll('button, [role="button"]').length <= 3
        && box.querySelectorAll('input:not([type="hidden"]), textarea, select').length <= 2;
    }
    return false;
  }
  // Every control a person could use on the page just now, in page order. until, max: 申请页面记录's reading stops
  // at a time (performance.now()) or a count, and says so (list.cut).
  function controls(found, { until = Infinity, max = Infinity } = {}) {
    const list = [];
    let looked = 0;
    let seen = 0;
    for (const root of found) {
      for (const element of root.querySelectorAll('*')) {
        if ((seen += 1) % 200 === 0 && performance.now() > until) { list.cut = 'time'; return list; }
        if (list.length >= max) { list.cut = 'elements'; return list; }
        let take = element.matches(FIELDS);
        if (!take && looked < 8000) {
          looked += 1;
          take = looseControl(element);
          if (take) loose.add(element);
        }
        if (take && !pill(element) && !listToggle(element) && shown(element)) list.push(element);
      }
    }
    return list;
  }

  function frameOffset(element) {
    let x = 0;
    let y = 0;
    let view = element.ownerDocument.defaultView;
    while (view && view !== window) {
      const frame = view.frameElement;
      if (!frame) break;
      const rect = frame.getBoundingClientRect();
      x += rect.left + frame.clientLeft;
      y += rect.top + frame.clientTop;
      view = frame.ownerDocument.defaultView;
    }
    return { x, y };
  }

  function inViewport(element) {
    const rect = element.getBoundingClientRect();
    const offset = frameOffset(element);
    return rect.bottom + offset.y > 0 && rect.top + offset.y < window.innerHeight && rect.right + offset.x > 0 && rect.left + offset.x < window.innerWidth;
  }

  const disabled = element => Boolean(element.disabled || element.getAttribute('aria-disabled') === 'true');
  const choice = element => element.tagName === 'INPUT' && (element.type === 'checkbox' || element.type === 'radio');
  // Whether a click at the point lands on the element: on it, inside it, on its label, or on the see-through
  // input of the same option, which many forms stretch over the label or the drawn button.
  function reaches(element, point, hit) {
    if (!hit) return false;
    const labels = [...(element.labels || [])];
    // (Inside counts through shadow roots and slots: the words of a row or a button are often drawn by a
    // component of their own, and a click on them is a click on it.)
    if (hit === element || hit === point || within(element, hit) || within(point, hit) || within(hit, point) || labels.some(label => within(label, hit))) return true;
    const label = around(hit, 'label');
    if (label && (label.control === element || within(label, element))) return true;
    // What a dropdown draws over its own box (the words that stand in for a choice, or the choice itself): a
    // click there is a click on the dropdown. The box is its own when it holds no other field.
    if (element.tagName === 'INPUT' && suggests(element) && !around(hit, 'button, a[href], [role="button"], [role="option"]')) {
      for (let box = upOf(element), depth = 0; box && depth < 3; box = upOf(box), depth += 1) {
        if (within(box, hit)) return deepAll(box, 'input:not([type="hidden"]), textarea, select').length === 1;
      }
    }
    if (!choice(hit)) return false;
    // Another input over this option: the option's own, when the two share the box that holds only this option.
    for (let box = hit.parentElement, depth = 0; box && depth < 2; box = box.parentElement, depth += 1) {
      if (!box.contains(point)) continue;
      return !choice(element) && box.querySelectorAll('input[type="checkbox"], input[type="radio"]').length === 1;
    }
    return false;
  }
  const editable = element => element.isContentEditable || element.tagName === 'TEXTAREA'
    || (element.tagName === 'INPUT' && !['checkbox', 'radio', 'file', 'range', 'color', ...BUTTON_TYPES].includes(element.type));
  // A field Claude may not type in: a password, a card number or a one-time code. Sites also put
  // autocomplete="one-time-code" or "new-password" on ordinary fields, only to keep the browser's own autofill
  // away from them, so those hints count when the field itself agrees: its words say so, or it is a short box for digits.
  const SECRET_WORDS = /pass(word|code|phrase)?\b|passwd|\bpwd\b|\botp\b|one[- ]?time|verif|\b2fa\b|\bmfa\b|security code|auth\w* code|\bpin\b|\bcvv\b|\bcvc\b|密码|口令|验证码|校验码|动态码/i;
  const hints = element => String(element.getAttribute?.('autocomplete') || '').toLowerCase().split(/\s+/).filter(Boolean);
  const said = element => [name(element), element.id, element.getAttribute('name'), element.getAttribute('placeholder')].filter(Boolean).join(' ');
  const digitBox = element => /^(numeric|decimal)$/.test(element.getAttribute('inputmode') || '') || ['tel', 'number'].includes(element.type) || (element.maxLength > 0 && element.maxLength <= 8);
  function secret(element) {
    if (element.type === 'password') return true;
    const given = hints(element);
    if (given.some(hint => hint.startsWith('cc-'))) return true;
    if (given.includes('one-time-code') && (SECRET_WORDS.test(said(element)) || digitBox(element))) return true;
    if ((given.includes('current-password') || given.includes('new-password')) && SECRET_WORDS.test(said(element))) return true;
    return codeBox(element);
  }
  // 邮箱验证码 (page-code.cjs): the box or the row of boxes the page shows for a code it sent is a secret field too,
  // whatever its hints say. The page's boxes are looked at once in a while, not for each field read.
  const codes = makeCode();
  let codeSeen = null;
  const CODE_TYPES = ['text', 'tel', 'number', '', 'email', 'search', 'password'];
  function codeBox(element) {
    if (element.tagName !== 'INPUT' || !CODE_TYPES.includes(element.type)) return false;
    if (!codeSeen || performance.now() - codeSeen.at > 300) {
      const usable = field => field.isConnected && !field.disabled && !field.readOnly && shown(field);
      const inputs = roots().found.flatMap(root => [...root.querySelectorAll('input')]).filter(input => CODE_TYPES.includes(input.type) && usable(input));
      // One box counts by what it says, not by its hint (hints: false): a site that marks an ordinary box
      // one-time-code (seen on application forms) leaves it a box Claude can type in.
      let found = null;
      try { found = codes.find(inputs, { upOf, usable, hints: false }); } catch { /* read as an ordinary field */ }
      codeSeen = { at: performance.now(), boxes: new Set(found?.boxes || []) };
    }
    return codeSeen.boxes.has(element);
  }

  // Workday's search prompts ("How Did You Hear About Us?", the country's phone code): a box that says nothing of
  // a list. A click opens one, drawn at the end of the page, only the rows in view; what is typed is looked for
  // when Enter is pressed; the row chosen is kept in a list of its own beside the box, which stays empty.
  const PROMPT_BOX = '[data-uxi-widget-type="multiselect"], [data-automation-id="multiSelectContainer"]';
  const CHOSEN_LIST = '[data-automation-id="selectedItemList"]';
  const searchPrompt = element => element.tagName === 'INPUT' && element.getAttribute('data-uxi-widget-type') === 'selectinput';
  const pill = element => element.getAttribute('role') === 'option' && Boolean(element.closest(CHOSEN_LIST));
  // A box to type in, as opposed to one that only shows what was chosen elsewhere.
  const typable = element => editable(element) && !element.readOnly;
  const popup = element => HAS_POPUP.test(element.getAttribute('aria-haspopup') || '');
  const PICK_WORDS = /^(please\s+)?(select|choose|pick)\b|^-+\s*(select|choose)|^请?选择|^請?選擇|^请选/i;
  const NOTICE = /^(no (options|results|matches|items|data|suggestions)( (found|available))?|nothing (found|to show)|no match(es)? found|loading|searching|type to search|start typing|please enter \d+ or more characters|无(匹配)?(选项|结果|数据)|没有(匹配的)?(选项|结果|数据)|暂无数据|加载中|搜索中)[\s.…]*$/i;
  // A dropdown the page draws itself: a button that opens a list, or a box nobody can type in that does (a
  // read-only input that says so, or that shows "Select…" where the choice goes).
  // (peeked, shownRows: what Dayjob learnt when it had a dropdown's list open; see listed and options.)
  const peeked = new WeakMap();
  const shownRows = new WeakMap();
  const opensList = element => !typable(element) && (element.getAttribute('role') === 'combobox' || popup(element)
    || (element.tagName === 'INPUT' && editable(element) && (PICK_WORDS.test(element.value || '') || PICK_WORDS.test(element.getAttribute('placeholder') || '') || shownRows.has(element))));
  // A box that suggests as you type and keeps what is chosen from its list: an input that says it is a combobox,
  // or that it completes from a list, or that sits in a box that says so for it.
  const suggests = element => element.tagName === 'INPUT' && typable(element) && !secret(element) && (element.getAttribute('role') === 'combobox'
    || /^(list|both)$/.test(element.getAttribute('aria-autocomplete') || '') || /^(listbox|tree|grid)$/.test(element.getAttribute('aria-haspopup') || '')
    || Boolean(around(upOf(element), '[role="combobox"]')) || searchPrompt(element));
  // What a box that suggests shows as chosen while its own text is empty. Many dropdowns are drawn as a box to
  // type in that empties itself once a row is taken and shows the choice beside it instead (React-Select and its
  // kin do: every choice of a form built on them). So the words drawn in the few boxes around the input count,
  // from the nearest out, less whatever is not a choice: the words that stand in for one ("Select..."), the
  // label, a button, a notice, the list itself.
  const NOT_HELD = 'label, legend, button, [role="button"], [role="listbox"], [role="option"], [role="menu"], [role="status"], [role="alert"], [aria-live], [aria-hidden="true"], '
    + 'input, textarea, select, script, style, [class*="placeholder" i], [class*="error" i], [class*="helper" i], [class*="hint" i]';
  function held(element) {
    if (element.tagName !== 'INPUT' || element.value) return '';
    const label = name(element).replace(/[\s*:]+$/, '').toLowerCase();
    for (let box = upOf(element), depth = 0; box && depth < 3; box = upOf(box), depth += 1) {
      // A box that holds the label, another field or the open list is past the dropdown's own.
      if (box.matches('label, fieldset, form') || box.querySelector('label, [role="listbox"]')) break;
      if (box.querySelectorAll('input:not([type="hidden"]), textarea, select').length > 1) break;
      // Each thing the box draws is one choice: its words are read together ("+" and "1" of a dialling code as
      // "+1"), and several choices are told apart by commas.
      const groups = new Map();
      let parts = 0;
      const walker = element.ownerDocument.createTreeWalker(box, 4);
      for (let node = walker.nextNode(); node && parts < 12; node = walker.nextNode()) {
        const said = clean(node.nodeValue, 120);
        if (!said) continue;
        const out = node.parentElement.closest(NOT_HELD);
        if ((out && (out === box || box.contains(out))) || !node.parentElement.checkVisibility?.()) continue;
        let top = node;
        while (top.parentNode !== box) top = top.parentNode;
        if (!groups.has(top)) groups.set(top, []);
        groups.get(top).push(said);
        parts += 1;
      }
      const together = words => words.reduce((all, word) => (!all ? word : /[+#$€£([/]$/.test(all) || /^[)\],.;:%]/.test(word) ? all + word : `${all} ${word}`), '');
      const drawn = clean([...groups.values()].map(together).join(', '), 200);
      if (!drawn) continue;
      return PICK_WORDS.test(drawn) || drawn.replace(/[\s*:]+$/, '').toLowerCase() === label ? '' : drawn;
    }
    return '';
  }
  // What a search prompt keeps as chosen: the rows of the list of chosen items beside it.
  function chosen(element) {
    const kept = element.closest(PROMPT_BOX)?.querySelector(CHOSEN_LIST);
    if (!kept) return '';
    const items = [...kept.querySelectorAll('[role="option"], li')].filter(item => !item.querySelector('[role="option"], li'));
    return clean((items.length ? items : [kept]).map(textOf).filter(Boolean).join(', '), 200);
  }
  // The list a search prompt has open says which prompt it belongs to.
  function promptLists(element) {
    const id = element.getAttribute('data-uxi-multiselect-id');
    if (!id) return [];
    try { return [...element.ownerDocument.querySelectorAll(`[data-associated-widget="${CSS.escape(id)}"]`)]; } catch { return []; }
  }
  // The options of a dropdown the page draws itself, when they can be told without opening it: those Dayjob read
  // when it last had the list open (peeked), or the rows of the list it names, when the page keeps them there.
  function listed(element) {
    const kept = peeked.get(element);
    if (kept?.length) return kept;
    const owner = element.matches('[aria-controls], [aria-owns]') ? element : around(element, '[role="combobox"]') || element;
    const rows = ['aria-controls', 'aria-owns'].flatMap(attribute => String(owner.getAttribute(attribute) || '').split(/\s+/)).filter(Boolean)
      .map(id => byId(owner, id)).filter(Boolean).flatMap(list => [...list.querySelectorAll(ROWS)]);
    const names = [...new Set(rows.map(row => clean(row.getAttribute('aria-label') || textOf(row), 80)).filter(Boolean))];
    return names.length >= 2 ? names : null;
  }
  function value(element) {
    if (editable(element) && secret(element)) return element.value ? '(filled)' : undefined;
    const section = dateSegment(element);
    if (section) return section.read() || undefined;
    if (element.tagName === 'SELECT') {
      const option = element.selectedOptions[0];
      if (element.selectedIndex === 0 && !option?.getAttribute('value') && applicationLabel(element)
          && /^(?:select\b|click here\b|choose\b)/i.test(option?.text?.trim())) return undefined;
      return clean(option?.text || '', 200);
    }
    if (element.isContentEditable) return textOf(element);
    if (opensList(element)) {
      // What it shows as chosen: its own words, less its label when the label is drawn inside it ("Code +1").
      const label = name(element);
      const drawn = element.tagName === 'INPUT' ? clean(element.value, 200) : textOf(element);
      // ("Select One" where the choice goes is no choice.)
      if (!drawn || drawn === label || PICK_WORDS.test(drawn)) return undefined;
      return clean(drawn.startsWith(`${label} `) ? drawn.slice(label.length) : drawn, 200);
    }
    if (searchPrompt(element)) return chosen(element) || clean(element.value, 300) || undefined;
    if (suggests(element) && !element.value) return held(element) || undefined;
    if (!editable(element) || typeof element.value !== 'string' || !element.value) return undefined;
    return clean(element.value, 300);
  }

  // The model sees a short preview. Local verification needs the actual
  // contents through the full plan limit (5,000), plus one for overflow.
  function answerOf(element) {
    if (!editable(element) || secret(element)) return '';
    const section = dateSegment(element);
    if (section) return section.read();
    return String(element.isContentEditable ? element.innerText : element.value ?? '');
  }
  // How a control stands: checked, open, pressed, chosen, and what it holds.
  const invalidAnswer = element => element.getAttribute('aria-invalid') === 'true' || element.validity?.valid === false;
  function stateOf(element) {
    const state = {};
    if (choice(element)) state.checked = element.checked;
    else if (element.hasAttribute('aria-checked')) state.checked = element.getAttribute('aria-checked') === 'true';
    for (const [key, attribute] of [['expanded', 'aria-expanded'], ['pressed', 'aria-pressed'], ['selected', 'aria-selected']]) {
      if (element.hasAttribute(attribute)) state[key] = element.getAttribute(attribute) === 'true';
    }
    const current = value(element);
    if (current) {
      state.value = current;
      if (invalidAnswer(element)) state.invalid = true;
      const length = answerOf(element).length;
      if (length > (element.isContentEditable ? 200 : 300)) Object.assign(state, { valueLength: length, preview: true });
    }
    return state;
  }

  // The question a radio button or a checkbox answers: its group's caption, when the page gives the group one.
  function question(element) {
    const box = around(element, 'fieldset, [role="radiogroup"], [role="group"]');
    if (!box) return '';
    const aria = box.getAttribute('aria-label');
    if (aria?.trim()) return clean(aria, 160);
    const labelledBy = box.getAttribute('aria-labelledby');
    if (labelledBy) {
      const joined = labelledBy.split(/\s+/).map(id => textOf(byId(box, id))).filter(Boolean).join(' ');
      if (joined) return clean(joined, 160);
    }
    return box.tagName === 'FIELDSET' ? clean(textOf(box.querySelector(':scope > legend')), 160) : '';
  }

  // A box that is there to catch robots, should a page leave one where people can see it: its label says to leave
  // it empty. Whatever is typed there marks the application as a robot's.
  const TRAP = /robots? only|if you.?(a)?re (a )?human|leave (this|the) (field|box|one|input) (blank|empty)|do not fill (in |out )?this (field|box)|(此栏|此处|这里|本栏|此项|请)留空|请勿填写|不要填写/i;
  const trap = (element, said) => element.matches('input, textarea') && TRAP.test(said || '');

  // mark: false for 申请页面记录's reading, which leaves the refs and what they stood for as they are.
  function describe(element, ref, { mark = true } = {}) {
    const item = { ref, role: role(element), name: name(element) };
    if (trap(element, item.name)) item.trap = true;
    if (mark) marks.set(ref, { tag: element.tagName, type: element.type || '', role: item.role, name: item.name, only: false });
    if (item.role === 'radio' || item.role === 'checkbox') {
      const group = question(element);
      if (group && group !== item.name) item.group = group;
      if (mark) describeChoices(element, item);
    }
    if (element.tagName === 'A' && element.href) item.href = element.href.slice(0, 300);
    if (element.tagName === 'INPUT' && item.role === 'textbox' && element.type !== 'text') item.type = element.type;
    const state = stateOf(element);
    // Every row of a list says whether it is the chosen one; only the chosen one is worth the words.
    if (state.selected === false) delete state.selected;
    const { expanded, ...rest } = state;
    Object.assign(item, rest);
    if (element.tagName === 'SELECT') item.options = [...element.options].slice(0, 40).map(option => clean(option.text, 80));
    if (expanded !== undefined) item.expanded = expanded;
    if (opensList(element)) item.opens = 'list';
    else if (suggests(element)) item.opens = 'suggestions';
    if (item.opens && !item.options) {
      const known = listed(element);
      if (known) item.options = known.slice(0, 40);
    }
    if (disabled(element)) item.disabled = true;
    if (element.required || element.getAttribute('aria-required') === 'true') item.required = true;
    if (picksFile(element)) item.picksFile = true;
    if (!inViewport(element)) item.offscreen = true;
    return item;
  }

  // A private semantic address for a form control. It survives node replacement
  // and a reloaded document. Coordinates, element IDs and ordinal positions do not.
  function anchor(element, item) {
    let doc = element.ownerDocument;
    const owners = [];
    while (doc) {
      const owner = doc.defaultView?.frameElement;
      const { origin, pathname } = doc.location;
      owners.push([origin, doc.defaultView === doc.defaultView.top ? '' : pathname + doc.location.search,
        owner?.getAttribute('title') || owner?.getAttribute('name') || '']);
      doc = owner?.ownerDocument;
    }
    const part = section(element);
    const type = element.type || item.type || '';
    const key = JSON.stringify([owners, item.role, type, item.name, item.group || '', part]);
    // Only data already visible in a normal reading goes to the desktop. It
    // converts the value to a comparison key and removes this private property.
    return { key, name: item.name || item.group, role: item.role, required: !!item.required || /\*\s*$/.test(item.name || item.group || ''),
      state: secret(element) ? null : [item.value ?? '', item.checked, item.pressed, item.valueLength || 0] };
  }

  // What a ref stood for when the page was last read: its kind and what it says. A page that draws a form again
  // (many do when one answer changes) throws the old element away and puts one just like it in its place; the ref
  // then goes to that one. Only when nothing else it could be mistaken for was there, at the reading (only) or is
  // there now: of two "Remove" buttons, the one left is not the one that went.
  const marks = new Map();
  const markOf = element => ({ tag: element.tagName, type: element.type || '', role: role(element), name: name(element), only: false });
  const markKey = mark => [mark.tag, mark.type, mark.role, mark.name].join('\n');
  function refFor(element) {
    let ref = ids.get(element);
    if (!ref) {
      next += 1;
      ref = prefix + next;
      ids.set(element, ref);
      refs.set(ref, new WeakRef(element));
      marks.set(ref, markOf(element));
    }
    return ref;
  }
  function find(ref) {
    const element = refs.get(ref)?.deref();
    if (element?.isConnected) return element;
    const mark = marks.get(ref);
    if (!mark?.only || !mark.name) return null;
    const twins = [];
    for (const item of controls(roots().found)) {
      if (item.tagName !== mark.tag || (item.type || '') !== mark.type || role(item) !== mark.role || name(item) !== mark.name) continue;
      twins.push(item);
      if (twins.length > 1) return null;
    }
    if (!twins.length) return null;
    refs.set(ref, new WeakRef(twins[0]));
    if (!ids.has(twins[0])) ids.set(twins[0], ref);
    return twins[0];
  }

  // What a click brought: before one, everything on show is noted, so that what is on show after it and was not
  // before can be told apart. (A list that was there all along but see-through or without a size was not on show.)
  let before = null;
  // A see-through box that is only fading in is on show. A page that is not being drawn just now (its tab is not
  // the one on show, the window is behind another one or minimised) never gets through the fade, and what came is
  // there to click all the same: the lists of Workday's dropdowns stayed "not there" that way.
  function fadingIn(element) {
    let fades = false;
    for (let box = element; box; box = box.parentElement) {
      if (box.ownerDocument.defaultView.getComputedStyle(box).opacity !== '0') continue;
      const rising = (box.getAnimations?.() || []).some(animation => {
        if (animation.playState === 'finished' || animation.playState === 'idle') return false;
        const last = animation.effect?.getKeyframes?.().at(-1);
        return Boolean(last) && last.opacity !== undefined && Number(last.opacity) > 0;
      });
      if (!rising) return false;
      fades = true;
    }
    return fades;
  }
  function visible(element) {
    if (!element.checkVisibility?.({ visibilityProperty: true })) return false;
    const rect = element.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return false;
    return element.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || fadingIn(element);
  }
  // The box a list came in: remembered while the list is open, since a second look at it (another level of the
  // list, what a search found) can no longer tell it by what a click brought.
  const openRoot = new WeakMap();
  const rootOf = element => { const kept = openRoot.get(element)?.deref(); return kept?.isConnected && visible(kept) ? kept : null; };
  const came = element => Boolean(before) && !before.has(element) && visible(element);
  // Words on show that no control carries: how a page draws the rows of a list it does not name as one. Each row
  // is given as the first piece of words in it (where a click surely lands on it); line() reads the whole row.
  // onlyNew: rows a click brought, in something that floats over the page (a list that dropped down, not a
  // paragraph that unfolded).
  const rowOf = new WeakMap();
  const line = holder => textOf(rowOf.get(holder) || holder).slice(0, 120);
  function words(found, { onlyNew = false, limit = 400 } = {}) {
    const list = [];
    const seen = new Set();
    const fits = onlyNew ? came : visible;
    const floating = holder => {
      for (let box = holder; box && came(box); box = box.parentElement) {
        if (/^(absolute|fixed)$/.test(box.ownerDocument.defaultView.getComputedStyle(box).position)) return true;
      }
      return false;
    };
    const inLoose = holder => { for (let box = holder; box; box = box.parentElement) if (loose.has(box)) return true; return false; };
    // A box of rows: two or more of its children are made alike and hold words.
    const repeats = box => {
      const kinds = new Set();
      for (const child of box.children) {
        if (!child.textContent.trim()) continue;
        const kind = `${child.tagName} ${child.className?.baseVal ?? child.className}`;
        if (kinds.has(kind)) return true;
        kinds.add(kind);
      }
      return false;
    };
    for (const root of found) {
      const walker = (root.ownerDocument || root).createTreeWalker(root.body || root, 4);
      for (let node = walker.nextNode(); node && list.length < limit; node = walker.nextNode()) {
        const holder = node.parentElement;
        if (!holder || seen.has(holder) || !node.nodeValue.trim()) continue;
        seen.add(holder);
        if (!fits(holder) || ['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'OPTION', 'TITLE'].includes(holder.tagName)) continue;
        if (holder.closest(FIELDS) || inLoose(holder) || (onlyNew && !floating(holder))) continue;
        if (hidden(holder) || wholeText(holder).length > 160) continue;
        // The whole row the words are part of ("Menlo Park" and "CA, USA" side by side are one row).
        let row = holder;
        for (let box = row.parentElement; box && box !== root.body && fits(box) && wholeText(box).length <= 160 && !repeats(box) && !box.querySelector(FIELDS); box = row.parentElement) row = box;
        if (row !== holder && seen.has(row)) continue;
        seen.add(row);
        rowOf.set(holder, row);
        list.push(holder);
      }
    }
    return list;
  }

  function heavyForm(form) {
    if (!form) return false;
    const fields = [...form.elements].filter(field => ['INPUT', 'SELECT', 'TEXTAREA'].includes(field.tagName) && field.type !== 'hidden' && !BUTTON_TYPES.includes(field.type));
    return fields.length >= 3 || fields.some(field => field.type === 'file' || field.type === 'password');
  }
  // Submitting an application, sending a message or deleting something waits
  // for the user; search boxes and "Next" buttons do not.
  function risky(element) {
    if (RISKY.test(name(element))) return true;
    const submits = (element.tagName === 'BUTTON' && element.type === 'submit') || (element.tagName === 'INPUT' && (element.type === 'submit' || element.type === 'image'));
    return submits && heavyForm(element.form);
  }

  // The same question for a click that names no control: whatever is at a point, or a few words. The words around
  // the spot decide, as far out as they stay a label (a picture inside a "Submit" button says nothing itself).
  function riskyAt(spot, control) {
    if (risky(control)) return true;
    for (let box = spot, depth = 0; box && depth < 6 && !box.matches(FIELDS); box = box.parentElement, depth += 1) {
      const said = wholeText(box);
      if (said.length > 80) break;
      if (RISKY.test(`${said} ${box.getAttribute('aria-label') || ''} ${box.getAttribute('title') || ''}`)) return true;
    }
    return false;
  }

  // A button, a label or a line that only hands the click on to a file field (the label around it, or for it): a
  // click on it opens the computer's file dialog, which nothing in the page can answer.
  function picksFile(element) {
    if (element.tagName === 'INPUT') return false;
    const label = element.closest('label');
    if (!label) return false;
    const field = label.control || label.querySelector('input[type="file"]');
    return field?.tagName === 'INPUT' && field.type === 'file' && !field.disabled;
  }

  // What the mouse is about to go for.
  function aim(element) {
    const info = { ref: refFor(element), role: role(element), name: name(element), disabled: disabled(element), risky: riskyAt(element, element), editable: typable(element) };
    if (picksFile(element)) info.picksFile = true;
    const section = dateSegment(element);
    if (section) info.segment = section.part;
    if (element.tagName === 'SELECT') info.select = true;
    else if (opensList(element)) info.opens = 'list';
    else if (suggests(element)) info.opens = 'suggestions';
    if (trap(element, info.name)) info.trap = true;
    if (searchPrompt(element)) info.search = 'enter';
    // A real checkbox or radio button can also be set without the mouse, so a drawn one that sits under its own
    // picture, or under another option's, is still answered.
    if (choice(element)) { info.choice = element.type; info.checked = element.checked; }
    if (element.hasAttribute('aria-expanded')) info.expanded = element.getAttribute('aria-expanded') === 'true';
    return info;
  }

  // The pointer people watch: an arrow that glides to where the mouse goes, with a ring where it presses. It is
  // drawn over the page, takes no clicks, and leaves a moment after the last move.
  let pointer = null;
  function showPointer(x, y, press) {
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (!pointer || !pointer.host.isConnected) {
      const host = document.createElement('div');
      host.setAttribute('data-dayjob-pointer', '');
      host.style.cssText = 'all:initial;position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none';
      const inside = host.attachShadow({ mode: 'closed' });
      const ring = document.createElement('div');
      ring.style.cssText = 'position:fixed;left:-17px;top:-17px;width:30px;height:30px;border:2px solid #f2b632;border-radius:50%;opacity:0;pointer-events:none';
      const arrow = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      arrow.setAttribute('viewBox', '0 0 24 24');
      arrow.setAttribute('width', '24');
      arrow.setAttribute('height', '24');
      arrow.style.cssText = 'position:fixed;left:-3px;top:-2px;pointer-events:none;filter:drop-shadow(0 1px 2px rgba(0,0,0,.35))';
      const shape = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      shape.setAttribute('d', 'M3 2l0 17 4.6-4.2 3 6.6 2.9-1.3-3-6.5 6.1-.4z');
      shape.setAttribute('fill', '#1d2733');
      shape.setAttribute('stroke', '#fff');
      shape.setAttribute('stroke-width', '1.4');
      shape.setAttribute('stroke-linejoin', 'round');
      arrow.append(shape);
      inside.append(ring, arrow);
      document.documentElement.append(host);
      pointer = { host, ring, arrow, x: Math.max(0, x - 90), y: y + 70, timer: 0, fade: null };
    }
    pointer.fade?.cancel();
    pointer.fade = null;
    // Moved with `translate`, which is applied outside `scale`: the ring grows where it stands.
    const from = `${pointer.x}px ${pointer.y}px`;
    const to = `${x}px ${y}px`;
    const far = Math.hypot(x - pointer.x, y - pointer.y);
    const glide = still || far < 2 ? 0 : Math.round(Math.min(320, 140 + far / 4));
    for (const part of [pointer.arrow, pointer.ring]) part.animate([{ translate: from }, { translate: to }], { duration: glide, easing: 'cubic-bezier(.2,.7,.2,1)', fill: 'forwards' });
    if (press) {
      pointer.ring.animate([{ opacity: 0, scale: 0.4 }, { opacity: 0.95, scale: 0.6, offset: 0.25 }, { opacity: 0, scale: 1.25 }], { duration: still ? 1 : 520, delay: glide, easing: 'ease-out' });
    }
    pointer.x = x;
    pointer.y = y;
    clearTimeout(pointer.timer);
    const mine = pointer;
    pointer.timer = setTimeout(() => {
      mine.fade = mine.host.animate([{ opacity: 1 }, { opacity: 0 }], { duration: still ? 1 : 260, fill: 'forwards' });
      mine.fade.onfinish = () => { mine.host.remove(); if (pointer === mine) pointer = null; };
    }, 1800);
    return glide;
  }

  function focused() {
    let element = document.activeElement;
    for (;;) {
      let inner = element?.shadowRoot?.activeElement || null;
      if (!inner && (element?.tagName === 'IFRAME' || element?.tagName === 'FRAME')) {
        try { inner = element.contentDocument?.activeElement || null; } catch { /* another site */ }
      }
      if (!inner) break;
      element = inner;
    }
    return element && element !== element.ownerDocument.body ? element : null;
  }

  function htmlText(html) {
    let source = String(html || '');
    if (!/<[a-z]/i.test(source) && /&lt;/i.test(source)) source = new DOMParser().parseFromString(source, 'text/html').documentElement.textContent;
    source = source.replace(/<\s*li\b[^>]*>/gi, '\n• ').replace(/<\s*(br|\/p|\/li|\/h[1-6]|\/div|\/ul|\/ol|\/tr)\b[^>]*>/gi, '\n');
    const text = new DOMParser().parseFromString(source, 'text/html').documentElement.textContent || '';
    return text.replace(/[ \t ]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n+• /g, '\n• ').replace(/\n{3,}/g, '\n\n').trim();
  }

  // schema.org JobPosting, which most job boards and career sites publish.
  function jobPosting() {
    const found = [];
    const visit = item => {
      if (!item || typeof item !== 'object') return;
      if (Array.isArray(item)) { item.forEach(visit); return; }
      const type = item['@type'];
      if (type === 'JobPosting' || (Array.isArray(type) && type.includes('JobPosting'))) found.push(item);
      if (item['@graph']) visit(item['@graph']);
    };
    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
      try { visit(JSON.parse(script.textContent)); } catch { /* not JSON */ }
    }
    const job = found[0];
    if (!job) return null;
    const string = item => (typeof item === 'string' ? item : item?.name && typeof item.name === 'string' ? item.name : '');
    const organization = [].concat(job.hiringOrganization || [])[0];
    const places = [].concat(job.jobLocation || []).map(place => {
      const address = place?.address;
      if (typeof address === 'string') return address;
      return [address?.addressLocality, address?.addressRegion, string(address?.addressCountry)].filter(part => typeof part === 'string' && part).join(', ');
    }).filter(Boolean);
    const pay = job.baseSalary?.value;
    const salary = pay && typeof pay === 'object'
      ? { min: Number(pay.minValue ?? pay.value) || null, max: Number(pay.maxValue ?? pay.value) || null, interval: string(pay.unitText).toLowerCase() || null, currency: string(job.baseSalary.currency) || null }
      : null;
    return {
      title: clean(job.title, 240), company: clean(string(organization), 160), location: clean(places.join('; '), 160),
      remote: job.jobLocationType === 'TELECOMMUTE', datePosted: string(job.datePosted) || null, validThrough: string(job.validThrough) || null,
      employmentType: [].concat(job.employmentType || []).filter(item => typeof item === 'string'), salary,
      description: htmlText(job.description).slice(0, 100000), url: typeof job.url === 'string' ? job.url : null,
    };
  }

  function pageText(found) {
    return found.map(root => (root.body || root).innerText || '').join('\n\n')
      .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  // Handshake 岗位页 (handshake.cjs says how the page is laid out). The heading the description stands under, the
  // headings of the sections after it (the ones made like it), and the button that folds the description: named
  // "Show more (…)" while only its beginning shows, "Show less (…)" once it is open. Another section's "More"
  // (About the employer has one) is not it: the button is looked for between the heading and the next section.
  const HANDSHAKE_SECTIONS = /^(what they[\u2019']re looking for|what your school says|about the employer|similar jobs|alumni in similar roles|alumni at this employer)$/i;
  function handshakeParts() {
    const main = document.querySelector('main, [role="main"]') || document.body;
    const heads = [...main.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"]')].filter(shown);
    const head = heads.find(node => /^job description$/i.test(clean(node.innerText))) || null;
    const after = node => Boolean(head && head.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING);
    const sections = head ? heads.filter(node => after(node) && !head.contains(node)
      && ((node.tagName === head.tagName && node.className === head.className) || HANDSHAKE_SECTIONS.test(clean(node.innerText)))) : [];
    const next = sections[0] || null;
    const within = node => after(node) && (!next || Boolean(next.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING));
    const fold = head ? [...main.querySelectorAll('button, [role="button"]')]
      .filter(node => shown(node) && within(node) && !node.closest('a[href], form'))
      .map(node => ({ node, label: name(node) })).find(item => /^show (more|less)\s*\(/i.test(item.label)) || null : null;
    return { main, heads, head, sections, fold: fold && { node: fold.node, open: /^show less/i.test(fold.label) } };
  }

  // 上传按钮. A page may take a file with no file field in it at all: a button of its own makes the field the
  // moment it is pressed, or the page waits for a file to be dropped on it. Such places are told by their words.
  const UPLOAD_WORDS = /\b(upload|browse|attach|(choose|select|add|pick)\s+(an?\s+|your\s+|the\s+)?(file|document|r[eé]sum[eé]|cv)|drop or select)\b|上传|选择文件|浏览文件|添加附件/i;
  const DROP_WORDS = /\bdrag\s*(and|&|or|n)\s*drop\b|\bdrop\s+(it|them|files?|your|an?|the)\b|拖放|拖拽|拖到|拖入/i;
  // A button that applies through another site (Apply with LinkedIn, Apply With Indeed) is never one: Dayjob does
  // not press those (see APPLY_ELSEWHERE in autofill.cjs).
  const APPLY_ELSEWHERE = /\b(apply|sign\s*(in|up)|log\s*in|continue|connect|import|autofill|fill)\s+(with|using|via|from|through)\s+(linkedin|indeed|seek|xing|glassdoor|monster|ziprecruiter|dice)\b|(用|通过)\s*(linkedin|领英|indeed)\s*(申请|填写|导入)/i;
  // A button that says it opens a menu and names a kind of file to add ("Add Cover Letter") is one too: such a menu
  // holds the ways a file can come (see giveFile).
  const ADD_FILE = /^(add|attach)\s+(an?\s+|your\s+|the\s+)?(r[eé]sum[eé]|cv|cover\s*letter|transcript|document|file)s?\b/i;
  function uploadButton(element) {
    if (element.matches('select, textarea, input:not([type="button"])') || disabled(element) || picksFile(element) || risky(element)) return false;
    if (element.matches('a[href]') && /^https?:/i.test(element.getAttribute('href') || '')) return false;
    const said = `${name(element)} ${element.getAttribute('title') || ''}`;
    const menu = /^(true|menu|dialog)$/.test(element.getAttribute('aria-haspopup') || '') && ADD_FILE.test(name(element));
    return said.length <= 200 && (UPLOAD_WORDS.test(said) || menu) && !APPLY_ELSEWHERE.test(said);
  }
  // The innermost box whose words ask for a file to be dropped: whatever listens for the drop is it or around it.
  function dropZones(found) {
    const zones = [];
    for (const root of found) {
      if (!DROP_WORDS.test((root.body || root).textContent || '')) continue;
      for (const element of root.querySelectorAll('*')) {
        if (element.matches('script, style, input, textarea, select, option') || !DROP_WORDS.test(element.textContent || '')) continue;
        if ((element.textContent || '').length > 400 || !visible(element)) continue;
        if ([...element.children].some(child => DROP_WORDS.test(child.textContent || '') && visible(child))) continue;
        zones.push(element);
      }
    }
    return zones;
  }
  // The words of the part of the form a button or a drop zone is in: as far out as no other one of them is inside.
  function uploadGroup(element, all) {
    let group = element;
    for (let box = upOf(element), depth = 0; box && depth < 6 && !box.matches('form, body, main'); box = upOf(box), depth += 1) {
      if (all.some(other => other !== element && !within(element, other) && !within(other, element) && within(box, other))) break;
      if (wholeText(box).length > 400) break;
      group = box;
    }
    return group;
  }
  // 来源菜单 (see giveFile in browser.cjs). An upload button may open a menu of the places a file can come from
  // instead of the computer's file dialog. What its press brought is looked for in the button's own document (and
  // its open shadow roots); another site's frame in the menu (a LinkedIn button) is not looked into, since nothing
  // in it can be read from here, and neither is a frame of the same site.
  let menu = null;
  const POPUPS = '[role="menu"], [role="dialog"], [role="listbox"], [role="tooltip"], [aria-modal="true"]';
  const PRESSED = ['button', 'link', 'menuitem', 'menuitemradio', 'menuitemcheckbox', 'option', 'treeitem', 'tab', 'clickable'];
  const fileField = element => element.tagName === 'INPUT' && element.type === 'file';
  // The box a button names as the one it opens, when it is on show.
  function namedBox(button) {
    for (const id of `${button.getAttribute('aria-controls') || ''} ${button.getAttribute('aria-owns') || ''}`.split(/\s+/).filter(Boolean)) {
      const box = byId(button, id);
      if (box && visible(box) && !within(box, button)) return box;
    }
    return null;
  }
  // A menu that is open already and that its button does not name: the one box on show that floats over the page
  // as a menu or a dialog does, holds a few things to press, and is not around the button. When two such boxes are
  // on show (the menu and a cookie notice, say), none wins: the button is pressed as if nothing were open, which
  // shuts the menu, and since things then only went away it is pressed once more and opens it (see giveFile).
  function openBox(button, found) {
    const boxes = [];
    for (const root of found) {
      for (const box of root.querySelectorAll(POPUPS)) {
        if (!visible(box) || within(box, button) || boxes.some(other => within(other, box))) continue;
        if (!/^(absolute|fixed)$/.test(box.ownerDocument.defaultView.getComputedStyle(box).position)) continue;
        const inside = controls([box]);
        if (inside.length && inside.length <= 12) boxes.push(box);
      }
    }
    return boxes.length === 1 ? boxes[0] : null;
  }
  // A link to another page (not one that only runs the page's own script or moves within it).
  function leavesPage(element) {
    if (!element.matches('a[href]')) return false;
    const raw = element.getAttribute('href').trim();
    if (!raw || raw.startsWith('#') || /^javascript:/i.test(raw)) return false;
    if (element.target && element.target !== '_self') return true;
    try {
      const to = new URL(raw, element.baseURI);
      const here = new URL(element.ownerDocument.URL);
      return !/^https?:$/.test(to.protocol) || `${to.origin}${to.pathname}${to.search}` !== `${here.origin}${here.pathname}${here.search}`;
    } catch { return true; }
  }
  // What came, as giveFile is told of it: the things to press (items), the file fields (a 1 px input whose label is
  // on show is one). (Which item shuts the menu is pickCloser's to say, in autofill.cjs.)
  function menuList(elements, button) {
    const items = [];
    const fields = [];
    for (const element of elements) {
      if (element === button || within(element, button) || within(button, element)) continue;
      if (fileField(element)) {
        if (!element.disabled) fields.push({ ref: refFor(element), accept: element.getAttribute('accept') || '', multiple: element.multiple });
        continue;
      }
      if (!PRESSED.includes(role(element))) continue;
      const said = name(element);
      const entry = { ref: refFor(element), name: said, role: role(element), disabled: disabled(element), risky: riskyAt(element, element), leaves: leavesPage(element) };
      items.push(entry);
    }
    return { items: items.slice(0, 20), fields: fields.slice(0, 6) };
  }
  const ownRoots = element => roots().found.filter(root => (root.ownerDocument || root) === element.ownerDocument);
  // ---------- 申请页面记录 (form-records.cjs) ----------
  // Where a name came from, in the order name() takes them.
  function labelFrom(element) {
    if (element.getAttribute('aria-label')?.trim()) return element.labels?.length && HAS_POPUP.test(element.getAttribute('aria-haspopup') || '') ? 'label element' : 'aria-label';
    if (element.getAttribute('aria-labelledby') && name(element)) {
      const joined = element.getAttribute('aria-labelledby').split(/\s+/).map(id => textOf(byId(element, id))).filter(Boolean).join(' ');
      if (joined) return 'aria-labelledby';
    }
    if (element.labels?.length && [...element.labels].map(labelText).some(Boolean)) return 'label element';
    if (element.tagName === 'INPUT' && BUTTON_TYPES.includes(element.type)) return 'value';
    if (!['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName) && textOf(element)) return 'text';
    if (element.getAttribute('placeholder')) return 'placeholder';
    if (element.getAttribute('title')) return 'title';
    if (element.querySelector?.('img[alt]')?.alt) return 'text';
    if (element.getAttribute('name')) return 'name attribute';
    return 'none';
  }
  const shadowDepth = element => { let depth = 0; for (let root = element.getRootNode(); root instanceof ShadowRoot && depth < 20; root = root.host.getRootNode()) depth += 1; return depth; };
  // The part of the form a control is in, by its caption: a fieldset's legend, a group's name.
  function section(element) {
    const box = around(element, 'fieldset, [role="group"], [role="region"], section[aria-label], section[aria-labelledby]');
    if (!box) return '';
    if (box.tagName === 'FIELDSET') return clean(textOf(box.querySelector(':scope > legend')), 80);
    const aria = box.getAttribute('aria-label');
    if (aria?.trim()) return clean(aria, 80);
    const by = box.getAttribute('aria-labelledby');
    return by ? clean(by.split(/\s+/).map(id => textOf(byId(box, id))).filter(Boolean).join(' '), 80) : '';
  }
  // The way in to an application (form-records.cjs WAY_IN, the same words).
  const WAY_IN = /^(?:(?:easy|quick)\s+)?apply(?:\s+now)?$|^apply\s+(?:for|to)\s+this\s+(?:job|position|role)$|^apply\s+(?:manually|externally)$|^apply\s+on\s+(?:the\s+)?company(?:'s)?\s+(?:site|website)$|^autofill\s+with\s+(?:my\s+)?r[eé]sum[eé]$|^start\s+(?:your\s+|an\s+)?application$|^continue\s+(?:your\s+)?application$|^(?:立即|一键|快速)?(?:申请|投递)(?:职位|简历)?$/i;
  const CARD = /\b(card ?number|credit card|debit card|cvv|cvc|security code|expir(y|ation))\b|卡号|信用卡/i;
  // A field that shows what it holds (a dropdown, a box that suggests): the largest box around it, up to four levels,
  // that holds no other field and no label, legend or heading. What the field draws there for each value it holds
  // (a chip and its "Remove …" button, the chosen value, a clear button) is the answer, never an element of its own.
  const FIELD_LIKE = 'input:not([type="hidden"]), select, textarea, [role="combobox"], [role="textbox"], [contenteditable="true"]';
  // A control that moves the application on or takes a file (a way in, next, send, an upload button, a file field):
  // never drawn by a field, and a field's own box stops below a box that holds one. (The words: form-records.cjs.)
  const NEXT_SAID = /^(next|continue|save (and|&) continue|next step|proceed|下一步|继续|保存并继续)$/i;
  const SEND_SAID = /\b(submit|send)\b(\s+(my\s+)?application)?|^apply$|^finish$|^complete( application)?$|^review and submit$|提交|投递申请|发送申请/i;
  const MOVES = 'button, [role="button"], a[href], input[type="submit"], input[type="button"], input[type="file"]';
  const movesOn = element => {
    if (!element.matches?.(MOVES)) return false;
    if (element.matches('input[type="file"], button[type="submit"], input[type="submit"]')) return true;
    const said = clean(name(element) || '', 80);
    return WAY_IN.test(said) || NEXT_SAID.test(said) || SEND_SAID.test(said) || Boolean(uploadButton(element));
  };
  function ownBox(element) {
    let own = element;
    for (let box = upOf(element), depth = 0; box && depth < 4; box = upOf(box), depth += 1) {
      if (box.matches('form, fieldset, body, label, [role="group"], [role="radiogroup"]')) break;
      if (box.querySelector('label, legend, h1, h2, h3, h4, h5, h6, [role="heading"]')) break;
      if (deepAll(box, FIELD_LIKE).filter(item => item !== element && !within(element, item) && !within(item, element)).length) break;
      if (deepAll(box, MOVES).some(movesOn)) break;
      own = box;
    }
    return own;
  }
  const showsValue = element => element.matches(FIELD_LIKE) && (opensList(element) || suggests(element) || role(element) === 'combobox');
  // The elements a page draws inside such a field's own box: { boxes: [own box, field], drawn: Set }.
  function drawnByFields(all) {
    const boxes = all.filter(showsValue).map(field => [ownBox(field), field]);
    const drawn = new Set();
    if (boxes.length) for (const element of all) if (!movesOn(element) && boxes.some(([box, field]) => element !== field && !within(element, field) && within(box, element))) drawn.add(element);
    return { boxes, drawn };
  }
  // A name that is what the control shows as its value: the same words as value(), or words taken (aria-labelledby)
  // from a box inside the control. Such a name is no label; the label element beside it is, when there is one.
  function namedByValue(element) {
    // (Only a control that shows a value: a button's own words, in a box of its own, are its label.)
    if (!showsValue(element) && !opensList(element)) return false;
    const said = name(element);
    if (!said) return false;
    let shows = '';
    try { shows = value(element) || ''; } catch { /* none */ }
    if (shows && clean(shows).toLowerCase() === said.toLowerCase()) return true;
    const by = String(element.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean);
    const boxes = by.map(id => byId(element, id)).filter(Boolean);
    return Boolean(boxes.length) && !element.getAttribute('aria-label')?.trim() && boxes.every(box => within(element, box));
  }
  function labelBeside(element) {
    for (let box = upOf(element), depth = 0; box && depth < 3; box = upOf(box), depth += 1) {
      if (box.matches('form, body')) break;
      const label = [...box.querySelectorAll('label')].find(item => textOf(item) && !within(item, element) && (!item.control || item.control === element || !shown(item.control)));
      if (label) return clean(textOf(label), 200);
    }
    return '';
  }
  // A row's own words, as a record keeps them: never words in an aria-hidden box, and words kept out of sight (a
  // "Selected" only a screen reader gets, in the chosen row) only when the row has none in sight. '' when that is
  // what name() says anyway.
  const ROW_ROLES = '[role="radio"], [role="option"], [role="checkbox"], [role="switch"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="tab"], [role="treeitem"]';
  const outOfSight = box => { const rect = box.getBoundingClientRect(); return box.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) === false || rect.width <= 1 || rect.height <= 1; };
  function seenWords(element) {
    const seen = [];
    const unseen = [];
    const walker = (element.ownerDocument || document).createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(), count = 0; node && count < 200; node = walker.nextNode(), count += 1) {
      const text = node.textContent.trim();
      const box = node.parentElement;
      if (!text || !box || box.closest('[aria-hidden="true"]')) continue;
      (outOfSight(box) ? unseen : seen).push(text);
    }
    return { seen, unseen };
  }
  function rowWordsOf(element) {
    if (!element.matches(ROW_ROLES) || element.getAttribute('aria-label')?.trim() || element.getAttribute('aria-labelledby')) return '';
    const { seen, unseen } = seenWords(element);
    const words = clean((seen.length ? seen : unseen).join(' '), 200);
    return words && words !== name(element) ? words : '';
  }
  // A button drawn as a dropdown with no sign of one but its class ("dropdown-toggle"): named by its choice.
  // "select" counts only as a word of its own or in a compound that names a dropdown, never in "selected",
  // "is-selected", "deselect" or "selection": those mark a chosen button, which keeps its words.
  const LIST_CLASS = /dropdown|combo|picker|(?<![a-z])select(?![a-z])|select(box|menu|trigger|toggle|control|field|button)/i;
  const listByClass = element => element.matches('button, [role="button"]') && !movesOn(element)
    && String(element.getAttribute('class') || '').split(/\s+/).some(token => LIST_CLASS.test(token));
  // A control named by its own choice (its label is dropped, form-records.cjs elementOf): it shows its answer.
  const namedByChoice = element => (labelFrom(element) === 'text' && (opensList(element) || role(element) === 'combobox' || listByClass(element))) || namedByValue(element);
  // 定时投递: a row of two to six buttons that answer one question (Yes / No drawn as buttons, as Ashby and others
  // draw it): { box, buttons, options, question }, or null when the button is no such row's. A row is a box of
  // buttons with short words, none of them an action (add, remove, upload, next, submit…), no field beside them,
  // and a question over them.
  const ACTION_SAID = /^(add|remove|delete|upload|edit|cancel|back|next|continue|submit|send|save|apply|browse|attach|clear|close|done|ok|show|hide|more|less|previous|search|sign|log|create|reset|skip|change|replace|view|open)\b/i;
  const wordsOn = element => clean(name(element) || textOf(element), 60);
  const pickedButton = element => ['aria-pressed', 'aria-checked', 'aria-selected'].some(key => element.getAttribute(key) === 'true')
    || String(element.getAttribute('class') || '').split(/\s+/).some(token => /^(is-)?(selected|active|checked|chosen|pressed)$/i.test(token));
  function rowQuestion(box) {
    const asks = question(box.querySelector('button, [role="button"]') || box);
    if (asks) return asks;
    const aria = box.getAttribute('aria-label');
    if (aria?.trim()) return clean(aria, 160);
    const by = box.getAttribute('aria-labelledby');
    if (by) { const joined = by.split(/\s+/).map(id => textOf(byId(box, id))).filter(Boolean).join(' '); if (joined) return clean(joined, 160); }
    for (let node = box, depth = 0; node && depth < 3; node = upOf(node), depth += 1) {
      if (node.matches('form, body')) break;
      for (let sibling = node.previousElementSibling, step = 0; sibling && step < 2; sibling = sibling.previousElementSibling, step += 1) {
        if (deepAll(sibling, 'input:not([type="hidden"]), select, textarea, button, [role="button"]').length) break;
        const text = textOf(sibling);
        if (text) return clean(text, 160);
      }
    }
    return '';
  }
  function buttonRow(element) {
    if (role(element) !== 'button' || (element.tagName === 'BUTTON' && element.type === 'submit') || element.tagName === 'INPUT') return null;
    const own = wordsOn(element);
    if (!own || own.length > 40 || ACTION_SAID.test(own) || RISKY.test(own)) return null;
    for (let box = upOf(element), depth = 0; box && depth < 3; box = upOf(box), depth += 1) {
      if (box.matches('form, body, fieldset')) break;
      const buttons = deepAll(box, 'button, [role="button"]').filter(shown);
      if (buttons.length < 2) continue;
      if (buttons.length > 6) return null;
      const options = buttons.map(wordsOn);
      if (options.some(words => !words || words.length > 40 || ACTION_SAID.test(words) || RISKY.test(words))) return null;
      if (buttons.some(button => button.tagName === 'BUTTON' && button.type === 'submit')) return null;
      if (deepAll(box, 'input:not([type="hidden"]), select, textarea, [role="combobox"], [role="textbox"]').some(shown)) return null;
      const asks = rowQuestion(box);
      return asks ? { box, buttons, options, question: asks } : null;
    }
    return null;
  }
  const rowField = (row, chosen) => ({ label: row.question.replace(/\s*\*\s*$/, ''), name: '', id: '', placeholder: '', autocomplete: '', section: section(row.box), kind: 'radio', type: '',
    options: row.options, required: /\*\s*$/.test(row.question) || row.box.getAttribute('aria-required') === 'true', value: chosen, choice: 'button' });
  // A label's own words, less those of the control inside it (a dropdown in its label would add its options').
  function labelWords(element) {
    const labels = [...(element.labels || [])];
    if (!labels.length) return '';
    const words = [];
    for (const label of labels) {
      const walker = label.ownerDocument.createTreeWalker(label, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) if (!within(element, node.parentElement) && node.parentElement !== element) words.push(node.textContent);
    }
    return clean(words.join(' '), 160);
  }
  // 定时投递: what a field asks, as autofill reads a field. A radio button or a checkbox is told by its question,
  // with its group's rows as the options; a row of a list that opened, by the box that opened it; a button that is
  // one answer of a row of them, by the row (buttonRow). { error } for what is none of these.
  function factOf(start) {
    let element = start;
    let own = '';
    const kindOf = node => (node.tagName === 'SELECT' ? 'select' : role(node) === 'radio' ? 'radio' : role(node) === 'checkbox' ? 'checkbox'
      : opensList(node) || suggests(node) ? 'combo' : 'text');
    if (role(element) === 'button' && element.tagName !== 'INPUT') {
      const row = buttonRow(element);
      return row ? rowField(row, wordsOn(element)) : { error: 'none' };
    }
    if (role(element) === 'option' && element.tagName !== 'OPTION') {
      own = name(element) || textOf(element);
      const list = element.closest('[role="listbox"]');
      const id = list?.id;
      let box = id ? [...document.querySelectorAll('[aria-controls], [aria-owns]')].find(node => `${node.getAttribute('aria-controls') || ''} ${node.getAttribute('aria-owns') || ''}`.split(/\s+/).includes(id)) : null;
      // A list the page names nowhere: the one box that says its list is open.
      if (!box) { const open = deepAll(document, '[role="combobox"][aria-expanded="true"], [aria-haspopup][aria-expanded="true"]').filter(shown); if (open.length === 1) [box] = open; }
      if (!box) return { error: 'unknown' };
      element = box;
    }
    const kind = kindOf(element);
    const attr = key => String(element.getAttribute(key) || '');
    const field = { label: (element.tagName === 'SELECT' && labelWords(element)) || name(element) || '', name: attr('name'), id: element.id || '', placeholder: attr('placeholder'), autocomplete: attr('autocomplete'),
      section: section(element), kind, type: element.tagName === 'TEXTAREA' ? 'textarea' : String(element.type || ''), required: Boolean(element.required || attr('aria-required') === 'true'),
      ...(own ? { value: own } : {}) };
    if (kind === 'radio' || kind === 'checkbox') {
      field.value = name(element);
      field.label = question(element) || field.label;
      const group = element.name && element.tagName === 'INPUT'
        ? [...(element.form || element.ownerDocument).querySelectorAll(`input[type="${element.type}"]`)].filter(node => node.name === element.name)
        : [...(around(element, '[role="radiogroup"], [role="group"], fieldset')?.querySelectorAll('[role="radio"], [role="checkbox"], input[type="radio"], input[type="checkbox"]') || [])];
      if (group.length) field.options = group.map(node => name(node) || textOf(node));
      if (group.some(node => node.required || node.getAttribute('aria-required') === 'true')) field.required = true;
      const box = around(element, '[role="radiogroup"], [role="group"], fieldset');
      if (box?.getAttribute('aria-required') === 'true') field.required = true;
    } else if (element.tagName === 'SELECT') field.options = [...element.options].slice(0, 80).map(option => clean(option.text, 120));
    else if (kind === 'combo') { const known = listed(element); if (known) field.options = known.slice(0, 80); }
    if (/\*\s*$/.test(field.label)) { field.required = true; field.label = field.label.replace(/\s*\*\s*$/, ''); }
    return field;
  }
  // What 申请页面记录 keeps of an element besides what describe says: how it is built, never what it holds.
  function factsOf(element, item) {
    const given = hints(element);
    const fact = { tag: element.tagName, shadow: shadowDepth(element), labelFrom: item?.group && item.role === 'radio' ? 'question' : labelFrom(element) };
    if (secret(element)) fact.secret = true;
    if (element.type === 'password') fact.password = true;
    if (given.some(hint => hint.startsWith('cc-')) || (element.matches('input') && CARD.test(said(element)))) fact.card = true;
    if (uploadButton(element)) fact.upload = true;
    if (element.ownerDocument !== document) fact.frame = 'same site';
    const part = section(element);
    if (part && part !== item?.name) fact.section = part;
    // A box that shows its choice as its own words (a dropdown with no label) is named by that choice: no label then.
    const rowWords = rowWordsOf(element);
    if (rowWords) fact.rowWords = rowWords;
    if ((fact.labelFrom === 'text' && (opensList(element) || role(element) === 'combobox' || listByClass(element))) || namedByValue(element)) {
      fact.noLabel = true;
      const beside = labelBeside(element);
      if (beside) { fact.beside = beside; fact.labelFrom = 'text beside it'; } else fact.labelFrom = 'none';
    }
    return fact;
  }
  // The elements of the last recordRead, by the refs it gave them (an item's ref, z1 for a drop zone, f1 for a file
  // field with no ref): the skeleton finds them again by these, without a ref of the reader's own (refFor, marks).
  let lastRead = new Map();
  const remember = (key, element) => { if (key && element) lastRead.set(key, new WeakRef(element)); };
  // ---------- the skeleton (申请页面记录, PR B) ----------
  // What a skeleton keeps of an element's attributes: how it is built and named, never what it holds (value,
  // checked, selected), where it points (href, src) or what it runs (on…, style).
  const KEEP_ATTRIBUTES = new Set(['type', 'role', 'id', 'name', 'for', 'class', 'required', 'disabled', 'multiple', 'accept', 'hidden', 'tabindex',
    'autocomplete', 'placeholder', 'alt', 'title', 'contenteditable', 'readonly', 'inputmode', 'maxlength', 'data-testid', 'data-test', 'data-qa', 'data-automation-id',
    // (and those the reader itself goes by: browser-page.cjs)
    'data-test-id', 'data-cy', 'data-automation', 'data-field', 'data-name', 'data-type', 'data-kind', 'data-uxi-widget-type', 'data-uxi-multiselect-id', 'data-associated-widget']);
  // How a control stands is an answer (which row is chosen, which box ticked): never kept.
  const STATE_ATTRIBUTES = new Set(['aria-checked', 'aria-selected', 'aria-pressed', 'aria-current', 'aria-valuenow', 'aria-valuetext', 'aria-activedescendant', 'aria-invalid', 'aria-expanded']);
  // The words of a class that say how a control stands (a page marks the chosen row with one).
  const STATE_CLASS = /^(?:is|has)-|(?:^|[-_])(?:un)?(?:checked|selected|active|chosen|current|pressed|focus|focused|focus-visible|hover|filled|empty|valid|invalid|dirty|touched|pristine|on|off|open|opened|closed|expanded|collapsed|value|error|success)$/i;
  // The rows of a group of choices: whatever tells one row from another only by how it stands is made the same.
  const ROWISH = '[role="radio"], [role="option"], [role="checkbox"], [role="switch"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="tab"], [role="treeitem"], option';
  const LEFT_OUT = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'LINK', 'META', 'BASE', 'HEAD', 'OBJECT', 'EMBED', 'CANVAS', 'VIDEO', 'AUDIO', 'SOURCE', 'TRACK']);
  // A list of suggestions (what was typed, repeated): a field one types into opens it. Its rows are never kept.
  function suggestionList(list) {
    if (!list?.id) return false;
    const doc = list.getRootNode();
    return [...(doc.querySelectorAll?.('[aria-controls], [aria-owns]') || [])].some(item => ['aria-controls', 'aria-owns'].some(attribute => String(item.getAttribute(attribute) || '').split(/\s+/).includes(list.id))
      && (item.tagName === 'INPUT' || /^(list|both)$/.test(item.getAttribute('aria-autocomplete') || '')));
  }
  // The box around a node, through shadow hosts and the frame a same-site document is in.
  const outOf = node => node.parentElement || (node.getRootNode?.() instanceof ShadowRoot ? node.getRootNode().host : null) || node.ownerDocument?.defaultView?.frameElement || null;
  function chainOf(element) {
    const chain = [];
    for (let box = element, depth = 0; box && depth < 400; box = outOf(box), depth += 1) chain.push(box);
    return chain;
  }
  const boxOf = element => {
    const rect = element.getBoundingClientRect();
    const offset = frameOffset(element);
    const view = element.ownerDocument.defaultView;
    return [rect.left + offset.x + (view?.scrollX || 0), rect.top + offset.y + (view?.scrollY || 0), rect.width, rect.height].map(Math.round);
  };

  function bytesOf(data) {
    const binary = atob(data);
    const bytes = new Uint8Array(binary.length);
    for (let at = 0; at < binary.length; at += 1) bytes[at] = binary.charCodeAt(at);
    return bytes;
  }

  // Internal, document-local identity. Never combine a newsletter and
  // the application beside it just because both have contact fields.
  const owners = new WeakMap();
  let ownerIndex = 0;
  function ownerOfField(input) {
    const form = input.form || around(input, 'form,[role=form]') || input.ownerDocument;
    if (!owners.has(form)) owners.set(form, prefix + '-form' + (++ownerIndex));
    return owners.get(form);
  }

  const inventory=makeInventory({roots, controls, refFor, factOf, ownerOfField, name, role, shown, secret, editable, value, answerOf, disabled, around});
  function stillApproved(proof) {
    const live=inventory();
    const target = find(proof.ref);
    const observed = target && live.fields.find(f => f.ref === refFor(target));
    return matchesProof(observed, proof);
  }
  return (globalThis.dayjobPage = {
    reviewRef: refFor, stillApproved,
    inventory(args) {
      const read = inventory(args);
      if (args?.matchAnswers && read.fields.length) {
        const current = new Map();
        for (const answer of this.answers()) {
          for (const ref of answer.rows || [answer.ref]) current.set(ref, answer);
        }
        for (const field of read.fields) field.localAnswer = current.get(field.ref);
      }
      return read;
    },
    // Only inspect the requested controls here. If a ref no longer points
    // to the original node, the desktop obtains one full fresh reading.
    bindings({ refs: wanted }) {
      const list = [];
      for (const ref of wanted) {
        const element = refs.get(ref)?.deref();
        if (!element?.isConnected) continue;
        const item = describe(element,ref,{mark:false});
        const hidden = !shown(element) || (!choice(element) && !dateSegment(element) && !element.checkVisibility({ visibilityProperty: true }));
        list.push({ref, hidden, ...anchor(element,item)});
      }
      return list;
    },
    snapshot({ query = '', maxChars = 15000, maxElements = 250, formOnly = false, bindings = false } = {}) {
      const { found, frames } = roots();
      const wanted = clean(query, 200).toLowerCase();
      const elements = [];
      let count = 0;
      const alike = new Map();
      const forms = new Map(), formOwners = {};
      for (const element of controls(found)) {
        const item = describe(element, refFor(element));
        if (formOnly && !wanted && element.matches('input, textarea, select, [role=combobox], [role=textbox]')) {
          formOwners[item.ref] = ownerOfField(element);
          const form = element.form || around(element, 'form,[role=form]');
          if (form) forms.set(form, (forms.get(form) || 0) + 1);
        }
        const mark = marks.get(item.ref);
        alike.set(markKey(mark), alike.has(markKey(mark)) ? null : mark);
        if (wanted && ![item.name, item.href, item.value].some(text => text?.toLowerCase().includes(wanted))) continue;
        count += 1;
        if (bindings && elements.length < maxElements) item.locator = anchor(element,item);
        if (elements.length < maxElements) elements.push(item);
      }
      for (const mark of alike.values()) if (mark) mark.only = true;
      // Only narrow a reading on explicit request. Keep all controls and
      // external alerts, and fall back to the page for unstructured forms.
      const scoped = [...forms.values()].some(n => n >= 3);
      let text;
      if (scoped) {
        const messages = found.flatMap(root => [...root.querySelectorAll('[role="alert"], [aria-live="assertive"], [role="status"]')])
          .filter(node => ![...forms.keys()].some(form => form.contains(node)) && shown(node));
        text = pageText([...messages, ...forms.keys()]);
        // Chromium can append every native option to innerText. The
        // control already exposes its options and can still be searched.
        // Remove only a whole consecutive list, never single matching lines.
        for (const form of forms.keys()) for (const select of form.querySelectorAll('select')) {
          if (select.options.length < 4) continue;
          const list = [...select.options].map(item => item.text.trim()).filter(Boolean);
          if (list.length >= 4) text = text.replace(list.join('\n'), '\n');
        }
      } else text = pageText(found);
      return { title: document.title, text: text.slice(0, maxChars), textTruncated: text.length > maxChars, elements, elementCount: count, otherSiteFrames: frames,
        ...(formOnly ? { formOwners } : {}), ...(scoped ? { formScoped: true } : {}), jobPosting: scoped ? null : jobPosting() };
    },

    // 申请页面记录: what a page is made of, read without giving or changing a ref (refFor) or what a ref stood for
    // (marks): a ref is given only to what already has one. refs: those of a reading just made (snapshot), whose
    // facts alone are wanted; without them the whole page is read, for the user's own hand.
    // Values are not sent back: only whether a field holds one.
    recordRead({ refs: wanted = null, max = 300, budget = 60 } = {}) {
      const began = performance.now();
      const late = () => performance.now() - began > budget;
      const { found } = roots();
      const ms = () => Math.round((performance.now() - began) * 10) / 10;
      // For the user's hand, a cheap look first: a page with no field to speak of, no file field, no place for a
      // file and no way in to an application (a job list, an article) is not read any further.
      let only = null;
      if (!wanted) {
        let fields = 0;
        let file = false;
        for (const root of found) {
          for (const element of root.querySelectorAll('input, select, textarea, [role="combobox"], [role="textbox"], [contenteditable="true"]')) {
            const type = element.tagName === 'INPUT' ? (element.type || 'text').toLowerCase() : '';
            if (type === 'file') { file = true; continue; }
            if (['hidden', 'search', 'range', 'color', ...BUTTON_TYPES].includes(type)) continue;
            fields += 1;
          }
        }
        const pressable = [];
        let upload = false;
        let looked = 0;
        for (const root of found) {
          for (const element of root.querySelectorAll('a[href], button, [role="button"], [role="link"], input[type="submit"], input[type="button"]')) {
            if ((looked += 1) > 6000) break;
            const said = clean(element.getAttribute('aria-label') || element.textContent || element.value || '', 80);
            if (!said || said.length > 60) continue;
            if (WAY_IN.test(said)) pressable.push(element);
            if (UPLOAD_WORDS.test(said)) upload = true;
          }
        }
        const drop = found.some(root => DROP_WORDS.test(((root.body || root).textContent || '').slice(0, 100000)));
        if (fields < 2 && !file && !upload && !drop) {
          if (!pressable.length) return { url: location.href, title: document.title, look: 'none', ms: ms() };
          only = pressable.filter(element => shown(element)).slice(0, 12);
        }
      }
      const all = only || controls(found, { until: began + budget, max: wanted ? Infinity : max });
      let cut = all.cut || '';
      const { drawn } = only ? { drawn: new Set() } : drawnByFields(all);
      const facts = {};
      const items = [];
      let fresh = 0;
      const take = new Set(Array.isArray(wanted) ? wanted : []);
      // The ref each element was read under (a page read by no one's hand has none of the reader's): the upload
      // places below name their buttons by it.
      const readAs = new Map();
      lastRead = new Map();
      let done = 0;
      for (const element of all) {
        if ((done += 1) % 10 === 0 && late()) { cut = 'time'; break; }
        const known = ids.get(element);
        if (wanted && !take.has(known)) continue;
        // What a field draws for a value it holds is read for no one's hand: it gets no ref of its own.
        if (!wanted && drawn.has(element)) continue;
        const item = describe(element, known || `r${(fresh += 1)}`, { mark: false });
        remember(item.ref, element);
        readAs.set(element, item.ref);
        const fact = factsOf(element, item);
        if (drawn.has(element)) fact.ofValue = true;
        facts[item.ref] = fact;
        if (!wanted && !fact.ofValue && items.length < max) {
          const { value, href, ...rest } = item;
          items.push({ ...rest, ...(value ? { value: true } : {}), ...(fact.noLabel ? { name: fact.beside || '' } : {}) });
        }
      }
      if (only) return { url: location.href, title: document.title, facts, items, wayInOnly: true, spots: [], drops: [], files: [], humans: [], headings: [], ms: ms() };
      // Places for a file that are no control: the drop zones, and the file fields a page keeps out of sight.
      const buttons = all.filter(uploadButton).slice(0, 12);
      const zones = late() ? [] : dropZones(found).slice(0, 12);
      const spots = [];
      const used = new Set();
      for (const button of buttons) {
        const group = uploadGroup(button, buttons);
        const zone = zones.find(item => !used.has(item) && (within(group, item) || within(item, button))) || null;
        if (zone) used.add(zone);
        spots.push({ ref: readAs.get(button) || ids.get(button) || null, name: name(button), about: clean(wholeText(zone && !within(group, zone) ? zone : group), 300) });
      }
      const drops = [];
      for (const zone of zones) {
        if (used.has(zone)) continue;
        const spot = { ref: null, name: clean(wholeText(zone), 120), about: clean(wholeText(uploadGroup(zone, [...buttons, ...zones])), 300) };
        spots.push(spot);
        remember(`z${drops.length + 1}`, zone);
        drops.push({ label: spot.name, about: spot.about, shadow: shadowDepth(zone) });
      }
      const files = [];
      for (const root of found) {
        for (const field of root.querySelectorAll('input[type="file"]')) {
          if (files.length >= 12) break;
          remember(ids.get(field) || `f${files.length + 1}`, field);
          files.push({ ref: ids.get(field) || null, label: name(field), accept: clean(field.getAttribute('accept') || '', 120), multiple: field.multiple === true,
            hidden: !shown(field), shadow: shadowDepth(field), ...(field.ownerDocument !== document ? { frame: 'same site' } : {}) });
        }
      }
      const checks = [['Cloudflare Turnstile', '[name="cf-turnstile-response"], iframe[src*="challenges.cloudflare.com"]'], ['reCAPTCHA', '[name="g-recaptcha-response"], iframe[src*="recaptcha"]'],
        ['hCaptcha', '[name="h-captcha-response"], iframe[src*="hcaptcha"]']];
      const humans = checks.filter(([, box]) => found.some(root => root.querySelector(box))).map(([vendor]) => vendor);
      const headings = [];
      for (const root of found) {
        for (const heading of root.querySelectorAll('h1, h2, h3, [role="heading"]')) {
          if (headings.length >= 6) break;
          const text = visible(heading) ? clean(textOf(heading), 120) : '';
          if (text && !headings.includes(text)) headings.push(text);
        }
      }
      if (late()) cut = 'time';
      return { url: location.href, title: document.title, facts, ...(wanted ? {} : { items }), spots, drops, files, humans, headings, ...(cut ? { cut } : {}), ms: ms() };
    },

    // 申请页面记录, PR B: the skeleton of a step, the smallest part of the page that holds every recorded element
    // (refs: those of the last recordRead). A tree of { t: tag, a: attributes, k: children, sr: an open shadow root's
    // children, doc: a same-site frame's body, frame: another site's host, x: words, cut: how many elements were left
    // out, e: the recorded element's ref } with the layout facts the reader decides on (hide, pos, hand, box) and, on
    // each recorded element in view, what lies over it (over). Words go to the main process as the page has them;
    // there the record keeps only those its list already holds (form-records.cjs skeletonOf). Never sent: what a
    // field holds or shows as its answer, and how a control stands. Nothing on the page is moved, pressed or hidden,
    // and no ref of the reader's is given.
    recordSkeleton({ refs = [], max = 3000, budget = 80, overlayMax = 200 } = {}) {
      const began = performance.now();
      const ms = () => Math.round((performance.now() - began) * 10) / 10;
      const recorded = new Map();
      const lost = [];
      for (const ref of Array.isArray(refs) ? refs.slice(0, 400) : []) {
        const element = lastRead.get(ref)?.deref();
        if (element?.isConnected) recorded.set(element, ref);
        else lost.push(ref);
      }
      if (!recorded.size) return { lost, ms: ms() };
      // The root: the lowest box that holds them all (never above <body>).
      const chains = [...recorded.keys()].map(chainOf);
      const others = chains.slice(1).map(chain => new Set(chain));
      let root = chains[0].find(box => others.every(chain => chain.has(box))) || document.body;
      if (root.tagName === 'HTML' || root.nodeType !== 1) root = root.ownerDocument?.body || document.body;
      // Its path from <body>, as tags, with #shadow where a shadow root is entered and #frame where a frame is.
      const way = chainOf(root).reverse();
      const path = way.flatMap((box, at) => {
        const parent = way[at - 1];
        const mark = !parent ? [] : box.getRootNode() instanceof ShadowRoot && box.getRootNode().host === parent ? ['#shadow'] : box.ownerDocument !== parent.ownerDocument ? ['#frame'] : [];
        return [...mark, box.tagName.toLowerCase()];
      }).filter(tag => tag !== 'html').slice(-16).join('>');
      // What must stay whatever the caps: the way from the root to each recorded element and to its labels.
      const named = new Set();
      const keep = new Set();
      for (const element of recorded.keys()) {
        for (const label of element.labels || []) named.add(label);
        for (const id of String(element.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)) { const box = byId(element, id); if (box) named.add(box); }
      }
      for (const element of [...recorded.keys(), ...named]) for (const box of chainOf(element)) { if (keep.has(box)) break; keep.add(box); if (box === root) break; }
      // What a field shows as its answer (value(): the choice drawn in or beside a dropdown, an editable box's own
      // words): such words near it are left out altogether, not even as a length.
      // A name that is the control's own choice (select2's box) is an answer too. A field that shows what it holds
      // draws each value in its own box (a chip and its "Remove …" button): such a box is left out whole and not
      // counted. A recorded element that shows its answer and is no input, list or text box gets no width: its words
      // set it.
      const answers = [];
      const ownBoxes = [];
      const showing = new Set();
      const labelBoxes = new Set();
      const selfNamed = new Set();
      for (const element of recorded.keys()) {
        let shows = '';
        try { shows = value(element) || ''; } catch { /* none */ }
        if (shows === '(filled)' || element.isContentEditable) shows = '';
        if (shows) answers.push({ near: upOf(upOf(element)) || element, words: shows.toLowerCase() });
        const byValue = namedByValue(element);
        if (byValue) answers.push({ near: element, words: name(element).toLowerCase() });
        // (One named by its own choice says nothing of its own: no words, no word attribute, no width.)
        if (!element.matches('input, select, textarea') && namedByChoice(element)) selfNamed.add(element);
        if ((shows || byValue || selfNamed.has(element)) && !element.matches('input, select, textarea')) showing.add(element);
        if (showsValue(element)) ownBoxes.push([ownBox(element), element]);
        for (const label of element.labels || []) labelBoxes.add(label);
      }
      const drawnChild = child => !keep.has(child) && ownBoxes.some(([own, field]) => child !== own && within(own, child) && !within(child, field) && !within(field, child));
      const editable = node => { for (let box = node.parentElement; box; box = box.parentElement) if (box.isContentEditable) return true; return false; };
      // Words in a recorded element's label, a legend or a heading are never an answer ("Degree" of "Doctorate or other
      // terminal degree"); a box inside the recorded element itself is no label of this kind.
      const labelText = node => {
        for (let box = node.parentElement; box; box = box.parentElement) {
          if (recorded.has(box)) return false;
          if (labelBoxes.has(box) || box.tagName === 'LABEL' || box.matches('legend, h1, h2, h3, h4, h5, h6, [role="heading"]')) return true;
        }
        return false;
      };
      // (Not the rows of a list or a group of choices: those are its choices, which the list keeps.)
      // A text is the answer, or a piece of it in whole words ("Prefer not" of "Prefer not to say"), never a word that
      // only begins the same ("No" of "Note").
      const part = (whole, text) => { for (let at = whole.indexOf(text); at >= 0; at = whole.indexOf(text, at + 1)) if (!/[\p{L}\p{N}]/u.test(whole[at - 1] || '') && !/[\p{L}\p{N}]/u.test(whole[at + text.length] || '')) return true; return false; };
      const answer = (text, node) => editable(node) || (!labelText(node) && !node.parentElement?.closest(ROWISH) && answers.some(item => part(item.words, text.toLowerCase()) && within(item.near, node)));
      // What lies over each recorded element in view, at the reader's own point (target's: 40 px in, the middle).
      // Out of view: not looked at (the page is never scrolled for this).
      const over = new Map();
      const covers = [];
      for (const [element, ref] of recorded) {
        if (!shown(element)) continue;
        const point = clickable(element);
        if (!inViewport(point)) { over.set(ref, 'out of view'); continue; }
        const rect = point.getBoundingClientRect();
        const x = rect.left + Math.min(rect.width / 2, 40);
        const y = rect.top + rect.height / 2;
        const hit = point.getRootNode().elementFromPoint?.(x, y) || point.ownerDocument.elementFromPoint(x, y);
        if (!hit || reaches(element, point, hit)) { over.set(ref, 'none'); continue; }
        const found = overlays.kindOver(element, hit, textOf) || { kind: 'other', box: hit };
        let at = covers.indexOf(found.box);
        if (at < 0 && covers.length < 4) { covers.push(found.box); at = covers.length - 1; }
        over.set(ref, at < 0 ? { kind: found.kind } : { kind: found.kind, box: `o${at + 1}` });
      }
      const coverOf = new Map(covers.map((box, at) => [box, `o${at + 1}`]));
      let count = 0;
      let cut = '';
      const late = () => performance.now() - began > budget;
      const sizeOf = node => 1 + (node.querySelectorAll?.('*').length || 0);
      const round = number => Math.round(number / 20) * 20;
      const WORDY = new Set(['title', 'alt', 'placeholder', 'aria-label', 'aria-description', 'aria-placeholder', 'aria-roledescription']);
      function attributes(element) {
        const kept = {};
        const quietWords = selfNamed.has(element);
        for (const { name: key, value: said } of element.attributes) {
          if (STATE_ATTRIBUTES.has(key) || !(KEEP_ATTRIBUTES.has(key) || key.startsWith('aria-'))) continue;
          if (quietWords && WORDY.has(key)) continue;
          if (key === 'class') { const tokens = said.split(/\s+/).filter(token => token && !STATE_CLASS.test(token)).slice(0, 24).map(token => token.slice(0, 60)); if (tokens.length) kept.class = tokens.join(' '); continue; }
          kept[key] = said.slice(0, 2000);
        }
        if (element.hasAttribute('href')) kept.href = true;
        if (element.hasAttribute('onclick')) kept.onclick = true;
        return kept;
      }
      function facts(element, node) {
        // (The rows of a native list are drawn by the list, not laid out on the page.)
        if (element.tagName === 'OPTION' || element.tagName === 'OPTGROUP') return;
        const view = element.ownerDocument.defaultView;
        const style = view.getComputedStyle(element);
        // hide: none (not drawn), or any of hidden, opacity, zero (no size), as the page has them.
        if (style.display === 'none') node.hide = 'none';
        else {
          const ways = [];
          if (style.visibility === 'hidden') ways.push('hidden');
          if (style.opacity === '0') ways.push('opacity');
          if (style.display !== 'contents') { const rect = element.getBoundingClientRect(); if (rect.width < 1 || rect.height < 1) ways.push('zero'); }
          if (ways.length) node.hide = ways.join(' ');
        }
        if (/^(fixed|sticky|absolute)$/.test(style.position)) node.pos = style.position;
        if (style.cursor === 'pointer') { const up = element.parentElement; if (!up || view.getComputedStyle(up).cursor !== 'pointer') node.hand = true; }
      }
      // A row of a group of choices: its own facts stay; inside it nothing tells how it stands (no facts, no tabindex).
      const plain = node => { delete node.hide; delete node.pos; delete node.hand; if (node.a) { delete node.a.tabindex; if (!Object.keys(node.a).length) delete node.a; } for (const child of [...(node.k || []), ...(node.sr || [])]) if (child.t) plain(child); };
      // Rows and buttons side by side (a roving tabindex: the chosen one 0, the others -1): one tabindex for all.
      function rows(list) {
        const groups = new Map();
        for (const node of list) if (node.t && node.row) { const key = `${node.t}|${node.a?.role || ''}`; groups.set(key, [...(groups.get(key) || []), node]); }
        for (const group of groups.values()) {
          if (group.length < 2) continue;
          const tabs = group.map(node => node.a?.tabindex).filter(item => item !== undefined);
          const tab = tabs.length ? String(Math.max(...tabs.map(Number).filter(Number.isFinite), -1)) : undefined;
          for (const node of group) {
            node.a = node.a || {};
            if (tab !== undefined) node.a.tabindex = tab; else delete node.a.tabindex;
            if (!Object.keys(node.a).length) delete node.a;
            for (const child of [...(node.k || []), ...(node.sr || [])]) if (child.t) plain(child);
          }
        }
        for (const node of list) delete node.row;
        return list;
      }
      // How large an element is (where it is in the flow follows from what comes before it, answers too): width and
      // height. One that shows its answer: its height only.
      const sized = element => { const [, , width, height] = boxOf(element); return [showing.has(element) || [...showing].some(box => within(box, element)) ? null : round(width), round(height)]; };
      const LIVE = '[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"], [role="log"]';
      const PRESSABLE = 'button, [role="button"], a[href], [role="link"], [role="tab"], [role="menuitem"], input[type="submit"], input[type="button"]';
      const CHOICE_INPUT = 'input[type="radio"], input[type="checkbox"]';
      const CHOICE_CHILD = ':scope > input[type="radio"], :scope > input[type="checkbox"]';
      // A control that is chosen or not: a row, a button, a native radio's or checkbox's label or the box around it.
      const choosable = element => element.matches(`${ROWISH}, button, [role="button"], [aria-pressed]`) || Boolean(element.querySelector(CHOICE_CHILD))
        || (element.tagName === 'LABEL' && Boolean(element.control?.matches(`${CHOICE_INPUT}, ${ROWISH}`) || element.querySelector(CHOICE_INPUT)));
      // Where a choice's or a button's words say what it is (r: kept as words only there).
      // (Content a slot puts inside a button or a row speaks for it too.)
      const slottedIn = element => { const slot = element.assignedSlot; return Boolean(slot && (slot.closest(`${ROWISH}, ${PRESSABLE}`) || [...recorded.keys()].some(item => within(item, slot)))); };
      // r: 1 in a row of choices (a choice's words say what it is there), 2 in a button or a recorded element (its own
      // label does).
      const choiceRow = element => element.matches(`${ROWISH}, ${CHOICE_INPUT}`) || Boolean(element.querySelector(CHOICE_CHILD))
        || (element.tagName === 'LABEL' && Boolean(element.control?.matches(`${CHOICE_INPUT}, ${ROWISH}`) || element.querySelector(CHOICE_INPUT)));
      const pressWords = element => recorded.has(element) || slottedIn(element) || element.matches(PRESSABLE) || (element.tagName === 'LABEL' && Boolean(element.control?.matches(PRESSABLE)));
      const rowWords = (element, row) => (row === 1 || choiceRow(element) ? 1 : row === 2 || pressWords(element) ? 2 : 0);
      // (A control or a label of its own, recorded or not, is never such a thing: the other rows of a group stay.)
      const SOME_CONTROL = 'input, select, textarea, button, a[href], label, slot, [role], [tabindex], [contenteditable]';
      const hasControl = element => element.matches(SOME_CONTROL) || Boolean(element.querySelector(SOME_CONTROL));
      const textIn = element => /\S/.test(element.textContent || '') || Boolean(element.shadowRoot && /\S/.test(deepText(element, 40) || ''));
      // In a row of choices that has words in sight, words out of sight or aria-hidden (a "Selected" in the chosen
      // row only) are left out, as in the list (rowWordsOf).
      const sighted = new Map();
      const rowSeen = element => { if (!sighted.has(element)) sighted.set(element, seenWords(element).seen.length > 0); return sighted.get(element); };
      function walk(element, limit, { overlay = false, pressing = false, quiet = false, row = 0, control = false, rowBox = null } = {}) {
        count += 1;
        const node = { t: element.tagName.toLowerCase().slice(0, 40) };
        const kept = attributes(element);
        if (Object.keys(kept).length) node.a = kept;
        facts(element, node);
        const ref = recorded.get(element);
        const fixed = node.pos === 'fixed';
        const windowBox = () => { const rect = element.getBoundingClientRect(); const offset = frameOffset(element); return [rect.left + offset.x, rect.top + offset.y, rect.width, rect.height].map(round); };
        if (ref) {
          node.e = ref;
          node.box = fixed ? windowBox() : sized(element);
          if (over.has(ref)) node.over = over.get(ref);
          // (A roving tabindex says which one is chosen: one value on a recorded element.)
          if (node.a?.tabindex !== undefined) node.a.tabindex = '0';
        } else if (named.has(element)) node.box = fixed ? windowBox() : sized(element);
        if (!overlay && coverOf.has(element)) node.o = coverOf.get(element);
        // A box kept over the page: where it is in the window (what it lies over depends on it).
        if (fixed && !node.box) node.box = windowBox();
        if (element.matches(`${ROWISH}, button, [role="button"]`) || element.querySelector(CHOICE_CHILD)) node.row = true;
        const press = pressing || (overlay && element.matches('button, [role="button"], a[href], input[type="submit"], input[type="button"]'));
        const hush = quiet || element.matches(LIVE) || selfNamed.has(element);
        const rowed = rowWords(element, row);
        if (rowed) node.r = rowed;
        const rowAt = rowBox || (element.matches(ROW_ROLES) ? element : null);
        const inControl = control || choosable(element);
        // A button drawn by an input says its words in its value: those are its label.
        if (element.tagName === 'INPUT' && BUTTON_TYPES.includes(element.type) && element.value) { node.x = clean(element.value, 2000); node.r = node.r || 2; }
        if (element.tagName === 'IFRAME' || element.tagName === 'FRAME') {
          let inner = null;
          try { inner = element.contentDocument; } catch { /* another site */ }
          if (inner?.body) { node.frame = 'same site'; node.doc = walk(inner.body, limit, { overlay }); }
          else { try { node.frame = new URL(element.src, location.href).hostname || ''; } catch { node.frame = ''; } }
          return node;
        }
        if (element.namespaceURI === 'http://www.w3.org/2000/svg' || element.tagName === 'INPUT' || element.tagName === 'TEXTAREA') return node;
        // The rows of a list of suggestions repeat what was typed: none is kept.
        if (element.matches('[role="listbox"]') && suggestionList(element)) { const inside = sizeOf(element) - 1; if (inside) node.k = [{ cut: inside }]; return node; }
        const children = holder => {
          const out = [];
          let options = 0;
          for (const child of holder.childNodes) {
            if (child.nodeType === 3) {
              const raw = child.textContent;
              const text = clean(raw, 2000);
              // The space around words (w: 1 before, 2 after), and a space alone between two elements: what the
              // reader joins words with.
              const w = (/^\s/.test(raw) ? 1 : 0) + (/\s$/.test(raw) ? 2 : 0);
              if (!text) { if (raw && out.length && !out.at(-1).w) out.push({ w: 3 }); continue; }
              // (Words a live region says, "option Male, selected.", are left out altogether.)
              if (rowAt && (element.closest('[aria-hidden="true"]') || outOfSight(element)) && rowSeen(rowAt)) continue;
              if (!hush && !answer(text, child)) out.push({ x: text, ...(press ? { b: 1 } : {}), ...(rowed ? { r: rowed } : {}), ...(w ? { w } : {}) });
              continue;
            }
            if (child.nodeType !== 1 || LEFT_OUT.has(child.tagName)) continue;
            // What a field draws for a value it holds, and inside a control that is chosen or not, what holds nothing
            // recorded, no label and no words (a tick drawn in the chosen row): left out, not counted.
            if (drawnChild(child)) continue;
            const decoration = inControl && !keep.has(child) && !hasControl(child);
            if (decoration && !textIn(child)) continue;
            // A native list: its first 10 rows, the rest counted, as in the list.
            if (element.tagName === 'SELECT' && child.tagName === 'OPTION' && (options += 1) > 10) { const last = out.at(-1); if (last?.cut) last.cut += 1; else out.push({ cut: 1 }); continue; }
            // The caps: past them, only the way to what is recorded goes on; the rest is counted.
            if (count >= limit || cut === 'time' || (count % 25 === 0 && late() && (cut = 'time'))) {
              if (!keep.has(child) || cut === 'time') { if (count >= limit && !cut) cut = 'elements'; out.push({ cut: sizeOf(child) }); continue; }
            }
            const inner = walk(child, limit, { overlay, pressing: press, quiet: hush, row: rowed, control: inControl, rowBox: rowAt });
            // (Inside such a control, what has words is kept only when the record keeps one of them: s.)
            if (decoration) inner.s = 1;
            out.push(inner);
          }
          return rows(out);
        };
        if (element.shadowRoot) { const inner = children(element.shadowRoot); if (inner.length) node.sr = inner; }
        const light = children(element);
        if (light.length) node.k = light;
        return node;
      }
      const tree = walk(root, max);
      delete tree.row;
      // The boxes over recorded elements that are not inside the root, each with a cap of its own.
      const kept = [];
      for (const [box, id] of coverOf) {
        if (chainOf(box).includes(root)) { kept.push({ id, inTree: true }); continue; }
        const before = count;
        count = 0;
        const own = walk(box, overlayMax, { overlay: true });
        delete own.row;
        count = before;
        const rect = box.getBoundingClientRect();
        const offset = frameOffset(box);
        kept.push({ id, box: [rect.left + offset.x, rect.top + offset.y, rect.width, rect.height].map(round), tree: own });
      }
      return { path, tree, overlays: kept, lost, ...(cut ? { cut } : {}), elements: count, ms: ms() };
    },

    // Where to click. An element the mouse already reaches is left where it is (a list that dropped down may close
    // when the page moves under it); any other is scrolled into view first.
    // How the button that sent a form stands a moment later: disabled or busy while the page is still sending, and
    // how many complaints the page shows (a box marked invalid, an alert with words in it).
    sending({ ref }) {
      const shown = node => node.checkVisibility?.({ visibilityProperty: true }) !== false;
      const errors = [...document.querySelectorAll('[aria-invalid="true"], [role="alert"]')].filter(node => shown(node) && (node.matches('[aria-invalid="true"]') || textOf(node))).length;
      // A check that the visitor is a person, by the box its answer is written into: there, and still empty.
      const checks = [['Cloudflare Turnstile', '[name="cf-turnstile-response"]'], ['reCAPTCHA', '[name="g-recaptcha-response"]'], ['hCaptcha', '[name="h-captcha-response"]']];
      const human = checks.find(([, box]) => [...document.querySelectorAll(box)].some(node => !node.value))?.[0] || '';
      const element = find(ref);
      if (!element) return { error: 'missing', errors, human };
      const busy = Boolean(element.closest('[aria-busy="true"]') || element.querySelector('[aria-busy="true"], [role="progressbar"], progress'));
      return { disabled: disabled(element), busy, errors, human };
    },

    // 定时投递: what a field asks, as autofill reads a field (label, name, id, placeholder, autocomplete, section,
    // kind, type, options, required), for the browser to tell whether it asks a fact of the user (autofill.cjs,
    // factVerdict). See factOf.
    fact({ ref }) {
      const element = find(ref);
      return element ? factOf(element) : { error: 'missing' };
    },
    // 定时投递: whether the page asks for a card: a box for its number or its security code, by what the page says
    // it is (autocomplete cc-number / cc-csc) or by its label. (An expiry date alone is not one: a form asks when a
    // visa expires.)
    waiting({ kind, pattern }) {
      // Only boolean signals leave the isolated page. Challenge frames are
      // never entered and a background badge is not a request for a click.
      if (kind === 'human') {
        const solved = [...document.querySelectorAll('[name="cf-turnstile-response"],[name="g-recaptcha-response"],[name="h-captcha-response"]')].some(node => !!node.value);
        const check = new RegExp(pattern, 'i');
        let blocking = false;
        for (const node of deepAll(document, 'input[type=checkbox],button,[role=button],[role=checkbox],iframe')) {
          if (!shown(node)) continue;
          if (node.tagName === 'IFRAME') {
            const box = node.getBoundingClientRect();
            if (box.height >= 70 && box.width >= 160 && /\/recaptcha\/|hcaptcha\.com|challenges\.cloudflare\.com|arkoselabs\.com/i.test(node.src)) blocking = true;
          } else if (check.test(name(node))) {
            if (node.checked || node.getAttribute('aria-checked') === 'true') return { solved: true, blocking: false };
            blocking = true;
          }
        }
        return { solved, blocking: !solved && blocking };
      }
      if (kind === 'payment') return { blocking: this.cardHere().card };
      if (kind === 'signin' || kind === 'sso') {
        // A login can ask only for an identifier, or switch to an MFA page
        // before loading the code input. A header's Sign in link alone is harmless.
        const route = /(?:^|[/#._-])(?:log[-_]?in|sign[-_]?in|auth|sso|authwall|checkpoint|mfa|2fa|otp)(?:[/#._?=-]|$)/i;
        const login = /\b(?:sign\s*in|log\s*in|single sign[- ]on|two[- ](?:step|factor) (?:authentication|verification)|enter (?:the |your )?(?:verification|security) code)\b|登录|登入|双重验证|两步验证|输入验证码/i;
        if (route.test(location.hostname.split('.')[0]) || route.test(location.pathname + location.hash) || login.test(document.title)) return { blocking: true };
        const blocking = roots().found.some(root => [...root.querySelectorAll('input,h1,h2,[role="heading"]')]
          .some(node => shown(node) && (node.tagName === 'INPUT' ? secret(node) : login.test(textOf(node)))));
        return { blocking };
      }
      if (['mail','signup','reset'].includes(kind))
        return { blocking: deepAll(document, 'input').some(input => shown(input) && secret(input)) };
      return { blocking: false };
    },
    cardHere() {
      const { found } = roots();
      const CARD_BOX = /card ?number|credit card|debit card|\bcvv\b|\bcvc\b|卡号|信用卡|银行卡/i;
      for (const root of found) {
        for (const element of root.querySelectorAll('input')) {
          if (!shown(element)) continue;
          const hint = String(element.getAttribute('autocomplete') || '').toLowerCase();
          if (/\bcc-(number|csc)\b/.test(hint) || CARD_BOX.test(`${name(element) || ''} ${element.getAttribute('placeholder') || ''} ${element.name || ''}`)) return { card: true };
        }
      }
      return { card: false };
    },
    // 定时投递: the same for the element the keyboard is in, and whether a list of choices is open there (a native
    // dropdown counts as open: its arrows change the choice).
    focusFact() {
      const element = focused();
      if (!element) return { error: 'none' };
      const field = factOf(element);
      if (field.error) return field;
      const owner = element.matches('[aria-expanded]') ? element : around(element, '[role="combobox"]');
      return { ...field, ref: refFor(element), open: element.tagName === 'SELECT' || owner?.getAttribute('aria-expanded') === 'true' || Boolean(element.closest('[role="listbox"]')) };
    },
    // 定时投递: every question of the page that holds an answer, read as fact reads one, with the answer it holds
    // now (answer: '' when none). Dayjob reads it before a click or a key that sends the form or goes on, so that
    // what got into the page some other way (a list with no aria-controls, a default the site set, a fill plan) is
    // seen too. The answers stay in Dayjob: only a question's label is ever said to the model.
    answers() {
      const { found } = roots();
      const out = [];
      const rows = new Set();
      const groups = new Set();
      const PLACEHOLDER = /^(select|choose|please|--|—|-)/i;
      const add = (element, answer, field = factOf(element)) => {
        if (!field.error && !secret(element)) out.push({ ...field, ref: refFor(element),
          answer: String(answer ?? '').trim() });
      };
      for (const root of found) {
        for (const element of root.querySelectorAll('select, input, textarea, [role="radiogroup"], [role="combobox"], [role="checkbox"], button, [role="button"]')) {
          const type = element.tagName === 'INPUT' ? String(element.type || 'text').toLowerCase() : '';
          if (secret(element)) continue;
          if (element.tagName === 'SELECT') {
            if (!shown(element) && element.checkVisibility?.() === false) continue;
            const option = element.selectedOptions[0];
            add(element, option && option.value !== '' && !PLACEHOLDER.test(clean(option.text)) ? option.text : '');
          } else if (type === 'radio') {
            const key = element.name ? `${element.form ? 'form' : 'doc'}:${element.name}` : null;
            if (key && groups.has(key)) continue;
            if (key) groups.add(key);
            if (element.checkVisibility?.() === false && !element.labels?.[0]?.checkVisibility?.()) continue;
            const group = key ? [...(element.form || element.ownerDocument).querySelectorAll('input[type="radio"]')].filter(node => node.name === element.name) : [element];
            const chosen = group.find(node => node.checked);
            add(group[0], chosen ? name(chosen) || chosen.value : '', { ...factOf(group[0]), rows: group.map(refFor) });
          } else if (type === 'checkbox' || role(element) === 'checkbox') {
            // A box ticked (by the site, say) says yes to what its words say, or no when they say "not".
            if (!shown(element)) continue;
            const ticked = type === 'checkbox' ? element.checked : element.getAttribute('aria-checked') === 'true';
            const field = factOf(element);
            if (field.error) continue;
            const words = String(field.value || field.label || '');
            const said = !ticked ? '' : /\b(not|don.?t|won.?t|no)\b|不需要|不是|没有/i.test(words) ? 'No' : 'Yes';
            const { options: _options, ...rest } = field;
            // (Told as a yes / no question: autofill reads a box to tick as no fact of the user.)
            add(element, said, { ...rest, label: words, kind: 'radio', type: '', box: true });
          } else if (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA') {
            if (!(element.tagName === 'TEXTAREA' || ['text', 'number', 'date', 'month', 'tel', ''].includes(type)) || !shown(element)) continue;
            add(element, suggests(element) ? value(element) : answerOf(element));
          } else if (role(element) === 'radiogroup') {
            if (!shown(element)) continue;
            const radios = [...element.querySelectorAll('[role="radio"]')];
            if (!radios.length) continue;
            const chosen = radios.find(node => node.getAttribute('aria-checked') === 'true');
            add(radios[0], chosen ? name(chosen) || textOf(chosen) : '', { ...factOf(radios[0]), rows: radios.map(refFor) });
          } else if (role(element) === 'combobox') {
            if (!shown(element) || typable(element)) continue;
            let shows = '';
            try { shows = value(element) || ''; } catch { /* none */ }
            add(element, shows);
          } else {
            const row = buttonRow(element);
            if (!row || rows.has(row.box)) continue;
            rows.add(row.box);
            const chosen = row.buttons.find(pickedButton);
            add(element, chosen ? wordsOn(chosen) : '', { ...rowField(row, chosen ? wordsOn(chosen) : ''), rows: row.buttons.map(refFor) });
          }
        }
      }
      return out;
    },
    // Correct a known default on the same control observed by answers().
    correctFact({ ref, expected, clear, box }) {
      const element = find(ref);
      if (!element || secret(element) || disabled(element) || element.readOnly) return false;
      if (box || role(element) === 'radio' || buttonRow(element)) {
        if (clear && !box && element.tagName === 'INPUT') {
          element.checked = false;
          element.dispatchEvent(new Event('change', { bubbles: true }));
        } else {
          if ((!box && wordsOn(element) !== expected && name(element) !== expected) || !shown(element)) return false;
          element.click();
        }
        return true;
      }
      if (element.tagName === 'SELECT') {
        const choice = [...element.options].find(item => clear ? item.value === '' : clean(item.text, 120) === expected);
        if (!choice || (!clear && choice.disabled)) return false;
        element.selectedIndex = choice.index;
      } else if (editable(element) && !suggests(element)) {
        element.value = expected;
      } else return false;
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    },
    target({ ref }) {
      const element = find(ref);
      if (!element) return { error: 'missing' };
      const info = aim(element);
      const point = clickable(element);
      // fx, fy: where in the element, from its left and top (fx null: 40 px in, or the middle of a narrow one).
      const spot = (fx = null, fy = 0.5) => {
        const rect = point.getBoundingClientRect();
        const x = rect.left + (fx === null ? Math.min(rect.width / 2, 40) : rect.width * fx);
        const y = rect.top + rect.height * fy;
        return { x, y, hit: point.getRootNode().elementFromPoint?.(x, y) || point.ownerDocument.elementFromPoint(x, y) };
      };
      // Where the mouse reaches the element: the usual spot, else (for a box large enough) another part of it, since
      // a bar or a badge may lie over one end of it only. null when none does.
      const SPOTS = [[null, 0.5], [0.5, 0.5], [null, 0.25], [null, 0.75], [0.8, 0.5], [0.2, 0.5]];
      // (Another part counts only when what is there is the element or in it: a box around it says nothing of where
      // its rows are drawn. Nor does the usual spot count by a box around it when the spot lies outside a box that
      // cuts away what overflows it: the page shows the box there, not the element.)
      const reached = () => {
        const rect = point.getBoundingClientRect();
        for (const [index, [fx, fy]] of (rect.width >= 16 && rect.height >= 12 ? SPOTS : SPOTS.slice(0, 1)).entries()) {
          const at = spot(fx, fy);
          const over = Boolean(at.hit) && at.hit !== point && within(at.hit, point);
          if (reaches(element, point, at.hit) && !(over && (index || overlays.outOfView(point, at)))) return at;
        }
        return null;
      };
      let at = inViewport(point) ? reached() : null;
      if (!at) {
        point.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        at = reached();
        info.moved = true;
        // 遮挡 (page-overlays.cjs): scrollIntoView does not always bring it into the part that shows of the boxes that
        // scroll around it (a strip that scrolls sideways, a list in a box of its own), and a bar the page keeps over
        // the middle stays where it is. Each box is scrolled so the spot is in its part that shows; then the spot is
        // tried a third of the way down and two thirds, and put back in the middle if neither is free.
        for (const [fy, force] of [[0.5, false], [0.33, true], [0.67, true], [0.5, true]]) {
          if (at) break;
          overlays.bring(point, () => spot(), fy, force);
          at = reached();
        }
      }
      if (!at) {
        at = spot();
        const out = overlays.outOfView(point, at);
        const what = box => `${box.tagName.toLowerCase()} “${textOf(box).slice(0, 60) || box.getAttribute('aria-label') || box.id || String(box.className?.baseVal ?? box.className).slice(0, 60)}”`;
        if (out || !at.hit) {
          info.coveredBy = 'nothing: it is out of view';
          info.offView = out && out !== 'window' ? what(out) : 'the window';
        } else info.coveredBy = `${at.hit.tagName.toLowerCase()} “${textOf(at.hit).slice(0, 80) || name(at.hit) || at.hit.className}”`;
      }
      const offset = frameOffset(point);
      // aimed: the spot is the element's own, and can be looked up again by its ref (see mouse in browser.cjs).
      return { ...info, aimed: true, x: at.x + offset.x, y: at.y + offset.y };
    },

    // 遮挡 (page-overlays.cjs): what lies over the element where the mouse would press it, and how it is cleared.
    // -> { kind, what, press?: the ref of the button to press, owner?: the ref of the dropdown whose list it is,
    // hidden?: a chat box was put out of sight for the click } or { kind: null }. tried: kinds cleared already.
    cover({ ref, tried = [] }) {
      const element = find(ref);
      if (!element) return { error: 'missing' };
      const point = clickable(element);
      const rect = point.getBoundingClientRect();
      const x = rect.left + Math.min(rect.width / 2, 40);
      const y = rect.top + rect.height / 2;
      const hit = point.getRootNode().elementFromPoint?.(x, y) || point.ownerDocument.elementFromPoint(x, y);
      if (!hit || reaches(element, point, hit)) return { kind: null };
      // The lists Dayjob knows to be open, and the dropdown each is of.
      const known = () => [...refs.values()].map(item => item.deref()).filter(item => item?.isConnected);
      const lists = () => known().flatMap(item => [rootOf(item), ...promptLists(item).filter(visible)]).filter(Boolean);
      const ownerOf = list => {
        const named = list.id ? [...list.ownerDocument.querySelectorAll('[aria-controls], [aria-owns]')]
          .find(item => ['aria-controls', 'aria-owns'].some(attribute => String(item.getAttribute(attribute) || '').split(/\s+/).includes(list.id))) : null;
        if (named) return named.matches(FIELDS) ? named : named.querySelector('input, [role="combobox"], button') || named;
        return known().find(item => rootOf(item) === list || promptLists(item).includes(list) || (shownRows.get(item) || []).some(row => list.contains(row.deref() || null))) || null;
      };
      const plan = overlays.look(element, hit, tried, { name, textOf, risky: item => riskyAt(item, item), lists, ownerOf });
      if (!plan) return { kind: null };
      if (plan.hide) overlays.hide(plan.hide);
      return { kind: plan.kind, what: plan.what, ...(plan.press ? { press: refFor(plan.press) } : {}), ...(plan.owner ? { owner: refFor(plan.owner) } : {}), ...(plan.hide ? { hidden: true } : {}) };
    },
    // A chat box put out of sight for a click comes back.
    unhide() {
      return { shown: roots().found.filter(root => root.nodeType === 9).reduce((count, doc) => count + overlays.restore(doc), 0) };
    },
    // Takes the keyboard away from whatever has it (a dropdown whose list closes when it is left), without a key
    // press: Escape may close the dialog a form is in.
    letGo() {
      const element = focused();
      if (!element) return { left: false };
      element.blur();
      return { left: focused() !== element };
    },

    // What is at a point of the window (as in a picture of the page): the control there, or the bare thing itself.
    at({ x, y }) {
      let hit = document.elementFromPoint(x, y);
      let left = 0;
      let top = 0;
      for (let depth = 0; hit && depth < 12; depth += 1) {
        // Into open shadow roots and this site's own frames; another site's frame cannot be looked into.
        const inner = hit.shadowRoot?.elementFromPoint(x - left, y - top);
        if (inner && inner !== hit) { hit = inner; continue; }
        if (hit.tagName !== 'IFRAME' && hit.tagName !== 'FRAME') break;
        let doc = null;
        try { doc = hit.contentDocument; } catch { /* another site */ }
        if (!doc) return { error: 'other-site', src: String(hit.src || '').slice(0, 300) };
        const rect = hit.getBoundingClientRect();
        left += rect.left + hit.clientLeft;
        top += rect.top + hit.clientTop;
        hit = doc.elementFromPoint(x - left, y - top);
      }
      if (!hit) return { error: 'outside' };
      let control = around(hit, FIELDS);
      for (let box = hit; !control && box; box = drawnIn(box)) if (box.nodeType === 1 && (loose.has(box) || looseControl(box))) control = box;
      control ||= hit;
      const info = aim(control);
      return { ...info, name: info.name || textOf(hit).slice(0, 120), risky: info.risky || riskyAt(hit, control), x, y };
    },

    // Which control some words on the page belong to: one that reads so, else the words themselves where they
    // stand. Two that read alike are told apart by what a click just brought, then by what is in the window;
    // if that does not settle it, both are named.
    seek({ text }) {
      const want = clean(text, 200).toLowerCase();
      if (!want) return { error: 'no-text' };
      const found = roots().found;
      const pools = [[controls(found), item => name(item) || textOf(item)]];
      pools.push([words(found, { limit: 3000 }), line]);
      let hits = [];
      for (const exact of [true, false]) {
        for (const [pool, said] of pools) {
          const names = pool.map(item => clean(said(item), 200).toLowerCase());
          const index = exact ? names.indexOf(want) : pickOption(names, want);
          if (index < 0) continue;
          hits = pool.filter((item, place) => names[place] === names[index]);
          break;
        }
        if (hits.length) break;
      }
      if (!hits.length) return { error: 'no-text' };
      for (const narrow of [came, inViewport]) {
        const fewer = hits.filter(narrow);
        if (hits.length > 1 && fewer.length) hits = fewer;
      }
      if (hits.length > 1) return { error: 'ambiguous', matches: hits.slice(0, 8).map(item => describe(item, refFor(item))) };
      return { ref: refFor(hits[0]) };
    },

    // Before a click: what is on show now.
    mark() {
      before = new WeakSet();
      for (const root of roots().found) for (const element of root.querySelectorAll('*')) if (visible(element)) before.add(element);
      return true;
    },

    // After a click: how the thing clicked stands now, and what the click brought on show: controls, else the
    // rows of a list that names none.
    changes({ ref, limit = 30 }) {
      const element = ref ? find(ref) : null;
      const found = roots().found;
      const outside = item => !element || !within(element, item);
      let brought = controls(found).filter(item => came(item) && outside(item));
      const plain = !brought.length;
      if (plain) brought = words(found, { onlyNew: true }).filter(outside);
      return { ...(element ? stateOf(element) : { gone: true }), appearedCount: brought.length,
        appeared: brought.slice(0, limit).map(item => (plain ? { ref: refFor(item), role: 'text', name: line(item) } : describe(item, refFor(item)))) };
    },

    // The rows of the list a dropdown drawn by the page has open: those of the list it names, else what came on
    // show since it was clicked. option: the row meant, when one fits. search: a box in the list to type in.
    // ranked: the rows are what a search found (see pickOption).
    options({ ref, option = '', keep = false, ranked = false, all: every = false }) {
      const element = find(ref);
      if (!element) return { error: 'missing' };
      const found = roots().found;
      // The list it names (aria-controls, or aria-owns on the combobox around a field), when that is on show: in
      // its own shadow root or one around it.
      const owner = element.matches('[aria-controls], [aria-owns]') ? element : around(element, '[role="combobox"]') || element;
      const named = ['aria-controls', 'aria-owns'].flatMap(attribute => String(owner.getAttribute(attribute) || '').split(/\s+/)).filter(Boolean)
        .map(id => byId(owner, id)).concat(promptLists(element)).filter(list => list && visible(list));
      // Else the box its list came in when Dayjob last looked, if that is still there.
      if (!named.length && rootOf(element)) named.push(rootOf(element));
      const usable = row => row !== element && !within(element, row) && visible(row) && !hidden(row);
      const everything = controls(found).filter(usable);
      let all = [];
      let rows = [];
      for (const lists of named.length ? [named, []] : [[]]) {
        const inList = row => (lists.length ? lists.some(list => within(list, row)) : came(row));
        all = everything.filter(inList);
        rows = all.filter(item => item.matches(ROWS));
        if (!rows.length) {
          rows = all.filter(item => !editable(item) && !['file', 'select'].includes(role(item)));
          rows.push(...words(found, { onlyNew: !lists.length }).filter(holder => usable(holder) && inList(holder)));
        }
        if (rows.length) break;
      }
      // A row reads as its own words: what it adds for a screen reader ("… not checked") is not part of its name.
      const said = row => {
        if (rowOf.has(row)) return line(row);
        const own = textOf(row);
        return own && clean(row.getAttribute('aria-label') || '', 200).toLowerCase().startsWith(own.toLowerCase()) ? own : name(row) || own;
      };
      // What a list says when it has nothing to offer ("No options", "Loading...") is no row of it.
      let notice = '';
      rows = rows.filter(row => {
        const words = clean(said(row), 120);
        if (!NOTICE.test(words)) return true;
        notice ||= words;
        return false;
      });
      const names = rows.map(row => clean(said(row), 120));
      const index = option ? pickOption(names, option, ranked) : -1;
      // close: the row reads as asked, or starts with it; any other fit only holds the words somewhere.
      const close = index >= 0 && names[index].toLowerCase().startsWith(clean(option, 200).toLowerCase());
      // busy: the dropdown shows that it is still looking (a spinner in its own box or in its list).
      const SPIN = '[aria-busy="true"], [role="progressbar"], [class*="loading-indicator" i], [class*="spinner" i]';
      const spins = item => { const at = item.getBoundingClientRect(); return at.width > 0 && at.height > 0 && item.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) !== false; };
      const own = [...named];
      for (let box = upOf(element), depth = 0; box && depth < 3; box = upOf(box), depth += 1) {
        if (box.matches('label, fieldset, form') || deepAll(box, 'input:not([type="hidden"]), textarea, select').length > 1) break;
        own.push(box);
      }
      const busy = own.some(box => (box.matches(SPIN) && spins(box)) || [...box.querySelectorAll(SPIN)].some(spins));
      const search = typable(element) ? null : all.find(item => typable(item) && !secret(item) && !disabled(item));
      shownRows.set(element, rows.map(row => new WeakRef(row)));
      if (rows.length && !named.length) {
        let top = null;
        for (let box = rows[0].parentElement; box && came(box); box = box.parentElement) top = box;
        if (top) openRoot.set(element, new WeakRef(top));
      }
      // A long list may draw only the rows in view, and say how many it has.
      const sizes = rows.map(row => Number(row.getAttribute('aria-setsize'))).filter(size => Number.isInteger(size) && size > 0);
      const count = Math.max(names.length, ...sizes);
      // keep: the whole list as it opened (nothing typed to narrow it), for the readings that follow.
      if (keep && names.length) peeked.set(element, [...new Set(names.filter(Boolean))].slice(0, 40));
      return { options: names.slice(0, every ? 1000 : 40), count, ...(index >= 0 ? { match: { ref: refFor(rows[index]), name: names[index], close } } : {}),
        ...(search ? { search: refFor(search) } : {}), ...(notice && !names.length ? { notice } : {}), ...(busy ? { busy: true } : {}), ...stateOf(element) };
    },
    // 用键盘选 (see byKeys in browser.cjs). The row of a box's open list that the keyboard has lit just now: the one
    // the box names as its active one (aria-activedescendant), else one drawn or marked as lit or selected. ->
    // { name, on: it is the row asked about (row: its ref), focused: the box has the keyboard }.
    lit({ ref, row = null }) {
      const element = find(ref);
      if (!element) return { error: 'missing' };
      const wanted = row ? find(row) : null;
      const rows = (shownRows.get(element) || []).map(item => item.deref()).filter(item => item?.isConnected && visible(item));
      const active = element.getAttribute('aria-activedescendant');
      let on = active ? byId(element, active) || rows.find(item => item.id === active) || null : null;
      if (!on) on = rows.find(item => item.matches('[class*="active" i], [class*="highlight" i], [class*="focused" i], [data-highlighted], [data-active="true"]')) || null;
      if (!on) on = rows.find(item => item.getAttribute('aria-selected') === 'true') || null;
      const focusedNow = focused() === element;
      if (!on) return { name: '', on: false, focused: focusedNow };
      const said = rowOf.has(on) ? line(on) : textOf(on) || name(on);
      return { name: clean(said, 120), on: Boolean(wanted) && (on === wanted || within(on, wanted) || within(wanted, on)), focused: focusedNow };
    },
    // Whether a row of a list says it is chosen now: a click on it took, in a list that stays open on purpose
    // (several choices, rows that tick). aria-checked or a ticked box in it say so; aria-selected only in a list of
    // several choices (aria-multiselectable), since many single lists mark the row the mouse is over with it.
    rowChosen({ ref }) {
      const row = find(ref);
      if (!row) return { chosen: false };
      const several = around(row, '[aria-multiselectable="true"]');
      const marks = several ? '[aria-selected="true"], [aria-checked="true"]' : '[aria-checked="true"]';
      const chosen = row.matches(marks) || deepAll(row, marks, 20).length > 0
        || deepAll(row, 'input[type="checkbox"], input[type="radio"]', 20).some(box => box.checked);
      return { chosen };
    },
    // Whether the field now shows the option meant: a list that finds one row only may take it by itself.
    shows({ ref, option }) {
      const element = find(ref);
      if (!element) return { error: 'missing' };
      const now = value(element) || '';
      return { value: now, fits: Boolean(now) && pickOption([now], option) >= 0 };
    },

    // What kind of field this is, for the tools that fill it in: a real select, a dropdown the page draws (opens),
    // or neither.
    // all: every option (up to 1000), for a list Dayjob ranks against a wanted value.
    kind({ ref, all = false }) {
      const element = find(ref);
      if (!element) return { error: 'missing' };
      const info = aim(element);
      const most = all ? 1000 : 40;
      const known = element.tagName === 'SELECT' ? [...element.options].slice(0, most).map(option => clean(option.text, 80)) : info.opens ? listed(element) : null;
      return { ...info, ...(known ? { options: known.slice(0, most), ...(element.tagName === 'SELECT' ? { count: element.options.length } : {}) } : {}) };
    },
    // The fields 自动填写 hands over (its script runs beside this one, in the same world; see hand in autofill.cjs):
    // for each box that suggests, its ref here and what it holds.
    handed() {
      const given = Array.isArray(globalThis.dayjobHanded) ? globalThis.dayjobHanded : [];
      delete globalThis.dayjobHanded;
      return given.slice(0, 300).map(element => (element?.isConnected && suggests(element) ? { ref: refFor(element), value: value(element) || '' } : null));
    },
    // The dropdowns the page draws itself whose options no reading can tell yet.
    dropdowns() {
      const list = [];
      for (const element of controls(roots().found)) {
        if (disabled(element) || !(opensList(element) || suggests(element)) || listed(element)) continue;
        list.push({ ref: refFor(element), name: name(element) });
      }
      return list.slice(0, 60);
    },
    // Whether the list a dropdown opened is still on show, and whether a dialog holds the page (which a press of
    // Escape might close instead of the list).
    listOpen({ ref }) {
      const element = find(ref);
      if (!element) return { open: false };
      const rows = (shownRows.get(element) || []).map(row => row.deref()).filter(Boolean);
      // shown: rows of it are on show, whatever the dropdown says of itself.
      const shown = rows.some(row => row.isConnected && visible(row)) || Boolean(rootOf(element)) || promptLists(element).some(visible);
      const open = element.getAttribute('aria-expanded') === 'true' || shown;
      const modal = [...document.querySelectorAll('dialog[open], [aria-modal="true"]')].some(box => visible(box));
      return { open, shown, modal };
    },
    // A spot of the window with nothing on it to click, for closing a list the way a person does when a second
    // click on the dropdown and Escape both leave it open: a click beside it. With a dialog open the spot is in
    // the dialog (a click outside one may close it).
    blank({ ref }) {
      const element = ref ? find(ref) : null;
      const lists = element ? [rootOf(element), ...promptLists(element), ...(shownRows.get(element) || []).map(row => row.deref())].filter(Boolean) : [];
      const modal = [...document.querySelectorAll('dialog[open], [aria-modal="true"]')].find(box => visible(box));
      const idle = hit => {
        if (!hit || hit.tagName === 'IFRAME' || hit.tagName === 'FRAME' || hit.closest('label, [role="listbox"], [role="menu"], [role="option"], [data-dayjob-pointer]')) return false;
        if (modal ? !modal.contains(hit) : Boolean(hit.closest('[role="dialog"]'))) return false;
        if (lists.some(list => list.contains(hit) || hit.contains(list)) && hit !== document.body && hit !== document.documentElement) return false;
        if (hit.ownerDocument.defaultView.getComputedStyle(hit).cursor === 'pointer' || hidden(hit)) return false;
        for (let box = hit; box; box = box.parentElement) if (box.matches(FIELDS) || box.matches(LOOSE) || loose.has(box)) return false;
        return true;
      };
      const bare = hit => ![...hit.childNodes].some(node => node.nodeType === 3 && node.nodeValue.trim());
      let spare = null;
      for (const down of [0.5, 0.3, 0.7, 0.1, 0.9]) {
        for (const across of [0.97, 0.03, 0.85, 0.15, 0.5]) {
          const x = Math.round(window.innerWidth * across);
          const y = Math.round(window.innerHeight * down);
          const hit = document.elementFromPoint(x, y);
          if (!idle(hit)) continue;
          if (bare(hit)) return { x, y };
          spare ||= { x, y };
        }
      }
      return spare || { error: 'none' };
    },

    // Shows the pointer on its way to a point; answers how long (ms) it takes to get there.
    pointer({ x, y, press = false }) {
      try { return { wait: showPointer(x, y, press) }; } catch { return { wait: 0 }; }
    },

    // Sets a real checkbox or radio button the way pressing Space on it would, for one the mouse cannot reach.
    toggle({ ref }) {
      const element = find(ref);
      if (!element) return { error: 'missing' };
      if (!choice(element)) return { error: 'not-choice', role: role(element) };
      if (disabled(element)) return { error: 'disabled' };
      if (!(element.type === 'radio' && element.checked)) element.click();
      return { name: name(element), checked: element.checked };
    },

    focus({ ref, append = false }) {
      const element = find(ref);
      if (!element) return { error: 'missing' };
      if (!editable(element)) return { error: 'not-editable', role: role(element) };
      if (secret(element)) return { error: 'secret', name: name(element) };
      if (disabled(element) || element.readOnly) return { error: 'disabled' };
      element.scrollIntoView({ block: 'center', behavior: 'instant' });
      const doc = element.ownerDocument;
      // A background child may update activeElement without dispatching
      // focus events. Supply them only for that case, once, on this input.
      const newlyFocused = prefix !== 'e' && focused() !== element;
      let received = false;
      const note = () => { received = true; };
      if (newlyFocused) element.addEventListener('focusin', note, { once: true });
      element.focus();
      if (newlyFocused) element.removeEventListener('focusin', note);
      if (newlyFocused && !received && focused() === element) {
        element.dispatchEvent(new FocusEvent('focus', { composed: true }));
        element.dispatchEvent(new FocusEvent('focusin', { bubbles: true, composed: true }));
      }
      if (element.isContentEditable) {
        const range = doc.createRange();
        range.selectNodeContents(element);
        if (append) range.collapse(false);
        doc.getSelection().removeAllRanges();
        doc.getSelection().addRange(range);
      } else if (append) {
        try { element.setSelectionRange(element.value.length, element.value.length); } catch { /* email and number fields */ }
      } else element.select();
      return { name: name(element), focused: focused() === element, empty: !answerOf(element) };
    },

    date({ ref, text }) {
      const element = find(ref);
      const section = dateSegment(element);
      if (!section || disabled(element) || hidden(element) || secret(element)) return { error: 'missing' };
      const ok = section.write(text);
      return { ok, value: section.read() };
    },

    read({ ref, guarded = false }) {
      const element = find(ref);
      if (!element) return { error: 'missing' };
      const state = { ...stateOf(element), value: value(element) ?? '' };
      if (guarded && role(element) === 'radio') {
        // A different answer can be selected without changing this radio's
        // checked flag. Never replace the user's choice with a planned one.
        describeChoices(element, state);
        if (element.type === 'radio' && element.name) {
          state.otherChosen = [...element.getRootNode().querySelectorAll('input[type="radio"]:checked')]
            .some(other => other !== element && other.name === element.name && other.form === element.form);
        } else {
          const group = around(element, '[role="radiogroup"]');
          state.otherChosen = Boolean(group && [...group.querySelectorAll('[role="radio"][aria-checked="true"]')].some(other => other !== element));
        }
      }
      return state;
    },

    // For fields that did not take typed text: set the value the way a user's
    // edit would, so page frameworks notice it.
    fill({ ref, text, append = false, focused: mustFocus = false, keepEdits = false, expected }) {
      const element = find(ref);
      if (!element) return { error: 'missing' };
      // The original element still exists. A person moved focus while we waited;
      // this isn't a detached control to search for and write again.
      if (mustFocus && focused() !== element) return { error: 'FIELD_EDITED', name: name(element) };
      if (!editable(element)) return { error: 'not-editable', role: role(element) };
      if (secret(element)) return { error: 'secret', name: name(element) };
      if (disabled(element) || element.readOnly) return { error: 'disabled' };
      if (expected?.proof && !stillApproved(expected.proof)) return { error: 'FIELD_EDITED', name: expected.proof.label };
      if (keepEdits) {
        const changed = expected && (expected.name !== name(element) || expected.role !== role(element) ||
          (expected.owner && expected.owner !== ownerOfField(element)));
        if (!shown(element) || (!expected?.proof && (answerOf(element) || changed)))
          return { error: 'FIELD_EDITED', name: name(element) };
      }
      const next = append ? `${element.isContentEditable ? element.innerText : element.value}${text}` : text;
      if (element.isContentEditable) element.textContent = next;
      else element.value = next;
      element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
      return { value: value(element) ?? '' };
    },

    // exact: only the option that is the answer as written, tidied (case, spaces, accents, punctuation), as the
    // helper model of a fill plan chooses (see browser.cjs).
    choose({ ref, option, exact = false, proof }) {
      const element = find(ref);
      if (!element) return { error: 'missing' };
      const subject = /\bfield of study\b|^major(?:\s*\*|\s*\(.*\))?$|^academic discipline$|^专业/i.test(name(element))
        || /field.?of.?study/i.test(element.id + ' ' + element.getAttribute('data-uxi-multiselect-id'));
      if (element.tagName !== 'SELECT') return { error: 'not-select', role: role(element), subject };
      if (subject) exact = true;
      if (disabled(element)) return { error: 'disabled' };
      const wanted = clean(option, 200).toLowerCase();
      const options = [...element.options];
      const tidy = text => String(text ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/['’‘`´]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
      const match = exact ? options.find(item => tidy(item.text) && tidy(item.text) === tidy(option))
        : options.find(item => clean(item.text).toLowerCase() === wanted || item.value.toLowerCase() === wanted)
        || options.find(item => clean(item.text).toLowerCase().includes(wanted));
      if (!match) return { error: 'no-option', name: name(element), options: options.slice(0, 40).map(item => clean(item.text, 80)), all: options.slice(0, 1000).map(item => clean(item.text, 80)), count: options.length };
      element.focus();
      if (proof && (!element.isConnected || !stillApproved(proof))) return { error: 'FIELD_EDITED', name: proof.label };
      element.value = match.value;
      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
      return { name: name(element), value: clean(match.text) };
    },

    reveal({ ref }) {
      const element = find(ref);
      if (!element) return { error: 'missing' };
      clickable(element).scrollIntoView({ block: 'center', behavior: 'instant' });
      return { name: name(element) };
    },

    // A search result may appear a long time after typing. A real Enter
    // sent to the current focus could now be delivered to a Submit button.
    // Dispatch only to the original, still-focused picker in one task.
    listEnter({ ref }) {
      const field = find(ref);
      if (!field || field !== focused() || !shown(field) || !typable(field) || disabled(field) || secret(field)
          || !(searchPrompt(field) || suggests(field))) return false;
      const options = { key: 'Enter', code: 'Enter', which: 13, keyCode: 13, bubbles: true, composed: true, cancelable: true };
      const block = event => { event.preventDefault(); event.stopImmediatePropagation(); };
      const view = field.ownerDocument.defaultView;
      view.addEventListener('submit', block, true);
      try {
        field.dispatchEvent(new KeyboardEvent('keydown', options));
        if (field.isConnected && field === focused()) field.dispatchEvent(new KeyboardEvent('keyup', options));
        return true;
      } finally { view.removeEventListener('submit', block, true); }
    },

    // Whether a key press on the focused element could submit something.
    keyRisk({ key, review = false }) {
      const element = focused();
      if (!element) return { risky: false, name: '' };
      const buttonLike = ['button', 'link', 'menuitem'].includes(role(element));
      const field = element.tagName === 'INPUT' && editable(element);
      const risk = (key === 'Enter' || key === 'Space') && buttonLike ? risky(element) : key === 'Enter' && field ? heavyForm(element.form) : false;
      const result = { risky: risk, name: name(element) };
      // A typed Enter can activate Save or Back. Tracking needs the actual
      // submitter even when the application guard is off.
      if (!review && !(field && key === 'Enter' && element.form)) return result;
      result.ref = refFor(element);
      const kind = role(element);
      const native = element.tagName === 'INPUT';
      if (['checkbox', 'radio', 'switch'].includes(kind) && (key === 'Space' || !native)) {
        const checked = element.checked || element.getAttribute('aria-checked') === 'true';
        if (kind !== 'radio' || !checked) result.choice = { checked: !checked };
      } else if (element.getAttribute('aria-expanded') === 'true' && element.hasAttribute('aria-activedescendant')) {
        const row = element.getRootNode().getElementById(element.getAttribute('aria-activedescendant'));
        if (row && role(row) === 'option') result.choice = { value: name(row) || textOf(row) };
      } else if (kind === 'option' || (element.tagName === 'SELECT' && element.matches(':open'))) {
        result.choice = null; // The highlighted native row cannot be read reliably.
      } else if (field && key === 'Enter' && element.form) {
        const submit = [...element.form.elements].find(e => ['submit', 'image'].includes(e.type));
        if (submit && !disabled(submit)) result.submit = { ref: refFor(submit), name: name(submit) };
        else if (!submit) result.implicit = true;
      }
      return result;
    },

    // 上传按钮: the places of the page a file is given to without a file field (see uploadButton and dropZones).
    // Each has the button to press (ref, name) and the box to drop on (zone), whichever there is, and the words of
    // its part of the form (about), which say what the file is.
    framePath({ ref }) {
      const node = find(ref);
      if (!node || !shown(node)) return null;
      let frame = node.ownerDocument.defaultView;
      const indices = [];
      while (frame !== window) {
        const parent = frame.parent;
        if (parent === frame || !frame.frameElement || indices.length >= 8) return null;
        let index = 0;
        while (index < parent.frames.length && parent.frames[index] !== frame) index++;
        if (index >= parent.frames.length) return null;
        indices.unshift(index);
        frame = parent;
      }
      return indices;
    },
    uploaders() {
      const { found } = roots();
      const buttons = controls(found).filter(uploadButton).slice(0, 12);
      const zones = dropZones(found).slice(0, 12);
      const all = [...buttons, ...zones];
      const spots = [];
      const used = new Set();
      for (const button of buttons) {
        const group = uploadGroup(button, buttons);
        const zone = zones.find(item => !used.has(item) && (within(group, item) || within(item, button))) || null;
        if (zone) used.add(zone);
        spots.push({ ref: refFor(button), name: name(button), about: clean(wholeText(zone && !within(group, zone) ? zone : group), 300), ...(zone ? { zone: refFor(zone) } : {}) });
      }
      for (const zone of zones) {
        if (used.has(zone)) continue;
        spots.push({ ref: null, name: clean(wholeText(zone), 120), about: clean(wholeText(uploadGroup(zone, all)), 300), zone: refFor(zone) });
      }
      return spots;
    },
    // Drops files on a box of the page, as from a folder of the computer. taken: the page said it takes what is
    // dropped there (it answered the drop itself, instead of leaving it to the browser).
    dropFile({ ref, files = [] }) {
      const element = find(ref);
      if (!element) return { error: 'missing' };
      try {
        const transfer = new DataTransfer();
        for (const item of files) transfer.items.add(new File([bytesOf(item.data)], item.name, { type: item.mime, lastModified: Date.now() }));
        const rect = element.getBoundingClientRect();
        const at = { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
        const send = type => {
          const event = new DragEvent(type, { bubbles: true, cancelable: true, composed: true, dataTransfer: transfer, ...at });
          element.dispatchEvent(event);
          return event.defaultPrevented;
        };
        send('dragenter');
        const over = send('dragover');
        const dropped = send('drop');
        send('dragleave');
        return { taken: dropped, over };
      } catch (error) { return { error: String(error?.message || error).slice(0, 200) }; }
    },
    // Whether the page shows a file's name (a form that has taken a file says which).
    fileShown({ names = [], kind = '', ref, size }) {
      const { found } = roots();
      const lower = s => String(s ?? '').normalize('NFC').toLowerCase();
      const text = lower(pageText(found));
      const own = ref && find(ref);
      const controls = own?.type === 'file' ? [own] : found.flatMap(root => [...root.querySelectorAll('input[type="file"]')]);
      const files = controls.flatMap(input => [...(input.files || [])]);
      const visible = names.filter(Boolean).some(fileName => {
        const whole = lower(fileName);
        const stem = whole.replace(/\.[a-z0-9]+$/, '');
        if (files.some(f => lower(f.name) === whole && (size == null || f.size === size))) return true;
        // A long upload name may be shortened in the middle or at the end.
        // Match both visible fragments, never just the extension.
        return text.split('\n').some(line => {
          if (/previously selected|previous upload|之前选择|上次上传/.test(line)) return false;
          if (line.includes(whole) || (stem.length >= 8 && line.includes(stem) && !line.includes(stem + '.'))) return true;
          if (line.trim() === stem && !/^(?:resume|résumé|cv|transcript|cover letter|简历|成绩单|求职信)$/.test(stem)) return true;
          const pieces = line.split(/\s*(?:…|\.{3})\s*/);
          if (pieces.length !== 2) return false;
          const [start, end] = pieces;
          const at = start.lastIndexOf(whole.slice(0, 5));
          if (at < 0) return false;
          const prefix = start.slice(at);
          const suffix = end.split(/\s/, 1)[0];
          return whole.startsWith(prefix) && (!end || whole.endsWith(suffix) || stem.endsWith(suffix)
            || end.startsWith(whole.slice(-Math.min(8, whole.length - prefix.length))));
        });
      });
      if (!kind) return { shown: visible };
      const type = {resume:/résumé|resume|\bcv\b|简历/i,transcript:/transcript|成绩单/i,coverLetter:/cover.?letter|求职信/i}[kind];
      const failed = /failed|invalid|rejected|unsupported|too (?:large|big)|not (?:allowed|accepted|supported)|could not (?:upload|attach)|上传失败|文件过大|不支持|格式错误/i;
      const matches = line => failed.test(line) && (names.some(n => lower(line).includes(lower(n))) || type?.test(line));
      const linkedError = own && (own.getAttribute('aria-describedby') || '').split(/\s+/)
        .map(id => own.getRootNode().getElementById?.(id)).some(node => node && shown(node) && failed.test(node.innerText));
      const error = !!linkedError || text.split('\n').some(matches);
      return { shown: visible, error };
    },

    // 来源菜单 (see menuList and giveFile). menuBefore: just before the button is pressed, what is on show; a menu
    // it opened before is found without pressing it again (that would shut it): the box it names, or the one open.
    menuBefore({ ref }) {
      const button = find(ref);
      if (!button) return { error: 'missing' };
      const found = ownRoots(button);
      const said = button.getAttribute('aria-expanded');
      menu = { button, shown: controls(found), came: [], box: null };
      const expanded = said === 'true' ? true : said === 'false' ? false : null;
      if (expanded) {
        const box = namedBox(button) || openBox(button, found);
        if (box) {
          menu.box = box;
          menu.came = controls([box]);
          return { expanded, open: menuList(menu.came, button) };
        }
      }
      return { expanded };
    },
    // After the press: what came on show (in the box the button names, if it names one), and whether something
    // only went away (a menu that was open and is now shut).
    menuAfter() {
      const button = menu?.button;
      if (!button?.isConnected) return { error: 'missing' };
      const now = controls(ownRoots(button));
      const box = namedBox(button) || (menu.box?.isConnected ? menu.box : null);
      const was = new Set(menu.shown);
      menu.box = box;
      menu.came = box ? now.filter(element => within(box, element)) : now.filter(element => !was.has(element));
      const went = menu.shown.some(element => !element.isConnected || !shown(element));
      return { went, ...menuList(menu.came, button) };
    },
    // Whether what the press brought is still open; whether the focus is in it (Escape is heard there only); how
    // the button says it stands.
    menuState() {
      if (!menu) return { open: false };
      const things = menu.came.filter(element => !fileField(element));
      const open = Boolean(menu.box && menu.box.isConnected && visible(menu.box)) || things.some(element => element.isConnected && shown(element));
      const focus = focused();
      const inside = Boolean(focus) && (menu.box ? within(menu.box, focus) : things.some(element => within(element, focus)));
      const said = menu.button?.isConnected ? menu.button.getAttribute('aria-expanded') : null;
      return { open, inside, expanded: said === 'true' ? true : said === 'false' ? false : null };
    },
    // Marks the file field that came (or takes the mark off), for the debugger to find it by: it cannot be handed
    // an element from here.
    menuField({ ref, mark = '' }) {
      for (const marked of document.querySelectorAll('[data-dayjob-hand]')) marked.removeAttribute('data-dayjob-hand');
      if (!mark) return { marked: false };
      const element = find(ref);
      if (!element || !fileField(element) || element.disabled || !menu?.came.includes(element)) return { error: 'missing' };
      element.setAttribute('data-dayjob-hand', String(mark).slice(0, 40));
      return { marked: true };
    },
    // 跑腿的核对: what the form on show holds, field by field, for Dayjob to compare with a fill plan
    // (server/assistant/fill-plan.mjs): each field's ref, label, kind (text | choice | check | radio | file | secret),
    // what it holds (value, or checked; the files a file field holds), its question (group) and whether it is
    // required. A password, card or code field never says what it holds, only whether it holds something.
    // names: file names to look for; shown says for each whether the page shows it.
    values({ names = [] } = {}) {
      const { found } = roots();
      const kindOf = element => {
        if (secret(element)) return 'secret';
        if (element.tagName === 'INPUT' && element.type === 'file') return 'file';
        const said = role(element);
        if (said === 'radio' || said === 'menuitemradio') return 'radio';
        if (said === 'checkbox' || said === 'switch' || said === 'menuitemcheckbox') return 'check';
        if (element.tagName === 'SELECT' || opensList(element) || suggests(element) || searchPrompt(element)) return 'choice';
        return editable(element) ? 'text' : null;
      };
      const fields = [];
      for (const element of controls(found)) {
        const kind = kindOf(element);
        if (!kind || pill(element)) continue;
        const item = { ref: refFor(element), label: name(element), kind };
        if (kind === 'check' || kind === 'radio') {
          item.checked = choice(element) ? element.checked : element.getAttribute('aria-checked') === 'true';
          const group = question(element);
          if (group && group !== item.label) item.group = group;
          describeChoices(element, item);
        } else if (kind === 'secret') item.filled = Boolean(element.value);
        else if (kind === 'file') item.files = [...(element.files || [])].map(file => clean(file.name, 120));
        else {
          const now = kind === 'text' ? answerOf(element) : value(element);
          if (now) item.value = now.slice(0, 5001);
          if (now && invalidAnswer(element)) item.invalid = true;
          if (now?.length > 5000) item.overflow = true;
        }
        if (element.required || element.getAttribute('aria-required') === 'true') item.required = true;
        fields.push(item);
        if (fields.length >= 300) break;
      }
      const shown = {};
      for (const fileName of names.slice(0, 24)) shown[fileName] = globalThis.dayjobPage.fileShown({ names: [fileName] }).shown;
      return { fields, shown };
    },

    position() {
      const scroller = document.scrollingElement || document.documentElement;
      return { scrollY: Math.round(scroller.scrollTop), scrollHeight: scroller.scrollHeight, viewportHeight: window.innerHeight };
    },

    // 看页面: before a picture of the page is taken, every password, one-time-code and card field (secret) is
    // painted over, so that its value is not in the picture; on: false takes the paint off again. The style the
    // field had is kept on the field itself, so that a frame veiled twice (from the page and on its own) comes
    // back as it was. -> { veiled: how many fields }
    veil({ on = true } = {}) {
      const KEY = 'data-dayjob-veil';
      const PAINT = { color: 'transparent', '-webkit-text-fill-color': 'transparent', '-webkit-text-security': 'disc', 'text-shadow': 'none', 'caret-color': 'transparent',
        background: '#8a8f98', 'background-image': 'none' };
      let count = 0;
      for (const root of roots().found) {
        if (!on) {
          for (const element of root.querySelectorAll(`[${KEY}]`)) {
            let was = null;
            try { was = JSON.parse(element.getAttribute(KEY)); } catch { /* a mark the page changed: the paint goes with the style */ }
            if (typeof was === 'string') element.setAttribute('style', was); else element.removeAttribute('style');
            element.removeAttribute(KEY);
          }
          continue;
        }
        for (const element of root.querySelectorAll('input, textarea, [contenteditable=""], [contenteditable="true"], [role="textbox"]')) {
          if (!secret(element)) continue;
          count += 1;
          if (!element.hasAttribute(KEY)) element.setAttribute(KEY, JSON.stringify(element.getAttribute('style')));
          for (const [property, value] of Object.entries(PAINT)) element.style.setProperty(property, value, 'important');
        }
      }
      return { veiled: count };
    },

    // 读岗位: where a link in a list of jobs leads (the link itself, the one around it, or the one inside it).
    link({ ref }) {
      const element = find(ref);
      if (!element) return { error: 'missing' };
      const anchor = element.closest('a[href]') || element.querySelector('a[href]');
      return anchor && /^https?:/i.test(anchor.href) ? { url: anchor.href } : { error: 'no-link', role: role(element), name: name(element) };
    },
    // What a job's own page says about the job, for Dayjob to keep (extract), and whether the page is asking to
    // sign in instead of showing it.
    job() {
      const seen = this.extract();
      const gate = Boolean([...document.querySelectorAll('input[type="password"]')].some(shown));
      const challenge = [...document.querySelectorAll('iframe[src*="captcha" i], iframe[src*="challenges.cloudflare.com" i], input[autocomplete="one-time-code"]')].some(shown);
      return { ...seen, gate, ...(challenge ? { challenge: true } : {}) };
    },

    // What a Handshake job page shows, for handshake.cjs to take the job out of: the page's text, the links that
    // say who the employer is (/e/<id>) and which job this is (/jobs/<id>) with whether each stands above the
    // description, the sections after the description, and whether the description is folded.
    handshake() {
      const { main, heads, head, sections, fold } = handshakeParts();
      const id = /^\/(?:stu\/)?(?:jobs|job-search|postings)\/(\d+)/.exec(location.pathname)?.[1] || '';
      const above = node => !head || Boolean(head.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING);
      const marks = [];
      for (const link of main.querySelectorAll('a[href]')) {
        if (marks.length >= 200) break;
        let to;
        try { to = new URL(link.href); } catch { continue; }
        if (to.origin !== location.origin || !shown(link)) continue;
        const employer = /^\/e\/(\d+)/.exec(to.pathname)?.[1];
        if (employer) marks.push({ kind: 'employer', id: employer, text: clean(link.innerText, 160) || clean(name(link), 160), before: above(link) });
        else if (id && new RegExp(`^/(?:stu/)?jobs/${id}/?$`).test(to.pathname) && above(link)) marks.push({ kind: 'title', text: clean(link.innerText, 240) });
      }
      return { url: location.href, docTitle: clean(document.title, 400), id, text: pageText([main]).slice(0, 150000), marks,
        peers: sections.map(node => clean(node.innerText, 120)).filter(Boolean).slice(0, 20),
        heading: clean(heads.find(node => node.tagName === 'H1')?.innerText || '', 240), described: Boolean(head),
        expander: fold ? (fold.open ? 'open' : 'closed') : 'none',
        gate: Boolean([...document.querySelectorAll('input[type="password"]')].some(shown)) };
    },
    // Opens the folded description. A press the page's own script hears as a click; hard: as the mouse going down
    // and up on it, for a page that listens to that instead (never both, or it would fold again).
    handshakeMore({ hard = false } = {}) {
      const { fold } = handshakeParts();
      if (!fold || fold.open) return { pressed: false };
      if (!hard) fold.node.click();
      else for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
        fold.node.dispatchEvent(new (type.startsWith('pointer') ? PointerEvent : MouseEvent)(type, { bubbles: true, cancelable: true, composed: true, view: window, button: 0 }));
      }
      return { pressed: true };
    },

    // 工作已不在 (server/assistant/gone.mjs): what the top of the page says (its headings, alerts and status lines, and
    // the main text up to where the description begins, at most 1500 characters of it), whether an enabled control on
    // it applies, and whether it asks for a password. Never the description below: it may say anything.
    headline() {
      const main = document.querySelector('main, [role="main"], article') || document.body;
      const lines = [];
      for (const node of document.querySelectorAll('h1, h2, h3, [role="alert"], [role="status"], [aria-live="assertive"], [aria-live="polite"]')) {
        if (lines.length >= 30) break;
        if (!shown(node)) continue;
        const text = clean(node.innerText, 300);
        if (text && !lines.includes(text)) lines.push(text);
      }
      let top = String(main?.innerText || '').slice(0, 1500);
      const description = /(^|\n)\s*(job description|description|about (the|this) (job|role|position)|responsibilities|what you('ll| will) do|职位描述|岗位职责|工作职责|职位详情)\s*(\n|$)/i.exec(top);
      if (description) top = top.slice(0, description.index);
      const APPLY = /\bapply\b|申请|投递/i;
      const NOT_APPLY = /\bapplied\b|how to apply|\bclosed\b|已关闭|已截止|已申请|已投递/i;
      const applyOpen = [...document.querySelectorAll('button, a[href], [role="button"], input[type="submit"], input[type="button"]')].slice(0, 2000).some(element => {
        const label = clean(name(element), 80);
        return Boolean(label) && APPLY.test(label) && !NOT_APPLY.test(label) && !element.disabled && element.getAttribute('aria-disabled') !== 'true' && shown(element);
      });
      const gate = [...document.querySelectorAll('input')].some(el => shown(el) && secret(el) &&
        (el.type === 'password' || hints(el).includes('one-time-code') || codeBox(el)));
      return { headline: [...lines, top].join('\n').slice(0, 6000), applyOpen, gate };
    },

    // What the "Add to Dayjob" button saves.
    extract() {
      const job = jobPosting();
      const meta = selector => clean(document.querySelector(selector)?.content || '', 240);
      const main = document.querySelector('main, [role="main"], article') || document.body;
      return {
        url: location.href,
        title: job?.title || clean(document.querySelector('h1')?.innerText || meta('meta[property="og:title"]') || document.title, 240),
        company: job?.company || meta('meta[property="og:site_name"]'),
        location: job?.location || '', remote: job?.remote || false,
        datePosted: job?.datePosted || null, employmentType: job?.employmentType || [],
        description: (job?.description || pageText([main])).slice(0, 100000),
        structured: Boolean(job),
      };
    },
  });
}

const source = `(${install.toString()})(${HIDDEN_SOURCE}, ${PICK_SOURCE}, ${OVERLAYS_SOURCE}, ${SHADOW_SOURCE}, ${CODE_SOURCE}, ${DATE_SOURCE}, ${INVENTORY_SOURCE}, (() => { ${questionKey} ${sameOptions} return ${matchesProof}; })()`;
exports.PAGE_SOURCE = source + ')';
exports.pageInFrame = prefix => source + ', ' + JSON.stringify(prefix) + ')';
