// 邮箱验证码: the box a site shows for a code it sent (a "verification code", a "one-time code"), as one box or as a
// row of boxes that take one character each. Shared by the vault's side of the page (login.cjs: which box, and
// putting the code in) and the browser's reading of the page (browser-page.cjs: such a box is a secret field,
// never typed into by a model, its value never read out, painted over in a picture).
//
// installCode() runs inside the page, and also in Node for the unit tests: the rule itself works on plain
// descriptions of the boxes (rowOf, runsOf, madeForOne, oneBox); find() describes the page's boxes and applies it.
function installCode() {
  const clean = (value, max = 400) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  // Words that say a code: "verify" alone does not ("Verify email address" is a box for the address again). A box
  // that only says "code" counts when what stands around it is about verifying; a postal, country or promo code
  // never does.
  const CODE_SURE = /\botp\b|one[- ]?time|\b2fa\b|\bmfa\b|pass ?code|(verif\w*|security|auth\w*|confirmation|access|login|sign[- ]?in|e-?mail) code|验证码|校验码|动态码|确认码/i;
  const CODE_PLAIN = /\bcode\b|\bpin\b/i;
  // "Code" or "PIN" counts only when it is not another kind of code: the word right before it is missing, a filler,
  // or a kind of code a site sends. "Job code", "Program code", "Employer code", "School code" never count,
  // whatever stands near them.
  const BEFORE_CODE = /^(the|a|an|your|this|that|my|enter|type|input|new|digit|digits|character|characters|numeric|\d+-?digits?|\d+|verification|validation|verify|security|secure|auth\w*|confirmation|confirm|access|login|log-?in|sign-?in|e-?mail|mail|sms|text|activation|activate|registration|reset|recovery|temporary|one-?time|otp|2fa|mfa|passcode|this-?time|six|four|five|seven|eight)$/i;
  // keys: a box's name and id, where whatever joins two words ("program.code", "program:code") still makes the
  // word before "code" name it.
  function plainCode(text, { keys = false } = {}) {
    for (const match of String(text || '').matchAll(/\b(code|pin)\b/gi)) {
      const head = String(text).slice(0, match.index);
      const before = /([\p{L}\d][\p{L}\d-]*)[^\p{L}\d]*$/u.exec(head.trimEnd());
      if (!before || BEFORE_CODE.test(before[1])) return true;
      // In words, a word before a stop and a space ("We sent you an email. Code") does not name it.
      if (!keys && /[.:;!?|]\s+$/.test(head)) return true;
    }
    return false;
  }
  const CODE_OTHER = /zip|postal|post ?code|country|area|dial|promo|coupon|voucher|discount|referr|invit|邮编|邮政|区号|优惠|邀请|推荐/i;
  const CODE_ABOUT = /verif|one[- ]?time|confirm your|we('ve| have)? (just )?(sent|e-?mailed)|sent (you )?(a|an|the)|check your (e-?mail|inbox)|enter the code|验证|已发送|发送到|查收/i;
  // One box whose own words say it is for something else (an address, a password, a name, a phone number), unless
  // they also say code ("Email verification code").
  const ONE_OTHER = /e-?mail|password|\bname\b|phone|mobile|address|street|\bcity\b|邮箱|密码|姓名|名字|电话|手机|地址/i;
  // Words near a box or a row that say a code was sent or is to be verified. Unlike CODE_ABOUT (the page as a whole),
  // a bare "verify" does not count here: "Please verify the hours ...", "I verify that the above is true".
  // 邮件里的验证链接: the page's words say a mail with a link was sent (to confirm the address, activate the account,
  // go on). A bare "verify" does not count ("Please verify the hours", a box "Verify email address").
  const LINK_SENT = new RegExp([
    'check your (e-?mail|inbox|mailbox|mail)(?! ?(address|is|was|for typos))',
    // We sent / we've emailed you a mail or a link (a past sending: never "we will send").
    "we('ve| have)? (just )?(sent|e-?mailed) (you )?(an? |the )?((activation|verification|confirmation) )?(e-?mail|link|message)",
    'sent (you )?(an? |the )?(e-?mail|link|message)( with a link)? to',
    // An email has been sent to you; your activation link was sent; a confirmation email is on its way.
    '(e-?mail|link) (has|have|was|were) (just )?(been )?sent',
    '(e-?mail|link) (is|are) on (its|their) way',
    "(open|click|follow|check) the (e-?mail|link|message) we('ve| have)? (just )?sent",
    '(verify|confirm) your (e-?mail( address)?|account) (by|via|with|using) (clicking|the|a)',
    'confirm your e-?mail( address)? to (continue|finish|activate|complete|proceed)',
    'activate your account',
    'click (on )?the (link|button) in (the|that|your) (e-?mail|message)',
    '查收', '激活(你的|您的)?(账户|账号)', '点击(邮件中的|邮件里的)链接',
    '(验证|激活|确认)(邮件|链接)已(经)?(发送|发出)', '已(经)?(向|给)?.{0,12}(发送|发出).{0,8}(邮件|链接)',
  ].join('|'), 'i');
  const SENT_NEAR = /verification|verify (your|it'?s you|it is you|this|that it'?s)|one[- ]?time|confirm your|we('ve| have)? (just )?(sent|e-?mailed)|sent (you )?(a|an|the)|check your (e-?mail|inbox)|enter the code|验证码|已发送|发送到|查收/i;
  // Near words that say a code: a word that says it for sure, or "code" with words about sending or verifying it.
  const saysCode = words => CODE_SURE.test(words) || (plainCode(words) && SENT_NEAR.test(words));
  // A box a site marked one-time-code by mistake: its words name a profile, a link, a name, an address or a password
  // (and say nothing about a code being sent or its digits: "Enter the 6 digits we sent to your email address").
  const HINT_OTHER = /profile|link|\burl\b|website|portfolio|github|linkedin|\bname\b|address|password/i;
  const misHinted = said => HINT_OTHER.test(said || '') && !SENT_NEAR.test(said || '') && !/\bdigits?\b/i.test(said || '');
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
  // Made for one character: it says so by its maxlength, or by words or names that count it (then it may be wider:
  // room for up to twelve, a third of an ordinary text box), or by having room for no more than a character or two
  // (beside others of the same width: see runsOf). A box that takes more than one character by its maxlength never
  // is one (a card number in boxes of four).
  const counts = box => COUNTS_SAID.test(box.said || '') || COUNTS_KEYS.test(clean(box.keys || '').split(' ').filter(Boolean).pop() || '');
  const narrow = box => box.chars > 0 && box.chars < 4;
  function madeForOne(box) {
    if (limited(box) && box.maxLength > 1) return false;
    if (box.maxLength === 1) return true;
    return (counts(box) && box.chars > 0 && box.chars <= 12) || narrow(box);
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
  // What a box of a row says with its counting taken out ("Enter verification code digit 2 of six." and "... digit 5
  // of six." say the same; "Mon" and "Tue" do not).
  const COUNT_WORDS = /\d+|\b(one|two|three|four|five|six|seven|eight|first|second|third|fourth|fifth|sixth|seventh|eighth|last)\b|第|位|个/gi;
  const plain = box => clean(String(box.said || '').toLowerCase().replace(COUNT_WORDS, ' ').replace(/[^\p{L}\s]/gu, ' '));
  // The words are worked out only when asked for (aroundWords may be a function): a page of many boxes reads fast.
  const wordsOf = words => (typeof words === 'function' ? words() : words) || '';
  // Whether a run is the row for a code: four to eight boxes, each made for one character and for nothing else,
  // all saying the same or nothing, where the words about a code are on the boxes themselves or stand near the row
  // (aroundWords: see nearWords; not anywhere on the page or in its form).
  function rowOf(run, aroundWords = '') {
    if (!Array.isArray(run) || run.length < 4 || run.length > 8) return false;
    if (!run.every(madeForOne)) return false;
    if (run.some(box => ROW_OTHER.test(`${box.said || ''} ${box.keys || ''}`))) return false;
    if (new Set(run.map(plain).filter(Boolean)).size > 1) return false;
    // Boxes that say "code" themselves are a code's; boxes that say nothing of one need near words that say code
    // ("verify" alone is never enough).
    const own = run.map(box => box.said || '').join(' ');
    if (CODE_SURE.test(own) || run.some(box => plainCode(box.said))) return true;
    return saysCode(`${own} ${wordsOf(aroundWords)}`);
  }
  // Whether a box (not one of a row) is the one box for a code. box.code: its autocomplete says one-time-code;
  // box.email: a box for an email address.
  function oneBox(box, aroundWords = '') {
    if (box.email || madeForOne(box)) return false;
    const says = `${box.keys || ''} ${box.said || ''}`;
    // A one-time-code hint always counts here (browser-page.cjs sets it aside for "secret").
    if (box.code) return true;
    if (ONE_OTHER.test(box.said || '') && !CODE_SURE.test(box.said || '') && !plainCode(box.said)) return false;
    if (CODE_OTHER.test(says)) return false;
    // "Code" or "PIN" alone needs near words about sending or verifying it (aroundWords: see nearWords).
    return CODE_SURE.test(says) || ((plainCode(box.said) || plainCode(box.keys, { keys: true })) && SENT_NEAR.test(`${box.said || ''} ${wordsOf(aroundWords)}`));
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
      keys: clean(`${input.name || ''} ${input.id || ''}`, 200).replace(/\b(verification|confirmation|authentication|activation|oneTime)[_-]?Code\b/gi, '$1 code'),
      maxLength: input.maxLength, left: rect.left, top: rect.top, width: rect.width, height: rect.height,
      chars: Math.max(0, inner) / (font * 0.55),
      code: /one-time-code/.test(input.autocomplete || ''), email: input.type === 'email',
    };
  }
  const TYPED = 'input:not([type]), input[type="text"], input[type="tel"], input[type="number"], input[type="email"], input[type="search"], input[type="password"], input[type="url"], select, textarea';
  // The nearest holder of all the boxes of a run.
  function holderOf(inputs, upOf) {
    for (let box = upOf(inputs[0]), depth = 0; box && depth < 40; box = upOf(box), depth += 1) if (inputs.every(input => box.contains?.(input))) return box;
    return null;
  }
  // Nothing else to type in it (a row of boxes stands alone).
  function alone(holder, inputs, usable) {
    return Boolean(holder) && [...holder.querySelectorAll(TYPED)].every(field => inputs.includes(field) || !usable(field));
  }
  // The words near a row: its holder's own text and what stands just before it (up to three elements before the
  // holder and before each of the four holders around it, about 300 characters in all, nearest first). Words after
  // the row ("I verify that the above is true" under a table of boxes) or elsewhere in the form do not count.
  const QUIET = /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/;
  const textOf = node => (QUIET.test(node.tagName || '') ? '' : clean(node.innerText ?? node.textContent, 300));
  const nearOf = (input, upOf) => nearWords(upOf(input) || input, upOf);
  function nearWords(holder, upOf) {
    const parts = [textOf(holder)];
    let size = parts[0].length;
    for (let node = holder, depth = 0; node && depth < 5 && size < 300; node = upOf(node), depth += 1) {
      for (let before = node.previousElementSibling, count = 0; before && count < 3 && size < 300; before = before.previousElementSibling, count += 1) {
        const text = textOf(before);
        if (text) { parts.push(text); size += text.length; }
      }
    }
    return parts.join(' ');
  }
  // The code's box or row on the page, or null. inputs: the boxes a code could be typed in, in the page's order
  // (usable ones only); upOf: the box around a node, through shadow roots; usable(field): whether a field is there
  // to be typed in; hints: false sets one-time-code hints aside (browser-page.cjs, for "secret").
  function find(inputs, { upOf, usable, hints = true }) {
    const described = inputs.map(input => ({ input, ...describe(input) }));
    const byDocument = new Map();
    for (const box of described) {
      const list = byDocument.get(box.input.ownerDocument) || [];
      list.push(box);
      byDocument.set(box.input.ownerDocument, list);
    }
    const runs = [...byDocument.values()].flatMap(list => runsOf(list.filter(box => !box.email)));
    for (const run of runs) {
      if (run.length < 4 || run.length > 8) continue;
      const boxes = run.map(box => box.input);
      const holder = holderOf(boxes, upOf);
      if (alone(holder, boxes, usable) && rowOf(run, () => nearWords(holder, upOf))) return { kind: 'row', boxes };
    }
    // One of several alike on a line is never the one box. The words near a box are asked only of one that says
    // "code" (around, the words of its whole form, is not used for this: see nearWords).
    const inRows = new Set(runs.filter(run => run.length >= 3).flat().map(box => box.input));
    // A box that is the code's by its words comes first; a box by its one-time-code hint alone only when none is, and
    // not one whose words name something else (a box for a profile link a site marked one-time-code).
    const free = described.filter(box => !inRows.has(box.input));
    const near = box => () => nearOf(box.input, upOf);
    const one = free.find(box => oneBox({ ...box, code: false }, near(box)))
      || (hints ? free.find(box => box.code && !misHinted(box.said) && oneBox(box, near(box))) : null);
    return one ? { kind: 'one', boxes: [one.input] } : null;
  }

  return { CODE_SURE, CODE_PLAIN, plainCode, misHinted, CODE_OTHER, CODE_ABOUT, SENT_NEAR, LINK_SENT, ONE_OTHER, BY_MAIL, BY_OTHER, madeForOne, runsOf, rowOf, oneBox, describe, nearOf, find };
}

module.exports = { installCode, CODE_SOURCE: installCode.toString() };
