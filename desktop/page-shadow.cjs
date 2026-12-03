// 组件 (web components). Some application sites are built of components that each keep their inside in a shadow
// root: the inputs of a form, the words over them, the rows of a dropdown's list. The usual ways of looking stop at
// the edge of one: parentElement is null at the top of a shadow root, contains() and closest() do not reach across
// it, an id is looked up in one root only, and innerText leaves out what a component draws inside itself. These go
// through open shadow roots (a closed one cannot be looked into from a page script, and is read as before).
//
// This runs inside web pages: the page scripts of browser-page.cjs, autofill.cjs and login.cjs each carry its
// source and call it once, so it stands alone.
function installShadow() {
  // Whether the page has an open shadow root (the page script says so when it meets one, see seen): a page with
  // none is read exactly as before, without the extra walks.
  let shadowy = false;
  // The box around a node: its parent, else the element whose shadow root it is the top of.
  const upOf = node => node?.parentElement || node?.getRootNode?.()?.host || null;
  // Where a node is drawn: in the slot it is put in, else in the box around it.
  const drawnIn = node => node?.assignedSlot || upOf(node);
  // Whether node is outer or drawn inside it, through shadow roots and slots.
  function within(outer, node) {
    for (let box = node, depth = 0; box && depth < 400; box = drawnIn(box), depth += 1) if (box === outer) return true;
    return false;
  }
  // The nearest box a node is drawn in, itself first, that matches the selector.
  function around(node, selector) {
    for (let box = node, depth = 0; box && depth < 200; box = drawnIn(box), depth += 1) if (box.matches?.(selector)) return box;
    return null;
  }
  // The element of that id as a node sees it: in its own shadow root, else in the ones around it, else the document.
  function byId(node, id) {
    for (let root = node?.getRootNode?.(), depth = 0; root && depth < 30; root = root.host?.getRootNode?.(), depth += 1) {
      const found = root.getElementById?.(id);
      if (found || !root.host) return found || null;
    }
    return null;
  }
  // What matches the selector inside a box (an element, a shadow root or a document), in the shadow roots within it
  // too, up to about limit of them.
  function deepAll(box, selector, limit = 200) {
    const found = [...box.querySelectorAll(selector)];
    if (!shadowy) return found;
    const visit = (scope, depth) => {
      if (depth > 12) return;
      for (const node of scope.querySelectorAll('*')) {
        if (!node.shadowRoot || found.length >= limit) continue;
        found.push(...node.shadowRoot.querySelectorAll(selector));
        visit(node.shadowRoot, depth + 1);
      }
    };
    if (box.shadowRoot) {
      found.push(...box.shadowRoot.querySelectorAll(selector));
      visit(box.shadowRoot, 1);
    }
    visit(box, 0);
    return found;
  }
  // The words an element draws when its own innerText has none, all of them being inside components: read through
  // their shadow roots and what their slots show, at most 8 roots deep and about max long. What is not drawn
  // (display: none, visibility: hidden, styles and scripts) is left out.
  const SILENT = new Set(['STYLE', 'SCRIPT', 'TEMPLATE', 'NOSCRIPT']);
  function deepText(node, max = 300) {
    if (!shadowy || node?.nodeType !== 1) return '';
    const parts = [];
    let length = 0;
    let looked = 0;
    const visit = (item, depth) => {
      if (length >= max || looked >= 600 || depth > 8) return;
      looked += 1;
      if (item.nodeType === 3) {
        const said = String(item.nodeValue || '').replace(/\s+/g, ' ').trim();
        if (said) { parts.push(said); length += said.length + 1; }
        return;
      }
      if (item.nodeType !== 1 && item.nodeType !== 11) return;
      if (item.nodeType === 1) {
        if (SILENT.has(item.tagName)) return;
        if (item.tagName === 'SLOT') {
          const given = item.assignedNodes({ flatten: true });
          for (const child of given.length ? given : item.childNodes) visit(child, depth);
          return;
        }
        const style = item !== node ? item.ownerDocument?.defaultView?.getComputedStyle(item) : null;
        if (style && (style.display === 'none' || style.visibility === 'hidden')) return;
        if (item.shadowRoot) {
          for (const child of item.shadowRoot.childNodes) visit(child, depth + 1);
          return;
        }
      }
      for (const child of item.childNodes) visit(child, depth);
    };
    visit(node, 0);
    return parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, max);
  }
  return { upOf, drawnIn, within, around, byId, deepAll, deepText, seen: () => { shadowy = true; }, any: () => shadowy };
}

module.exports = { installShadow, SHADOW_SOURCE: installShadow.toString() };
