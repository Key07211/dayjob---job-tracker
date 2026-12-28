// Workday renders a zero-width spinbutton next to each visible part of a
// date. Only this specific pair represents an editable control. Never
// generalize this to hidden fields or to arbitrary neighbours.
function dateSegment(element) {
  if (element?.tagName !== 'INPUT' || element.getAttribute('role') !== 'spinbutton' || !['text', 'number'].includes(element.type)) return null;
  if (/password|one-time-code|cc-/i.test(element.autocomplete || '') || element.hidden || element.closest('[inert]')) return null;
  const part = /^dateSection(Month|Year|Day)-input$/.exec(element.getAttribute('data-automation-id') || '')?.[1];
  if (!part) return null;
  const display = element.previousElementSibling;
  if (!display || display.getAttribute('data-automation-id') !== 'dateSection' + part + '-display') return null;
  if (!display.checkVisibility({ visibilityProperty: true, opacityProperty: true })
      || display.getBoundingClientRect().width < 1 || display.getBoundingClientRect().height < 1) return null;
  const group = element.closest('[role="group"]');
  const id = element.id || '';
  const meaning = /(?:startDate|fromDate)/i.test(id) ? 'Start date' : /(?:endDate|toDate)/i.test(id) ? 'End date' : '';
  const label = [meaning || group?.getAttribute('aria-label') || '', part.toLowerCase()].filter(Boolean).join(' ');
  const size = part === 'Year' ? 4 : 2;
  const valid = text => /^\d+$/.test(text) && text.length <= size
    && (part === 'Year' ? text.length === 4 && +text > 0 : +text >= 1 && +text <= (part === 'Month' ? 12 : 31));
  const read = () => {
    const present = display.textContent.trim();
    if (valid(present)) return present.padStart(size, '0');
    // The placeholder on an empty section can have an ARIA default.
    if (/^(?:mm|yyyy|dd|--|—)$/i.test(present)) return '';
    return valid(element.value) ? element.value.padStart(size, '0') : '';
  };
  function write(value) {
    if (!valid(value) || !element.isConnected || element.disabled || element.readOnly) return false;
    const digits = value.padStart(size, '0');
    element.focus({ preventScroll: true });
    if (element.getRootNode().activeElement !== element) return false;
    element.select();
    // These inputs are driven by digit keys. Directly setting .value may
    // leave the displayed date unchanged. Only the displayed value counts.
    for (const key of digits) {
      if (!element.isConnected || element.getRootNode().activeElement !== element) break;
      const init = { key, code: 'Digit' + key, keyCode: key.charCodeAt(0), which: key.charCodeAt(0),
        bubbles: true, cancelable: true, composed: true };
      for (const type of ['keydown','keyup']) element.dispatchEvent(new KeyboardEvent(type, init));
    }
    element.blur();
    return read() === digits;
  }
  return { label, part: part.toLowerCase(), display, read, write };
}

module.exports = { DATE_SOURCE: dateSegment.toString() };
