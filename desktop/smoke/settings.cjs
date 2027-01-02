const fs = require('node:fs');
const path = require('node:path');

// Runs in the app window. Keep reports to step names and geometry only.
async function checkScreens(narrow) {
  const ids = ['models', 'scoring', 'accounts', 'mcp', 'daily', 'tracking', 'notify', 'assistant', 'vault', 'browser', 'look', 'performance', 'sound', 'background'];
  const one = selector => document.querySelector(selector);
  const all = selector => [...document.querySelectorAll(selector)];
  const visible = node => Boolean(node?.getClientRects().length);
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function wait(test) {
    const end = Date.now() + 3000;
    while (!test() && Date.now() < end) await pause(40);
    return Boolean(test());
  }
  const pane = one('.settings-pane');
  const outer = one('.main-view');
  const picker = one('.settings-picker');
  const menu = one('.settings-menu');
  const current = () => one('.settings-screen:not([hidden])');
  const missed = [];
  const button = id => one('.settings-menu [aria-controls="screen-' + id + '"]');
  if (!pane || visible(menu) === narrow || visible(picker) !== narrow || all('.settings-menu button').length !== ids.length) return ['layout'];
  if (narrow && Math.abs(one('.settings-layout').clientWidth - 380) > 1) return ['width'];
  async function choose(id) {
    pane.scrollTop = pane.scrollHeight;
    if (narrow) {
      one('.settings-picker').click();
      const options = () => all('.picker-list:not(.closing) [role=option]');
      if (!await wait(() => options().length === ids.length && all('.picker-list:not(.closing) .picker-group').length === 4)) return false;
      const item = options()[ids.indexOf(id)];
      item.scrollIntoView({ block: 'nearest' });
      item.click();
    } else button(id).click();
    return wait(() => current()?.dataset.screen === id && document.activeElement === current().querySelector('h2'));
  }
  // Re-picking a model should only close the list. Observe the real save path
  // without inspecting request bodies or recording any settings values.
  async function repickModel(control, list, step) {
    const selected = list.querySelector('[role=option][aria-selected=true]');
    if (!selected) { missed.push(step + '-selection'); return; }
    const original = window.fetch;
    let saves = 0;
    const note = one('.set-saved-slot');
    const observer = new MutationObserver(() => { if (note.textContent) missed.push(step + '-saved-note'); });
    if (note) observer.observe(note, { childList: true, subtree: true, characterData: true });
    window.fetch = (path, options) => {
      if (options?.method === 'PATCH' && (path === '/api/settings' || path === '/api/assistant/settings')) saves++;
      return original(path, options);
    };
    try {
      selected.click();
      if (!await wait(() => control.getAttribute('aria-expanded') === 'false')) missed.push(step + '-close');
      if (saves) missed.push(step + '-save');
    } finally {
      window.fetch = original;
      observer.disconnect();
    }
  }
  if (!narrow) {
    button('models').focus();
    for (const [key, id] of [['ArrowDown', 'scoring'], ['ArrowUp', 'models']]) {
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      if (document.activeElement !== button(id)) missed.push(key);
    }
  }
  for (const id of ids) {
    if (!await choose(id)) { missed.push(id + '-focus'); continue; }
    await pause(70);
    const screen = current();
    const heading = screen.querySelector('h2').getBoundingClientRect();
    const bounds = pane.getBoundingClientRect();
    const overflow = [screen, pane, outer, menu, one('.settings-hub'), one('.settings-layout'), ...screen.querySelectorAll('.set-group, .set-sheet')]
      .filter(node => node.scrollWidth > node.clientWidth + 1).map(node => [node.classList[0], node.scrollWidth - node.clientWidth]);
    if (all('.settings-screen').filter(visible).length !== 1 || button(id).getAttribute('aria-current') !== 'page'
      || pane.scrollTop || heading.top < bounds.top - 1 || heading.top > bounds.top + 24 || heading.bottom > bounds.bottom
      || outer.scrollTop || outer.scrollHeight > outer.clientHeight + 1 || window.scrollY || overflow.length) {
      missed.push({ id, overflow, top: Math.round(heading.top - bounds.top), outer: outer.scrollHeight - outer.clientHeight });
    }
    if (id === 'models') {
      // 投递策略: one of three or 自定义, with the tier and the review beside it.
      if (!await wait(() => all('#models [data-strategy]').length === 4)) missed.push('strategies');
      if (all('#models .set-strategy [role=combobox]').map(item => item.dataset.name).join() !== 'strategyTier,strategyReview') missed.push('strategy-pickers');
      // The heading, the sheets and the last row's sheet start on one line.
      const sheets = all('#models .set-sheet');
      const words = document.createRange();
      words.selectNodeContents(screen.querySelector('h2'));
      const edge = words.getBoundingClientRect().left;
      if (!visible(one('#models .manage-accounts')) || sheets.length !== 5) missed.push('models-link');
      else if ([sheets[0], sheets.at(-1)].some(sheet => Math.abs(sheet.getBoundingClientRect().left - edge) > 1)) missed.push('models-link-left');
    }
    if (id === 'scoring' && all('#scoring [data-skills-model=link]').length !== 1) missed.push('skills-model-link');
    if (id === 'models') {
      // Service and model for each kind of work: a service list names services only, and a model list holds the models
      // of the service chosen above it.
      const pickers = all('#models [role=combobox]').filter(item => !item.closest('.set-strategy'));
      if (pickers.length !== 7) missed.push(id + '-pickers');
      const FAMILY = { Claude: /^Claude /, Codex: /^GPT-/, OpenAI: /^GPT-/, Gemini: /^Gemini / };
      for (const [index, control] of pickers.entries()) {
        const name = control.dataset.name;
        control.scrollIntoView({ block: 'nearest' });
        control.click();
        const list = () => document.getElementById(control.getAttribute('aria-controls'));
        if (!await wait(() => list()?.querySelector('[role=option]'))) missed.push(id + '-picker-open-' + index);
        else if (name !== 'effort') {
          const entries = [...list().querySelectorAll('[role=option]')].map(item => item.textContent);
          if (['provider', 'engine', 'helperEngine'].includes(name)) {
            if (list().querySelector('.picker-group')) missed.push('service-groups-' + name);
            if (new Set(entries).size !== entries.length || entries.some(label => label.includes(' · '))) missed.push('service-names-' + name);
            const wanted = ['Claude Code', 'Codex', 'Gemini CLI', 'Antigravity'];
            if (!wanted.every(label => entries.includes(label))) missed.push('services-' + name);
          } else {
            const service = pickers[index - 1].textContent.trim();
            const own = FAMILY[service.split(' ')[0]];
            const others = Object.values(FAMILY).filter(family => family !== own && String(family) !== String(own));
            if (!own || !entries.some(label => own.test(label)) || entries.some(label => others.some(family => family.test(label)))) missed.push('models-of-' + name);
          }
          await repickModel(control, list(), name + '-repick');
        }
        if (control.getAttribute('aria-expanded') === 'true') control.click();
        await wait(() => !list());
      }
      // In the narrow settings menu the same selection must reopen the
      // screen, return focus to its heading, and scroll back to the top.
      if (narrow && (!await choose(id) || pane.scrollTop)) missed.push('settings-menu-repick');
    }
    if (id === 'assistant') {
      // Exercise both native OAuth choices without starting a login.
      const box = one('#screen-assistant [data-mailbox]');
      const control = box?.querySelector('[role=combobox]');
      if (!control || !await wait(() => !control.disabled)) { missed.push('mailbox-control'); continue; }
      for (const [index, count] of [[1,2],[2,1]]) {
        control.scrollIntoView({ block: 'nearest' });
        control.click();
        const list = () => document.getElementById(control.getAttribute('aria-controls'));
        if (!await wait(() => list()?.querySelectorAll('[role=option]').length === 4)) {
          missed.push('mailbox-options');
          break;
        }
        list().querySelectorAll('[role=option]')[index].click();
        if (!await wait(() => box.querySelectorAll('input').length === count && box.querySelector('.set-action:disabled'))) {
          missed.push('mailbox-credentials-' + index);
        }
        await wait(() => !list());
        [...box.querySelectorAll('.set-action')].find(item => /^(返回|Back)$/.test(item.textContent.trim()))?.click();
        if (!await wait(() => !box.querySelector('input'))) missed.push('mailbox-back');
      }
      // The mailbox of the assistant in use, with made-up answers: one click opens its connect page, and coming back to
      // the window looks again. Nothing is opened and no agent is asked.
      const realFetch = window.fetch;
      const realOpen = window.open;
      const opened = [];
      const page = 'https://example.com/connect';
      let mail = { engine: 'codex-cli', service: 'codex-cli', state: 'missing', account: '', connect: [{ id: 'gmail', url: page }, { id: 'outlook', url: page }] };
      const row = state => box.querySelector('[data-agent-mail="' + state + '"]');
      const links = () => box.querySelectorAll('[data-mail-connect]');
      window.fetch = (path, options) => (String(path).startsWith('/api/assistant/mail')
        ? Promise.resolve(new Response(JSON.stringify(mail), { headers: { 'content-type': 'application/json' } })) : realFetch(path, options));
      window.open = url => { opened.push(url); return null; };
      try {
        window.dispatchEvent(new Event('focus'));
        if (!await wait(() => row('missing') && links().length === 2)) missed.push('agent-mail-missing');
        else {
          if (!row('missing').textContent.includes('Codex')) missed.push('agent-mail-name');
          links()[0].click();
          if (opened.join() !== page) missed.push('agent-mail-open');
        }
        if (box.scrollWidth > box.clientWidth + 1) missed.push('agent-mail-wide');
        mail = { ...mail, state: 'connected', account: 'gmail', connect: [] };
        window.dispatchEvent(new Event('focus'));
        if (!await wait(() => row('connected') && !links().length)) missed.push('agent-mail-connected');
      } finally {
        window.fetch = realFetch;
        window.open = realOpen;
      }
    }
    if (id === 'tracking' && !await wait(() => all('#screen-tracking .status-check-options input').length === 3)) missed.push('status');
    if (id === 'browser') {
      const submit = all('.browser-switches input')[1];
      submit?.click();
      if (!await wait(() => one('.browser-switches [role=alertdialog]') && !submit.checked)) missed.push('confirmation');
      one('.browser-switches .assist-confirm button')?.click();
    }
    if (id === 'performance') {
      // Re-select the default in the fresh smoke profile. No download or
      // model change is needed to exercise the packaged turntable.
      const selected = () => one('#screen-performance [data-tier=ultra][aria-checked=true]:enabled');
      const pulse = () => one('#screen-performance [data-case-pulse]');
      if (!await wait(selected)) { missed.push('tier-default'); continue; }
      selected().focus({ preventScroll: true });
      if (pulse() || !one('#screen-performance [data-case=low][data-engaged=true]')) missed.push('tier-playing');
      selected().click();
      if (!await wait(pulse) || !one('#screen-performance [data-running=low] [data-case=ultra] [data-instrument=electric]')) {
        missed.push('tier-preview');
      } else {
        const first = pulse();
        selected().click();
        if (!await wait(() => pulse() && pulse() !== first)) missed.push('tier-replay');
      }
    }
    if (id === 'sound' && one('#screen-performance [data-case-pulse]')) missed.push('tier-leave');
  }
  // What is changed takes effect by itself. A box still being typed in, or one that cannot be saved, keeps its dot
  // and its draft; the fixture is restored before leaving the screen.
  const edit = (value, input) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const enter = input => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  const dot = id => button(id).querySelector('.settings-dot')?.textContent;
  const told = () => Boolean(one('.set-saved-slot .set-saved'));
  await choose('daily');
  const number = one('#screen-daily input[name=retentionDays]');
  const before = number.value;
  const changed = before === '63' ? '64' : '63';
  number.focus({ preventScroll: true });
  edit(changed, number);
  if (!await wait(() => dot('daily'))) missed.push('daily-dot');
  await pause(500);
  if (told()) missed.push('daily-early');
  enter(number);
  if (!await wait(() => !dot('daily') && told())) missed.push('daily-saved');
  edit('', number);
  if (!await wait(() => dot('daily'))) missed.push('daily-invalid');
  if (!await choose('notify') || !dot('daily')) missed.push('daily-held');
  const other = one('#screen-notify input[name=minScore]');
  const line = other.value;
  if (!await wait(() => !told())) missed.push('saved-stays');
  for (const value of [line === '82' ? '83' : '82', line]) {
    edit(value, other);
    if (!await wait(told)) { missed.push('notify-save'); break; }
    if (dot('notify')) missed.push('notify-dot');
    await pause(600);
  }
  if (other.value !== line) missed.push('notify-value');
  if (!await choose('daily') || number.value !== '' || !dot('daily')) missed.push('draft');
  number.focus({ preventScroll: true });
  edit(before, number);
  enter(number);
  if (!await wait(() => !dot('daily')) || number.value !== before) missed.push('revert');
  if (!narrow) {
    const box = one('.settings-search input');
    edit('gmail', box);
    if (!await wait(() => all('.settings-menu button').length === 1 && visible(button('assistant')))) missed.push('search');
    edit('', box);
    if (!await wait(() => all('.settings-menu button').length === ids.length)) missed.push('search-clear');
  }
  // Follow a real subsection link twice, including the second pointing
  // after the short spending placeholder has filled in.
  for (let i = 0; i < 2; i++) {
    if (!await choose('scoring') || !await wait(() => visible(one('.usage-spend')))) { missed.push('usage'); break; }
    one('.usage-spend').click();
    if (!await wait(() => {
      const head = one('#api-spend h2');
      const rect = head?.getBoundingClientRect();
      const bounds = pane.getBoundingClientRect();
      return current()?.dataset.screen === 'accounts' && document.activeElement === head &&
        rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1;
    })) missed.push('api-spend');
  }
  if (!narrow) {
    const parts = ['models', 'scoring', 'keys', 'accounts', 'spend', 'mcp', 'daily', 'sources', 'tracking', 'notify',
      'assistant', 'memory', 'vault', 'browser', 'look', 'performance', 'sound', 'close', 'updates'];
    // The guide starts from the screen that is open.
    await choose('models');
    one('.settings-tools .icon-button').click();
    for (const part of parts) {
      if (!await wait(() => {
        const target = current()?.querySelector('[data-guide=' + part + ']');
        if (!visible(target) || !visible(one('.guide-card.placed'))) return false;
        const bounds = pane.getBoundingClientRect();
        const rect = target.getBoundingClientRect();
        return rect.top >= bounds.top - 1 && rect.top < bounds.bottom;
      })) missed.push('guide-' + part);
      one('.guide-foot .primary')?.click();
      await pause(220);
    }
    if (!await wait(() => !one('.guide'))) missed.push('guide-finish');
  } else {
    await choose('accounts');
    one('[data-guide=spend] .guide-help').click();
    const explained = (id, number) => visible(one('.guide-card.placed')) && visible(one('.settings-screen:not([hidden]) [data-guide=' + id + ']')) &&
      one('.guide-title small')?.textContent.includes(number + ' of 19');
    if (!await wait(() => explained('spend', 5))) missed.push('help');
    for (const [id, number] of [['mcp', 6], ['daily', 7], ['sources', 8], ['tracking', 9]]) {
      one('.guide-foot .primary')?.click();
      if (!await wait(() => explained(id, number))) missed.push('guide-next-' + id);
    }
    one('.guide-head .icon-button')?.click();
    await wait(() => !one('.guide'));
  }
  const last = narrow ? 'tracking' : 'models';
  if (!await choose(last)) missed.push('return');
  one('.pkey[data-view=home]').click();
  if (!await wait(() => !current())) missed.push('leave');
  one('.pkey[data-view=settings]').click();
  if (!await wait(() => current()?.dataset.screen === last)) missed.push('remember');
  if (!await choose('performance') || !await wait(() => all('#screen-performance .dj-mode-row').length === 2 &&
    all('#screen-performance .dj-summary .set-value').length === 4)) missed.push('review-layout');
  else {
    const cards = all('#screen-performance .dj-mode, #screen-performance .dj-summary');
    if (cards.length !== 2 || (cards[0].offsetTop === cards[1].offsetTop) === narrow ||
        cards.some(card => card.scrollWidth > card.clientWidth + 1)) missed.push('review-columns');
  }
  one('.settings-pane').scrollTop = 0;
  return missed;
}

