// The guided part of the simulation: for the module named in the address (#today, #assistant, …) a pointer goes
// through the real interface step by step, clicking and typing the way a person would, while the page around this
// one (index.html) shows a line about each step. A click of the visitor's own stops it: the window is theirs then.
(() => {
  'use strict';
  const SIM = window.__SIM;
  const LANG = SIM.lang === 'en' ? 1 : 0;
  const module = SIM.module;
  const tell = message => { if (window.parent !== window) window.parent.postMessage({ dayjobSim: true, module: module?.id || null, ...message }, '*'); };
  class Stop extends Error {}
  let turn = 0;
  let playing = false;

  const style = document.createElement('style');
  style.textContent = `#sim-cursor{position:fixed;left:0;top:0;z-index:2147483600;pointer-events:none;width:24px;height:24px;transform:translate(720px,470px);transition:transform .65s cubic-bezier(.3,.1,.2,1),opacity .3s;opacity:0;filter:drop-shadow(0 2px 3px rgba(0,0,0,.35))}
#sim-cursor.on{opacity:1}#sim-cursor i{position:absolute;left:-15px;top:-15px;width:30px;height:30px;border-radius:50%;border:2px solid #f2b63c;opacity:0}
#sim-cursor.tap i{animation:sim-tap .45s ease-out}@keyframes sim-tap{from{opacity:.95;transform:scale(.3)}to{opacity:0;transform:scale(1.6)}}
#sim-ring{position:fixed;z-index:2147483500;pointer-events:none;border:2px solid #f2b63c;border-radius:16px;box-shadow:0 0 0 5px rgba(242,182,60,.22);opacity:0;transition:opacity .3s,left .45s,top .45s,width .45s,height .45s}
#sim-ring.on{opacity:1}`;
  const cursor = document.createElement('div');
  cursor.id = 'sim-cursor';
  cursor.innerHTML = '<i></i><svg viewBox="0 0 24 24" width="24" height="24"><path d="M4 2l15 11.5-6.6 1 3.9 7-2.6 1.4-3.8-7.1L5 20z" fill="#1f2a37" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/></svg>';
  const ring = document.createElement('div');
  ring.id = 'sim-ring';
  document.head.append(style);
  document.body.append(ring, cursor);

  const visible = node => Boolean(node && node.getClientRects().length);
  const all = selector => [...document.querySelectorAll(selector)].filter(visible);
  // The first visible element whose words are, start with, or hold one of the given texts.
  const byText = (selector, ...texts) => {
    const nodes = all(selector);
    const words = node => node.textContent.trim();
    return nodes.find(node => texts.includes(words(node))) || nodes.find(node => texts.some(text => words(node).startsWith(text))) || nodes.find(node => texts.some(text => words(node).includes(text))) || null;
  };
  const key = view => () => document.querySelector(`.pkey[data-view="${view}"]`);
  // The card (section) under a heading that starts with one of the given texts.
  const card = (...texts) => () => all('main h2, main h3').find(head => texts.some(text => head.textContent.trim().startsWith(text)))?.closest('section') || null;
  // Settings: a page in its menu, and a group of rows on the page that is open.
  const page = id => () => all(`.settings-menu [aria-controls="screen-${id}"]`)[0] || null;
  const group = (...texts) => () => all('.settings-screen .set-head').find(head => texts.some(text => head.textContent.trim().startsWith(text)))?.closest('section') || null;

  function tools(token) {
    const check = () => { if (token !== turn) throw new Stop(); };
    const wait = async ms => { await SIM.wait(ms / SIM.speed); check(); };
    const until = async (probe, ms = 12000) => {
      const end = performance.now() + ms;
      for (;;) {
        const found = probe();
        if (found) return found;
        if (performance.now() > end) throw new Error(`nothing for ${probe}`);
        await wait(80);
      }
    };
    const inView = node => { const box = node.getBoundingClientRect(); return box.top >= 40 && box.bottom <= innerHeight - 10; };
    const move = async (probe, { dx = 0, dy = 0 } = {}) => {
      const node = typeof probe === 'function' ? await until(probe) : probe;
      if (!inView(node)) { node.scrollIntoView({ block: 'center', behavior: 'smooth' }); await wait(450); }
      const box = node.getBoundingClientRect();
      cursor.style.transform = `translate(${Math.round(box.left + Math.min(box.width / 2, 220) + dx)}px,${Math.round(box.top + box.height / 2 + dy)}px)`;
      await wait(700);
      return node;
    };
    const tap = async () => { cursor.classList.remove('tap'); void cursor.offsetWidth; cursor.classList.add('tap'); await wait(140); };
    return {
      wait, until, move,
      async click(probe, after = 900) { const node = await move(probe); await tap(); node.click(); await wait(after); return node; },
      // Into a field React keeps: the value goes in the way typing puts it there, a few letters at a time.
      async type(probe, text) {
        const node = await move(probe);
        await tap();
        node.focus();
        const set = Object.getOwnPropertyDescriptor(node.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value').set;
        for (let at = 1; at <= text.length; at += 1) { set.call(node, text.slice(0, at)); node.dispatchEvent(new Event('input', { bubbles: true })); await wait(LANG ? 28 : 70); }
        await wait(350);
      },
      async show(probe, hold = 1800, pad = 6) {
        const node = typeof probe === 'function' ? await until(probe) : probe;
        if (!inView(node) && node.getBoundingClientRect().height < innerHeight - 80) { node.scrollIntoView({ block: 'center', behavior: 'smooth' }); await wait(450); }
        const box = node.getBoundingClientRect();
        const top = Math.max(box.top - pad, 36);
        Object.assign(ring.style, { left: `${box.left - pad}px`, top: `${top}px`, width: `${box.width + pad * 2}px`, height: `${Math.min(box.bottom + pad, innerHeight - 4) - top}px` });
        ring.classList.add('on');
        await wait(hold);
        ring.classList.remove('on');
        await wait(250);
      },
      async scroll(probe, by, steps = 30) {
        const node = typeof probe === 'function' ? await until(probe) : probe;
        for (let step = 0; step < steps; step += 1) { node.scrollTop += by / steps; await wait(16); }
      },
    };
  }

  const scroller = () => all('main, main *').find(node => node.scrollHeight > node.clientHeight + 60 && /auto|scroll/.test(getComputedStyle(node).overflowY) && node.getBoundingClientRect().width > 600) || document.scrollingElement;
  const STEPS = {
    today: [
      { say: ['每天自动抓取新岗位，再按你的简历逐个打分。', 'New jobs come in every day, each scored against your resume.'],
        run: async t => { await t.show(() => document.querySelector('.posting-list'), 2200); } },
      { say: ['点开一个岗位：多少分、哪里匹配、差在哪。', 'Open a job: its score, what fits and what is missing.'],
        run: async t => { await t.click(() => byText('.posting-row', 'Machine Learning Engineer, New Grad'), 1100); await t.show(() => document.querySelector('.score-card'), 2600); } },
      { say: ['换成按匹配度排序，高分的排在前面。', 'Sort by match: the best fits come first.'],
        run: async t => { await t.click(() => byText('button.picker', '最新发布', 'Newest posted'), 700); await t.click(() => byText('[role=option]', '匹配度', 'Best match'), 1200); } },
      { say: ['感兴趣就先收藏，投了就点“我已投递”，开始追踪。', 'Save what you like; mark it applied and tracking starts.'],
        run: async t => { await t.click(() => byText('.posting-detail button', '收藏', 'Save'), 1300); await t.show(() => byText('.posting-detail button', '我已投递', 'I applied'), 1600, 4); } },
    ],
    assistant: [
      { say: ['想做什么，直接跟助手说。', 'Whatever you want done, tell the assistant.'],
        run: async t => { await t.click(() => byText('button', '小对话', 'Side chat'), 1200); await t.until(() => document.querySelector('.asst-compose textarea')); } },
      { say: ['它先查你的岗位数据，再回答。', 'It looks up your own jobs, then answers.'],
        run: async t => {
          const done = SIM.chats || 0;
          await t.click(() => byText('button', window.SIM_CHAT.scripts[0].ask[LANG]), 600);
          await t.until(() => (SIM.chats || 0) > done, 60000);
        }, hold: 2600 },
      { say: ['让它去投分数最高的那个。', 'Ask it to apply to the highest-scoring one.'],
        run: async t => {
          await t.type(() => document.querySelector('.asst-compose textarea'), window.SIM_CHAT.scripts[1].ask[LANG]);
          await t.click(() => document.querySelector('.asst-send'), 600);
          await t.until(() => SIM.browser.state().tabs.length > 0, 30000);
        }, hold: 300 },
      { say: ['它在内置浏览器里打开申请页，按你的申请资料填表。点“浏览器”就能看着它做。', 'It opens the page in the built-in browser and fills in the form from your profile. Click Browser to watch.'],
        run: async t => {
          const done = SIM.chats || 0;
          await t.click(key('browser'), 400);
          await t.until(() => (SIM.chats || 0) > done || !SIM.chatting, 90000);
        }, hold: 1600 },
      { say: ['还缺的两项它列了出来。提交之前，它会先问你。', 'It lists the two things still missing, and asks you before anything is sent.'],
        run: async t => { await t.show(() => all('.asst-turn, .asst-message, .asst-thread > *').pop() || document.querySelector('.asst-compose'), 2600); } },
    ],
    browser: [
      { say: ['自己投的时候，点岗位里的“公司申请页”：它在 Dayjob 自带的浏览器里打开。', 'Applying yourself? Click “Company apply page”: it opens in Dayjob’s own browser.'],
        run: async t => {
          await t.click(() => byText('.posting-row', 'Data Analyst'), 1000);
          await t.click(() => byText('.posting-detail button', '公司申请页', 'Company apply page'), 1200);
          await t.until(() => document.querySelector('.browser-assist'));
        }, hold: 1800 },
      { say: ['右边的浏览器助手认得这个岗位。点“自动填写”，它按你的申请资料把表填好。', 'The helper at the right knows this job. Click Autofill: the form is filled in from your application profile.'],
        run: async t => {
          await t.click(() => byText('.browser-assist button', '自动填写', 'Autofill'), 400);
          await t.until(() => /已填写|Filled \d/.test(document.querySelector('.browser-assist')?.innerText || ''), 30000);
        }, hold: 1200 },
      { say: ['填了哪些、还剩哪些要你自己来，都列在这里。', 'What was filled in, and what is left for you, is listed here.'],
        run: async t => { await t.show(() => document.querySelector('.browser-assist'), 2600, 2); } },
      { say: ['投出去之后，Dayjob 自己把它收进投递追踪。', 'Once it is sent, Dayjob records the application by itself.'],
        run: async t => { await t.show(() => byText('.browser-assist label', '投出后自动收录', 'Record applications by itself'), 2200, 5); } },
    ],
    track: [
      { say: ['投过的每一份都在这里：从已投递到 Offer，一眼看清。', 'Every application is here, from applied to offer at a glance.'],
        run: async t => { await t.show(() => document.querySelector('.funnel'), 2400); } },
      { say: ['点开一份：改状态、记备注、定下次跟进。', 'Open one: change its status, add a note, set the next follow-up.'],
        run: async t => { await t.click(() => byText('.applications .split button', 'Pinecone Payments'), 1300); await t.show(() => document.querySelector('.status-editor'), 2400); } },
      { say: ['每一步都记在时间线上。', 'Each step is kept on its timeline.'],
        run: async t => { await t.show(() => document.querySelector('.timeline'), 2200); } },
      { say: ['主页汇总这周的进度和你定的目标。', 'Home sums up the week and the goals you set.'],
        run: async t => { await t.click(key('home'), 1600); await t.show(() => document.querySelector('.goals-panel'), 2400); } },
      { say: ['往下还有每天投了多少、哪个渠道回音多、哪些该跟进了。', 'Further down: applications per day, which sources answer, and what needs a follow-up.'],
        run: async t => { await t.scroll(scroller, 560); await t.wait(1600); await t.scroll(scroller, 560); await t.wait(900); } },
    ],
    searches: [
      { say: ['存几个搜索，Dayjob 每天按它们去 LinkedIn、Indeed 等来源抓岗位。', 'Save a few searches: Dayjob runs them every day on LinkedIn, Indeed and more.'],
        run: async t => { await t.show(card('保存的搜索', 'Saved searches'), 2600); } },
      { say: ['想盯的公司，贴上招聘页链接就能关注。', 'Follow a company by pasting the link to its careers page.'],
        run: async t => { await t.show(card('关注的公司', 'Followed companies'), 2400); } },
      { say: ['不知道搜什么？让 AI 读你的简历，推荐搜索和公司。', 'Not sure what to search? AI reads your resume and suggests searches and companies.'],
        run: async t => { await t.show(card('AI 按简历推荐', 'Suggestions from your resumes'), 2400); } },
      { say: ['每次抓到多少、新增多少，都留着记录。', 'Every run is kept: how many it found and how many were new.'],
        run: async t => { await t.show(card('最近的抓取', 'Recent searches'), 2400); } },
    ],
    schedules: [
      { say: ['每日抓取、岗位还在不在、申请有没有新进展，都按定时自己跑。', 'The daily fetch, the check that jobs are still open and the status check all run on a schedule.'],
        run: async t => { await t.show(() => document.querySelector('.schedules-page section, .schedules-page .card-section') || document.querySelector('main section section'), 2800); } },
      { say: ['也可以自己加一个，比如“定时投递”。', 'Add one of your own, such as scheduled applying.'],
        run: async t => {
          await t.click(() => byText('button', '新建定时', 'New schedule'), 1100);
          await t.click(() => all('button[role=combobox]').find(node => /岗位还在吗|Are the jobs still open/.test(node.textContent)), 700);
          await t.click(() => byText('[role=option]', '定时投递', 'Scheduled applying'), 1200);
        } },
      { say: ['每次投几个、多少分以上才投、要不要先问你，都由你定。', 'How many each time, from what score, and whether it asks you first: all yours to set.'],
        run: async t => { await t.show(() => document.querySelector('.panel-form'), 2800); await t.click(() => byText('.panel-form button', '取消', 'Cancel'), 600); } },
    ],
    resume: [
      { say: ['上传最多 3 份简历，每个岗位用最对口的那一份来打分。', 'Upload up to three resumes: each job is scored with the one that fits it best.'],
        run: async t => { await t.show(card('简历（', 'Resumes ('), 2600); } },
      { say: ['申请资料只填一次，自动填写和助手都用它。', 'Fill in your application profile once: autofill and the assistant both use it.'],
        run: async t => { await t.click(() => byText('.fold-toggle', '申请资料', 'Application profile'), 1300); await t.show(card('申请资料', 'Application profile'), 2400); } },
    ],
    skills: [
      { say: ['把抓到的岗位合起来看：市场上最常要哪些技能。', 'All fetched jobs taken together: the skills the market asks for most.'],
        run: async t => { await t.show(() => document.querySelector('.skill-band'), 2800); } },
      { say: ['学历、工作年限、工作许可的要求也统计出来。', 'Degree, years of experience and work authorization are counted too.'],
        run: async t => { await t.show(() => document.querySelector('.requirement')?.parentElement, 2600); } },
      { say: ['点一个技能，看是哪些岗位在要它。', 'Click a skill to see which jobs ask for it.'],
        run: async t => { await t.click(() => byText('.skill-row', 'Airflow'), 2200); } },
    ],
    settings: [
      { say: ['用哪个模型打分、什么时候打，你来选。', 'Which model scores, and when, is your choice.'],
        run: async t => { await t.click(page('models'), 500); await t.show(() => document.querySelector('#models .set-columns'), 1800); await t.click(page('scoring'), 500); await t.show(group('什么时候打分', 'When to score'), 1800, 4); } },
      { say: ['分数怎么算也能调：六个分项各占多少。', 'The score itself is adjustable: how much each of the six parts counts.'],
        run: async t => { await t.show(group('评分公式', 'Score formula'), 2800, 4); } },
      { say: ['连接你在用的助手：Claude、Codex 或 Gemini 可以直接读你的岗位、更新投递。', 'Connect the assistant you use: Claude, Codex or Gemini can read your jobs and update your applications.'],
        run: async t => { await t.click(page('mcp'), 500); await t.show(() => all('.set-cables')[0]?.closest('section'), 2400); } },
      { say: ['密码箱：登录过的网站下次自动填好，密码只加密存在这台电脑上。', 'The vault: sites you signed in to are filled in next time, and passwords stay encrypted on this computer.'],
        run: async t => { await t.click(page('vault'), 500); await t.show(group('密码', 'Passwords'), 2400); } },
      { say: ['白天和夜晚各有一套配色，到点自己换，也可以点这个开关。', 'Day and night each have their own colours: by the clock, or with this switch.'],
        run: async t => { await t.click(() => document.querySelector('button.daynight'), 3400); } },
      { say: ['界面是中英双语的，随时可以切换。', 'The interface comes in Chinese and English: switch whenever you like.'],
        run: async t => { await t.click(page('look'), 500); await t.show(() => all('.settings-screen .segmented button[lang="en"]')[0]?.parentElement, 2200, 5); } },
    ],
  };

  async function play() {
    if (!module || !STEPS[module.id]) return;
    const token = ++turn;
    const t = tools(token);
    playing = true;
    try {
      await t.until(() => document.querySelector('.pkey'), 20000);
      await t.wait(700);
      cursor.classList.add('on');
      const steps = STEPS[module.id];
      for (let index = 0; index < steps.length; index += 1) {
        tell({ type: 'step', index, total: steps.length, caption: steps[index].say[LANG] });
        console.debug(`[sim step] ${index + 1}/${steps.length} ${steps[index].say[LANG]}`);
        await steps[index].run(t);
        await t.wait(steps[index].hold ?? 1500);
      }
      tell({ type: 'done' });
      console.debug('[sim step] done');
    } catch (failure) {
      if (!(failure instanceof Stop)) { console.error('[sim tour]', failure.message); tell({ type: 'done', failed: failure.message }); }
    } finally {
      if (token === turn) { playing = false; cursor.classList.remove('on'); ring.classList.remove('on'); }
    }
  }
  const free = () => { if (!playing) return; turn += 1; playing = false; cursor.classList.remove('on'); ring.classList.remove('on'); tell({ type: 'free' }); };
  // The visitor's own click takes the window over.
  window.addEventListener('pointerdown', event => { if (event.isTrusted) free(); }, true);
  window.addEventListener('message', event => {
    const message = event.data;
    if (!message || message.dayjobSim !== true) return;
    if (message.cmd === 'free') free();
    if (message.cmd === 'speed') SIM.speed = Number(message.value) || 1;
  });
  SIM.play = play;
  tell({ type: 'ready' });
  if (module) void play();
})();
