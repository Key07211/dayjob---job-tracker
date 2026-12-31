// Shared by the isolated autofill and review scripts and by the desktop when
// it combines frames. Keep the factory self-contained for injection.
function makeReceiptReader() {
  const blocked = /\b(?:once|after|when|if|before|until|unless|will (?:be|receive|submit|send|have)|would|may|might|could|should|to be|not|never|no|please|click|ensure|make sure|check whether|failed|unable)\b|n['’]t\b|[?？]|之后|以后|之前|如果|若|当|尚未|未能|没有|还没|未|将|(?<!申)请|点击|失败|是否/iu;
  const other = /\b(?:companies|employers|jobs|roles|positions)\s+(?:(?:that|which)\s+)?you\b|(?:你|您)(?:已)?(?:申请|投递)过的(?:公司|企业|岗位|职位)/iu;
  const strong = /\b(?:application (?:has been |was |is )?(?:successfully )?(?:received|submitted|sent)|(?:received|submitted|sent) your application|successfully applied)\b|申请已(?:被)?(?:成功)?(?:提交|收到|发送)|已(?:成功)?收到(?:您|你)的申请|(?:投递|申请)成功|已成功(?:投递|申请)/iu;
  const weak = /\b(?:thank(?:s| you) for (?:applying|your application)|you(?:['’]ve| have) applied|application (?:is )?complete)\b|感谢(?:您|你)的(?:申请|投递)/iu;
  function strength(text) {
    let found = '';
    // Keep the question mark with the sentence it belongs to.
    for (const part of text.match(/[^.!?。！？\r\n]+[?？]?/gu) || []) {
      const line = part.replace(/\s+/g, ' ').trim();
      if (blocked.test(line) || other.test(line)) continue;
      if (strong.test(line)) return 'strong';
      if (weak.test(line)) found = 'weak';
    }
    return found;
  }

  const advances = (label = '') => /^(?:(?:(?:save|confirm) and )?continue|next(?: step| page)?|review|preview|back|save|下一步|下一页|继续|保存|(?:保存|确认)并继续|预览|核对|返回)\s*[›»→>]?$/i.test(label.trim());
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
  return { strength, advances, read, merge, accepts };
}

module.exports = { ...makeReceiptReader(), RECEIPT_SOURCE: '(' + makeReceiptReader + ')()' };
