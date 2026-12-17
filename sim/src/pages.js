// The web pages of the simulation's browser. The real Dayjob browser opens real sites; here a job's link opens a
// made-up careers page for that job with an application form, and any other address a page that says so.
(() => {
  'use strict';
  const esc = text => String(text ?? '').replace(/[&<>"]/g, mark => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[mark]));
  const CSS = `:host{all:initial}*{box-sizing:border-box}.page{font-family:Inter,"Segoe UI",Arial,"PingFang SC","Microsoft YaHei",sans-serif;color:#1d2433;background:#fff;min-height:100%;font-size:15px;line-height:1.55}
header{padding:16px 40px;border-bottom:1px solid #e6e8ee;font-weight:700;color:#1f6f5c;display:flex;justify-content:space-between;align-items:center}
.tag{font-weight:600;font-size:11px;color:#7a8394;border:1px solid #d7dbe3;border-radius:999px;padding:2px 9px;letter-spacing:.02em}
main{max-width:720px;margin:0 auto;padding:26px 40px 60px}h1{font-size:27px;margin:0 0 6px;line-height:1.25}.meta{color:#5b6475;margin-bottom:16px}
h2{font-size:19px;margin:26px 0 4px}ul{padding-left:20px;margin:6px 0}p{margin:8px 0}
label{display:block;font-weight:600;font-size:14px;margin:14px 0 6px}input,textarea,select{width:100%;border:1px solid #c9ced8;border-radius:6px;padding:9px 11px;font:inherit;background:#fff;color:inherit;transition:box-shadow .25s,border-color .25s}
.row{display:flex;gap:16px}.row>div{flex:1}.file{border:1px dashed #c9ced8;border-radius:6px;padding:11px;color:#7a8394;font-size:14px}
.on{border-color:#1f6f5c;box-shadow:0 0 0 3px rgba(31,111,92,.2)}
button{margin-top:22px;background:#1f6f5c;color:#fff;border:0;border-radius:6px;padding:11px 22px;font:inherit;font-weight:600;cursor:pointer}
.sent{margin-top:14px;color:#5b6475;font-size:14px}.blank{display:grid;place-items:center;min-height:100%;text-align:center;color:#5b6475;padding:40px}.blank b{display:block;font-size:20px;color:#1d2433;margin-bottom:8px}
.blank a{display:block;margin-top:10px;color:#1f6f5c;cursor:pointer;text-decoration:underline}`;

  // The first parts of a posting's own text, as the page's description.
  const about = posting => {
    const out = [];
    let list = false;
    for (const line of String(posting.description || '').split('\n').slice(0, 16)) {
      const item = /^- (.*)/.exec(line);
      if (list && !item) { out.push('</ul>'); list = false; }
      if (/^## /.test(line)) out.push(`<h2>${esc(line.slice(3))}</h2>`);
      else if (item) { if (!list) { out.push('<ul>'); list = true; } out.push(`<li>${esc(item[1])}</li>`); }
      else if (line.trim()) out.push(`<p>${esc(line.replace(/\*\*/g, ''))}</p>`);
    }
    if (list) out.push('</ul>');
    return out.join('');
  };

  function job(posting, sim) {
    const { tr, wait } = sim;
    const why = `Why do you want to work at ${posting.company}?`;
    const node = document.createElement('div');
    node.className = 'page';
    node.innerHTML = `<style>${CSS}</style><header><span>${esc(posting.company)} Careers</span><span class="tag">${tr('模拟网页', 'Simulated page')}</span></header><main>
<h1>${esc(posting.title)}</h1><div class="meta">${esc(posting.location || '')} · Full-time</div>${about(posting)}
<h2>Apply for this job</h2><form>
<div class="row"><div><label for="fn">First Name *</label><input id="fn" name="first_name"></div><div><label for="ln">Last Name *</label><input id="ln" name="last_name"></div></div>
<label for="em">Email *</label><input id="em" type="email" name="email">
<label for="ph">Phone</label><input id="ph" name="phone">
<label>Resume/CV *</label><div class="file" id="cv">Attach a file (PDF, DOCX)</div>
<label for="li">LinkedIn Profile</label><input id="li" name="linkedin">
<label for="au">Are you legally authorized to work in the United States? *</label><select id="au"><option value="">Select…</option><option>Yes</option><option>No</option></select>
<label for="why">${esc(why)} *</label><textarea id="why" rows="4"></textarea>
<button type="submit">Submit application</button><div class="sent" hidden>${tr('这是模拟演示，不会真的提交。', 'This is a simulation: nothing is sent.')}</div></form></main>`;
    node.querySelector('form').addEventListener('submit', event => { event.preventDefault(); node.querySelector('.sent').hidden = false; });
    const field = id => node.querySelector(`#${id}`);
    return {
      node,
      title: `${posting.title} · ${posting.company} Careers`,
      // What Dayjob's autofill does on a form like this: the applicant's own details go in, one field after another;
      // the file and the free question are left for the user.
      async fill(applicant) {
        const plan = [['fn', 'First Name', 'firstName', applicant.firstName], ['ln', 'Last Name', 'lastName', applicant.lastName], ['em', 'Email', 'email', applicant.email],
          ['ph', 'Phone', 'phone', applicant.phone], ['li', 'LinkedIn Profile', 'linkedin', applicant.linkedin],
          ['au', 'Are you legally authorized to work in the United States?', 'workAuthorized', applicant.workAuthorized === 'yes' ? 'Yes' : applicant.workAuthorized === 'no' ? 'No' : '']];
        const filled = [];
        for (const [id, label, key, value] of plan) {
          const input = field(id);
          if (!value || input.value) continue;
          input.scrollIntoView({ block: 'center', behavior: 'smooth' });
          input.classList.add('on');
          await wait(140 / sim.speed);
          if (input.tagName === 'SELECT') input.value = value;
          else for (let at = 1; at <= value.length; at += 3) { input.value = value.slice(0, at + 2); await wait(16 / sim.speed); }
          await wait(160 / sim.speed);
          input.classList.remove('on');
          filled.push({ label, key });
        }
        const left = [];
        left.push({ label: 'Resume/CV', kind: 'file' });
        if (!field('why').value) left.push({ label: why, kind: 'text' });
        return { filled, left, resume: { attached: false, reason: 'no-file', field: 'Resume/CV' } };
      },
      extract: () => ({ url: posting.applyUrl || posting.jobUrl, title: posting.title, company: posting.company, location: posting.location || '', remote: Boolean(posting.isRemote),
        datePosted: posting.datePosted || null, employmentType: [], description: posting.description || '', structured: true }),
    };
  }

  function other(url, sim) {
    const { tr } = sim;
    const node = document.createElement('div');
    node.className = 'page';
    const blank = url === 'about:blank';
    let site = '';
    try { site = new URL(url).hostname; } catch { site = url; }
    node.innerHTML = `<style>${CSS}</style><div class="blank"><div><b>${blank ? tr('新标签页', 'New tab') : esc(site)}</b>${tr('模拟演示里不会打开真实的网站。', 'The simulation does not open real websites.')}<br>${tr('可以打开演示数据里的申请页：', 'Open an application page from the demo data:')}<span class="links"></span></div></div>`;
    const links = node.querySelector('.links');
    for (const id of ['in-c0ffee0000000002', 'li-4100000005']) {
      const posting = sim.posting(id);
      if (!posting) continue;
      const link = document.createElement('a');
      link.textContent = `${posting.company} · ${posting.title}`;
      link.addEventListener('click', () => window.dayjobDesktop.browser.go(posting.applyUrl || posting.jobUrl));
      links.append(link);
    }
    return { node, title: blank ? tr('新标签页', 'New tab') : site };
  }

  window.SIM_PAGES = { make(url, sim) { const posting = sim.postingByUrl(url); return posting ? job(posting, sim) : other(url, sim); } };
})();
