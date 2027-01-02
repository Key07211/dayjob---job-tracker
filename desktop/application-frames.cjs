// Same-site and known application embeds. The page reader must run in its own
// isolated world in the actual frame, including out-of-process iframes.
// A tab-local ref belongs to one document. It cannot be used after navigation.
const receipts = require('./receipt.cjs');
const { pageInFrame } = require('./browser-page.cjs');
const { getDomain } = require('tldts');

function applicationEmbed(value, topOrigin) {
  let url, path;
  try { url = new URL(value); path = decodeURIComponent(url.pathname); } catch { return false; }
  const { hostname, pathname } = url;
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
  if (/(?:^|[/_-])(?:captcha|turnstile|payment|signin|sign-in|login|authenticate|oauth|sso|reset|password|verify)(?:[/_.-]|$)/i.test(path)) return false;
  if (/^https?:\/\//.test(topOrigin)) {
    // Include private suffixes so separate tenants cannot share a profile.
    const domain = getDomain(topOrigin, { allowPrivateDomains: true });
    if (domain && domain === getDomain(hostname, { allowPrivateDomains: true })) return true;
  }
  if (/^[a-z0-9-]+\.bamboohr\.com$/.test(hostname)) return /^\/careers\/\d+(?:\/apply)?\/?$/i.test(pathname);
  if (hostname === 'apply.workable.com') return /^\/(?:[a-z0-9_-]+\/)?j\/[a-z0-9]+(?:\/apply)?\/?$/i.test(pathname);
  if (/^[a-z0-9-]+\.breezy\.hr$/.test(hostname)) return /^\/p\/[a-z0-9]+(?:-[^/]+)?(?:\/apply)?\/?$/i.test(pathname);
  if (/^[a-z0-9-]+\.applytojob\.com$/.test(hostname)) return /^\/apply\/(?!jobs(?:\/|$))[a-z0-9]+(?:\/[^/]+)?\/?$/i.test(pathname);
  if (/^[a-z0-9-]+\.recruitee\.com$/.test(hostname)) return /^\/o\/[^/]+(?:\/c\/new)?\/?$/i.test(pathname);
  if (/^[a-z0-9-]+\.teamtailor\.com$/.test(hostname)) return /^\/jobs\/\d+(?:-[^/]+)?(?:\/applications\/new)?\/?$/i.test(pathname);
  if (hostname === 'recruiting.paylocity.com') return /^\/recruiting\/jobs\/(?:details|apply)\/\d+(?:\/[^/]+){0,2}\/?$/i.test(pathname);
  if (/^(?:boards|job-boards)(?:\.eu)?\.greenhouse\.(?:io|eu)$/.test(hostname)) return /^\/(?:embed\/(?:job_app|job_board)\b|[^/]+\/jobs\/\d+)/i.test(pathname);
  if (/^[a-z0-9-]+\.wd\d+\.myworkdayjobs\.com$/.test(hostname)) return /\/job\/[^/]+/i.test(pathname);
  if (/^[a-z0-9-]+\.fa\.[a-z]{2}\d+\.oraclecloud\.com$/.test(hostname)) {
    return /^\/hcmUI\/CandidateExperience\/[^/]+\/sites\/[^/]+\/job\/\d+(?:\/|$)/i.test(pathname);
  }
  if (/^career\d*\.successfactors\.(com|eu)$/.test(hostname)) {
    return pathname === '/career' && !!url.searchParams.get('company') && /^\d+$/.test(url.searchParams.get('career_job_req_id'));
  }
  if (hostname === 'workforcenow.adp.com') {
    return pathname === '/mascsr/default/mdf/recruitment/recruitment.html' && /^\d+$/.test(url.searchParams.get('jobId'));
  }
  if (/^[a-z0-9-]+\.icims\.com$/.test(hostname)) return /^\/jobs\/\d+(?:\/|$)/i.test(pathname);
  if (/^jobs\.(?:eu\.)?lever\.co$/.test(hostname)) return /^\/[^/]+\/[^/]+/.test(pathname);
  if (/^(?:jobs\.ashbyhq\.com|jobs\.smartrecruiters\.com|ats\.rippling\.com|jobs\.jobvite\.com)$/.test(hostname)) return /^\/[^/]+\/[^/]+/.test(pathname);
  return false;
}

