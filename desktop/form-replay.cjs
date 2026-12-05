// 申请页面记录, PR B: a page built again from a record's skeleton (form-records.cjs skeletonOf), for tests. The smoke's
// `records` part serves it from its stand-in server and reads it with the real reader; the unit tests give the
// record's elements to 自动填写's own choosers. Nothing here reads a page or a record of the user's: it is given a
// fixture (desktop/form-record-fixtures, made by scripts/anonymise-record.mjs from the smoke's own stand-in pages).
'use strict';

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
// Hosts a declarative shadow root can be put on (and any custom element, whose name has a hyphen).
const SHADOW_HOSTS = new Set(['article', 'aside', 'blockquote', 'body', 'div', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'main', 'nav', 'p', 'section', 'span']);
const escapeText = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttribute = text => escapeText(text).replace(/"/g, '&quot;');
// Words a skeleton keeps only as a length: neutral words of that length, so that the reader's own limits (a group
// of more than 400 characters, a control of more than 160) fall where they fell.
const FILLER = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua ';
const filler = length => {
  const n = Math.max(1, Math.min(Number(length) || 1, 5000));
  return FILLER.repeat(Math.ceil(n / FILLER.length)).slice(0, n).trimEnd().padEnd(n, 'x');
};
const said = value => (value && typeof value === 'object' && Number.isFinite(value.n) ? `${value.x ? `${value.x} ` : ''}${filler(value.n)}` : String(value));

// The layout facts as inline styles: hidden, zero size, kept over the page; a recorded element's own size.
function styleOf(node) {
  const style = [];
  const ways = String(node.hide || '').split(' ');
  if (ways.includes('none')) style.push('display:none');
  if (ways.includes('hidden')) style.push('visibility:hidden');
  if (ways.includes('opacity')) style.push('opacity:0');
  if (ways.includes('zero')) style.push('width:0', 'height:0', 'overflow:hidden', 'padding:0', 'border:0', 'margin:0');
  if (node.pos) style.push(`position:${node.pos}`);
  // A box kept over the page goes back where it was in the window, as large as it was.
  // (box: [x, y, width, height] in the window for such a box; [width, height] for any other, width null where the
  // element showed its answer.)
  if (node.pos === 'fixed' && Array.isArray(node.box) && node.box.length === 4) style.push(`left:${node.box[0]}px`, `top:${node.box[1]}px`, `width:${node.box[2]}px`, `height:${node.box[3]}px`, 'box-sizing:border-box');
  if (node.hand) style.push('cursor:pointer');
  const [width, height] = Array.isArray(node.box) ? node.box.slice(-2) : [null, null];
  if (node.e && !ways.some(way => ['none', 'zero'].includes(way)) && height > 0 && !['input', 'select', 'textarea'].includes(node.t)) {
    if (width > 0) style.push(`min-width:${width}px`);
    style.push(`min-height:${height}px`);
  }
  return style.join(';');
}

function html(node, options) {
  if (!node || typeof node !== 'object') return '';
  if (Number.isInteger(node.cut)) return '';
  if (!node.t) {
    const words = 'x' in node || 'n' in node ? escapeText(said(node.n !== undefined ? node : node.x)) : '';
    if (!words) return node.w ? ' ' : '';
    return `${node.w & 1 ? ' ' : ''}${words}${node.w & 2 ? ' ' : ''}`;
  }
  const tag = String(node.t).replace(/[^a-z0-9-]/gi, '') || 'div';
  const parts = [tag];
  for (const [key, value] of Object.entries(node.a || {})) {
    if (!/^[a-z][a-z0-9-]*$/.test(key)) continue;
    if (key === 'href') { parts.push('href="#"'); continue; }
    if (key === 'onclick') { parts.push('onclick=""'); continue; }
    parts.push(value === '' ? key : `${key}="${escapeAttribute(said(value))}"`);
  }
  if (tag === 'input' && ('x' in node || 'n' in node)) parts.push(`value="${escapeAttribute('x' in node ? node.x : filler(node.n))}"`);
  if (node.e) parts.push(`data-replay="${escapeAttribute(node.e)}"`);
  const style = styleOf(node);
  if (style) parts.push(`style="${style}"`);
  if (tag === 'iframe') {
    if (node.doc) parts.push(`srcdoc="${escapeAttribute(documentOf(html(node.doc, options), ''))}"`);
    else parts.push(`src="${escapeAttribute(options.otherSite(node.frame || ''))}"`);
    return `<${parts.join(' ')}></iframe>`;
  }
  if (VOID.has(tag)) return `<${parts.join(' ')}>`;
  let inner = '';
  if (Array.isArray(node.sr) && (SHADOW_HOSTS.has(tag) || tag.includes('-'))) inner += `<template shadowrootmode="open">${node.sr.map(child => html(child, options)).join('')}</template>`;
  if (!('x' in node) && !('n' in node) || tag !== 'input') inner += (node.k || []).map(child => html(child, options)).join('');
  if (tag === 'textarea') inner = '';
  return `<${parts.join(' ')}>${inner}</${tag}>`;
}

const documentOf = (body, title) => `<!doctype html><html><head><meta charset="utf-8"><title>${escapeText(title)}</title></head><body>${body}</body></html>`;

// The page of one step: the skeleton's tree inside the boxes its path names (a form around it counts for the reader),
// and the boxes kept over the form put back where they were. otherSite(host): the address of a blank page that
// stands for another site's frame. -> HTML
function pageOf(skeleton, { title = 'Replay', otherSite = host => `about:blank#${host}` } = {}) {
  const options = { otherSite };
  let body = html(skeleton.tree, options);
  // The boxes between <body> and the tree's root: plain, as the path has their tags; a shadow root or a frame on the
  // way is made again.
  const steps = String(skeleton.path || '').split('>').filter(Boolean);
  steps.pop();
  for (let at = steps.length - 1; at >= 0; at -= 1) {
    const tag = steps[at].replace(/[^a-z0-9#-]/g, '');
    if (!tag || tag === 'body') continue;
    if (tag === '#shadow') {
      const host = (steps[at - 1] || 'div').replace(/[^a-z0-9-]/g, '');
      body = `<${SHADOW_HOSTS.has(host) || host.includes('-') ? host : 'div'}><template shadowrootmode="open">${body}</template></${SHADOW_HOSTS.has(host) || host.includes('-') ? host : 'div'}>`;
      at -= 1;
      continue;
    }
    if (tag === '#frame') {
      body = `<iframe style="width:900px;height:900px;border:0" srcdoc="${escapeAttribute(documentOf(body, ''))}"></iframe>`;
      at -= 1;
      continue;
    }
    if (VOID.has(tag)) continue;
    body = `<${tag}>${body}</${tag}>`;
  }
  for (const overlay of Array.isArray(skeleton.overlays) ? skeleton.overlays : []) {
    if (overlay.inTree || !overlay.tree) continue;
    const box = Array.isArray(overlay.box) ? overlay.box : [0, 0, 0, 0];
    body += `<div style="position:fixed;left:${box[0]}px;top:${box[1]}px;width:${box[2]}px;height:${box[3]}px;z-index:2147483000">${html(overlay.tree, options)}</div>`;
  }
  return documentOf(body, title);
}

// A record's element as the field 自动填写 reads (autofill.cjs scan): for keyFor, planFill and pickFileField.
const TYPES = { email: 'email', tel: 'tel', number: 'number', date: 'date', 'long text': 'textarea', list: 'select-one', checkbox: 'checkbox', 'file field': 'file' };
function itemOf(element) {
  const kind = String(element?.kind || '');
  return {
    label: String(element?.label || ''), name: '', id: '', placeholder: '', autocomplete: '', hint: '', area: '',
    type: TYPES[kind] || 'text', kind: kind === 'checkbox' ? 'checkbox' : kind === 'file field' ? 'file' : kind === 'list' ? 'select' : kind === 'list that opens' ? 'combo' : 'text',
    required: element?.required === true, section: String(element?.section || ''),
    ...(kind === 'file field' ? { accept: String(element?.file?.accept || ''), multiple: element?.file?.multiple === true } : {}),
    ref: element?.ref,
  };
}
// A record's upload places (upload buttons and drop zones) as the spots pickUploader chooses from.
const spotOf = element => ({ ref: element?.ref || null, name: String(element?.label || ''), about: String(element?.about || element?.section || '') });

module.exports = { pageOf, itemOf, spotOf, filler, documentOf };
