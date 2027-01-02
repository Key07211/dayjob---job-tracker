const { noteFallback } = require('./application-guard.cjs');
const { randomUUID } = require('node:crypto');

// Retain application-specific evidence in this tab. Losing the picker
// after a successful network handoff is ordinary on hosted forms.
function reviewAttachments({ guard, fileVersion, formVersion, fileShown, fail, context }) {
  const registry = new WeakMap();
  const stop = label => fail(409, 'ATTACHMENT_UNCONFIRMED', { label });
  const labelFor = {
    resume: /résumé|resume|\bcv\b|简历/i,
    transcript: /transcript|成绩单/i,
    coverLetter: /cover.?letter|求职信/i,
  };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  async function inspect(tab, inventory, replacing) {
    const row = registry.get(tab);
    if (!row) return;
    for (const proof of row.values()) {
      if (proof === replacing || proof.document !== formVersion(tab)) continue;
      const question = proof.input.label || proof.kind;
      if (proof.stage === 'failed' || proof.stage === 'uncertain') continue;
      if (proof.stage === 'ready' && proof.version !== fileVersion()) stop(question);
      if (inventory.unreadable) continue;
      let input = inventory.fields.find(item => item.ref === proof.ref);
      if (!input && proof.stage === 'kept') input = inventory.fields.find(item => item.kind === 'file' && item.label === proof.input.label);
      if (!input && (proof.virtual || proof.stage === 'kept')) {
        input = { ...proof.input };
        inventory.fields.push(input);
      }
      if (proof.stage === 'kept' && input?.kind === 'file' && input.label === proof.input.label && proof.confirmed) {
        // An externally completed transfer stays valid after the site clears
        // or replaces its input. Never project it onto a different manual file.
        if (input.files?.length && (input.files.length !== proof.names.length ||
            input.files.some(([name, size], i) => name !== proof.names[i].name || size !== proof.names[i].size))) continue;
        Object.assign(input, { fileKind:proof.kind, proof:proof.token, verified:true, value:true });
        if (input.files?.length) proof.files = input.files;
        continue;
      }
      if (!input || input.kind !== 'file' || input.identity !== proof.input.identity || input.label !== proof.input.label)
        stop(question);
      input.fileKind = proof.kind;
      input.proof = proof.token;
      input.planned = proof.stage === 'ready';
      if (input.planned && proof.replace) {
        if (!same(input.files, proof.replace)) stop(question);
        // The new file is still only planned. The old selection remains
        // bound to the snapshot and is compared again at the DOM write.
        input.value = false;
      }
      if (proof.stage === 'kept') {
        const keys = input.files || [];
        if (keys.length) {
          if (
            keys.length !== proof.names.length ||
            keys.some(([name, size], i) => name !== proof.names[i].name || size !== proof.names[i].size)
          )
            stop(question);
          if (proof.files && JSON.stringify(proof.files) !== JSON.stringify(keys)) stop(question);
          proof.files = keys;
        } else {
          if (proof.files) stop(question);
          for (const file of proof.names) if (!(await fileShown(tab, [file]))) stop(question);
        }
        input.value = true;
        input.verified = true;
      }
    }
  }
  async function send(tab, kind, ref, label, names, write, virtual = false, retry = false) {
    const ctx = context();
    const row = registry.get(tab) || new Map();
    registry.set(tab, row);
    const doc = formVersion(tab);
    const key = doc + ':' + kind;
    const previous = row.get(key);
    const question = label || previous?.input.label || kind;
    if (!retry && previous && same(previous.names, names)) {
      if (previous.stage === 'kept' && previous.confirmed) return { attached: true, attachmentStatus: 'confirmed', reused: true };
      if (previous.stage === 'uncertain') return { attached: false, attachmentStatus: 'uncertain', reason: 'unverified', reused: true };
    }
    if (!names.length || (previous && !['failed', 'kept','uncertain'].includes(previous.stage))) stop(question);
    // Inspect the actual picker without projecting the previous receipt.
    // All other attachments remain subject to their normal checks.
    const data = ref && await guard.read(tab, ctx, previous);
    const field = data?.fields.find(item => item.ref === ref);
    const input = virtual ? { ref, kind: 'file', label, identity: ref, value: false } : field;
    if (!ref || data?.unreadable || !input?.label || !labelFor[kind].test(input.label)) {
      // The basic handoff still checks the document, empty picker and file
      // receipt. Never authorize a replacement without its previous proof.
      if (input?.value) return { attached: false, reason: 'already' };
      if (previous?.stage === 'kept') stop(question);
      noteFallback(ctx);
      return write();
    }
    if (input.kind !== 'file') stop(question);
    const samePicker = previous?.ref === ref && previous.input.identity === input.identity;
    if (!retry && samePicker && previous.stage === 'kept' && previous.version === fileVersion() &&
        same(previous.names, names) && !input.invalid) stop(question);
    // A file the user or the site put there stays, and the rest of the form goes on.
    if (input.value && (!samePicker || !previous.files?.length || !same(previous.files, input.files))) return { attached: false, reason: 'already' };
    if (!retry && virtual && previous && await fileShown(tab, previous.names)) stop(question);
    const proof = {
      document: doc,
      version: fileVersion(),
      kind,
      ref,
      input: { ...input },
      virtual,
      replace: input.value ? previous.files : undefined,
      names,
      token: randomUUID(),
      stage: 'ready',
    };
    if (formVersion(tab) !== doc || row.get(key) !== previous) stop(question);
    row.set(key, proof);
    let before;
    try {
      before = await guard.begin(tab, ctx, [{ ref, value: true }]);
      await guard.live(tab, ctx, before);
    } catch (error) {
      if (previous) row.set(key, previous);
      else row.delete(key);
      throw error;
    }
    proof.stage = 'uncertain';
    let result;
    try {
      result = await write(proof.replace);
    } catch (error) {
      proof.stage = 'failed';
      throw error;
    }
    if (result?.attachmentStatus === 'uncertain') return result;
    if (result?.attachmentStatus === 'failed') {
      proof.stage = 'failed';
      const current = await guard.read(tab, ctx, proof);
      const selected = current?.fields.find(field => field.ref === ref)?.files || [];
      if (selected.length === names.length && selected.every(([name,size],i) => name === names[i].name && size === names[i].size))
        proof.files = selected;
      return result;
    }
    if (!result?.attached && !result?.leftOpen) proof.stage = 'failed';
    if (
      !result?.attached ||
      (result.leftOpen && result.attachmentStatus !== 'confirmed') ||
      result.shown === false ||
      proof.version !== fileVersion() ||
      doc !== formVersion(tab)
    )
      stop(question);
    proof.stage = 'kept';
    proof.confirmed = result.attachmentStatus === 'confirmed';
    try {
      await guard.finish(tab, ctx, before);
    } catch (error) {
      proof.stage = 'uncertain';
      throw error;
    }
    return result;
  }
  return { inspect, send };
}
module.exports = { reviewAttachments };