// A same-origin wrapper (including srcdoc) is still the employer's page.
// A nested ad, identity provider or other cross-site parent is never bridged.
function embeddedIn(main, frame) {
  if (frame === main || frame.detached || frame.origin === main.origin || !applicationEmbed(frame.url, main.origin)) return false;
  let node = frame.parent;
  for (let i = 0; i < 5 && node && !node.detached; i++, node = node.parent) {
    if (node === main) return true;
    if (node.origin !== main.origin || node.origin === 'null') return false;
  }
  return false;
}

const worldName = 'Dayjob application form';
const route = ref => /^e0\d{2}/.exec(ref || '')?.[0];
const orphaned = () => Object.assign(new Error('The embedded application changed. Read the form again.'), { status: 409 });

// In the isolated world of the parent. An invisible frame, a third-party
// overlay or a transformed target must not become an accidental click.
function ownerBox(point) {
  let owner = this;
  let x = point?.x || 0, y = point?.y || 0, covered = false, moved = false, active = true;
  for (let depth = 0; depth < 5; depth++) {
    if (!owner?.isConnected || owner.tagName !== 'IFRAME' || owner.clientWidth < 80 || owner.clientHeight < 30) return null;
    const view = owner.ownerDocument.defaultView;
    for (let el = owner; el; el = el.parentElement || el.getRootNode()?.host) {
      const style = view.getComputedStyle(el);
      if (style.visibility !== 'visible' || !Number(style.opacity) || style.pointerEvents === 'none' || el.inert || el.hidden) return null;
      if (style.transform !== 'none') {
        const m = new DOMMatrixReadOnly(style.transform);
        if (!m.is2D || m.a <= 0 || m.d <= 0 || m.b || m.c) return null;
      }
    }
    if (!point) {
      // Only on-screen portions count for occlusion. A form below the fold
      // can still be reached by normal scrolling.
      const rect = owner.getBoundingClientRect();
      const left = Math.max(0, rect.left), top = Math.max(0, rect.top);
      const width = Math.min(view.innerWidth, rect.right) - left;
      const height = Math.min(view.innerHeight, rect.bottom) - top;
      const hits = (dx, dy) => owner.getRootNode().elementFromPoint(left + width * dx, top + height * dy) === owner;
      if (width > 8 && height > 8 && !hits(0.5, 0.5) && !hits(0.15, 0.15) && !hits(0.85, 0.85)
          && !hits(0.15, 0.85) && !hits(0.85, 0.15)) return null;
    }
    if (point) {
      if (x < 0 || y < 0 || x >= owner.clientWidth || y >= owner.clientHeight) return null;
      const bounds = () => {
        const rect = owner.getBoundingClientRect();
        return { x: rect.left + (owner.clientLeft + x) * rect.width / owner.offsetWidth,
          y: rect.top + (owner.clientTop + y) * rect.height / owner.offsetHeight };
      };
      let at = bounds();
      if (at.x < 0 || at.x >= view.innerWidth || at.y < 0 || at.y >= view.innerHeight) {
        view.scrollBy({ left: at.x - view.innerWidth / 2, top: at.y - view.innerHeight / 2, behavior: 'instant' });
        at = bounds();
        moved = true;
      }
      x = at.x; y = at.y;
      covered ||= owner.getRootNode().elementFromPoint(x, y) !== owner;
    }
    active &&= owner.getRootNode().activeElement === owner;
    if (view === view.top) return { x, y, active, moved, covered };
    owner = view.frameElement;
  }
  return null;
}

// A job form can hydrate on first focus, long after load. A timer alone
// can expire without the child renderer ever painting the active field.
function firstFieldReady() {
  return new Promise(resolve => {
    let last = performance.now(), frames = 0, ticket;
    const observer = new MutationObserver(() => { last = performance.now(); });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    const stop = setTimeout(finish, 600);
    function finish() {
      clearTimeout(stop);
      if (ticket) cancelAnimationFrame(ticket);
      observer.disconnect();
      resolve(true);
    }
    function frame() {
      if (++frames >= 3 && performance.now() - last >= 95 && document.readyState === 'complete') finish();
      else ticket = requestAnimationFrame(frame);
    }
    ticket = requestAnimationFrame(frame);
  });
}

