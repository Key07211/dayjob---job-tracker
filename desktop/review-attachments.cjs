const { randomUUID } = require('node:crypto');

// Attachment evidence stays in this tab. A chooser that loses its receipt
// needs user inspection, never a second automatic click or file transfer.
function reviewAttachments({ guard, fileVersion, formVersion, fileShown, fail, context }) {
  const registry = new WeakMap();
  const stop = () => fail(409, 'ATTACHMENT_UNCONFIRMED');
  const labelFor = {
    resume: /résumé|resume|\bcv\b|简历/i,
    transcript: /transcript|成绩单/i,
    coverLetter: /cover.?letter|求职信/i,
  };
  async function inspect(tab, inventory) {
    const row = registry.get(tab);
    if (!row) return;
    for (const proof of row.values()) {
      if (proof.document !== formVersion(tab)) {
        if (proof.stage !== 'kept' || proof.version !== fileVersion()) stop();
        continue;
      }
      if (proof.version !== fileVersion() || proof.stage === 'uncertain') stop();
      let input = inventory.fields.find(item => item.ref === proof.ref);
      if (!input && (proof.virtual || proof.stage === 'kept')) {
        input = { ...proof.input };
        inventory.fields.push(input);
      }
      if (!input || input.kind !== 'file' || input.identity !== proof.input.identity || input.label !== proof.input.label)
        stop();
      input.fileKind = proof.kind;
      input.proof = proof.token;
      input.planned = proof.stage === 'ready';
      if (proof.stage === 'kept') {
        const keys = input.files || [];
        if (keys.length) {
          if (
            keys.length !== proof.names.length ||
            keys.some(([name, size], i) => name !== proof.names[i].name || size !== proof.names[i].size)
          )
            stop();
          if (proof.files && JSON.stringify(proof.files) !== JSON.stringify(keys)) stop();
          proof.files = keys;
        } else {
          if (proof.files) stop();
          for (const file of proof.names) if (!(await fileShown(tab, [file]))) stop();
        }
        input.value = true;
        input.verified = true;
      }
    }
  }
  async function send(tab, kind, ref, label, names, write, virtual = false) {
    const ctx = context();
    const row = registry.get(tab) || new Map();
    const doc = formVersion(tab);
    const key = doc + ':' + kind;
    if (row.has(key) || !ref || !names.length) stop();
    const data = await guard.read(tab, ctx);
    const field = data.fields.find(item => item.ref === ref);
    const input = virtual ? { ref, kind: 'file', label, identity: ref, value: false } : field;
    if (!input || input.value || input.kind !== 'file' || !labelFor[kind].test(input.label)) stop();
    const proof = {
      document: doc,
      version: fileVersion(),
      kind,
      ref,
      input: { ...input },
      virtual,
      names,
      token: randomUUID(),
      stage: 'ready',
    };
    if (row.has(key)) stop();
    row.set(key, proof);
    registry.set(tab, row);
    let before;
    try {
      before = await guard.begin(tab, ctx, [{ ref, value: true }]);
    } catch (error) {
      row.delete(key);
      throw error;
    }
    await guard.live(tab, ctx, before);
    proof.stage = 'uncertain';
    const result = await write();
    if (
      !result?.attached ||
      result.leftOpen ||
      result.shown === false ||
      proof.version !== fileVersion() ||
      doc !== formVersion(tab)
    )
      stop();
    proof.stage = 'kept';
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
