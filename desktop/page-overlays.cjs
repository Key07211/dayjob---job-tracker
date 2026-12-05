// 遮挡. What lies over the spot Dayjob is about to click, and the gentlest way to get it out of the way. This runs
// inside web pages: the page script of browser-page.cjs carries its source and calls it once, so it stands alone.
// The words it goes by need no page, so the tests call it outside one too.
//
// Five things were seen lying over a field or a button in real applications, and each is cleared its own way:
//   cookie  a cookie banner (a known consent tool's box, or any box fixed over the page that talks of cookies and
//           holds buttons but no field), or the wordless backdrop such a banner lays over the page. Of its buttons
//           the one that says no is pressed (reject, decline, necessary only); else one that closes it; else
//           "OK / Got it"; "Accept" only when it is the only button there is.
//   chat    a site's chat box or its launcher (Intercom, Drift, Zendesk, HubSpot, LiveChat, Olark, tawk, Paradox ...).
//           Its own close or minimise button, when Dayjob can reach one; else, for these known boxes only, the box
//           is put out of sight for the click and brought back after it.
//   notice  a dialog the field is not in that holds nothing to fill in (no input, list, text box, file field), only
//           buttons and links, and has a plain way out ("No thanks", "Not now", ×, ...). That way out is pressed.
//           One that asks the user to agree to or accept something is theirs (or the model's) to answer.
//           A dialog with a field in it is never closed: it may be the application form with the user's answers.
//   list    a list that dropped down (a dropdown's, a menu) left open over the next field: closed without Escape,
//           which on some sites closes the dialog the form is in.
//   scroll  the field is not in view inside something that scrolls: see bring.
// Nothing that sends or submits is pressed (risky, from the page reader), and nothing near a check that the visitor
// is a person.
function installOverlays() {
  // ---------- words ----------
  const REJECT = /\b(reject|decline|deny|refuse|disagree)\b|\b(only|strictly) (the )?(necessary|essential|required)\b|\b(necessary|essential|required)( cookies)? only\b|\buse (only )?necessary\b|拒绝|仅(使用|接受)?必要|只(使用|接受)?必要/i;
  const CLOSE = /^(×|✕|✖|╳|x|close|dismiss|close (this )?(banner|dialog|notice|message|window)|关闭|关掉)$/i;
  // A button named by its label only ("Close dialog"), not one that closes something of the user's ("Close my account").
  const CLOSE_LABEL = /^(close|dismiss)( (this|the))?( (dialog|banner|notice|message|window|popup|pop-up|modal|notification|panel|overlay))?$|^关闭/i;
  const OKAY = /^(ok|okay|got it|understood|i understand|ok,? got it|知道了|我知道了|好的|好)[!.！。]?$/i;
  const ACCEPT = /\b(accept|agree|allow|consent)\b|同意|接受|允许/i;
  // A box is a cookie banner by what it says of cookies. "Consent" or "GDPR" alone is not enough: a hiring site asks
  // the applicant to consent to its handling of their data in a box of the same shape, and declining that for the
  // user would end the application. A box that speaks of the applicant is never taken for a cookie banner.
  const CONSENT = /\bcookies?\b|privacy (preferences|choices)|tracking technolog|cookie|网站使用.{0,6}跟踪/i;
  const APPLICANT = /\b(candidates?|applicants?|recruit\w*|job ?seekers?|your application)\b|候选人|应聘|申请人|求职者|简历/i;
  // A dialog that asks for a decision (to agree, to accept, to consent) is no notice to be closed for the user.
  const DECISION = /\b(accept|agree|consent|authori[sz]e)\b|同意|接受|授权/i;
  const EXIT = /^(×|✕|✖|╳|x|close|dismiss|no,? thanks|no thank you|not now|not right now|skip|skip for now|maybe later|later|remind me later|关闭|稍后|稍后再说|以后再说|不用了|暂不|跳过)[!.！。]?$/i;
  const CHAT_CLOSE = /\b(close|minimi[sz]e|dismiss|hide)\b|关闭|最小化|收起|隐藏/i;

  // Which button of a cookie banner to press, by what each says: its index, or -1.
  function consentButton(labels) {
    const said = labels.map(label => String(label ?? '').replace(/\s+/g, ' ').trim());
    for (const fits of [label => REJECT.test(label), label => CLOSE.test(label) || CLOSE_LABEL.test(label) && label.length <= 30, label => OKAY.test(label)]) {
      const index = said.findIndex(fits);
      if (index >= 0) return index;
    }
    return said.length === 1 && ACCEPT.test(said[0]) ? 0 : -1;
  }
  // The plain way out of a notice: its index, or -1. label: what a button says, or its aria-label or title.
  function exitButton(labels) {
    const said = labels.map(label => String(label ?? '').replace(/\s+/g, ' ').trim());
    const index = said.findIndex(label => EXIT.test(label));
    return index >= 0 ? index : said.findIndex(label => CLOSE_LABEL.test(label) && label.length <= 30);
  }
  // Whether a chat box's button closes or folds it.
  const chatCloses = label => CHAT_CLOSE.test(String(label ?? '')) && String(label).length <= 40;
  const aboutConsent = text => CONSENT.test(String(text ?? '')) && !APPLICANT.test(String(text ?? ''));
  const asksDecision = labels => labels.some(label => DECISION.test(String(label ?? '')));

  // ---------- known boxes ----------
  const KNOWN_CONSENT = ['#onetrust-consent-sdk', '#onetrust-banner-sdk', '#CybotCookiebotDialog', '#CybotCookiebotDialogBodyUnderlay', '#truste-consent-track', '#truste-consent-content',
    '.truste_overlay', '.truste_box_overlay', '#consent_blackbar', '.osano-cm-window', '.osano-cm-dialog', '#didomi-host', '#didomi-notice', '#usercentrics-root', '#usercentrics-cmp-ui',
    '#qc-cmp2-container', '.qc-cmp2-container', '#qc-cmp2-ui', '.cc-window', '#cookie-law-info-bar', '#cookiescript_injected', '#cmpbox', '#iubenda-cs-banner'].join(', ');
  const KNOWN_CHAT = ['#intercom-container', '.intercom-lightweight-app', '.intercom-launcher', 'iframe[name^="intercom"]', '#drift-widget-container', '#drift-frame-controller',
    '#drift-frame-chat', 'iframe#launcher', 'iframe#webWidget', '#hubspot-messages-iframe-container', '#chat-widget-container', '#livechat-compact-container', '#olark-wrapper',
    '#olark-box-container', '.olark-launch-button', '.tawk-min-container', 'iframe[title*="chat widget" i]', '#ada-button-frame', '#paradox-widget', '[id^="paradox-" i]', '[class*="paradox-chat" i]'].join(', ');
  const MODAL = 'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]';
  const LISTS = '[role="listbox"], [role="menu"], [role="tree"], [role="grid"]';
  const FIELD = 'input:not([type="hidden"]), select, textarea, [contenteditable=""], [contenteditable="true"]';
  const PRESSES = 'button, a[href], [role="button"], input[type="button"], input[type="submit"]';
  const HUMAN = 'iframe[src*="recaptcha" i], iframe[src*="hcaptcha" i], iframe[src*="challenges.cloudflare.com" i], iframe[src*="arkoselabs" i], iframe[src*="funcaptcha" i], .g-recaptcha, .h-captcha, .cf-turnstile, [name="cf-turnstile-response"], [name="g-recaptcha-response"], [name="h-captcha-response"]';

  // ---------- the page ----------
  const viewOf = node => node.ownerDocument?.defaultView || window;
  const styleOf = node => viewOf(node).getComputedStyle(node);
  const parentOf = node => node.parentElement || (node.getRootNode?.() instanceof ShadowRoot ? node.getRootNode().host : null);
  const drawn = node => node.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) !== false && node.getBoundingClientRect().width >= 1;
  const placed = node => /^(fixed|sticky)$/.test(styleOf(node).position);
  // Something the page keeps over the rest: itself or one of the boxes around it is fixed or sticky.
  function floating(node) {
    for (let box = node; box && box.nodeType === 1; box = parentOf(box)) if (placed(box)) return box;
    return null;
  }
  // The buttons a box holds, in its shadow roots too, that are on show.
  function pressesIn(box) {
    const found = [];
    const visit = root => {
      for (const node of root.querySelectorAll(`${PRESSES}, *`)) {
        if (node.shadowRoot) visit(node.shadowRoot);
        if (node.matches(PRESSES) && drawn(node)) found.push(node);
      }
    };
    if (box.matches?.(PRESSES) && drawn(box)) found.push(box);
    visit(box.shadowRoot || box);
    if (box.shadowRoot) visit(box);
    return found;
  }
  const hasField = box => Boolean(box.querySelector(FIELD) || box.shadowRoot?.querySelector(FIELD));
  const labelOf = (node, name) => String(name(node) || node.getAttribute('title') || '').replace(/\s+/g, ' ').trim();

  // A cookie banner the point lies under: the box, or null. hit: what is at the point.
  function consentBox(hit, textOf) {
    const known = hit.closest?.(KNOWN_CONSENT) || (hit.getRootNode?.() instanceof ShadowRoot ? hit.getRootNode().host.closest(KNOWN_CONSENT) : null);
    if (known) return known;
    // A box of its own, fixed over the page or saying it is a dialog or a region, that talks of cookies and holds
    // buttons but nothing to fill in.
    for (let box = hit, depth = 0; box && box.nodeType === 1 && depth < 12; box = parentOf(box), depth += 1) {
      if (!(placed(box) || box.matches(`${MODAL}, [role="region"]`))) continue;
      const said = `${box.getAttribute('aria-label') || ''} ${textOf(box)}`;
      if (aboutConsent(said) && !hasField(box) && pressesIn(box).length) return box;
    }
    return null;
  }
  // The wordless backdrop a banner lays over the page: a fixed box over much of the window with no words of its
  // own. The banner is then whichever consent box the page shows.
  function backdropOf(hit, textOf) {
    const box = floating(hit);
    if (!box || textOf(box)) return null;
    const rect = box.getBoundingClientRect();
    const view = viewOf(box);
    return rect.width * rect.height >= 0.4 * view.innerWidth * view.innerHeight ? box : null;
  }
  function anyConsent(doc, textOf) {
    for (const box of doc.querySelectorAll(KNOWN_CONSENT)) if (drawn(box) && pressesIn(box).length) return box;
    for (const box of doc.querySelectorAll(`${MODAL}, [role="region"], div, section, aside`)) {
      if (!drawn(box) || !(placed(box) || box.matches(`${MODAL}, [role="region"]`))) continue;
      if (aboutConsent(`${box.getAttribute('aria-label') || ''} ${textOf(box).slice(0, 600)}`) && !hasField(box) && pressesIn(box).length) return box;
    }
    return null;
  }
  const chatBox = hit => hit.closest?.(KNOWN_CHAT) || (hit.getRootNode?.() instanceof ShadowRoot ? hit.getRootNode().host.closest(KNOWN_CHAT) : null);
  // The dialogs on show that do not hold the element, the one on top last.
  function noticesBeside(doc, element) {
    return [...doc.querySelectorAll(MODAL)].filter(box => drawn(box) && !box.contains(element) && !(box.tagName === 'DIALOG' && !box.open));
  }

  // What lies over the element at the point, and what would clear it: { kind, box, press?, hide?, list?, what }
  // or null. tried: the kinds cleared once already for this click. ctx: { name, textOf, risky, lists, ownerOf }
  // from the page reader (lists: the lists Dayjob knows to be open; ownerOf(list): the dropdown a list is of).
  function look(element, hit, tried, ctx) {
    if (!hit) return null;
    const doc = element.ownerDocument;
    if (doc.querySelector(HUMAN) && [...doc.querySelectorAll(HUMAN)].some(node => drawn(node) && (node.closest(MODAL) || floating(node)))) return null;
    const press = (box, chooser, kind, what) => {
      const buttons = pressesIn(box).filter(node => !ctx.risky(node) && !node.contains(element));
      const index = chooser(buttons.map(node => labelOf(node, ctx.name)));
      return index >= 0 ? { kind, box, press: buttons[index], what: `${what} (“${labelOf(buttons[index], ctx.name) || '×'}”)` } : null;
    };
    if (!tried.includes('cookie')) {
      const box = consentBox(hit, ctx.textOf) || (backdropOf(hit, ctx.textOf) ? anyConsent(doc, ctx.textOf) : null);
      if (box && !box.contains(element)) {
        const plan = press(box, consentButton, 'cookie', 'cookie banner');
        if (plan) return plan;
      }
    }
    if (!tried.includes('chat')) {
      const box = chatBox(hit);
      if (box && !box.contains(element)) {
        const close = box.tagName === 'IFRAME' ? null : press(box, labels => labels.findIndex(chatCloses), 'chat', 'chat box');
        return close || { kind: 'chat', box, hide: box, what: 'chat box (moved out of the way for this click)' };
      }
    }
    if (!tried.includes('list')) {
      const list = hit.closest?.(LISTS) || ctx.lists().find(item => item.contains(hit)) || null;
      if (list && !list.contains(element) && !element.contains(list)) {
        const owner = ctx.ownerOf(list);
        if (owner !== element) return { kind: 'list', box: list, list, owner, what: 'a list left open over it' };
      }
    }
    if (!tried.includes('notice')) {
      const inside = hit.closest?.(MODAL);
      const boxes = inside && !inside.contains(element) ? [inside] : floating(hit) ? noticesBeside(doc, element).reverse() : [];
      for (const box of boxes) {
        if (hasField(box) || box.querySelector(HUMAN)) continue;
        if (asksDecision(pressesIn(box).map(node => labelOf(node, ctx.name)))) continue;
        const plan = press(box, exitButton, 'notice', 'a notice over the page');
        if (plan) return plan;
      }
    }
    return null;
  }

  // 申请页面记录: what kind of thing lies over the element at the point, read only (nothing is pressed or hidden),
  // and the box that does: the one the page keeps over the rest (fixed or sticky), else the hit itself.
  function kindOver(element, hit, textOf) {
    if (!hit) return null;
    const box = floating(hit) || hit;
    const cookie = consentBox(hit, textOf) || (backdropOf(hit, textOf) ? anyConsent(element.ownerDocument, textOf) : null);
    if (cookie && !cookie.contains(element)) return { kind: 'cookie', box };
    const chat = chatBox(hit);
    if (chat && !chat.contains(element)) return { kind: 'chat', box: chat };
    const list = hit.closest?.(LISTS);
    if (list && !list.contains(element) && !element.contains(list)) return { kind: 'list', box: list };
    const modal = hit.closest?.(MODAL);
    if (modal && !modal.contains(element)) return { kind: 'notice', box: modal };
    return { kind: 'other', box };
  }

  // ---------- out of sight for one click ----------
  const ASIDE = 'data-dayjob-aside';
  function hide(box) {
    if (box.hasAttribute(ASIDE)) return;
    box.setAttribute(ASIDE, JSON.stringify([box.style.getPropertyValue('visibility'), box.style.getPropertyPriority('visibility'), box.style.getPropertyValue('pointer-events'), box.style.getPropertyPriority('pointer-events')]));
    box.style.setProperty('visibility', 'hidden', 'important');
    box.style.setProperty('pointer-events', 'none', 'important');
  }
  function restore(doc) {
    let count = 0;
    for (const box of doc.querySelectorAll(`[${ASIDE}]`)) {
      let kept = ['', '', '', ''];
      try { kept = JSON.parse(box.getAttribute(ASIDE)); } catch { /* as it was without */ }
      box.style.setProperty('visibility', kept[0], kept[1]);
      box.style.setProperty('pointer-events', kept[2], kept[3]);
      if (!box.getAttribute('style')?.trim()) box.removeAttribute('style');
      box.removeAttribute(ASIDE);
      count += 1;
    }
    return count;
  }

  // ---------- into view ----------
  // The boxes around an element that scroll it, innermost first (the window's own scrolling is not among them).
  function scrollers(element) {
    const found = [];
    const doc = element.ownerDocument;
    for (let box = parentOf(element); box && box !== doc.body && box !== doc.documentElement; box = parentOf(box)) {
      const style = styleOf(box);
      const across = /^(auto|scroll|overlay)$/.test(style.overflowX) && box.scrollWidth > box.clientWidth + 1;
      const down = /^(auto|scroll|overlay)$/.test(style.overflowY) && box.scrollHeight > box.clientHeight + 1;
      if (across || down) found.push(box);
    }
    return found;
  }
  // The part of a scrolling box its content shows in.
  function inner(box) {
    const rect = box.getBoundingClientRect();
    const left = rect.left + box.clientLeft;
    const top = rect.top + box.clientTop;
    return { left, top, right: left + box.clientWidth, bottom: top + box.clientHeight };
  }
  // Brings a point of the element (at(): where it is now) into the part each box around it shows, innermost first,
  // then into the window. fy: where in the window (and in each box) it should end up, from the top: 0.5 the middle.
  // force: put it there even when it is in view already.
  function bring(element, at, fy = 0.5, force = false) {
    for (const box of scrollers(element)) {
      const area = inner(box);
      const point = at();
      if (point.y < area.top || point.y > area.bottom || force) box.scrollTop += point.y - (area.top + (area.bottom - area.top) * fy);
      const again = at();
      if (again.x < area.left || again.x > area.right) box.scrollLeft += again.x - (area.left + area.right) / 2;
    }
    const view = viewOf(element);
    const point = at();
    const dy = point.y < 0 || point.y > view.innerHeight || force ? point.y - view.innerHeight * fy : 0;
    const dx = point.x < 0 || point.x > view.innerWidth ? point.x - view.innerWidth / 2 : 0;
    if (dx || dy) view.scrollBy({ left: dx, top: dy, behavior: 'instant' });
  }
  // Whether a point of the element is in the part of every box around it that shows (one that scrolls, or one
  // that cuts off what overflows it), and in the window. -> null when it is, else the box it is hidden in (or the
  // window, as 'window').
  function outOfView(element, point) {
    const doc = element.ownerDocument;
    for (let box = parentOf(element); box && box !== doc.body && box !== doc.documentElement; box = parentOf(box)) {
      const style = styleOf(box);
      if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
      const area = inner(box);
      if (point.x < area.left - 1 || point.x > area.right + 1 || point.y < area.top - 1 || point.y > area.bottom + 1) return box;
    }
    const view = viewOf(element);
    return point.x < 0 || point.y < 0 || point.x > view.innerWidth || point.y > view.innerHeight ? 'window' : null;
  }

  return { consentButton, exitButton, chatCloses, aboutConsent, asksDecision, look, kindOver, hide, restore, bring, outOfView, scrollers, floating, KNOWN_CONSENT, KNOWN_CHAT };
}

module.exports = { installOverlays, OVERLAYS_SOURCE: installOverlays.toString() };
