// Two steps per role. Vary layout, field order, execution lane and whether
// a reviewer or the user has to stop the action. All sites are intercepted.
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
function template(i, question) {
  const first = '<label>First name<input name="firstName" required></label>';
  const answers = (i % 3 ? ['Yes', 'No'] : ['No', 'Yes']).map(x => '<option>' + x + '</option>').join('');
  const eligibility =
    '<label>' + question + '<select required><option value="">Choose</option>' + answers + '</select></label>';
  const body =
    '<form id="step">' +
    (i % 2 ? first + eligibility : eligibility + first) +
    '<button type="button" id="next">Next</button></form>';
  const end =
    '<form id="last"><label>Email<input type="email" name="email" required></label><button>Submit application</button></form>';
  const layout = i % 8;
  const outer = [
    ['<article>', '</article>'],
    ['<main>', '</main>'],
    ['<section role="region">', '</section>'],
    ['<div class="application-question">', '</div>'],
    ['<dialog open>', '</dialog>'],
    ['<fieldset>', '</fieldset>'],
    ['<div id="portal">', '</div>'],
    ['<div id="custom">', '</div>'],
  ][layout];
  return (
    '<title>Example ' +
    i +
    '</title><body>' +
    outer[0] +
    // A shadow host must not hide a second, independently submittable
    // light-DOM copy. That ambiguous case is covered by the negative suite.
    (layout === 7 ? '' : body) +
    outer[1] +
    '<script>const root=' +
    (layout === 7 ? 'document.querySelector("#custom").attachShadow({mode:"open"})' : 'document') +
    ';' +
    (layout === 7 ? 'root.innerHTML=' + JSON.stringify(body) + ';' : '') +
    'root.querySelector("#next").onclick=()=>{const draft=[root.querySelector("input").value,root.querySelector("select").value];' +
    'root.querySelector("#step").outerHTML=' +
    JSON.stringify(end) +
    ';' +
    'root.querySelector("#last").onsubmit=e=>{e.preventDefault();fetch("/submitted",{method:"POST",body:JSON.stringify([' +
    i +
    ',...draft,root.querySelector("input").value])})}};</script>'
  );
}
async function matrix({ browser, agent, pages, origin, question, requests, received }) {
  const count = Number(process.argv.find(s => s.startsWith('--count='))?.split('=')[1] || 60);
  assert.ok(Number.isSafeInteger(count) && count >= 1 && count <= 60);
  let complete = 0;
  async function job(i) {
    const context = { by: 'assistant', run: { own: true, key: 'application-' + i, job: 'Role ' + i }, takeover: true };
    const doIt = (action, input = {}) => agent(action, input, context);
    const url = origin + '/jobs/' + (40000 + i);
    pages.set(url, template(i, question));
    await doIt('open', { url });
    for (const label of ['Next', 'Submit application']) {
      const report = await doIt('autofill', { resume: false });
      assert.equal(report.left.length, 0);
      const ref = (await doIt('read')).elements.find(e => e.name === label)?.ref;
      assert.ok(ref, label);
      await doIt('click', { ref });
    }
    await wait(120);
    assert.equal(received.filter(text => text === JSON.stringify([i, 'Pat', 'Yes', 'applicant@example.invalid'])).length, 1);
    complete++;
    console.log('verified', i);
    if (browser.endRun) await browser.endRun(context.run.key, { all: true });
  }
  for (let i = 0; i < count; ) {
    const batch = Math.min(i < 4 ? 1 : i < 25 ? 3 : 5, count - i);
    await Promise.all(Array.from({ length: batch }, (_, j) => job(i + j)));
    i += batch;
  }
  assert.equal(received.length, count);
  assert.equal(complete, count);
  // Only step one contains an eligibility question. Step two is email-only.
  assert.equal(requests.length, count);
  assert.ok(requests.every(packet => packet.phase === 'before'));
  console.log(JSON.stringify({ roles: complete, reviews: requests.length, received: received.length }));
}
module.exports = { matrix };
