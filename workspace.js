/* Mr. Resource — Workspace (user side)
   Full-screen liquid-glass window: add tools / links, split-screen panes,
   per-pane full window + minimize. Data lives only in this browser (localStorage).
   Security: every URL is validated (http/https only, no credentials, never our own
   origin); all user text is rendered with textContent; iframes are sandboxed with no
   top-navigation; nothing is ever sent to a server. */
(function () {
  'use strict';
  if (!window.MR) return;                         // app.js bridge missing → do nothing

  var KEY = 'mr_workspace_v1', MAX = 6, NAME_MAX = 40, SLOW_MS = 12000;
  var DEFAULT_NAME = 'My Workspace';
  // Best-effort list of sites that are known to refuse being embedded (X-Frame-Options / frame-ancestors).
  var LIKELY_BLOCKED = ['google.com', 'chatgpt.com', 'openai.com', 'claude.ai', 'github.com', 'x.com', 'twitter.com',
    'facebook.com', 'instagram.com', 'linkedin.com', 'reddit.com', 'discord.com', 'netflix.com', 'youtube.com'];
  var SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads';

  var ICON = {
    ws: '<rect x="3" y="4" width="18" height="16" rx="3.5"/><path d="M3 9h18M10 9v11M10 14.5h11"/>',
    pencil: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    tools: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M17.5 14v7M14 17.5h7"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.1 0l3-3a5 5 0 0 0-7.1-7.1l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.1 0l-3 3A5 5 0 0 0 11 21.1l1.7-1.7"/>',
    close: '<path d="M18 6 6 18M6 6l12 12"/>',
    expand: '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>',
    shrink: '<path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/>',
    ext: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>'
  };
  function svg(name) { return '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">' + ICON[name] + '</svg>'; }  // static strings only
  function h(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function btn(cls, icon, label, text) {
    var b = h('button', cls); b.type = 'button'; b.setAttribute('aria-label', label); b.title = label;
    b.innerHTML = svg(icon);
    if (text) { var s = h('span', cls.indexOf('ws-min') > -1 ? '' : 'ws-lbl', text); b.appendChild(s); }
    return b;
  }

  // ── Data ─────────────────────────────────────────────────────
  function cleanName(s) { return String(s == null ? '' : s).replace(/[\u0000-\u001F\u007F]/g, '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX).trim(); }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function host(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return u; } }
  function checkUrl(raw) {
    if (typeof raw !== 'string') return { ok: false, msg: 'Enter a valid URL.' };
    var r = MR.validateURL(raw);
    if (!r.ok) return r;
    try {
      var p = new URL(r.url);
      if (p.username || p.password) return { ok: false, msg: 'URLs with a username or password are not allowed.' };
      if (p.hostname === location.hostname) return { ok: false, msg: 'This site itself can’t be added.' };
      return { ok: true, url: p.href };
    } catch (e) { return { ok: false, msg: 'Please enter a valid URL.' }; }
  }
  function load() {
    var d = { name: DEFAULT_NAME, items: [] };
    try {
      var raw = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (raw && typeof raw === 'object') {
        d.name = cleanName(raw.name) || DEFAULT_NAME;
        if (Array.isArray(raw.items)) raw.items.slice(0, MAX).forEach(function (it) {
          if (!it || typeof it !== 'object') return;
          var c = checkUrl(it.u); if (!c.ok) return;
          if (d.items.some(function (x) { return x.u === c.url; })) return;
          d.items.push({ id: uid(), n: cleanName(it.n) || host(c.url), u: c.url, k: it.k === 'tool' ? 'tool' : 'link' });
        });
      }
    } catch (e) {}
    return d;
  }
  var state = load();
  function persist() {
    try { localStorage.setItem(KEY, JSON.stringify({ name: state.name, items: state.items.map(function (i) { return { n: i.n, u: i.u, k: i.k }; }) })); } catch (e) {}
  }
  function indexOfUrl(u) { for (var i = 0; i < state.items.length; i++) if (state.items[i].u === u) return i; return -1; }
  function addItem(n, u, k) {
    if (state.items.length >= MAX) return 'full';
    if (indexOfUrl(u) > -1) return 'dup';
    state.items.push({ id: uid(), n: cleanName(n) || host(u), u: u, k: k });
    persist(); render(); return 'ok';
  }
  function removeItem(id) {
    state.items = state.items.filter(function (i) { return i.id !== id; });
    persist(); render();
  }

  // ── Floating button (sits above Help; same class of control as + and ?) ──
  var fab = h('button'); fab.id = 'ws-btn'; fab.type = 'button'; fab.title = 'Workspace';
  fab.setAttribute('aria-label', 'Open workspace'); fab.setAttribute('aria-haspopup', 'dialog');
  fab.innerHTML = svg('ws');
  document.body.appendChild(fab);
  fab.addEventListener('click', open);

  // ── Window ───────────────────────────────────────────────────
  var root, grid, empty, titleEl, nameInput, metaEl, sheet, sheetBox, sheetTitle, sheetBody, opener = null, built = false;
  var panes = {}, maxId = null, sheetOpen = false, prevOverflow = '';

  function build() {
    if (built) return; built = true;
    root = h('div', 'ws'); root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', 'Workspace'); root.tabIndex = -1;

    var head = h('div', 'ws-head');
    var brand = h('div', 'ws-brand');
    var logo = h('span', 'ws-logo lg-glass'); logo.innerHTML = svg('ws');
    var tw = h('div', 'ws-titlewrap');
    titleEl = h('h2', 'ws-title', state.name);
    nameInput = h('input', 'ws-name'); nameInput.type = 'text'; nameInput.maxLength = NAME_MAX; nameInput.hidden = true;
    nameInput.setAttribute('aria-label', 'Workspace name'); nameInput.autocomplete = 'off'; nameInput.spellcheck = false;
    metaEl = h('div', 'ws-meta');
    tw.appendChild(titleEl); tw.appendChild(nameInput); tw.appendChild(metaEl);
    brand.appendChild(logo); brand.appendChild(tw);

    var actions = h('div', 'ws-actions');
    var bRen = btn('ws-btn lg-glass', 'pencil', 'Rename workspace', 'Rename');
    var bTools = btn('ws-btn lg-glass', 'tools', 'Add tools', 'Add tools');
    var bLink = btn('ws-btn lg-glass', 'link', 'Add link', 'Add link');
    actions.appendChild(bRen); actions.appendChild(bTools); actions.appendChild(bLink);
    var bClose = btn('ws-ibtn ws-close lg-glass', 'close', 'Close workspace');

    head.appendChild(brand); head.appendChild(actions); head.appendChild(bClose);

    grid = h('div', 'ws-grid');
    empty = h('div', 'ws-empty');
    empty.innerHTML = svg('ws');
    empty.appendChild(h('b', '', 'Your workspace is empty'));
    empty.appendChild(h('span', '', 'Add tools from the directory or paste any link. They open side by side here, and you can expand any one to a full window.'));

    sheet = h('div', 'ws-sheet');
    var box = sheetBox = h('div', 'ws-box'); box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true');
    var bh = h('div', 'ws-box-head'); sheetTitle = h('div', 'ws-box-title');
    var sClose = btn('ws-ibtn lg-glass', 'close', 'Close');
    bh.appendChild(sheetTitle); bh.appendChild(sClose);
    sheetBody = h('div', 'ws-box-body');
    box.appendChild(bh); box.appendChild(sheetBody); sheet.appendChild(box);

    root.appendChild(head); root.appendChild(grid); root.appendChild(empty); root.appendChild(sheet);
    document.body.appendChild(root);

    bRen.addEventListener('click', function () { if (nameInput.hidden) startRename(); else endRename(true); });
    bTools.addEventListener('click', function () { openSheet('tools'); });
    bLink.addEventListener('click', function () { openSheet('link'); });
    bClose.addEventListener('click', close);
    sClose.addEventListener('click', closeSheet);
    sheet.addEventListener('click', function (e) { if (e.target === sheet) closeSheet(); });

    nameInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); endRename(true); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); endRename(false); }
    });
    nameInput.addEventListener('blur', function () { endRename(true); });

    root.addEventListener('keydown', function (e) {
      e.stopPropagation();                         // keep app.js global shortcuts out of the workspace
      if (e.key !== 'Escape') return;
      e.preventDefault();
      if (sheetOpen) closeSheet(); else if (maxId) unmax(); else close();
    });
  }

  function startRename() { nameInput.value = state.name; titleEl.hidden = true; nameInput.hidden = false; nameInput.focus(); nameInput.select(); }
  function endRename(save) {
    if (nameInput.hidden) return;
    var v = cleanName(nameInput.value);
    nameInput.hidden = true; titleEl.hidden = false;
    if (save && v && v !== state.name) { state.name = v; persist(); }
    titleEl.textContent = state.name;
  }

  var INERT = '.wrap,#topbtn,#submit-btn,#help-btn,#ws-btn,.modal-overlay';
  function lock(on) {
    Array.prototype.forEach.call(document.querySelectorAll(INERT), function (el) {
      if (on) el.setAttribute('inert', ''); else el.removeAttribute('inert');
    });
    if (on) { prevOverflow = document.body.style.overflow; document.body.style.overflow = 'hidden'; }
    else document.body.style.overflow = prevOverflow;
  }
  function open() {
    build(); opener = document.activeElement;
    titleEl.textContent = state.name; render();
    lock(true);
    root.classList.add('open');
    setTimeout(function () { root.focus({ preventScroll: true }); }, 60);
  }
  function close() {
    endRename(true); closeSheet(); unmax();
    root.classList.remove('open');
    lock(false);
    if (opener && opener.focus) setTimeout(function () { opener.focus(); }, 50);
    setTimeout(function () { if (!root.classList.contains('open')) destroyPanes(); }, 650);   // free memory, stop audio/video
  }
  window.addEventListener('pagehide', function () { if (built) lock(false); });

  // ── Layout: divide the screen by number of tools ────────────
  function layout() {
    var n = state.items.length; if (!n) return;
    var w = window.innerWidth, hh = window.innerHeight, c;
    if (hh > w) c = (w < 700) ? (n <= 3 ? 1 : 2) : (n <= 2 ? 1 : 2);           // portrait phones / tablets
    else c = n === 1 ? 1 : n === 2 ? 2 : n === 3 ? (w >= 1000 ? 3 : 2) : n === 4 ? 2 : 3;   // landscape / desktop
    grid.style.setProperty('--c', c); grid.style.setProperty('--r', Math.ceil(n / c));
    state.items.forEach(function (it, i) {
      var p = panes[it.id]; if (!p) return;
      p.el.style.gridColumn = (i === n - 1 && n % c) ? 'span ' + (c - (n % c) + 1) : '';
    });
  }
  var rafId = 0;
  window.addEventListener('resize', function () { if (!built || !root.classList.contains('open')) return; cancelAnimationFrame(rafId); rafId = requestAnimationFrame(layout); });
  window.addEventListener('orientationchange', function () { setTimeout(function () { if (built && root.classList.contains('open')) layout(); }, 250); });

  function render() {
    var seen = {};
    state.items.forEach(function (it) {
      seen[it.id] = 1;
      if (!panes[it.id]) { panes[it.id] = makePane(it); grid.appendChild(panes[it.id].el); }   // append-only: moving an iframe would reload it
    });
    Object.keys(panes).forEach(function (id) {
      if (seen[id]) return;
      if (maxId === id) unmax();
      panes[id].destroy(); delete panes[id];
    });
    var n = state.items.length;
    grid.hidden = !n; empty.hidden = !!n;
    metaEl.textContent = n + ' of ' + MAX + ' · saved on this device';
    layout();
    if (sheetOpen) refreshSheet();
  }
  function destroyPanes() { Object.keys(panes).forEach(function (id) { panes[id].destroy(); delete panes[id]; }); maxId = null; }

  // ── Panes ────────────────────────────────────────────────────
  function likelyBlocked(u) {
    var hn = host(u);
    return LIKELY_BLOCKED.some(function (b) { return hn === b || hn.slice(-(b.length + 1)) === '.' + b; });
  }
  function openTab(u) { window.open(u, '_blank', 'noopener,noreferrer'); }

  function makePane(it) {
    var el = h('section', 'ws-pane'); el.setAttribute('aria-label', it.n);
    var head = h('header', 'ws-phead');
    head.appendChild(h('span', 'ws-fav', (it.n.charAt(0) || '•').toUpperCase()));
    var ttl = h('span', 'ws-ptitle', it.n); ttl.title = it.u; head.appendChild(ttl);
    var bMin = btn('ws-ibtn ws-min lg-glass', 'shrink', 'Minimize', 'Minimize');
    var bMax = btn('ws-ibtn ws-expand lg-glass', 'expand', 'Open in full window');
    var bExt = btn('ws-ibtn ws-ext lg-glass', 'ext', 'Open in new tab');
    var bDel = btn('ws-ibtn ws-del lg-glass', 'close', 'Remove from workspace');
    head.appendChild(bMin); head.appendChild(bMax); head.appendChild(bExt); head.appendChild(bDel);

    var body = h('div', 'ws-frame');
    var spin = h('div', 'ws-spin'); spin.setAttribute('aria-hidden', 'true');
    var fb = h('div', 'ws-fb'); var fbMsg = h('p'); var fbAct = h('div', 'ws-fb-actions');
    var fbOpen = btn('ws-btn primary lg-glass', 'ext', 'Open in new tab', 'Open in new tab');
    var fbTry = btn('ws-btn lg-glass', 'expand', 'Try showing it here', 'Try here');
    fbOpen.lastChild.className = ''; fbTry.lastChild.className = '';   // labels always visible in the fallback card
    fbAct.appendChild(fbOpen); fbAct.appendChild(fbTry); fb.appendChild(fbMsg); fb.appendChild(fbAct);
    body.appendChild(spin); body.appendChild(fb);
    el.appendChild(head); el.appendChild(body);

    var frame = null, timer = 0;
    function showFb(msg) { fbMsg.textContent = msg; fb.classList.add('show'); spin.classList.add('gone'); }
    function start() {
      fb.classList.remove('show'); spin.classList.remove('gone');
      if (frame && frame.parentNode) frame.parentNode.removeChild(frame);
      clearTimeout(timer);
      frame = document.createElement('iframe');
      frame.setAttribute('sandbox', SANDBOX);
      frame.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
      frame.setAttribute('allow', 'fullscreen; clipboard-write');
      frame.setAttribute('allowfullscreen', '');
      frame.title = it.n;
      frame.addEventListener('load', function () { clearTimeout(timer); fb.classList.remove('show'); spin.classList.add('gone'); frame.classList.add('on'); });
      frame.src = it.u;
      body.appendChild(frame);
      timer = setTimeout(function () { showFb('This is taking long, or ' + host(it.u) + ' refuses to be shown inside other sites.'); }, SLOW_MS);
    }
    fbOpen.addEventListener('click', function () { openTab(it.u); });
    fbTry.addEventListener('click', start);
    bExt.addEventListener('click', function (e) { e.stopPropagation(); openTab(it.u); });
    bDel.addEventListener('click', function (e) { e.stopPropagation(); removeItem(it.id); MR.toast('Removed from workspace', '🗑️'); });
    bMax.addEventListener('click', function (e) { e.stopPropagation(); toggleMax(it.id); });
    bMin.addEventListener('click', function (e) { e.stopPropagation(); unmax(); });
    head.addEventListener('click', function (e) { if (e.target.closest('button')) return; toggleMax(it.id); });

    if (/^http:/i.test(it.u)) { showFb('This link is not secure (http), so browsers won’t show it inside this page.'); fbTry.hidden = true; }
    else if (likelyBlocked(it.u)) showFb(host(it.u) + ' usually blocks being shown inside other sites, so this pane would stay blank.');
    else start();

    return {
      el: el,
      destroy: function () {
        clearTimeout(timer);
        if (frame) { try { frame.src = 'about:blank'; } catch (e) {} }
        if (el.parentNode) el.parentNode.removeChild(el);
      },
      focusMin: function () { bMin.focus({ preventScroll: true }); },
      focusMax: function () { bMax.focus({ preventScroll: true }); }
    };
  }
  function toggleMax(id) {
    if (maxId === id) { unmax(); return; }
    unmax();
    if (!panes[id]) return;
    maxId = id; panes[id].el.classList.add('ws-max');
    setTimeout(function () { if (panes[id]) panes[id].focusMin(); }, 60);
  }
  function unmax() {
    if (!maxId) return;
    var p = panes[maxId]; maxId = null;
    if (p) { p.el.classList.remove('ws-max'); p.focusMax(); }
  }

  // ── Sheet: add tools / add link ──────────────────────────────
  var sheetKind = '', rowMap = [], countEl = null;
  function clearBody() { while (sheetBody.firstChild) sheetBody.removeChild(sheetBody.firstChild); }
  function openSheet(kind) {
    if (!nameInput.hidden) endRename(true);
    sheetKind = kind; clearBody(); rowMap = []; countEl = null;
    sheetBox.classList.toggle('wide', kind === 'tools');
    if (kind === 'tools') buildToolsSheet(); else buildLinkSheet();
    sheetOpen = true; sheet.classList.add('open');
  }
  function closeSheet() {
    if (!sheetOpen) return;
    sheetOpen = false; sheet.classList.remove('open');
  }
  function note() { return h('p', 'ws-note', 'Some sites (ChatGPT, Google, GitHub and many others) refuse to be shown inside other pages. Those panes offer an “Open in new tab” button instead. Sites that need a login may not stay signed in inside a pane.'); }

  function buildToolsSheet() {
    sheetTitle.textContent = 'Add tools';
    var cats = MR.cats() || [], byId = {}, chipCat = 'all', tq = '';
    cats.forEach(function (c) { if (c && c.id) byId[c.id] = c; });
    var tools = (MR.tools() || []).filter(function (t) { return t && t.name && typeof t.url === 'string' && checkUrl(t.url).ok; });

    var q = h('input', 'ws-input'); q.type = 'search'; q.placeholder = 'Search ' + tools.length + ' tools…'; q.autocomplete = 'off'; q.spellcheck = false; q.setAttribute('aria-label', 'Search tools');
    var chips = h('div', 'ws-chips'); chips.setAttribute('role', 'group'); chips.setAttribute('aria-label', 'Filter by category');
    function chip(id, label) {
      var b = h('button', 'ws-chip', label); b.type = 'button'; b.setAttribute('aria-pressed', id === 'all' ? 'true' : 'false');
      b.addEventListener('click', function () {
        chipCat = id;
        Array.prototype.forEach.call(chips.children, function (c) { c.setAttribute('aria-pressed', 'false'); });
        b.setAttribute('aria-pressed', 'true'); applyFilter();
      });
      chips.appendChild(b);
    }
    chip('all', 'All');
    cats.forEach(function (c) { if (c && c.id) chip(c.id, (c.icon ? c.icon + ' ' : '') + String(c.short || c.label || c.id)); });

    var list = h('div', 'ws-list');
    var none = h('p', 'ws-none', tools.length ? 'No tools match.' : 'Tools are still loading — close this and try again in a moment.'); none.hidden = !!tools.length;
    list.appendChild(none);
    tools.forEach(function (t) {
      var url = checkUrl(t.url).url;
      var ids = (Array.isArray(t.categories) && t.categories.length) ? t.categories : (t.category ? [t.category] : []);
      var col = byId[ids[0]] && byId[ids[0]].color;
      var row = h('button', 'ws-tcard'); row.type = 'button';
      if (typeof col === 'string' && /^#[0-9a-f]{3,8}$/i.test(col)) row.style.setProperty('--ca', col);
      var top = h('span', 'ws-tc-top'); top.appendChild(h('span', 'ws-tc-name', String(t.name)));
      var desc = String(t.description || ''), legacyWarn = /^\s*(?:\u26A0\uFE0F?\s*)?SECURITY WARNING\s*:/i.test(desc);
      if (t.warning || legacyWarn) { var wb = h('span', 'warn-badge', '\u26A0 ' + String(t.warningLabel || 'Warning').slice(0, 16)); top.appendChild(wb); }
      var tick = h('span', 'ws-tick'); tick.innerHTML = svg('check'); top.appendChild(tick);
      row.appendChild(top);
      row.appendChild(h('span', 'ws-tc-desc', legacyWarn ? '' : desc));
      row.appendChild(h('span', 'ws-tc-url', host(url)));
      rowMap.push({ row: row, url: url, cats: ids, hay: [t.name, t.description, url, (t.tags || []).join(' ')].join(' ').toLowerCase() });
      list.appendChild(row);
      row.addEventListener('click', function () {
        var i = indexOfUrl(url);
        if (i > -1) { removeItem(state.items[i].id); return; }
        if (addItem(t.name, url, 'tool') === 'full') MR.toast('Workspace is full (' + MAX + '). Remove one first.', '⚠️');
      });
    });
    function applyFilter() {
      var any = false;
      rowMap.forEach(function (r) {
        var show = (chipCat === 'all' || r.cats.indexOf(chipCat) > -1) && (!tq || r.hay.indexOf(tq) > -1);
        r.row.hidden = !show; if (show) any = true;
      });
      none.hidden = any || !tools.length;
    }
    q.addEventListener('input', function () { tq = q.value.trim().toLowerCase(); applyFilter(); });

    var foot = h('div', 'ws-foot'); countEl = h('span', 'ws-note');
    var done = h('button', 'ws-btn primary lg-glass', 'Done'); done.type = 'button'; done.addEventListener('click', closeSheet);
    foot.appendChild(countEl); foot.appendChild(done);
    sheetBody.appendChild(q); sheetBody.appendChild(chips); sheetBody.appendChild(list); sheetBody.appendChild(note()); sheetBody.appendChild(foot);
    refreshSheet();
    if (window.matchMedia && matchMedia('(pointer:fine)').matches) setTimeout(function () { q.focus({ preventScroll: true }); }, 120);
  }
  function refreshSheet() {
    if (sheetKind !== 'tools' || !countEl) return;
    var full = state.items.length >= MAX;
    rowMap.forEach(function (r) {
      var on = indexOfUrl(r.url) > -1;
      r.row.setAttribute('aria-pressed', on ? 'true' : 'false');
      r.row.classList.toggle('dis', full && !on);
    });
    countEl.textContent = state.items.length + ' of ' + MAX + ' added';
  }

  function buildLinkSheet() {
    sheetTitle.textContent = 'Add link';
    var f1 = h('div'); var l1 = h('label', 'ws-label', 'Website URL'); var u = h('input', 'ws-input');
    u.type = 'url'; u.placeholder = 'https://example.com'; u.autocomplete = 'off'; u.spellcheck = false; u.setAttribute('inputmode', 'url'); u.id = 'ws-url'; l1.setAttribute('for', 'ws-url');
    f1.appendChild(l1); f1.appendChild(u);
    var f2 = h('div'); var l2 = h('label', 'ws-label', 'Name (optional)'); var nm = h('input', 'ws-input');
    nm.type = 'text'; nm.maxLength = NAME_MAX; nm.placeholder = 'e.g. Reference docs'; nm.autocomplete = 'off'; nm.id = 'ws-lname'; l2.setAttribute('for', 'ws-lname');
    f2.appendChild(l2); f2.appendChild(nm);
    var err = h('div', 'ws-err'); err.setAttribute('role', 'alert');
    var add = h('button', 'ws-btn primary lg-glass', 'Add to workspace'); add.type = 'button';
    function submit() {
      var c = checkUrl(u.value);
      if (!c.ok) { err.textContent = c.msg; return; }
      var r = addItem(nm.value, c.url, 'link');
      if (r === 'full') { err.textContent = 'Workspace is full (' + MAX + '). Remove one first.'; return; }
      if (r === 'dup') { err.textContent = 'That link is already in this workspace.'; return; }
      closeSheet(); MR.toast('Added to workspace', '✅');
    }
    add.addEventListener('click', submit);
    [u, nm].forEach(function (i) { i.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); submit(); } }); i.addEventListener('input', function () { err.textContent = ''; }); });
    sheetBody.appendChild(f1); sheetBody.appendChild(f2); sheetBody.appendChild(err); sheetBody.appendChild(note()); sheetBody.appendChild(add);
    if (window.matchMedia && matchMedia('(pointer:fine)').matches) setTimeout(function () { u.focus({ preventScroll: true }); }, 120);
  }

  // ── Liquid-glass specular highlight follows the pointer ──────
  var LG = '#submit-btn,#help-btn,#ws-btn,.modal-close,.lg-glass', lgRaf = 0;
  function lgMove(e) {
    var t = e.target && e.target.closest ? e.target.closest(LG) : null; if (!t) return;
    var x = e.clientX, y = e.clientY;
    cancelAnimationFrame(lgRaf);
    lgRaf = requestAnimationFrame(function () {
      var r = t.getBoundingClientRect(); if (!r.width || !r.height) return;
      t.style.setProperty('--mx', Math.max(0, Math.min(100, (x - r.left) / r.width * 100)).toFixed(1) + '%');
      t.style.setProperty('--my', Math.max(0, Math.min(100, (y - r.top) / r.height * 100)).toFixed(1) + '%');
    });
  }
  document.addEventListener('pointermove', lgMove, { passive: true });
  document.addEventListener('pointerdown', lgMove, { passive: true });
  document.addEventListener('pointerout', function (e) {
    var t = e.target && e.target.closest ? e.target.closest(LG) : null;
    if (t && !t.contains(e.relatedTarget)) { t.style.removeProperty('--mx'); t.style.removeProperty('--my'); }
  }, { passive: true });
})();
