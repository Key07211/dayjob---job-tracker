// 组件 (page-shadow.cjs): the ways through open shadow roots, on a small stand-in of the DOM that has shadow roots
// and slots (the real page is in the smoke run: see shadowOptions and the steps after it).
import test from 'node:test';
import assert from 'node:assert/strict';
import shadowModule from '../desktop/page-shadow.cjs';

const { installShadow, SHADOW_SOURCE } = shadowModule;

// A node of the stand-in. Selectors: a tag name, '*', '[role="x"]', '#id', or several of them with commas.
class Fake {
  constructor(type, tag = '', props = {}) {
    Object.assign(this, { nodeType: type, tagName: tag.toUpperCase(), childNodes: [], parentNode: null, shadowRoot: null, host: null, assignedSlot: null, attrs: {}, style: {} }, props);
  }
  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
  get children() { return this.childNodes.filter(node => node.nodeType === 1); }
  get ownerDocument() { return doc; }
  getRootNode() { let node = this; while (node.parentNode) node = node.parentNode; return node; }
  append(...nodes) { for (const node of nodes) { node.parentNode = this; this.childNodes.push(node); } return this; }
  attach(closed = false) { const root = new Fake(11, '', { host: this }); if (!closed) this.shadowRoot = root; return root; }
  getAttribute(name) { return this.attrs[name] ?? null; }
  matches(selector) {
    return selector.split(',').map(part => part.trim()).some(part => {
      if (part === '*') return this.nodeType === 1;
      const role = /^\[role="(.+)"\]$/.exec(part);
      if (role) return this.attrs.role === role[1];
      if (part.startsWith('#')) return this.attrs.id === part.slice(1);
      return this.tagName === part.toUpperCase();
    });
  }
  querySelectorAll(selector) {
    const found = [];
    const walk = node => { for (const child of node.children) { if (child.matches(selector)) found.push(child); walk(child); } };
    walk(this);
    return found;
  }
  getElementById(id) { return this.querySelectorAll(`#${id}`)[0] || null; }
  assignedNodes() { return this.given || []; }
}
const doc = new Fake(9, '', { defaultView: { getComputedStyle: node => ({ display: node.style.display || 'block', visibility: node.style.visibility || 'visible' }) } });
const el = (tag, attrs = {}, ...kids) => new Fake(1, tag, { attrs }).append(...kids);
const text = value => new Fake(3, '', { nodeValue: value });
// A slot of a shadow root that shows the host's light children.
function slotted(host, slot) { slot.given = host.children; for (const child of host.children) child.assignedSlot = slot; }

// The city box of the stand-in form: the input two shadow roots deep, the list in the outer one, a row put into the
// list through a slot, the row's words two shadow roots further in.
function cityBox() {
  const say = words => { const outer = el('x-say'); const word = el('x-word'); outer.attach().append(word); word.attach().append(el('span', {}, text(words))); return outer; };
  const item = el('x-dropdown-item', {}, say('San Francisco, CA, US'));
  const rowSlot = el('slot');
  const row = el('div', { role: 'option' }, rowSlot);
  item.attach().append(el('style', {}, text('.row{color:red}')), row);
  slotted(item, rowSlot);
  const auto = el('x-autocomplete', {}, item);
  const field = el('x-input');
  const input = el('input', { role: 'combobox', 'aria-controls': 'lb' });
  field.attach().append(el('label', {}, text('City')), input);
  const listSlot = el('slot');
  const list = el('div', { role: 'listbox', id: 'lb' }, listSlot);
  auto.attach().append(field, list);
  slotted(auto, listSlot);
  const closed = el('x-closed');
  closed.attach(true).append(el('input'));
  const form = el('form', {}, auto, closed);
  const page = el('body', {}, form);
  doc.childNodes = [];
  doc.append(page);
  const span = item.children[0].shadowRoot.children[0].shadowRoot.children[0];
  return { auto, field, input, list, row, item, span, form, closed };
}

test('the source stands alone, as the page scripts carry it', () => {
  assert.equal(typeof new Function(`return (${SHADOW_SOURCE})`)(), 'function');
});

test('H1: a node climbs out of a shadow root to its host, and ids are found in the roots around it', () => {
  const shade = installShadow();
  const box = cityBox();
  assert.equal(box.input.parentElement, null, 'the usual way stops at the top of the shadow root');
  assert.equal(shade.upOf(box.input), box.field);
  assert.equal(shade.upOf(box.field), box.auto);
  assert.equal(shade.upOf(box.auto), box.form);
  assert.equal(shade.upOf(doc), null, 'the document has nothing around it');
  // aria-controls="lb" names the list in the shadow root around the input's own.
  assert.equal(box.input.getRootNode().getElementById('lb'), null);
  assert.equal(shade.byId(box.input, 'lb'), box.list);
  assert.equal(shade.byId(box.input, 'nowhere'), null);
  assert.equal(shade.around(box.input, 'form'), box.form);
});

test('H3: the words of a row, drawn by components of their own, are inside the row', () => {
  const shade = installShadow();
  const box = cityBox();
  // What a click on the row's words hits, as the row's own root reports it: the component its words are in.
  const hit = box.item.children[0];
  assert.equal(shade.within(box.row, hit), true, 'through the slot the words are put in');
  assert.equal(shade.within(box.row, box.span), true, 'and from deep inside them');
  assert.equal(shade.within(box.list, box.row), true, 'the row is in the list, through the list\'s slot');
  assert.equal(shade.within(box.row, box.input), false);
  assert.equal(shade.around(box.span, '[role="option"]'), box.row);
  assert.equal(shade.around(box.span, '[role="listbox"]'), box.list);
});

test('H2: an element whose words are all inside components reads them, to a limit', () => {
  const shade = installShadow();
  const box = cityBox();
  assert.equal(shade.deepText(box.row), '', 'nothing before the page says it has shadow roots');
  shade.seen();
  assert.equal(shade.deepText(box.row), 'San Francisco, CA, US');
  assert.equal(shade.deepText(box.item), 'San Francisco, CA, US', 'a style in the shadow root is no words');
  assert.equal(shade.deepText(box.auto), 'City San Francisco, CA, US');
  assert.equal(shade.deepText(box.auto, 8), 'City San');
  // What is not drawn is left out.
  box.item.children[0].style.display = 'none';
  assert.equal(shade.deepText(box.row), '');
  // A closed shadow root cannot be read, and nothing fails on it (H4).
  assert.equal(shade.deepText(box.closed), '');
});

test('H1: fields inside shadow roots count as inside a box, once the page has shadow roots', () => {
  const shade = installShadow();
  const box = cityBox();
  assert.deepEqual(shade.deepAll(box.form, 'input'), [], 'a page without them is read as before');
  shade.seen();
  assert.deepEqual(shade.deepAll(box.form, 'input'), [box.input], 'the closed one stays out of sight (H4)');
  assert.deepEqual(shade.deepAll(box.auto, '[role="option"]'), [box.row]);
  assert.deepEqual(shade.deepAll(box.field, 'input'), [box.input], 'the box\'s own shadow root too');
});
