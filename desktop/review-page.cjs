// Executed only in the isolated page world. This inventory never goes to
// the conversational model. Separate live references from display labels.
function makeInventory({ eligibilityLabel, represented }, {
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
  function inventory({ sendRef } = {}) {
    const { found, frames } = roots(),
      fields = [],
      actions = [],
      alerts = [];
    const group = new Map();
    let incomplete = false;
    let validation = false;
    let validationLabel;
    let code = false;
    const compact = value =>
      String(value || '')
        .trim()
        .replace(/\s+/g, ' ');
    const nodes = new Set(controls(found));
    const browse = [];
    // Sign-in and registration have their own credential and takeover
    // checks. Do not read any account fields into an application packet.
    if ([...nodes].some(node => node.type === 'password')) {
      return { fields, actions, alerts, frames, browse, password: true, incomplete: false };
    }
    const consequential =
      /sponsor|eligib|authorized|authori[sz]ation|work.?permit|visa|citizen|salary|compensation|consent|signature|担保|签证|工作许可|薪资|授权|同意/i;
    for (const root of found) {
      for (const form of root.querySelectorAll('form')) {
        const inputs = Array.from(form.elements);
        if (!inputs.some(e => e.type === 'search' || e.getAttribute('role') === 'searchbox') &&
            form.getAttribute('role') !== 'search') continue;
        if (
          !inputs.every(
            e =>
              !consequential.test([e.name, e.id, name(e)].join(' ')) &&
              (e.type === 'search' || e.getAttribute('role') === 'searchbox' || e.type === 'submit' ||
                /^(?:filter|search|search jobs|apply filters|keywords?|find jobs|department|location|职位搜索|搜索|筛选|关键词|地点)$/i.test(
                  name(e)
                ))
          )
        )
          continue;
        for (const input of inputs) if (nodes.has(input)) browse.push(refFor(input));
      }
      for (const picker of root.querySelectorAll('input[type="file"]'))
        if (!picker.disabled && !picker.closest('[inert]')) nodes.add(picker);
      for (const node of root.querySelectorAll('[role=alert],[aria-live=assertive],.field-error,.validation-error,.invalid-feedback,form .error')) {
        if (!shown(node)) continue;
        const message = compact(node.innerText);
        if (!message) continue;
        // An external validation summary can state a field constraint.
        // Ignore generic chat and navigation prompts outside the form.
        const inForm = around(node, 'form,[role=form]');
        const error = node.matches('.field-error,.validation-error,.invalid-feedback');
        const constraint = /\b(?:must|should) (?:have|contain|be)\b.{0,60}\b(?:digits?|characters?|letters?|numbers?)\b/i.test(message);
        if (!inForm && !error && !(constraint && /\b(?:phone|mobile|postal|zip)\b/i.test(message))) continue;
        if (error || constraint ||
            /\b(?:required fields?|is required|invalid (?:input|value|format|answer)|validation (?:failed|errors?)|please (?:fill|enter|select|correct|complete)|(?:fix|correct) (?:the |these |highlighted )?(?:errors?|fields?)|application (?:was )?not submitted)\b|必填|请填写|请更正|格式错误|申请未提交/i.test(message)) {
          validation = true;
          validationLabel ||= message.match(/\b(?:phone(?: number)?|mobile|postal code|zip(?: code)?)\b/i)?.[0];
        } else alerts.push(message.slice(0, 500));
      }
    }
    for (const element of nodes) {
      const type = role(element),
        ref = refFor(element);
      if (browse.includes(ref)) continue;
      if (element.type === 'search' || type === 'searchbox' ||
          (editable(element) && /^(?:search(?: jobs| positions| roles)?|keywords?|搜索|搜索职位|关键词)$/i.test(name(element))) ||
          around(element, '[role=menu],[role=menubar],[id*="cookie" i],[class*="cookie" i]')) {
        browse.push(ref);
        continue;
      }
      if (element.getAttribute('aria-invalid') === 'true' || element.matches(':user-invalid')) {
        validation = true;
        validationLabel ||= name(element);
      }
      if (['button', 'link'].includes(type)) {
        actions.push({
          ref,
          identity: token(element),
          label: name(element),
          owner: ownerOfField(element),
          disabled: disabled(element),
          form: !!element.form,
          submits: !!element.form && ['submit', 'image'].includes(element.type),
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
        code = true;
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
      let overflow = false;
      if (label.length >= 120) {
        // A cropped qualifier or negation is never a safe question.
        const whole =
          element.getAttribute('aria-label') ||
          (element.labels?.length === 1 && !selector && !radio && element.labels[0].innerText);
        if (!whole || whole.length > 900) overflow = true;
        else meta.label = compact(whole);
      }
      const field = {
        ref,
        identity: token(element),
        owner: own,
        kind: file ? 'file' : radio ? 'radio' : box ? 'check' : selector || meta.kind === 'combo' ? 'choice' : 'text',
        ...(meta.type === 'textarea' ? { multiline: true } : {}),
        label: meta.label || label,
        required: !!meta.required,
        disabled: disabled(element),
        readOnly: !!element.readOnly || element.getAttribute('aria-readonly') === 'true',
        ...(overflow ? { overflow: true } : {}),
        instruction: description.length > 600 ? '' : compact(description),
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
        if (option.length >= 120) question.overflow = true;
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
        if (element.multiple) field.overflow = true;
      } else {
        field.value = field.kind === 'text' ? answerOf(element) : value(element) || '';
        if (meta.options) field.options = meta.options;
      }
      field.invalid = !!field.value && (element.getAttribute('aria-invalid') === 'true' || element.validity?.valid === false);
      fields.push(field);
    }
    // Only a send can inspect the submitting form's hidden eligibility answers.
    // Native validity tells us about unseen required fields without reading them.
    const hidden = [];
    let nativeValidation = false;
    const submitter = sendRef && [...nodes].find(node => refFor(node) === sendRef);
    const visible = submitter?.form && fields.filter(f => f.owner === ownerOfField(submitter));
    if (submitter?.form) for (const input of submitter.form.elements) {
      if (nodes.has(input) || input.matches(':disabled') || shown(input)) continue;
      if (input.required && input.willValidate && input.validity.valueMissing) nativeValidation = true;
      if (!input.matches('input,select') || /^(file|password|submit|image|reset|button)$/.test(input.type)) continue;
      if (['radio', 'checkbox'].includes(input.type) && !input.checked) continue;
      const label = [input.getAttribute('aria-label'), input.name, input.id].find(eligibilityLabel);
      if (!label || represented(label, visible) || !input.value) continue;
      const value = [input.selectedOptions?.[0]?.text, input.value].map(compact).find(v => /^(yes|no|true|false)$/i.test(v));
      if (value) hidden.push({ label, value: /^(yes|true)$/i.test(value) ? 'yes' : 'no' });
    }
    const received = /\bapplication (?:has been |was )?(?:successfully )?(?:submitted|received|sent)\b|\breceived your application\b|申请已(?:提交|收到)|投递成功/i
      .test((document.body?.innerText || '').slice(0, 30000));
    return { fields, actions, alerts, frames, browse, hidden, nativeValidation, validation, validationLabel, received, code, incomplete };
  }
  return inventory;
}
const { LABEL_SOURCE } = require('./eligibility.cjs');
module.exports = { INVENTORY_SOURCE: '(' + makeInventory + ').bind(null, ' + LABEL_SOURCE + ')' };
