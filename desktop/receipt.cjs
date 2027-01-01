// Shared by the isolated autofill and review scripts and by the desktop when
// it combines frames. Keep the factory self-contained for injection.
function makeReceiptReader() {
  // Keep abbreviations such as "Example, Inc. has ..." together. Retain
  // the question mark so that even a fully worded question is not a receipt.
  const boundary = /[\r\n!。！]|(?<=[?？])|\.(?=\s+\p{Lu}|\s*[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|\s*$)/u;
  const blocked = /\b(?:once|after|when|if|before|until|unless|will|would|may|might|could|should|to (?:be|get)|not|never|no|please(?! note\b)|click|ensure|make sure|check whether|error(?=\s*[:：])|failed|unable)\b|n['’]t\b|之后|以后|之前|提交(?:成功)?后|投递后|如果|若|当|没有|还没|未|将|(?<!申)请(?!注意)|点击|失败|是否/iu;
  const other = /\b(?:companies|employers|jobs|roles|positions)\s+(?:(?:that|which)\s+)?you\b|(?:你|您)(?:已)?(?:申请|投递)过的(?:公司|企业|岗位|职位)/iu;
  const qualifier = /^\s*(?:(?:when|once|after|if|only|until|unless|before|status|notification)\b|的(?:提示|通知)|之后|以后|后)/iu;

  // A job or employer name can intervene, but only before a finite verb.
  const submitted = /\bapplication (?:(?:(?:to|for|with|at) .{1,160}? )?(?:has (?:(?:now|already|just) )?been|was|is) )?(?:(?:now|already|just) )?(?:successfully )?(?:received|submitted|sent)\b/giu;
  const strong = /\b(?:(?:received|submitted|sent|we got) your application|successfully applied)\b|申请已(?:被)?(?:成功)?(?:提交|收到|发送)|已(?:成功)?收到(?:您|你)的申请|(?:投递|申请(?:提交)?)成功|已成功(?:投递|申请|提交了?申请)/giu;
  const thanks = /\b(?:thank(?:s| you)(?:, [^,]{1,80},)? for (?:applying|(?:submitting |completing )?your (?:recent )?application)|we appreciate your application)\b|感谢(?:您|你)的(?:申请|投递)/giu;
  const weak = /\b(?:you(?:['’]ve| have) (?:(?:already|just|now) )?applied|application (?:is )?complete)\b/giu;

  function affirms(line, pattern) {
    for (const match of line.matchAll(pattern)) {
      const end = match.index + match[0].length;
      // A condition before or inside this claim also precedes any later match.
      // A separate promise or instruction after it can safely be ignored.
      const through = line.slice(0, end);
      if (blocked.test(through) || other.test(through)) return false;
      if (!qualifier.test(line.slice(end))) return true;
    }
    return false;
  }
  function strength(text) {
    let found = '';
    for (const part of text.split(boundary)) {
      const line = part.replace(/\s+/g, ' ').trim();
      if (!line || /[?？]$/.test(line)) continue;
      if (affirms(line, submitted) || affirms(line, strong)) return 'strong';
      if (affirms(line, thanks) || affirms(line, weak)) found = 'weak';
    }
    return found;
  }

  const forward = (label = '') => /^(?:(?:(?:save|confirm) and )?continue|next(?: step| page)?|review|下一步|下一页|继续|(?:保存|确认)并继续|核对)\s*[›»→>]?$/i.test(label.trim());
  const aside = (label = '') => /^(?:back|save|preview|返回|保存|预览)\s*[›»→>]?$/i.test(label.trim());
  const controls = 'button, input[type="button"], input[type="submit"], input[type="image"], [role="button"]';
  const omit = 'label, button, a, option, legend, select, textarea, nav, script, style, template, [role="checkbox"], [role="radio"], [role="option"], [role="tab"], [role="link"], [role="button"]';
  const drawn = node => node.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  function stepLeft(button) {
    const label = (button.innerText?.trim() || button.value || button.getAttribute('aria-label') || button.alt ||
      (button.matches('input[type="submit"]') ? 'Submit' : '')).trim().replace(/\s+/g, ' ');
    if (!drawn(button)) return false;
    if (/^(?:(?:submit|send) (?:my |your )?application|(?:提交|投递|发送)申请)$/i.test(label)) return true;
    if (!/^(?:submit|send|(?:submitting|sending)(?: application)?(?:…|\.{3})?|提交|投递|发送)$/i.test(label)) return false;
    const form = button.form || button.closest('form, [role="form"], [role="search"]');
    if (!form) return true;
    if (form.matches('[role="search"]') || form.querySelector('input[type="search"], [role="searchbox"]')) return false;
    const purpose = [form.id, form.getAttribute('name'), form.getAttribute('aria-label'), form.getAttribute('action'),
      form.querySelector('legend, h1, h2, h3')?.innerText].join(' ');
    if (/search|newsletter|subscribe|feedback|搜索|订阅|反馈/i.test(purpose)) return false;
    if (/\b(?:newsletter|subscribe|feedback)\b|订阅|反馈/i.test(form.innerText) && !form.querySelector('input[type="checkbox"]')) return false;
    return true;
  }

  // Preserve inline runs ("We have <b>received</b> ...") and block boundaries,
  // without borrowing a caption, a list option or hidden template text.
  function visibleText(roots) {
    let text = '';
    function visit(node) {
      if (text.length >= 30000) return;
      if (node.nodeType === 3) {
        if (drawn(node.parentElement || node.parentNode.host)) text += node.data;
        return;
      }
      if (node.nodeType !== 1 || node.matches(omit)) return;
      const display = getComputedStyle(node).display;
      if (display === 'none') return;
      const block = node.tagName === 'BR' || !['inline', 'contents'].includes(display);
      if (block) text += '\n';
      for (const child of node.childNodes) visit(child);
      if (block) text += '\n';
    }
    for (const root of roots) {
      if (root.host?.closest(omit)) continue;
      text += '\n';
      for (const child of (root.body || root).childNodes) visit(child);
    }
    return text.slice(0, 30000);
  }

  function read(roots, visible) {
    roots = roots.filter(root => {
      const frame = (root.ownerDocument || root).defaultView?.frameElement;
      return !frame || drawn(frame);
    });
    let fields = 0, file = false, email = false, person = false, step = false;
    for (const root of roots) {
      if (!step) step = [...root.querySelectorAll(controls)].some(stepLeft);
      for (const element of root.querySelectorAll('input, select, textarea')) {
        const type = element.tagName === 'INPUT' ? element.type : element.tagName.toLowerCase();
        if (type === 'file') { file ||= !element.disabled; continue; }
        if (['button', 'submit', 'reset', 'image', 'hidden', 'password', 'search', 'range', 'color'].includes(type) || !visible(element)) continue;
        fields++;
        const label = [element.name, element.id, element.autocomplete, element.placeholder, element.getAttribute('aria-label'), element.labels?.[0]?.textContent].join(' ');
        if (type === 'email' || /e-?mail|邮箱|邮件/i.test(label)) email = true;
        if (type === 'tel' || /name|phone|mobile|姓名|名字|电话|手机/i.test(label)) person = true;
      }
    }
    return { proof: strength(visibleText(roots)), form: fields >= 3 && (file || (email && person)), step };
  }

  function merge(into, frame) {
    if (!into.proof || frame.proof === 'strong') into.proof = frame.proof;
    into.step ||= frame.step;
    into.form ||= frame.form;
  }

  function accepts({ proof, form, step }, before = '', advanced = false) {
    if (!proof || proof === before || before === 'strong') return false;
    if (advanced) return proof === 'strong' && !step && !form;
    return proof === 'strong' || (!step && !form);
  }
  return { strength, forward, aside, read, merge, accepts };
}

module.exports = { ...makeReceiptReader(), RECEIPT_SOURCE: '(' + makeReceiptReader + ')()' };
