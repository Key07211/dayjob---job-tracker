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
        await steps[index].run(t);
        await t.wait(steps[index].hold ?? 1500);
      }
      tell({ type: 'done' });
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
