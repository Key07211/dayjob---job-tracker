import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import { transformSync } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

registerHooks({
  load(url, context, next) {
    if (/\.(css|png|svg|woff2)(\?.*)?$/.test(url)) return { format: 'module', shortCircuit: true, source: 'export default "";' };
    if (!url.endsWith('.jsx')) return next(url, context);
    return { format: 'module', shortCircuit: true, source: transformSync(fs.readFileSync(new URL(url), 'utf8'), { loader: 'jsx', jsx: 'automatic', format: 'esm' }).code };
  },
});
const { OPEN_STATUSES, label } = await import('../src/dayjob/format.js');
const { I18nProvider } = await import('../src/i18n.jsx');
const { Funnel, TABS, tabOf } = await import('../src/dayjob/ApplicationsView.jsx');
const { StatusCard } = await import('../src/dayjob/HomeView.jsx');
const html = (part, props) => renderToStaticMarkup(createElement(I18nProvider, null, createElement(part, props)));
const app = (status, flags = []) => ({ id: status, status, flags });
const tabsOf = item => TABS.filter(tab => tab.match(item)).map(tab => tab.id);

test('an unconfirmed application needs the user: neither under way nor over', () => {
  assert.equal(OPEN_STATUSES.includes('unconfirmed'), false);
  assert.notEqual(label('status', 'unconfirmed'), 'unconfirmed');
  assert.deepEqual(tabsOf(app('unconfirmed')), ['attention', 'all']);
  assert.equal(tabOf(app('unconfirmed')), 'attention');
  assert.equal(tabOf(app('interview', ['follow-up-due'])), 'open');
  assert.equal(tabOf(app('rejected')), 'closed');
});

test('it does not count in the funnel', () => {
  const sent = [app('applied'), app('interview')];
  assert.equal(html(Funnel, { items: [...sent, app('unconfirmed')] }), html(Funnel, { items: sent }));
});

test('home names them beside the count, outside both columns', () => {
  const statuses = { applied: 2, oa: 0, interview: 1, offer: 0, accepted: 0, rejected: 1, withdrawn: 0, ghosted: 0 };
  const plain = html(StatusCard, { statuses, openItem() {} });
  assert.doesNotMatch(plain, /status-to-check|NaN/);
  const marked = html(StatusCard, { statuses: { ...statuses, unconfirmed: 3 }, openItem() {} });
  assert.match(marked, /status-to-check[^]*3 (份待核实|to check)/);
  assert.equal(marked.replace(/<button[^]*?status-to-check[^]*?<\/button>/, ''), plain);
});
