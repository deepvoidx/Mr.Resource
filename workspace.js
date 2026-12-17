/* Mr. Resource — Workspace (user side)
   Full-screen liquid-glass window: add tools / links, split-screen panes,
   per-pane full window + minimize. Data lives only in this browser (localStorage).
   Security: every URL is validated (http/https only, no credentials, never our own
   origin); all user text is rendered with textContent; iframes are sandboxed with no
   top-navigation; nothing is ever sent to a server. */
(function () {
  'use strict';
  if (!window.MR) return;                         // app.js bridge missing → do nothing

  var KEY = 'mr_workspace_v1', MAX = 50, MAX_ALIVE = 3, NAME_MAX = 40, SLOW_MS = 12000;   // MAX_ALIVE = full windows kept loaded at once
  var DEFAULT_NAME = 'My Workspace';
  // Best-effort list of sites that are known to refuse being embedded (X-Frame-Options / frame-ancestors).
  var LIKELY_BLOCKED = ['google.com', 'chatgpt.com', 'openai.com', 'claude.ai', 'github.com', 'x.com', 'twitter.com',
    'facebook.com', 'instagram.com', 'linkedin.com', 'reddit.com', 'discord.com', 'netflix.com', 'youtube.com'];
  var SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads';

  var ICON = {
    ws: '<rect x="3" y="7.5" width="18" height="12.5" rx="2.5"/><path d="M8.5 7.5V6A1.5 1.5 0 0 1 10 4.5h4A1.5 1.5 0 0 1 15.5 6v1.5"/><path d="M3 13h18"/><rect x="10.2" y="11.6" width="3.6" height="2.8" rx=".8"/>',
    pencil: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    tools: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M17.5 14v7M14 17.5h7"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.1 0l3-3a5 5 0 0 0-7.1-7.1l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.1 0l-3 3A5 5 0 0 0 11 21.1l1.7-1.7"/>',
    close: '<path d="M18 6 6 18M6 6l12 12"/>',
    expand: '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>',
    shrink: '<path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/>',
    ext: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/>',
    trash: '<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v6M14 11v6"/>',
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
  var panes = {}, alive = [], openId = null, sheetOpen = false, prevOverflow = '';

  function build() {
    if (built) return; built = true;
    root = h('div', 'ws'); root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', 'Workspace'); root.tabIndex = -1;

    var head = h('div', 'ws-head');
    var brand = h('div', 'ws-brand');
    var logo = h('span', 'ws-logo'); logo.innerHTML = svg('ws');
    var tw = h('div', 'ws-titlewrap');
    titleEl = h('h2', 'ws-title', state.name);
    nameInput = h('input', 'ws-name'); nameInput.type = 'text'; nameInput.maxLength = NAME_MAX; nameInput.hidden = true;
    nameInput.setAttribute('aria-label', 'Workspace name'); nameInput.autocomplete = 'off'; nameInput.spellcheck = false;
    metaEl = h('div', 'ws-meta');
    tw.appendChild(titleEl); tw.appendChild(nameInput); tw.appendChild(metaEl);
    brand.appendChild(logo); brand.appendChild(tw);

    var actions = h('div', 'ws-actions');
    var bRen = btn('ws-btn ghost', 'pencil', 'Rename workspace', 'Rename');
    var bTools = btn('ws-btn ghost', 'tools', 'Add tools', 'Add tools');
    var bLink = btn('ws-btn ghost', 'link', 'Add link', 'Add link');
    var bWsDel = btn('ws-btn danger', 'trash', 'Delete workspace', 'Delete');
    actions.appendChild(bRen); actions.appendChild(bTools); actions.appendChild(bLink); actions.appendChild(bWsDel);
    var bClose = btn('ws-ibtn ws-close', 'close', 'Close workspace');

    head.appendChild(brand); head.appendChild(actions); head.appendChild(bClose);

    grid = h('div', 'ws-grid');
    empty = h('div', 'ws-empty');
    empty.innerHTML = svg('ws');
    empty.appendChild(h('b', '', 'Your workspace is empty'));
    empty.appendChild(h('span', '', 'Add tools from the directory or paste any link. They open side by side here, and you can expand any one to a full window.'));

    sheet = h('div', 'ws-sheet');
    var box = sheetBox = h('div', 'ws-box'); box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true');
    var bh = h('div', 'ws-box-head'); sheetTitle = h('div', 'ws-box-title');
    var sClose = btn('ws-ibtn', 'close', 'Close');
    bh.appendChild(sheetTitle); bh.appendChild(sClose);
    sheetBody = h('div', 'ws-box-body');
    box.appendChild(bh); box.appendChild(sheetBody); sheet.appendChild(box);

    root.appendChild(head); root.appendChild(grid); root.appendChild(empty); root.appendChild(sheet);
    document.body.appendChild(root);

    bRen.addEventListener('click', function () { if (nameInput.hidden) startRename(); else endRename(true); });
    bTools.addEventListener('click', function () { openSheet('tools'); });
    bLink.addEventListener('click', function () { openSheet('link'); });
    bWsDel.addEventListener('click', function () { openSheet('delete'); });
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
      if (sheetOpen) closeSheet(); else if (openId) minimize(); else close();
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
    endRename(true); closeSheet(); minimize();
    root.classList.remove('open');
    lock(false);
    if (opener && opener.focus) setTimeout(function () { opener.focus(); }, 50);
    setTimeout(function () { if (!root.classList.contains('open')) destroyPanes(); }, 650);   // free memory, stop audio/video
  }
  window.addEventListener('pagehide', function () { if (built) lock(false); });

  function render() {
    var seen = {};
    state.items.forEach(function (it) {
      seen[it.id] = 1;
      if (!panes[it.id]) { panes[it.id] = makePane(it); grid.appendChild(panes[it.id].el); }   // append-only: moving an iframe would reload it
    });
    Object.keys(panes).forEach(function (id) {
      if (seen[id]) return;
      if (openId === id) openId = null;
      panes[id].destroy(); delete panes[id];
    });
    var n = state.items.length;
    grid.hidden = !n; empty.hidden = !!n;
    metaEl.textContent = n + (n === 1 ? ' item' : ' items') + ' \u00B7 saved on this device';
    if (sheetOpen) refreshSheet();
  }
  function destroyPanes() { Object.keys(panes).forEach(function (id) { panes[id].destroy(); delete panes[id]; }); openId = null; alive = []; }

  // ── Cards (the divided screen) + full windows (opened on click) ──
  function likelyBlocked(u) {
    var hn = host(u);
    return LIKELY_BLOCKED.some(function (b) { return hn === b || hn.slice(-(b.length + 1)) === '.' + b; });
  }
  function openTab(u) { window.open(u, '_blank', 'noopener,noreferrer'); }
  function findTool(u) {
    var ts = MR.tools() || [];
    for (var i = 0; i < ts.length; i++) {
      var t = ts[i];
      if (t && typeof t.url === 'string') { var c = checkUrl(t.url); if (c.ok && c.url === u) return t; }
    }
    return null;
  }

  function makePane(it) {
    var tool = it.k === 'tool' ? findTool(it.u) : null, cat = null;
    if (tool) {
      var ids = (Array.isArray(tool.categories) && tool.categories.length) ? tool.categories : (tool.category ? [tool.category] : []);
      (MR.cats() || []).forEach(function (c) { if (!cat && c && c.id === ids[0]) cat = c; });
    }
    var color = (cat && typeof cat.color === 'string' && /^#[0-9a-f]{3,8}$/i.test(cat.color)) ? cat.color : '';
    var initial = (it.n.charAt(0) || '•').toUpperCase();

    // ── card (same structure as the admin workspace cards) ──
    var card = h('article', 'ws-card'); card.tabIndex = 0; card.setAttribute('role', 'button');
    card.setAttribute('aria-label', 'Open ' + it.n + ' in a full window');
    if (color) card.style.setProperty('--ca', color);
    var desc = tool ? String(tool.description || '') : '';
    var legacyWarn = /^\s*(?:\u26A0\uFE0F?\s*)?SECURITY WARNING\s*:/i.test(desc);
    var nm = h('div', 'ws-card-name'); nm.appendChild(h('span', 'ws-card-name-t', it.n));
    if (tool && (tool.warning || legacyWarn)) nm.appendChild(h('span', 'ws-warn', '\u26A0 ' + String(tool.warningLabel || 'Warning').slice(0, 16)));
    nm.appendChild(h('span', 'ws-state', '\u25CF Open'));
    card.appendChild(nm);
    card.appendChild(h('div', 'ws-card-desc', tool ? (legacyWarn ? '' : desc) : 'Custom link'));
    card.appendChild(h('div', 'ws-card-host', host(it.u) + ' \u2197'));
    var act = h('div', 'ws-card-actions');
    var cOpen = btn('ws-cbtn open', 'expand', 'Open in full window', 'Open');
    var cTab = btn('ws-cbtn sq', 'ext', 'Open in new tab');
    var cDel = btn('ws-cbtn sq rm', 'trash', 'Remove from workspace');
    cOpen.lastChild.className = '';
    act.appendChild(cOpen); act.appendChild(cTab); act.appendChild(cDel); card.appendChild(act);

    // ── full window (built the first time the card is opened; kept alive when minimized) ──
    var win = null, frame = null, timer = 0, spin, fb, fbMsg, fbTry, bMin;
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
      frameBox.appendChild(frame);
      timer = setTimeout(function () { showFb('This is taking long, or ' + host(it.u) + ' refuses to be shown inside other sites.'); }, SLOW_MS);
    }
    var frameBox;
    function buildWin() {
      win = h('section', 'ws-win'); win.setAttribute('role', 'dialog'); win.setAttribute('aria-label', it.n);
      if (color) win.style.setProperty('--ca', color);
      var head = h('header', 'ws-whead');
      head.appendChild(h('span', 'ws-fav', initial));
      var ttl = h('span', 'ws-wtitle', it.n); ttl.title = it.u; head.appendChild(ttl);
      bMin = btn('ws-btn ghost ws-min', 'shrink', 'Minimize', 'Minimize');
      var bExt = btn('ws-ibtn', 'ext', 'Open in new tab');
      head.appendChild(bMin); head.appendChild(bExt);
      frameBox = h('div', 'ws-frame');
      spin = h('div', 'ws-spin'); spin.setAttribute('aria-hidden', 'true');
      fb = h('div', 'ws-fb'); fbMsg = h('p'); var fbAct = h('div', 'ws-fb-actions');
      var fbOpen = btn('ws-btn primary', 'ext', 'Open in new tab', 'Open in new tab');
      fbTry = btn('ws-btn ghost', 'expand', 'Try showing it here', 'Try here');
      fbOpen.lastChild.className = ''; fbTry.lastChild.className = '';    // labels always visible here
      fbAct.appendChild(fbOpen); fbAct.appendChild(fbTry); fb.appendChild(fbMsg); fb.appendChild(fbAct);
      frameBox.appendChild(spin); frameBox.appendChild(fb);
      win.appendChild(head); win.appendChild(frameBox); root.appendChild(win);
      fbOpen.addEventListener('click', function () { openTab(it.u); });
      fbTry.addEventListener('click', start);
      bExt.addEventListener('click', function () { openTab(it.u); });
      bMin.addEventListener('click', minimize);
      if (/^http:/i.test(it.u)) { showFb('This link is not secure (http), so browsers won\u2019t show it inside this page.'); fbTry.hidden = true; }
      else if (likelyBlocked(it.u)) showFb(host(it.u) + ' usually blocks being shown inside other sites, so it would stay blank here.');
      else start();
    }

    card.addEventListener('click', function (e) { if (e.target.closest('button')) return; openWin(it.id); });
    card.addEventListener('keydown', function (e) { if ((e.key === 'Enter' || e.key === ' ') && e.target === card) { e.preventDefault(); openWin(it.id); } });
    cOpen.addEventListener('click', function () { openWin(it.id); });
    cTab.addEventListener('click', function () { openTab(it.u); });
    cDel.addEventListener('click', function () { removeItem(it.id); MR.toast('Removed from workspace', '\uD83D\uDDD1\uFE0F'); });

    return {
      el: card,
      open: function () {
        if (!win) buildWin();
        card.classList.add('opened');
        void win.offsetWidth; win.classList.add('show');
        setTimeout(function () { if (bMin) bMin.focus({ preventScroll: true }); }, 80);
      },
      minimize: function (noFocus) {
        if (win) win.classList.remove('show');
        if (!noFocus) setTimeout(function () { card.focus({ preventScroll: true }); }, 50);
      },
      dropWin: function () {                      // unload the page (frees memory) but keep the card
        clearTimeout(timer);
        if (frame) { try { frame.src = 'about:blank'; } catch (e) {} }
        if (win && win.parentNode) win.parentNode.removeChild(win);
        win = null; frame = null; card.classList.remove('opened');
      },
      destroy: function () {
        this.dropWin();
        if (card.parentNode) card.parentNode.removeChild(card);
      }
    };
  }
  function openWin(id) {
    if (!panes[id]) return;
    if (openId && openId !== id && panes[openId]) panes[openId].minimize(true);
    openId = id; panes[id].open();
    alive = alive.filter(function (x) { return x !== id && panes[x]; }); alive.push(id);
    while (alive.length > MAX_ALIVE) { var old = alive.shift(); if (old !== id && panes[old]) panes[old].dropWin(); }
  }
  function minimize() {
    if (!openId) return;
    var p = panes[openId]; openId = null;
    if (p) p.minimize();
  }

  // ── Sheet: add tools / add link ──────────────────────────────
  var sheetKind = '', rowMap = [], countEl = null;
  function clearBody() { while (sheetBody.firstChild) sheetBody.removeChild(sheetBody.firstChild); }
  function openSheet(kind) {
    if (!nameInput.hidden) endRename(true);
    sheetKind = kind; clearBody(); rowMap = []; countEl = null;
    sheetBox.classList.toggle('wide', kind === 'tools');
    if (kind === 'tools') buildToolsSheet(); else if (kind === 'delete') buildDeleteSheet(); else buildLinkSheet();
    sheetOpen = true; sheet.classList.add('open');
  }
  function closeSheet() {
    if (!sheetOpen) return;
    sheetOpen = false; sheet.classList.remove('open');
  }
  function note() { return h('p', 'ws-note', 'Some sites (ChatGPT, Google, GitHub and many others) refuse to be shown inside other pages; their window offers “Open in new tab” instead. Sites that need a login may not stay signed in.'); }

  function sep(txt) { var d = h('div', 'ws-pick-sep', txt); return d; }
  function buildToolsSheet() {
    sheetTitle.textContent = '\uD83D\uDDC2 Add to \u201C' + state.name + '\u201D';
    var cats = MR.cats() || [], chipCat = 'all', tq = '';
    var tools = (MR.tools() || []).filter(function (t) { return t && t.name && typeof t.url === 'string' && checkUrl(t.url).ok; });

    var sw = h('div', 'ws-search'); sw.innerHTML = svg('search');
    var q = h('input', 'ws-input'); q.type = 'search'; q.placeholder = 'Search all tools\u2026'; q.autocomplete = 'off'; q.spellcheck = false; q.setAttribute('aria-label', 'Search tools to add');
    sw.appendChild(q);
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

    var list = h('div', 'ws-pick-list');
    var none = h('div', 'ws-none', tools.length ? 'No tools found' : 'Tools are still loading \u2014 close this and try again in a moment.'); none.hidden = !!tools.length;
    list.appendChild(none);

    // already-added tools first (A–Z), then everything else A–Z — like the admin picker
    function az(a, b) { return String(a.name).localeCompare(String(b.name), undefined, { sensitivity: 'base' }); }
    var added = [], rest = [];
    tools.forEach(function (t) { (indexOfUrl(checkUrl(t.url).url) > -1 ? added : rest).push(t); });
    added.sort(az); rest.sort(az);
    var seps = [];
    function addSep(txt) { var d = sep(txt); seps.push(d); list.appendChild(d); }
    function addRows(arr) {
      arr.forEach(function (t) {
        var url = checkUrl(t.url).url;
        var ids = (Array.isArray(t.categories) && t.categories.length) ? t.categories : (t.category ? [t.category] : []);
        var lbl = h('label', 'ws-pick-row');
        var cb = document.createElement('input'); cb.type = 'checkbox';
        lbl.appendChild(cb); lbl.appendChild(h('span', 'ws-pick-name', String(t.name))); lbl.appendChild(h('span', 'ws-pick-host', host(url)));
        rowMap.push({ row: lbl, cb: cb, url: url, cats: ids, hay: [t.name, t.description, url, (t.tags || []).join(' ')].join(' ').toLowerCase() });
        list.appendChild(lbl);
        cb.addEventListener('change', function () {
          if (!cb.checked) { var i = indexOfUrl(url); if (i > -1) removeItem(state.items[i].id); return; }
          if (addItem(t.name, url, 'tool') === 'full') { cb.checked = false; MR.toast('Workspace is full (' + MAX + '). Remove one first.', '\u26A0\uFE0F'); }
        });
      });
    }
    if (added.length) addSep('Already in this workspace (' + added.length + ')');
    addRows(added);
    if (added.length && rest.length) addSep('All tools A\u2013Z');
    addRows(rest);

    function applyFilter() {
      var any = false;
      rowMap.forEach(function (r) {
        var show = (chipCat === 'all' || r.cats.indexOf(chipCat) > -1) && (!tq || r.hay.indexOf(tq) > -1);
        r.row.hidden = !show; if (show) any = true;
      });
      // hide a separator when none of its rows are visible
      var kids = Array.prototype.slice.call(list.children), cur = null, vis = false;
      kids.forEach(function (el) {
        if (el === none) return;
        if (el.className === 'ws-pick-sep') { if (cur) cur.hidden = !vis; cur = el; vis = false; }
        else if (!el.hidden) vis = true;
      });
      if (cur) cur.hidden = !vis;
      none.hidden = any || !tools.length;
    }
    q.addEventListener('input', function () { tq = q.value.trim().toLowerCase(); applyFilter(); });

    var foot = h('div', 'ws-foot'); countEl = h('span', 'ws-note');
    var done = h('button', 'ws-btn primary', 'Done'); done.type = 'button'; done.addEventListener('click', closeSheet);
    foot.appendChild(countEl); foot.appendChild(done);
    sheetBody.appendChild(sw); sheetBody.appendChild(chips); sheetBody.appendChild(list); sheetBody.appendChild(note()); sheetBody.appendChild(foot);
    refreshSheet();
    if (window.matchMedia && matchMedia('(pointer:fine)').matches) setTimeout(function () { q.focus({ preventScroll: true }); }, 120);
  }
  function refreshSheet() {
    if (sheetKind !== 'tools' || !countEl) return;
    var full = state.items.length >= MAX;
    rowMap.forEach(function (r) {
      var on = indexOfUrl(r.url) > -1;
      r.cb.checked = on;
      r.cb.disabled = full && !on;
      r.row.classList.toggle('dis', full && !on);
    });
    countEl.textContent = state.items.length + ' of ' + MAX + ' added';
  }

  function buildDeleteSheet() {
    sheetTitle.textContent = '\uD83D\uDDD1 Delete workspace';
    sheetBody.appendChild(h('p', 'ws-note ws-warn-text', 'Delete \u201C' + state.name + '\u201D and remove all ' + state.items.length + ' tool(s) and link(s) in it from this device? The tools themselves stay in the directory. This can\u2019t be undone.'));
    var cancel = h('button', 'ws-btn ghost', 'Cancel'); cancel.type = 'button'; cancel.addEventListener('click', closeSheet);
    var go = btn('ws-btn danger', 'trash', 'Delete workspace', 'Delete workspace'); go.lastChild.className = '';
    go.addEventListener('click', function () {
      minimize(); state.name = DEFAULT_NAME; state.items = [];
      try { localStorage.removeItem(KEY); } catch (e) {}
      titleEl.textContent = state.name; closeSheet(); render(); MR.toast('Workspace deleted', '\uD83D\uDDD1\uFE0F');
    });
    var acts = h('div', 'ws-row-actions'); acts.appendChild(cancel); acts.appendChild(go);
    sheetBody.appendChild(acts);
    setTimeout(function () { cancel.focus({ preventScroll: true }); }, 120);
  }

  function buildLinkSheet() {
    sheetTitle.textContent = '\uD83D\uDD17 Add link';
    var f1 = h('div'); var l1 = h('label', 'ws-label', 'Website URL'); var u = h('input', 'ws-input');
    u.type = 'url'; u.placeholder = 'https://example.com'; u.autocomplete = 'off'; u.spellcheck = false; u.setAttribute('inputmode', 'url'); u.id = 'ws-url'; l1.setAttribute('for', 'ws-url');
    f1.appendChild(l1); f1.appendChild(u);
    var f2 = h('div'); var l2 = h('label', 'ws-label', 'Name (optional)'); var nm = h('input', 'ws-input');
    nm.type = 'text'; nm.maxLength = NAME_MAX; nm.placeholder = 'e.g. Reference docs'; nm.autocomplete = 'off'; nm.id = 'ws-lname'; l2.setAttribute('for', 'ws-lname');
    f2.appendChild(l2); f2.appendChild(nm);
    var err = h('div', 'ws-err'); err.setAttribute('role', 'alert');
    var add = h('button', 'ws-btn primary', 'Add link'); add.type = 'button';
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
    var cancel = h('button', 'ws-btn ghost', 'Cancel'); cancel.type = 'button'; cancel.addEventListener('click', closeSheet);
    var acts = h('div', 'ws-row-actions'); acts.appendChild(cancel); acts.appendChild(add);
    sheetBody.appendChild(f1); sheetBody.appendChild(f2); sheetBody.appendChild(err); sheetBody.appendChild(note()); sheetBody.appendChild(acts);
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
