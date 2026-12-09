// 邮箱验证码: the box a site shows for a code it sent (a "verification code", a "one-time code"), as one box or as a
// row of boxes that take one character each. Shared by the vault's side of the page (login.cjs: which box, and
// putting the code in) and the browser's reading of the page (browser-page.cjs: such a box is a secret field,
// never typed into by a model, its value never read out, painted over in a picture).
//
// installCode() runs inside the page, and also in Node for the unit tests: the rule itself works on plain
// descriptions of the boxes (rowOf, runsOf, madeForOne, oneBox); find() describes the page's boxes and applies it.
function installCode() {
  const clean = (value, max = 400) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  // A box that only says "code" counts when what stands around it is about verifying; a postal, country or promo
  // code never does.
  const CODE_SURE = /\botp\b|one[- ]?time|verif|\b2fa\b|\bmfa\b|pass ?code|(security|auth\w*|confirmation|access|login|sign[- ]?in|e-?mail) code|验证码|校验码|动态码|确认码/i;
  const CODE_PLAIN = /\bcode\b|\bpin\b/i;
  const CODE_OTHER = /zip|postal|post ?code|country|area|dial|promo|coupon|voucher|discount|referr|invit|邮编|邮政|区号|优惠|邀请|推荐/i;
  const CODE_ABOUT = /verif|one[- ]?time|confirm your|we('ve| have)? (just )?(sent|e-?mailed)|sent (you )?(a|an|the)|check your (e-?mail|inbox)|enter the code|验证|已发送|发送到|查收/i;
  const BY_MAIL = /e-?mail|inbox|邮箱|邮件/i;
  const BY_OTHER = /\bsms\b|text message|texted|\bphone\b|\bmobile\b|authenticator|auth\w* app|短信|手机|验证器/i;
  // A box of a row says what else it is for: a date, a phone number, a card. Its own words only (the page around
  // a code may well speak of the phone the code went to).
  const ROW_OTHER = new RegExp(`${CODE_OTHER.source}|\\b(phone|tel|telephone|mobile|birth|dob|date|day|month|year|yyyy|mm|dd|card|cvv|cvc|expir\\w*|ssn|social)\\b|电话|手机|生日|日期|年|月|日|卡号`, 'i');
  // What counts the boxes of a row, in their own words ("Enter verification code digit 2 of six.", "Character 3")
  // or in their names in code (otp-0 to otp-5, code[3], digit2).
  const COUNTS_SAID = /\bdigit\b|\bcharacter\b|\bchar\b|\b\d+\s*(of|\/)\s*(\d+|four|five|six|seven|eight)\b|第\s*\d+\s*(位|个)/i;
  const COUNTS_KEYS = /(^|[^a-z0-9])(otp|code|pin|digit|char|verif\w*|vc|token|input)?[-_[]?\d{1,2}\]?$/i;

  // ---------- the rule, on descriptions ----------
  // A box: { said: its words (aria-label, aria-labelledby, label, title, placeholder), keys: its name and id,
  // maxLength (as the element gives it; -1 or 524288 for none), left, top, width, height, chars: how many
  // characters it has room for (its inner width by its font) }.
  const limited = box => box.maxLength > 0 && box.maxLength < 1000;
  // Made for one character: it says so by its maxlength, or by words or names that count it, or by having room
  // for no more than a character or two (beside others of the same width: see runsOf). A box that takes more than
  // one character by its maxlength never is one (a card number in boxes of four).
  const counts = box => COUNTS_SAID.test(box.said || '') || COUNTS_KEYS.test(clean(box.keys || '').split(' ').filter(Boolean).pop() || '');
  const narrow = box => box.chars > 0 && box.chars < 4;
  function madeForOne(box) {
    if (limited(box) && box.maxLength > 1) return false;
    if (box.maxLength === 1) return true;
    return (counts(box) && box.chars > 0 && box.chars <= 6) || narrow(box);
  }
  const near = (a, b, least, part) => Math.abs(a - b) <= Math.max(least, part * Math.max(a, b));
  const alike = (a, b) => near(a.width, b.width, 3, 0.15) && near(a.height, b.height, 3, 0.15);
  // The next box of a row: to the right of the one before on its line, not far off; or, where the row is wider
  // than the page, the first on the next line.
  function follows(before, box) {
    const line = Math.abs(box.top - before.top) <= Math.max(4, before.height * 0.25);
    const gap = box.left - (before.left + before.width);
    if (line) return gap >= -2 && gap <= Math.max(24, before.width * 1.5);
    return box.top >= before.top + before.height * 0.8 && box.left < before.left;
  }
  // Boxes alike in size that follow each other, in the page's order: each a run.
  function runsOf(boxes) {
    const runs = [];
    let run = [];
    for (const box of boxes) {
      const last = run[run.length - 1];
      if (last && alike(last, box) && follows(last, box)) run.push(box);
      else { if (run.length) runs.push(run); run = [box]; }
    }
    if (run.length) runs.push(run);
    return runs;
  }
  // Whether a run is the row for a code: four to eight boxes, each made for one character and for nothing else,
  // where the words about a code stand around them or on the boxes themselves.
  function rowOf(run, aroundWords = '') {
    if (!Array.isArray(run) || run.length < 4 || run.length > 8) return false;
    if (!run.every(madeForOne)) return false;
    if (run.some(box => ROW_OTHER.test(`${box.said || ''} ${box.keys || ''}`))) return false;
    const own = run.map(box => box.said || '').join(' ');
    return CODE_SURE.test(aroundWords) || CODE_ABOUT.test(aroundWords) || CODE_SURE.test(own) || CODE_ABOUT.test(own);
  }
  // Whether a box (not one of a row) is the one box for a code. box.code: its autocomplete says one-time-code;
  // box.email: a box for an email address.
  function oneBox(box, aroundWords = '') {
    if (box.email || madeForOne(box)) return false;
    const says = `${box.keys || ''} ${box.said || ''}`;
    if (box.code) return true;
    if (CODE_OTHER.test(says)) return false;
    return CODE_SURE.test(says) || (CODE_PLAIN.test(says) && CODE_ABOUT.test(aroundWords));
  }

  // ---------- on the page ----------
  const byId = (element, id) => { try { return element.getRootNode().getElementById?.(id) || element.ownerDocument.getElementById(id); } catch { return null; } };
  function describe(input) {
    const view = input.ownerDocument.defaultView;
    const style = view.getComputedStyle(input);
    const rect = input.getBoundingClientRect();
    const px = value => parseFloat(value) || 0;
    const inner = rect.width - px(style.paddingLeft) - px(style.paddingRight) - px(style.borderLeftWidth) - px(style.borderRightWidth);
    const font = px(style.fontSize) || 16;
    const labelled = (input.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map(id => byId(input, id)?.textContent || '').join(' ');
    const labels = [...(input.labels || [])].map(label => label.innerText || label.textContent || '').join(' ');
    return {
      said: clean(`${input.getAttribute('aria-label') || ''} ${labelled} ${labels} ${input.title || ''} ${input.placeholder || ''}`),
      keys: clean(`${input.name || ''} ${input.id || ''}`, 200),
      maxLength: input.maxLength, left: rect.left, top: rect.top, width: rect.width, height: rect.height,
      chars: Math.max(0, inner) / (font * 0.55),
      code: /one-time-code/.test(input.autocomplete || ''), email: input.type === 'email',
    };
  }
  const TYPED = 'input:not([type]), input[type="text"], input[type="tel"], input[type="number"], input[type="email"], input[type="search"], input[type="password"], input[type="url"], select, textarea';
  // Nothing else to type in the nearest holder of all the boxes of a run (a row of boxes stands alone).
  function alone(inputs, upOf, usable) {
    const chain = node => { const list = []; for (let box = upOf(node), depth = 0; box && depth < 40; box = upOf(box), depth += 1) list.push(box); return list; };
    const others = chain(inputs[0]);
    const holder = others.find(box => inputs.every(input => box.contains?.(input)));
    if (!holder) return false;
    return [...holder.querySelectorAll(TYPED)].every(field => inputs.includes(field) || !usable(field));
  }
  // The code's box or row on the page, or null. inputs: the boxes a code could be typed in, in the page's order
  // (usable ones only); around(box): the words of the part of the page it is in; upOf: the box around a node,
  // through shadow roots; usable(field): whether a field is there to be typed in.
  function find(inputs, { around, upOf, usable }) {
    const described = inputs.map(input => ({ input, ...describe(input) }));
    const byDocument = new Map();
    for (const box of described) {
      const list = byDocument.get(box.input.ownerDocument) || [];
      list.push(box);
      byDocument.set(box.input.ownerDocument, list);
    }
    const runs = [...byDocument.values()].flatMap(list => runsOf(list.filter(box => !box.email)));
    for (const run of runs) {
      const boxes = run.map(box => box.input);
      if (run.length >= 4 && run.length <= 8 && alone(boxes, upOf, usable) && rowOf(run, around(boxes[0]))) return { kind: 'row', boxes };
    }
    // One of several alike on a line is never the one box.
    const inRows = new Set(runs.filter(run => run.length >= 3).flat().map(box => box.input));
    const one = described.find(box => !inRows.has(box.input) && oneBox(box, around(box.input)));
    return one ? { kind: 'one', boxes: [one.input] } : null;
  }

  return { CODE_SURE, CODE_PLAIN, CODE_OTHER, CODE_ABOUT, BY_MAIL, BY_OTHER, madeForOne, runsOf, rowOf, oneBox, describe, find };
}

module.exports = { installCode, CODE_SOURCE: installCode.toString() };
