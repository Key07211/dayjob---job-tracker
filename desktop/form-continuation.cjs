// A reading's refs are transient. Keep the semantic identity and a digest
// of what was read only on the tab, never in the assistant's transcript.
const { createHash } = require('node:crypto');
const { pageKey } = require('./scheduled-browser.cjs');
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const controls = new Set(['type', 'select', 'answers', 'click', 'hover', 'options']);
function fingerprint({ key, name, role, state, required, hidden }) {
  return { key: hash(key), name, role, required, hidden, empty: state && !state[0] && state[1] == null && state[2] == null,
    state: state && hash(state) };
}

function rememberReading(tab, snapshot, version, partial) {
  const bindings = partial && tab.bindingVersion === version ? tab.bindings || new Map() : new Map();
  for (const item of snapshot.elements) {
    if (!item.locator) continue;
    bindings.set(item.ref, fingerprint(item.locator));
    delete item.locator;
  }
  tab.bindings = bindings;
  tab.bindingVersion = version;
}

const targetRefs = input => input.ref ? [input.ref] : input.refs || input.answers?.map(row => row.ref) || [];
const expired = error => error?.status === 404 ||
  ['FRAME_CHANGED', 'PROFILE_STALE', 'REVIEW_TARGET_CHANGED', 'FIELD_EDITED'].includes(error?.code || error?.message) ||
  /changed since it was last read|embedded (application|target) (moved|changed)|form changed\. Read it again/i.test(error?.message);
const obstruction = message => / is covered by |not in view, and Dayjob|hidden from view/i.test(message);