exports.settingsScreens = async function settingsScreens({ window, ui, until, output }) {
  const visible = window.isVisible();
  if (!visible) window.showInactive();
  const before = window.getContentSize();
  const minimum = window.getMinimumSize();
  const misses = [];
  const settle = async () => {
    await ui("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
    window.webContents.invalidate();
    await new Promise(resolve => setTimeout(resolve, 550));
  };
  try {
    await ui("document.querySelector('.pkey[data-view=resume]').click(); true");
    if (!await until(() => ui("Boolean(document.querySelector('.resume-scoring button')) && !document.querySelector('#scoring')"), 5000)) return 'summary';
    await ui("document.querySelector('.resume-scoring button').click(); true");
    if (!await until(() => ui("Boolean(document.querySelector('#screen-models:not([hidden]) #models [role=combobox]'))"), 5000)) return 'ai';
    window.setMinimumSize(420, 400);
    for (const narrow of [false, true]) {
      window.setContentSize(narrow ? 640 : 1440, Math.min(920, Math.max(760, before[1])));
      await settle();
      if (narrow) {
        for (let attempt = 0; attempt < 3; attempt++) {
          const adjustment = 380 - await ui("document.querySelector('.settings-layout').clientWidth");
          if (!adjustment) break;
          const [width, height] = window.getContentSize();
          window.setContentSize(width + adjustment, height);
          await settle();
        }
      }
      const missed = await ui(`(${checkScreens.toString()})(${narrow})`);
      if (missed.length) misses.push({ narrow, missed });
      await settle();
      const rect = await ui(`(() => {
        const { x, y, width, height } = document.querySelector('.main-view').getBoundingClientRect();
        return { x: Math.round(x), y: Math.round(y), width: Math.floor(width), height: Math.floor(height) };
      })()`);
      if (!await until(() => ui("!!document.querySelector('#screen-performance:not([hidden]) .dj-summary') && !document.querySelector('.guide')"), 4000)) {
        misses.push({ narrow, missed: ['review-visible'] });
      }
      await settle();
      const image = await window.webContents.capturePage(rect);
      fs.writeFileSync(path.join(path.dirname(output), narrow ? 'settings-narrow.png' : 'settings-wide.png'), image.toPNG());
      const pane = "document.querySelector('.settings-pane')";
      for (const section of ['mode', 'summary']) {
        await ui(`document.querySelector('#screen-performance .dj-${section}')?.scrollIntoView({block: 'start', behavior: 'instant'}); true`);
        await settle();
        fs.writeFileSync(path.join(path.dirname(output), 'settings-' + (narrow ? 'narrow' : 'wide') + '-' + section + '.png'),
          (await window.webContents.capturePage(rect)).toPNG());
      }
      // Exercise the same private settings bridge as a user. These changes
      // never open an application or contact a model.
      for (const [index, mode] of [[1, 'smart'], [0, 'basic']]) {
        const radio = "document.querySelectorAll('#screen-performance input[name=review-mode]')[" + index + "]";
        await ui(radio + '?.click(); true');
        const ready = await until(() => ui(`Boolean(${radio}?.checked && !${radio}.disabled &&
          document.querySelector('#screen-performance [data-tier=ultra][aria-checked=true]') &&
          document.querySelectorAll('#screen-performance input[name=review-mode]').length === 2)`), 5000);
        if (!ready) misses.push({ narrow, missed: ['review-' + mode] });
        if (!index) break;
        await ui(`document.querySelector('#screen-performance .dj-summary')?.scrollIntoView({block:'end', behavior:'instant'}); true`);
        await settle();
        if (await ui("Array.from(document.querySelectorAll('#screen-performance .dj-mode, #screen-performance .dj-summary')).some(n => n.scrollWidth > n.clientWidth + 1)"))
          misses.push({ narrow, missed: ['review-overflow-' + mode] });
        fs.writeFileSync(path.join(path.dirname(output), 'settings-' + (narrow ? 'narrow' : 'wide') + '-' + mode + '.png'),
          (await window.webContents.capturePage(rect)).toPNG());
      }
      await ui(pane + '.scrollTop=0; true');
      if (narrow) {
        await ui("document.querySelector('.settings-picker').click(); true");
        await settle();
        fs.writeFileSync(path.join(path.dirname(output), 'settings-picker.png'), (await window.webContents.capturePage(rect)).toPNG());
        await ui("document.querySelector('.settings-picker').click(); true");
      }
    }
    return misses.length ? JSON.stringify(misses) : true;
  } finally {
    window.setMinimumSize(...minimum);
    window.setContentSize(...before);
    if (!visible) window.hide();
  }
};