function applicationFrames(contents, beforeAction = () => {}) {
  const debug = contents.debugger;
  const sessions = new Map(), documents = new Map();
  let attached, serial = 0;
  function message(_, name, data) {
    if (name === 'Target.attachedToTarget' && data.targetInfo.type === 'iframe') sessions.set(data.targetInfo.targetId, data.sessionId);
    if (name === 'Target.detachedFromTarget') {
      for (const [frame, id] of sessions) if (id === data.sessionId) sessions.delete(frame);
    }
  }
  function reset() {
    sessions.clear(); documents.clear(); attached = null;
    debug.off('message', message);
  }
  const command = (name, params, id) => debug.sendCommand(name, params, id);
  function attach() {
    if (attached) return attached;
    if (!debug.isAttached()) debug.attach('1.3');
    debug.on('message', message);
    debug.once('detach', reset);
    return attached = command('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true, filter: [{ type: 'iframe' }] });
  }
  const isolated = async (frameId, id) => (await command('Page.createIsolatedWorld', { frameId, worldName }, id)).executionContextId;
  async function owner(doc, point) {
    const { backendNodeId } = await command('DOM.getFrameOwner', { frameId: doc.id });
    const context = await isolated(doc.parent);
    const { object } = await command('DOM.resolveNode', { backendNodeId, executionContextId: context });
    try {
      const { result } = await command('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: ownerBox.toString(),
        arguments: [{ value: point || null }], returnByValue: true });
      return result.value;
    } finally { await command('Runtime.releaseObject', { objectId: object.objectId }).catch(() => {}); }
  }
  async function childFrames() {
    await attach();
    const { frameTree } = await command('Page.getFrameTree');
    const parents = new Set([frameTree.frame.id]);
    const children = [];
    function visit(tree) {
      for (const child of tree.childFrames || []) {
        if (child.frame.securityOrigin === frameTree.frame.securityOrigin) {
          parents.add(child.frame.id);
          visit(child);
        } else children.push({ frame: child.frame });
      }
    }
    visit(frameTree);
    for (const [id, session] of sessions) {
      try {
        const { frameTree: tree } = await command('Page.getFrameTree', {}, session);
        if (tree.frame.id === id && parents.has(tree.frame.parentId)) children.push({ frame: tree.frame, session });
      } catch { /* already detached */ }
    }
    return children;
  }
  // Only inspect the owner in the trusted parent. Never run the form reader
  // in an excluded frame or expose credentials, queries or fragments.
  async function skippedFrames() {
    const top = contents.mainFrame;
    if (!top.framesInSubtree.some(f => !f.detached && f.origin !== top.origin)) return [];
    const addresses = new Set();
    for (const { frame } of await childFrames()) {
      const doc = documents.get(frame.id);
      if (!/^https?:\/\//.test(frame.url) || (doc && doc.loader === frame.loaderId && doc.href === frame.url)) continue;
      if (!await owner({ id: frame.id, parent: frame.parentId }).catch(() => null)) continue;
      const url = new URL(frame.url);
      addresses.add(url.origin + url.pathname);
    }
    return [...addresses];
  }
  let discovering;
  function collect() {
    return discovering ??= discover().finally(() => { discovering = null; });
  }
  async function discover() {
    const top = contents.mainFrame;
    const candidates = top.framesInSubtree.filter(child => embeddedIn(top, child));
    if (candidates.length === 0) { documents.clear(); return []; }
    const live = [];
    for (const { frame, session } of await childFrames()) {
      if (live.length === 4 || !applicationEmbed(frame.url, top.origin)) continue;
      const peer = candidates.find(child => !child.detached && child.url.split('#')[0] === frame.url && !live.some(d => d.peer === child));
      if (!peer) continue;
      // Hidden and detached frames must not use up the finite ref space.
      const ownerFrame = { id: frame.id, parent: frame.parentId };
      if (!await owner(ownerFrame).catch(() => null)) continue;
      let doc = documents.get(frame.id);
      if (!doc || doc.loader !== frame.loaderId || doc.session !== session || doc.peer !== peer || doc.href !== frame.url) {
        if (serial >= 99) continue;
        const context = await isolated(frame.id, session).catch(() => null);
        if (!context) continue;
        const prefix = 'e0' + String(++serial).padStart(2, '0');
        doc = { ...ownerFrame, loader: frame.loaderId, href: frame.url, peer, session, prefix, context };
      }
      live.push(doc);
    }
    documents.clear();
    for (const doc of live) documents.set(doc.id, doc);
    return live;
  }
  async function execute(doc, code) {
    beforeAction();
    if (!doc || doc.peer.detached || doc.peer.url.split('#')[0] !== doc.href || documents.get(doc.id) !== doc) throw orphaned();
    const { exceptionDetails, result } = await command('Runtime.evaluate', { contextId: doc.context, returnByValue: true,
      expression: `location.href.split('#')[0] === ${JSON.stringify(doc.href)} ? (${code}) : undefined`, awaitPromise: true }, doc.session);
    if (exceptionDetails || result.type === 'undefined') throw orphaned();
    return result.value;
  }
  async function read(doc, method, args) {
    // Install once per document. The reader is private to this isolated world.
    const api = doc.installed ? 'globalThis.dayjobPage' : pageInFrame(doc.prefix);
    const result = await execute(doc, `${api}.${method}(${JSON.stringify(args)})`);
    doc.installed = true;
    // Some embeds only bind their controlled inputs once the form scrolls
    // into view. One grace period on the first focus of this document.
    if (method === 'focus' && result?.focused && !doc.focused) {
      doc.focused = true;
      await execute(doc, `(${firstFieldReady.toString()})()`);
    }
    if (Number.isFinite(result?.x) && Number.isFinite(result?.y)) {
      const at = await owner(doc, { x: result.x, y: result.y });
      if (!at) throw orphaned();
      result.x = at.x; result.y = at.y;
      if (at.moved) result.moved = true;
      if (at.covered) result.coveredBy = 'the page above the embedded application';
    }
    return result;
  }
  // A scan and its writes must address the same document. Never run the
  // autofill registry in the website's main JavaScript world.
  async function inForm(root, code) {
    if (!root.doc) root.doc = (await collect()).find(doc => doc.peer === root.frame);
    if (!root.doc || !(await owner(root.doc))) throw orphaned();
    return code ? execute(root.doc, code) : read(root.doc, 'handed', {});
  }
  // A chooser opened by an upload button belongs to exactly one renderer
  // session and document. DOM node ids are not portable between sessions.
  async function uploadChannel(ref, path) {
    const key = route(ref);
    const doc = key && [...documents.values()].find(item => item.prefix === key);
    if (key && (!doc || !(await owner(doc)))) throw orphaned();
    const session = doc?.session;
    const send = (method, args = {}) => command(method, args, session);
    const current = async () => {
      const { frameTree } = await send('Page.getFrameTree');
      let node = frameTree;
      if (doc) {
        const queue = [frameTree];
        for (const item of queue) {
          if (item.frame.id === doc.id) { node = item; break; }
          queue.push(...(item.childFrames || []));
        }
        if (node.frame.id !== doc.id || node.frame.loaderId !== doc.loader) return null;
      }
      // Same-origin children share the reader and have ordinary refs.
      // Frame-tree order can differ from window.frames when a sibling
      // has a separate renderer. Check the actual owner, not just its URL.
      for (const index of path) {
        const context = await isolated(node.frame.id, session);
        let selected;
        for (const child of node.childFrames || []) {
          if (child.frame.securityOrigin !== node.frame.securityOrigin) continue;
          const { backendNodeId } = await send('DOM.getFrameOwner', { frameId: child.frame.id });
          const { object } = await send('DOM.resolveNode', { backendNodeId, executionContextId: context });
          try {
            const { result } = await send('Runtime.callFunctionOn', { objectId: object.objectId,
              functionDeclaration: 'function(i) { return this.contentWindow === window.frames[i] && !!this.contentDocument; }',
              arguments: [{ value: index }], returnByValue: true });
            if (result.value) { selected = child; break; }
          } finally { await send('Runtime.releaseObject', { objectId: object.objectId }).catch(() => {}); }
        }
        if (!selected) return null;
        node = selected;
      }
      return node.frame;
    };
    const frame = await current();
    if (!frame) throw orphaned();
    return {
      accepts: (params, source) => (source || '') === (session || '') && params?.frameId === frame.id,
      async sendCommand(method, args) {
        if (method === 'DOM.setFileInputFiles') {
          const now = await current();
          if (!now || now.id !== frame.id || now.loaderId !== frame.loaderId || now.url !== frame.url) throw orphaned();
          if (doc && (doc.peer.detached || documents.get(doc.id) !== doc || !(await owner(doc)))) throw orphaned();
          beforeAction();
        }
        return send(method, args);
      },
    };
  }

  let menu;
  async function invoke(method, args, base) {
    if (method === 'skippedFrames') return skippedFrames();
    const key = route(args.ref);
    if (method === 'menuBefore') menu = null;
    if (menu && !args.ref && ['menuAfter', 'menuState', 'menuField'].includes(method)) {
      return read(menu, method, args);
    }
    if (key) {
      const doc = [...documents.values()].find(d => d.prefix === key);
      if (!doc || !(await owner(doc))) throw orphaned();
      if (method === 'menuBefore') menu = doc;
      return read(doc, method, args);
    }
    if (['keyRisk', 'focusFact', 'letGo'].includes(method)) {
      const current = contents.focusedFrame;
      if (current && current !== contents.mainFrame && current.origin !== contents.mainFrame.origin) {
        const doc = (await collect()).find(d => d.peer === current);
        if (!doc) throw orphaned();
        return read(doc, method, args);
      }
    }
    const main = await base();
    if (method === 'bindings') {
      // Existing refs can only belong to frames we have already read. A
      // covered owner is retriable without entering that embedded document.
      for (const doc of documents.values()) {
        const refs = args.refs.filter(ref => route(ref) === doc.prefix);
        if (!refs.length || doc.peer.detached) continue;
        if (!await owner(doc).catch(() => null)) {
          for (const ref of refs) main.push({ ref, hiddenFrame: true });
        } else {
          try { main.push(...await read(doc, method, { refs })); }
          catch { /* a fresh reading will find the replacement document */ }
        }
      }
      return main;
    }
    if (method === 'seek') {
      const found = [main];
      for (const doc of documents.values()) if (await owner(doc)) found.push(await read(doc, method, args));
      const matches = found.flatMap(hit => hit.matches || (hit.ref ? [hit] : []));
      return matches.length > 1 ? { error: 'ambiguous', matches: matches.slice(0, 8) } : matches[0] || main;
    }
    if (!['snapshot', 'inventory', 'values', 'dropdowns', 'answers', 'uploaders', 'cardHere', 'unhide', 'fileShown'].includes(method)) return main;
    const frames = await collect();
    for (const doc of frames) {
      let embedded;
      try { embedded = await read(doc, method, args); }
      catch (error) {
        // Keep the host's readable fields. Writes and navigation still use
        // the original frame route and its document checks.
        if (method !== 'inventory') throw error;
        main.incomplete = true;
        continue;
      }
      if (method === 'unhide') continue;
      if (method === 'cardHere' || method === 'fileShown') {
        if (embedded?.card || embedded?.error) return embedded;
        if (embedded?.shown) main.shown = true;
        continue;
      }
      if (method === 'inventory') {
        if (embedded.hidden?.length) (main.hidden ||= []).push(...embedded.hidden);
        main.nativeValidation ||= embedded.nativeValidation;
        main.incomplete ||= embedded.incomplete;
        main.password ||= embedded.password;
        main.code ||= embedded.code;
        main.validation ||= embedded.validation;
        main.validationLabel ||= embedded.validationLabel;
        if (embedded.evidence) {
          receipts.merge(main.evidence ||= {}, embedded.evidence);
          main.received = receipts.accepts(main.evidence);
        }
        for (const key of ['fields','actions','alerts','browse']) main[key].push(...embedded[key]);
        main.frames = main.frames.filter(src => src.split('#')[0] !== doc.href);
        main.frames.push(...embedded.frames);
        continue;
      }
      if (method === 'values') {
        main.fields.push(...embedded.fields);
        for (const name of args.names || []) if (embedded.shown[name]) main.shown[name] = true;
        continue;
      }
      if (Array.isArray(main)) { main.push(...embedded); continue; }
      if (embedded.formOwners) Object.assign(main.formOwners, embedded.formOwners);
      if (embedded.elements.length) {
        main.embeddedForms = (main.embeddedForms || 0) + 1;
        main.otherSiteFrames = main.otherSiteFrames.filter(src => src.split('#')[0] !== doc.href);
      }
      main.elements = [...embedded.elements, ...main.elements].slice(0, args.maxElements || 250);
      main.elementCount += embedded.elementCount;
      // If the application is embedded, show the form before the host's
      // marketing text. Keep the host's notices when they exist.
      if (embedded.formScoped) main.formScoped = true;
      const text = (embedded.formScoped ? [embedded.text, main.text] : [main.text, embedded.text]).filter(Boolean).join('\n');
      main.text = text.slice(0, args.maxChars || 15000);
      main.textTruncated ||= embedded.textTruncated || text.length > main.text.length;
    }
    return main;
  }
  return { invoke, inForm, uploadChannel, hasForm: src => [...documents.values()].some(doc => doc.href === src) };
}

module.exports = { applicationFrames, applicationEmbed, embeddedIn, route };
