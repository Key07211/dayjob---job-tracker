// Private smoke transport. Only counts phases and returns fixture decisions.
const http = require('node:http');
const { randomUUID } = require('node:crypto');
const phases = [];
function reviewTransport({ packet }) {
  phases.push(packet.phase);
  const fields = packet.questions.map(q => {
    const city = packet.facts.find(f => f.key === 'city');
    if (q.label === 'City' && city)
      return { id: q.id, meaning: 'city', answer: city.id, evidence: [city.id], status: 'SUPPORTED' };
    if ('draft' in q)
      return { id: q.id, meaning: 'open', answer: '', evidence: [], status: 'SUPPORTED' };
    return { id: q.id, meaning: 'unknown', answer: '', evidence: [], status: 'UNSURE' };
  });
  return { text: JSON.stringify({ fields }), usage: { inputTokens: 50, outputTokens: 20 } };
}

const page = `<!doctype html><meta charset="utf-8">
  <form>
    <label>City<input required></label>
    <label>Why are you interested in this role?<textarea required></textarea></label>
    <label>Referral source<input required></label>
    <button type="button">Add another</button>
    <button type="button">Next</button>
    <button type="button" id="correct">Correct</button>
    <button>Submit application</button>
  </form>
  <script>
    let tries = 0;
    document.querySelector('#correct').onclick = () => document.querySelector('input').removeAttribute('aria-invalid');
    document.querySelector('form').onsubmit = event => {
      event.preventDefault();
      if (++tries === 1) document.querySelector('input').setAttribute('aria-invalid', 'true');
      else fetch('/received', { method: 'POST' });
    };
  </script>`;

async function check({ browser, protection, enabled, until }) {
  let received = 0;
  const site = http.createServer((request, response) => {
    if (request.method === 'POST' && request.url === '/received') received++;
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
    const state = await manage({ type: 'save-profile', applicant: { city: 'test' } });
    if (enabled) await manage({ type: 'policy', settings: { ...state.review, review: true } });
    result.mode = protection.profile().reviewEnabled === enabled;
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
    result.navigation = phases.length === 0;
    const filled = await run('answers', { answers: [
      { ref: ref('City'), value: 'test' },
      { ref: ref('Why are you interested in this role?'), value: 'I enjoy solving problems.' },
      { ref: ref('Referral source'), value: 'test' },
    ] });
    result.filled = filled.answered === 3;
    result.review = phases.join() === (enabled ? 'before,after' : '');
    async function send() {
      const action = click('Submit application').then(() => true, () => false);
      if (!await until(() => !!browser.state().approval, 5000)) return false;
      const card = browser.state().approval;
      const warning = card.warnings?.includes('Referral source') ?? false;
      browser.answer(card.id, true);
      return (await action) && warning === enabled;
    }
    result.confirm = await send();
    result.validation = received === 0 && !(await protection.manage({ type: 'view' })).issues.pending.length;
    await click('Correct');
    result.retry = await send() && await until(() => received === 1, 3000);
    result.singleSend = received === 1 && (await protection.manage({ type: 'view' })).issues.pending.length === Number(enabled);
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
