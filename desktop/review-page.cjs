// Executed only in the isolated page world. This inventory never goes to
// the conversational model. Separate live references from display labels.
function makeInventory({
  roots,
  controls,
  refFor,
  factOf,
  ownerOfField,
  name,
  role,
  shown,
  secret,
  editable,
  value,
  answerOf,
  disabled,
  around,
}) {
  const tokens = new WeakMap();
  let next = 0;
  function token(element) {
    if (!tokens.has(element)) tokens.set(element, ++next);
    return tokens.get(element);
  }
  function inventory() {
    const { found, frames } = roots(),
      fields = [],
      actions = [],
      alerts = [];
    const group = new Map();
    let incomplete = false;
    const compact = value =>
      String(value || '')
        .trim()
        .replace(/\s+/g, ' ');
    const nodes = new Set(controls(found));
    for (const root of found) {
      for (const picker of root.querySelectorAll('input[type="file"]'))
        if (!picker.disabled && !picker.closest('[inert]')) nodes.add(picker);
      for (const node of root.querySelectorAll('[role=alert],[aria-live=assertive]')) {
        if (shown(node) && compact(node.innerText)) alerts.push(compact(node.innerText).slice(0, 500));
      }
    }
    for (const element of nodes) {
      const type = role(element),
        ref = refFor(element);
      if (['button', 'link'].includes(type)) {
        actions.push({
          ref,
          identity: token(element),
          label: name(element),
          owner: ownerOfField(element),
          disabled: disabled(element),
        });
        continue;
      }
      const file = element.type === 'file';
      if (
        !file &&
        !editable(element) &&
        !['radio', 'checkbox', 'switch', 'combobox', 'select', 'listbox', 'spinbutton', 'slider', 'textbox'].includes(type)
      )
        continue;
      if (secret(element)) {
        incomplete = true;
        continue;
      }
      const meta = factOf(element);
      if (meta.error) {
        incomplete = true;
        continue;
      }
      const selector = element.tagName === 'SELECT';
      const radio = type === 'radio',
        box = type === 'checkbox' || type === 'switch';
      const own = ownerOfField(element);
      const label = compact(meta.label || element.getAttribute('aria-label') || name(element) || element.placeholder);
      const description = (element.getAttribute('aria-describedby') || '')
        .split(/\s+/)
        .filter(Boolean)
        .map(k => element.getRootNode().getElementById?.(k)?.textContent || '')
        .join(' ');
      if (label.length >= 120 || description.length > 600) {
        // A cropped qualifier or negation is never a safe question.
        const whole =
          element.getAttribute('aria-label') ||
          (element.labels?.length === 1 && !selector && !radio && element.labels[0].innerText);
        if (!whole || whole.length >= 900 || description.length > 600) incomplete = true;
        else meta.label = compact(whole);
      }
      const field = {
        ref,
        identity: token(element),
        owner: own,
        kind: file ? 'file' : radio ? 'radio' : box ? 'check' : selector || meta.kind === 'combo' ? 'choice' : 'text',
        label: meta.label || label,
        required: !!meta.required,
        disabled: disabled(element),
        instruction: compact(description),
        section: meta.section || '',
      };
      if (radio) {
        const parent = around(element, '[role=radiogroup],fieldset,.application-question');
        const key = own + ':' + (element.name || (parent ? token(parent) : ref));
        const prior = group.get(key);
        if (!prior) {
          field.options = [];
          field.refs = [];
          field.value = '';
          field.label = compact(parent?.querySelector('.application-label')?.innerText) || field.label;
          group.set(key, field);
          fields.push(field);
        }
        const question = prior || field;
        const option = compact(name(element));
        question.required ||= field.required;
        question.options.push(option);
        question.refs.push(ref);
        if (element.checked || element.getAttribute('aria-checked') === 'true') question.value = option;
        if (question.options.length > 100 || option.length >= 120) incomplete = true;
        continue;
      }
      if (file) {
        field.value = Boolean(element.files?.length);
        field.files = Array.from(element.files || [], f => [f.name, f.size, f.lastModified]);
      } else if (box) field.value = element.checked || element.getAttribute('aria-checked') === 'true';
      else if (selector) {
        field.options = Array.from(element.options, o => compact(o.text));
        field.optionState = Array.from(element.options, o => [token(o), !!o.disabled, o.value]);
        field.value = element.selectedIndex < 0 || !element.value ? '' : field.options[element.selectedIndex];
        if (element.multiple || field.options.some(s => s.length > 500)) incomplete = true;
      } else {
        field.value = field.kind === 'text' ? answerOf(element) : value(element) || '';
        if (meta.options) field.options = meta.options;
      }
      if (String(field.value || '').length > 5000) incomplete = true;
      field.invalid = !!field.value && (element.getAttribute('aria-invalid') === 'true' || element.validity?.valid === false);
      fields.push(field);
    }
    return { fields, actions, alerts, frames, incomplete: incomplete || fields.length > 100 };
  }
  return inventory;
}
module.exports = { INVENTORY_SOURCE: '(' + makeInventory.toString() + ')' };
