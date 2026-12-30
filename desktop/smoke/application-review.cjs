// Private smoke transport. Only counts phases and returns fixture decisions.
const http = require('node:http');
const { randomUUID } = require('node:crypto');
const phases = [];
function reviewTransport({ packet }) {
  phases.push(packet.phase);
  const fields = packet.questions.map(q => {
    const item = packet.facts.find(f => f.key === 'salary');
    if (!item || q.label !== 'Desired salary') throw new Error('REVIEW_PRIVATE');
    return { id: q.id, meaning: item.key, answer: item.id, evidence: [item.id], status: 'SUPPORTED' };
  });
  return { text: JSON.stringify({ fields }), usage: { inputTokens: 50, outputTokens: 20 } };
}

const page = `<!doctype html><meta charset="utf-8">
  <form>
    <label>City<input required></label>
    <label>Why are you interested in this role?<textarea required></textarea></label>
    <label>Desired salary<input required></label>
    <button type="button">Add another</button>
    <button type="button">Next</button>
    <button type="button" id="correct">Correct</button>
    <button type="button" id="finish">Submit application</button>
  </form>
  <script>
    let tries = 0;
    document.querySelector('#correct').onclick = () => document.querySelector('input').removeAttribute('aria-invalid');
    document.querySelector('#finish').onclick = event => {
      event.preventDefault();
      if (++tries === 1) document.querySelector('input').setAttribute('aria-invalid', 'true');
      else document.querySelector('#finish').textContent = 'Dry run complete';
    };
  </script>`;

async function check({ browser, protection, mode, until }) {
  let received = 0;
  const site = http.createServer((request, response) => {
    if (request.method !== 'GET') received++;
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end(request.url === '/jobs/123' ? page : '<a href="/jobs/123">Apply now</a>');
  });
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  const result = {};
  const manage = async input => {
    const state = await protection.manage({ type: 'view' });
    return protection.manage({ nonce: state.nonce, baseRevision: state.profile.revision, changeId: randomUUID(), ...input });
  };
  const run = (action, args = {}, context = {}) => browser.agent(action, args, { by: 'assistant', ...context });
  try {
    const state = await manage({ type: 'save-profile', applicant: { city: 'test', salary: '100' } });
    if (mode !== 'basic') await manage({ type: 'policy', settings: { ...state.review, mode } });
    result.mode = protection.profile().reviewMode === mode;
    browser.setAutoTrack(false);
    browser.setAutoSubmit(false);
    await run('open', { url: 'http://127.0.0.1:' + site.address().port + '/start' });
    const start = await run('read');
    await run('click', { ref: start.elements.find(item => item.name === 'Apply now').ref });
    result.opened = true;
    const { elements } = await run('read');
    const ref = name => elements.find(e => e.name === name)?.ref;
    const click = name => run('click', { ref: ref(name) });
    await click('Add another');
    await click('Next');
    const expected = { basic: '', smart: 'before', independent: 'before,after' }[mode];
    result.navigation = phases.join() === expected && !browser.state().approval;
    const filled = await run('answers', { answers: [
      { ref: ref('City'), value: 'test' },
      { ref: ref('Why are you interested in this role?'), value: 'I enjoy solving problems.' },
      { ref: ref('Desired salary'), value: '100' },
    ] });
    result.filled = filled.answered === 3;
    const reviewed = mode === 'independent' ? expected + ',after' : expected;
    result.review = phases.join() === reviewed;
    async function send() {
      const action = click('Submit application').then(() => true, () => false);
      if (!await until(() => !!browser.state().approval, 5000)) return false;
      const card = browser.state().approval;
      const warning = !!card.warnings?.length;
      browser.answer(card.id, true);
      return (await action) && !warning;
    }
    result.confirm = await send();
    result.validation = received === 0 && !(await protection.manage({ type: 'view' })).issues.pending.length;
    await click('Correct');
    result.retry = await send() && (await run('read')).elements.some(item => item.name === 'Dry run complete');
    // The dry run leaves the form visible without a receipt. Check the
    // pending attempt before simulating the user's confirmation.
    const pending = (await protection.manage({ type: 'view' })).issues.pending;
    result.unconfirmed = pending.length === (mode === 'basic' ? 0 : 1);
    if (mode !== 'basic' && result.unconfirmed)
      await manage({ type: 'reconcile', intent: pending[0].id, decision: 'sent' });
    result.singleSend = (await protection.manage({ type: 'view' })).issues.pending.length === 0 && await run('read').then(view =>
      view.elements.filter(e => e.name === 'Dry run complete').length === 1);
    result.noSubmission = received === 0;
    result.reused = phases.join() === reviewed;
    result.ok = Object.values(result).every(Boolean);
  } catch (error) {
    result.error = /^[A-Z_]+$/.test(error.message) ? error.message : 'SMOKE_FAILED';
    result.ok = false;
  } finally {
    site.close();
  }
  return result;
}
module.exports = { reviewTransport, check };