function createContinuation({ page, read, version, onPage, perform, fail, clean }) {
  const ident = (tab, field) => pageKey(tab.view.webContents.getURL()) + ':' + field.key;
  function skip(field, reason) {
    const label = field.name || field.role;
    return { skipped: true, field: label, note: `${label}: ${reason} Continue with the other fields.` };
  }
  function blocked(tab, field) {
    const key = ident(tab, field);
    const seen = tab.obstructions ||= new Map();
    const old = seen.get(key);
    const problem = { label: field.name || field.role, required: field.required,
      kind: field.role === 'textbox' ? 'text' : field.role, attempts: (old?.attempts || 0) + 1 };
    seen.set(key, problem);
    if (problem.attempts < 2) return null;
    return { ...skip(field, 'Still covered or hidden after two attempts. Mention this field in the final report.'), obstructed: problem };
  }
  const alreadySkipped = (tab, field) => (tab.obstructions?.get(ident(tab, field))?.attempts || 0) >= 2;
  function waiting(tab) {
    if (!tab.obstructions) return [];
    const scope = pageKey(tab.view.webContents.getURL()) + ':';
    return [...tab.obstructions].filter(([key, row]) => key.startsWith(scope) && row.required && row.attempts >= 2)
      .map(([id, { label, kind }]) => ({ id, label, kind, required: true }));
  }

  async function saved(tab, refs) {
    if (!refs.length || !tab.bindings) return;
    const after = await page(tab, 'bindings', { refs }).catch(() => []);
    for (const item of after) if (item.key && tab.bindings.get(item.ref)?.key === hash(item.key))
      tab.bindings.set(item.ref, fingerprint(item));
  }

  // A stale local plan may be reused only with the actual replacement controls.
  // Matching never relies on ordering or a coincidentally reused ref.
  async function run(tab, action, input, ctx) {
    if (tab && action === 'letter' && input.expectedPage && !onPage(tab,input.expectedPage)) {
      const letters = () => [...(tab.bindings?.values() || [])].filter(item => /cover.?letter|求职信/i.test(item.name));
      const old = letters();
      const reading = clean(await read({formOnly:true}, ctx));
      const current = letters();
      if (tab.id !== input.expectedPage.id || pageKey(reading.page.url) !== pageKey(input.expectedPage.url) ||
          old.length !== 1 || current.length !== 1 || old[0].key !== current[0].key)
        return { ...skip({ name:'Cover letter' }, 'The original letter field is no longer unique on this page.'), reading };
      if (current[0].state !== old[0].state && !current[0].empty)
        return skip(current[0], 'The edited letter was kept.');
      input = { ...input, expectedPage:{ ...reading.page, formVersion:version(tab) } };
    }
    if (tab && action === 'autofill') {
      const result = await perform(tab,action,input,ctx);
      if (tab.bindings && result.filled?.length) {
        const labels = new Set(result.filled.map(item => item.label));
        await saved(tab, [...tab.bindings].filter(([, item]) => labels.has(item.name) || item.role === 'spinbutton').map(([ref]) => ref));
      }
      return result;
    }
    if (!tab || !controls.has(action) || (input.guard && (input.guard.page.id !== tab.id ||
        pageKey(input.guard.page.url) !== pageKey(tab.view.webContents.getURL()))))
      return perform(tab, action, input, ctx);
    const visible = tab.bindings, lastVersion = tab.bindingVersion;
    const result = await resolve(tab,action,input,ctx);
    // An internal refresh was not seen by the caller. Keep its original
    // references, including the other fields it may address next.
    if (visible && !result.reading && visible !== tab.bindings) {
      tab.bindings = visible;
      tab.bindingVersion = lastVersion;
    }
    return result;
  }
  async function resolve(tab, action, input, ctx, pass = false) {
    const refs = targetRefs(input);
    const prior = tab.bindings;
    const targets = refs.map(ref => prior?.get(ref));
    let reading;
    async function refresh() {
      reading = clean(await read({formOnly:true}, ctx));
      return reading;
    }
    const missing = async field => ({
      ...skip(field, 'No unique match in the updated form. Use the attached reading.'),
      reading: reading || await refresh(),
    });
    if (!refs.length || !targets.some(Boolean)) {
      if (input.text && !input.ref && tab.readAt !== tab.documents) await refresh();
      try { return await perform(tab, action, input, ctx); }
      catch (error) {
        if (obstruction(error.message)) {
          const ref = error.message.match(/^e\d+/)?.[0];
          const field = tab.bindings?.get(ref);
          if (field) {
            const held = blocked(tab, field);
            if (held) return held;
          }
        }
        if (ctx.dispatched || ctx.dispatchTicket || error.parked || !expired(error) && !/More than one thing reads/.test(error.message)) throw error;
        return missing({name:input.ref || input.text || 'Field'});
      }
    }
    const original = targets[0];
    const current = async () => (await page(tab, 'bindings', { refs })).map(row => [row.ref, row.hiddenFrame ? {...prior.get(row.ref), hidden:true} : fingerprint(row)]);
    let live = new Map();
    if (tab.readAt === tab.documents && tab.bindingVersion === version(tab))
      live = new Map(await current().catch(() => []));
    for (let attempt = 0; ; attempt++) {
      const locate = attempt || pass || targets.some((target, i) => target && live.get(refs[i])?.key !== target.key);
      if (locate) await refresh();
      const mapped = new Map(), skipped = [];
      for (const [index, ref] of refs.entries()) {
        const target = targets[index];
        if (!target) { mapped.set(ref, ref); continue; }
        const choices = locate ? [...tab.bindings].filter(([, candidate]) => target.name && candidate.key === target.key) : [[ref, live.get(ref)]];
        if (choices.length !== 1) {
          if (action !== 'answers') return missing(target);
          skipped.push({ref, error: 'No unique match in the updated form.'});
          continue;
        }
        const [next, field] = choices[0];
        if (field.hidden || alreadySkipped(tab, field)) {
          const held = blocked(tab, field);
          if (action !== 'answers') {
            if (held) return held;
            fail(409, `${ref} is hidden from view.`);
          }
          skipped.push({ ref, error: held?.note || 'This control is hidden from view.' });
          continue;
        }
        if (field.state !== target.state && !(locate && field.empty) && ['type','answers','select','click'].includes(action)) {
          const held = skip(field, 'The answer changed since the last reading and was kept.');
          if (action !== 'answers') return held;
          skipped.push({ ref, error: held.note });
          continue;
        }
        mapped.set(ref, next);
      }
      let request = input;
      if (input.ref) request = {...input, ref:mapped.get(input.ref)};
      if (input.refs) request = {...input, refs:input.refs.map(ref=>mapped.get(ref))};
      if (input.answers) {
        const answers = input.answers.filter(row => mapped.has(row.ref)).map(row=>({...row,ref:mapped.get(row.ref)}));
        request = {...input,answers};
        if (input.guard && input.guard.page.id === tab.id && (locate || !onPage(tab,input.guard.page))) {
          const fields = {};
          for (const [ref,next] of mapped) {
            const item = reading?.elements.find(item=>item.ref === next);
            fields[next] = { ...input.guard.fields[ref], owner:reading?.formOwners?.[next], radioGroup:item?.radioGroup };
          }
          request.guard = { fields, page: {id:tab.id, url:tab.view.webContents.getURL(), formVersion:version(tab)} };
        }
      }
      try {
        const result = request.answers?.length === 0 ? {answers:[],answered:0,failed:0} : await perform(tab, action, request, ctx);
        if (action === 'answers') {
          for (const entry of result.answers) {
            const field = tab.bindings.get(entry.ref);
            if (field && entry.error && obstruction(entry.error)) entry.error = blocked(tab,field)?.note || entry.error;
          }
          if (!pass && !ctx.dispatchTicket) {
            // A prior answer can synchronously replace the remaining fields.
            // Retry only those which have not actually been attempted.
            const lost = new Set(result.answers.filter(row =>
              row.error && /No element .*any more|form changed\. Read it again/i.test(row.error)).map(row => row.ref));
            if (lost.size || /page changed while/i.test(result.note || '')) {
              for (const ref of result.left || []) lost.add(ref);
              const remaining = input.answers.filter(row => lost.has(mapped.get(row.ref)));
              if (remaining.length) {
                result.answers = result.answers.filter(row => !lost.has(row.ref));
                tab.bindings = prior;
                const more = await resolve(tab, action, { ...input, answers:remaining }, ctx, true);
                result.answers.push(...more.answers);
                result.answered += more.answered;
                result.failed = result.answers.filter(row => row.error).length;
                delete result.left;
                if (more.left?.length) result.left = more.left;
                if (more.reading) result.reading = more.reading;
                if (more.note) result.note = more.note;
                else delete result.note;
              }
            }
          }
          result.answers.push(...skipped);
          result.failed += skipped.length;
          if (reading && skipped.length) result.reading = reading;
        }
        if (!result.reading && (['type', 'select', 'answers'].includes(action) || result.clicked?.checked != null)) {
          const changed = [...mapped].filter(([, ref]) => !result.answers || result.answers.some(item => item.ref === ref && !item.error));
          const after = changed.length && await page(tab, 'bindings', { refs: changed.map(([,ref]) => ref) }).catch(() => []);
          for (const [old, ref] of changed) {
            const current = after.find(item => item.ref === ref);
            // A list drawn as a plain clickable can now be named by its
            // newly selected row. The renderer returned the same connected
            // node, so remember what our own selection changed as well.
            if (current?.key && (prior.get(old)?.key === hash(current.key) ||
                (action === 'select' && prior.get(old)?.role === current.role))) prior.set(old, fingerprint(current));
          }
        }
        return result;
      } catch (error) {
        if (error.parked || ctx.signal?.aborted || ctx.late?.aborted) throw error;
        if (original && obstruction(error.message)) {
          const held = blocked(tab, original);
          if (held) return held;
          throw error;
        }
        if (ctx.dispatched || ctx.dispatchTicket || !expired(error)) throw error;
        if (error.code === 'FIELD_EDITED') return skip(original || {}, 'The page was edited. The edit was kept.');
        if (attempt) return missing(original || {});
        ctx.writing = null;
      }
    }
  }
  return { run, waiting, saved };
}

module.exports = { rememberReading, createContinuation };
