(function () {

  // ══════════════════════════════════════════════════════════════
  // WORKER URL — paste your Cloudflare Worker URL here after deploying
  // e.g. 'https://mr-resource-submit.yourname.workers.dev'
  // The token NEVER goes here — it lives in the Worker environment.
  // ══════════════════════════════════════════════════════════════
  var WORKER_URL = 'https://winter-art-8e2b.anshtripathi872.workers.dev/';   // ← paste your Cloudflare Worker URL here
  // ══════════════════════════════════════════════════════════════

  var activeFilters = [], at = 'all', sortMode = 'default';
  var allTools = [], allCategories = [];
  var TOTAL = 0;

  // ── Read-only bridge for workspace.js (no data is written through it) ──
  window.MR = Object.freeze({
    tools: function () { return allTools; },
    cats: function () { return allCategories; },
    validateURL: validateURL,
    toast: toast
  });

  // ── Content protection ──────────────────────────────────────
  document.addEventListener('contextmenu', function (e) {
    if (e.target.closest('header') || e.target.tagName === 'IMG') e.preventDefault();
  });
  document.addEventListener('dragstart', function (e) { e.preventDefault(); });

  // ── Load tools.json ─────────────────────────────────────────
  var lastRaw = '';
  fetch('./tools.json?_=' + Date.now(), { cache: 'no-store' })                // always the newest copy, never a stale cached one
    .then(function (r) { if (!r.ok) throw new Error('tools.json ' + r.status); return r.text(); })
    .then(function (txt) { lastRaw = txt; return JSON.parse(txt); })
    .then(function (data) {
      allCategories = data.categories;
      allTools = data.tools;
      TOTAL = allTools.length;
      buildFilterButtons();
      buildDOM();
      buildFlatView();
      buildSortControls();
      buildSubmitBtn();
      buildHelpBtn();
      apply(false);
      startLiveRefresh();
    })
    .catch(function () {
      document.getElementById('cats').innerHTML =
        '<p style="color:#e11d48;padding:40px">Failed to load tools.json</p>';
    });

  // ── Live refresh: new / edited / removed tools and categories appear without a hard refresh ──
  var refreshing = false;
  function applyFreshData(data) {
    var before = TOTAL, y = window.pageYOffset || 0;
    allCategories = data.categories; allTools = data.tools; TOTAL = allTools.length;
    activeFilters = activeFilters.filter(function (id) { return allCategories.some(function (c) { return c.id === id; }); });
    buildFilterButtons();                                                     // rebuilds the buttons, so re-mark what is selected
    Array.prototype.forEach.call(document.querySelectorAll('#fwrap .fb[data-f]'), function (b) {
      if (activeFilters.indexOf(b.getAttribute('data-f')) !== -1) b.classList.add('active');
    });
    var allBtn = document.querySelector('#pin-all .fb[data-f="all"]'); if (allBtn) allBtn.classList[activeFilters.length === 0 ? 'add' : 'remove']('active');
    buildDOM();
    apply(false);
    window.scrollTo(0, y);
    if (TOTAL !== before) toast(TOTAL > before ? 'New tools added' : 'Directory updated', '\u2728');
  }
  function refreshTools() {
    if (refreshing || window.__MR_MAINT) return;
    refreshing = true;
    fetch('./tools.json?_=' + Date.now(), { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('status'); return r.text(); })
      .then(function (txt) {
        if (txt === lastRaw) return;                                          // nothing changed
        var data = JSON.parse(txt);
        if (!data || !Array.isArray(data.tools) || !Array.isArray(data.categories)) return;   // never replace good data with a broken file
        lastRaw = txt; applyFreshData(data);
      })
      .catch(function () {})
      .then(function () { refreshing = false; });
  }
  function startLiveRefresh() {
    setInterval(refreshTools, 30000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) refreshTools(); });
    window.addEventListener('focus', refreshTools);
    window.addEventListener('online', refreshTools);
  }

  // ── Toast ────────────────────────────────────────────────────
  var toastT;
  function toast(msg, icon) {
    var t = document.getElementById('toast');
    t.innerHTML = (icon ? '<span class="toast-icon">' + icon + '</span>' : '') + '<span>' + escHtml(msg) + '</span>';
    t.classList.add('show');
    clearTimeout(toastT);
    toastT = setTimeout(function () { t.classList.remove('show'); }, 2400);
  }

  // ── Share ────────────────────────────────────────────────────
  function shareCard(name, description, url) {
    var fullText = name + ' — ' + description + (url ? '\n' + url : '');
    if (navigator.share) {
      navigator.share({ title: name, text: description, url: url }).catch(function () {});
      return;
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(fullText)
        .then(function () { toast('Copied to clipboard', '📋'); })
        .catch(function () { fallbackCopy(fullText); toast('Copied to clipboard', '📋'); });
    } else {
      fallbackCopy(fullText);
      toast('Copied to clipboard', '📋');
    }
  }
  function fallbackCopy(txt) {
    var ta = document.createElement('textarea');
    ta.value = txt; ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0;';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(ta);
  }

  // ── Security helpers ─────────────────────────────────────────
  function escHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
  function sanitizeText(str, maxLen) {
    return String(str).trim().slice(0, maxLen || 200).replace(/[\x00-\x1F\x7F]/g, '');
  }
  function validateURL(raw) {
    var url = String(raw).trim();
    if (!url) return { ok: false, msg: 'URL is required.' };
    if (url.length > 500) return { ok: false, msg: 'URL is too long.' };
    if (/^(javascript|data|vbscript|file|blob|about):/i.test(url))
      return { ok: false, msg: 'This URL type is not allowed.' };
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    try {
      var p = new URL(url);
      if (!['http:', 'https:'].includes(p.protocol))
        return { ok: false, msg: 'Only http/https URLs are allowed.' };
      if (!p.hostname || !p.hostname.includes('.'))
        return { ok: false, msg: 'Please enter a valid website URL.' };
      if (/^(localhost|127\.|192\.168\.|10\.|0\.0\.0\.0)/i.test(p.hostname))
        return { ok: false, msg: 'Local URLs are not allowed.' };
      return { ok: true, url: p.href };
    } catch (e) {
      return { ok: false, msg: 'Please enter a valid URL.' };
    }
  }

  // ── Rate limiting — 2 per minute ────────────────────────────
  function checkRateLimit() {
    var key = 'mr_submit_rl';
    var now = Date.now();
    var data;
    try { data = JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { data = null; }
    if (!data || now > data.reset) {
      data = { count: 0, reset: now + 60000 }; // 1 minute window
    }
    if (data.count >= 2) {
      var secs = Math.ceil((data.reset - now) / 1000);
      return { ok: false, msg: 'Please wait ' + secs + ' second(s) before submitting again.' };
    }
    data.count++;
    try { localStorage.setItem(key, JSON.stringify(data)); } catch (e) {}
    return { ok: true };
  }

  // ── Sync "All" button visual state ──────────────────────────
  function syncAllBtn() {
    var allBtn = document.querySelector('.fb[data-f="all"]');
    if (!allBtn) return;
    allBtn.classList[activeFilters.length === 0 ? 'add' : 'remove']('active');
  }

  // ── Multi-category helper ────────────────────────────────────
  // A tool may have tool.categories = ['cat1','cat2'] or tool.category = 'cat1'
  function getCatIds(tool) {
    if (Array.isArray(tool.categories) && tool.categories.length) return tool.categories;
    return tool.category ? [tool.category] : [];
  }

  // Primary category (for card color etc.)
  function getPrimaryCat(tool) {
    var ids = getCatIds(tool);
    return allCategories.find(function (c) { return c.id === ids[0]; }) || {};
  }

  // ── Categories are always listed A→Z by the name that is shown on screen ──
  function sortedCats(keyFn) {
    return allCategories.slice().sort(function (a, b) {
      return String(keyFn(a) || '').localeCompare(String(keyFn(b) || ''), 'en', { sensitivity: 'base', numeric: true });
    });
  }

  // ── Category box height = bottom of the 4th row, measured on this device (never cuts a row in half).
  //    Anything beyond 3 rows (phones) / 2 rows (PC) slides up/down inside the box. ──
  function fitFwrap() {
    var fw = document.getElementById('fwrap');
    if (!fw) return;
    var top0 = fw.getBoundingClientRect().top - fw.scrollTop, kids = fw.children, rowTops = [], bottoms = [];
    for (var i = 0; i < kids.length; i++) {
      var r = kids[i].getBoundingClientRect();
      if (!r.width) continue;
      var t = r.top - top0, k = -1;
      for (var q = 0; q < rowTops.length; q++) { if (Math.abs(rowTops[q] - t) < 4) { k = q; break; } }
      if (k === -1) { rowTops.push(t); bottoms.push(0); k = rowTops.length - 1; }
      bottoms[k] = Math.max(bottoms[k], r.bottom - top0);
    }
    var rows = rowTops.length;
    var maxRows = window.matchMedia('(max-width:600px)').matches ? 3 : 2; // phones 3 rows, PC 2 rows
    if (rows) fw.style.setProperty('--fw-h', Math.ceil(bottoms[Math.min(rows, maxRows) - 1]) + 'px');
    updateFwScroll();
  }

  // Scroll affordance: always-visible rail + thumb and a direction hint, shown only when more than 4 rows exist
  function updateFwScroll() {
    var fw = document.getElementById('fwrap'), outer = document.getElementById('fwrap-outer');
    if (!fw || !outer) return;
    var ch = fw.clientHeight, sh = fw.scrollHeight, more = sh - ch > 2;
    outer.classList.toggle('scrollable', more);
    if (!more) return;
    var thumb = document.getElementById('fw-thumb'), hint = document.getElementById('fw-hint');
    var th = Math.max(28, Math.round(ch * ch / sh)), max = sh - ch;
    var y = max > 0 ? Math.round(fw.scrollTop / max * (ch - th)) : 0;
    thumb.style.height = th + 'px';
    thumb.style.transform = 'translateY(' + y + 'px)';
    var atEnd = fw.scrollTop >= max - 2;
    outer.classList.toggle('at-end', atEnd);
    var t = hint.lastChild, msg = atEnd ? 'Scroll up for the first categories' : 'Scroll for more categories';
    if (t.textContent !== msg) t.textContent = msg;
  }
  var fitBound = false;

  // ── Build category filter buttons ────────────────────────────
  function buildFilterButtons() {
    var fwrap = document.getElementById('fwrap');

    // Wrap fwrap in outer container once: outer > [ box > [ fwrap, scroll-rail ], hint ]
    if (!document.getElementById('fwrap-outer')) {
      var outer = document.createElement('div');
      outer.id = 'fwrap-outer';
      outer.className = 'fwrap-outer';
      fwrap.parentNode.insertBefore(outer, fwrap);
      var box = document.createElement('div');
      box.className = 'fw-box';
      box.appendChild(fwrap);
      var rail = document.createElement('div');
      rail.className = 'fw-rail'; rail.setAttribute('aria-hidden', 'true');
      var thumb = document.createElement('i');
      thumb.id = 'fw-thumb'; thumb.className = 'fw-thumb';
      rail.appendChild(thumb); box.appendChild(rail);
      // Mouse users (PC): the rail is draggable / clickable like a normal scrollbar
      rail.addEventListener('pointerdown', function (e) {
        if (window.matchMedia('(hover:none)').matches) return;
        var fw = document.getElementById('fwrap'), ch = fw.clientHeight, th = thumb.offsetHeight, max = fw.scrollHeight - ch;
        if (max <= 0 || ch - th <= 0) return;
        var startY = e.clientY, startTop = fw.scrollTop;
        if (e.target !== thumb) {
          var rr = rail.getBoundingClientRect();
          fw.scrollTop = Math.max(0, Math.min(1, (e.clientY - rr.top - th / 2) / (ch - th))) * max;
          startTop = fw.scrollTop;
        }
        try { rail.setPointerCapture(e.pointerId); } catch (_) {}
        function mv(ev) { fw.scrollTop = startTop + (ev.clientY - startY) * max / (ch - th); }
        function up() { rail.removeEventListener('pointermove', mv); rail.removeEventListener('pointerup', up); rail.removeEventListener('pointercancel', up); }
        rail.addEventListener('pointermove', mv); rail.addEventListener('pointerup', up); rail.addEventListener('pointercancel', up);
        e.preventDefault();
      });
      outer.appendChild(box);
      var hint = document.createElement('div');
      hint.id = 'fw-hint'; hint.className = 'fw-hint'; hint.setAttribute('aria-hidden', 'true');
      hint.innerHTML = '<span class="fw-arrow"></span><span class="fw-txt"></span>';
      outer.appendChild(hint);
      fwrap.addEventListener('scroll', updateFwScroll, { passive: true });
    }

    fwrap.innerHTML = '';
    fwrap.scrollTop = 0;

    // "All" is pinned next to the search box (outside the scrolling box) so it is always reachable
    var pin = document.getElementById('pin-all');
    var all = document.createElement('button');
    all.className = 'fb active';
    all.setAttribute('data-f', 'all');
    all.textContent = 'All';
    if (pin) { pin.innerHTML = ''; pin.appendChild(all); } else { fwrap.appendChild(all); }

    sortedCats(function (c) { return c.short || c.label; }).forEach(function (cat) {
      var btn = document.createElement('button');
      btn.className = 'fb';
      btn.setAttribute('data-f', cat.id);
      var count = allTools.filter(function (t) {
        return getCatIds(t).indexOf(cat.id) !== -1;
      }).length;
      btn.textContent = cat.icon + ' ' + (cat.short || cat.label) + ' · ' + count;
      fwrap.appendChild(btn);
    });

    // After layout: measure the 4 visible rows on this device; re-measure on resize / rotation / font load
    requestAnimationFrame(fitFwrap);
    if (!fitBound) {
      fitBound = true;
      var fitT = 0;
      window.addEventListener('resize', function () { clearTimeout(fitT); fitT = setTimeout(fitFwrap, 150); });
      if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitFwrap);
    }
  }

  // ── Build grouped category view ──────────────────────────────
  function buildDOM() {
    var cats = document.getElementById('cats');
    cats.innerHTML = '';
    var statsEl   = document.getElementById('stat-tools');
    var statCatEl = document.getElementById('stat-cats');
    if (statsEl)   statsEl.textContent = TOTAL;
    if (statCatEl) statCatEl.textContent = allCategories.length;

    sortedCats(function (c) { return c.label; }).forEach(function (cat) {
      // Include tools that have this category in their categories list
      var tools = allTools.filter(function (t) {
        return getCatIds(t).indexOf(cat.id) !== -1;
      });
      if (!tools.length) return;

      var section = document.createElement('section');
      section.className = 'cat';
      section.setAttribute('data-id', cat.id);

      var hdr = document.createElement('div');
      hdr.className = 'cat-hdr';
      hdr.innerHTML =
        '<div class="cat-ico" style="background:' + escHtml(cat.color) + '20;border:1px solid ' + escHtml(cat.color) + '50">' + escHtml(cat.icon) + '</div>' +
        '<div class="cat-title">' + escHtml(cat.label) + '</div>' +
        '<div class="cat-cnt">' + tools.length + '</div>';
      section.appendChild(hdr);

      var grid = document.createElement('div');
      grid.className = 'grid';
      tools.forEach(function (tool) { grid.appendChild(buildCard(tool, cat.color)); });
      section.appendChild(grid);
      cats.appendChild(section);
    });
  }

  // ── Build flat view container ────────────────────────────────
  function buildFlatView() {
    var flatView = document.createElement('div');
    flatView.id = 'flat-view';
    flatView.className = 'flat-view hidden';
    var grid = document.createElement('div');
    grid.className = 'grid';
    grid.id = 'flat-grid';
    flatView.appendChild(grid);
    var cats = document.getElementById('cats');
    cats.parentNode.insertBefore(flatView, cats.nextSibling);
    // Multi-filter merged view container
    var mfv = document.createElement('div');
    mfv.id = 'multi-filter-view';
    mfv.className = 'hidden';
    cats.parentNode.insertBefore(mfv, flatView.nextSibling);
  }

  // ── Build sort controls ──────────────────────────────────────
  function buildSortControls() {
    if (document.getElementById('sort-wrap')) return;
    var sortWrap = document.createElement('div');
    sortWrap.id = 'sort-wrap';
    sortWrap.className = 'sort-wrap';
    sortWrap.innerHTML =
      '<span class="sort-label">Sort:</span>' +
      '<button class="sort-btn active" data-sort="default">Default</button>' +
      '<button class="sort-btn" data-sort="az">A \u2192 Z</button>' +
      '<button class="sort-btn" data-sort="recent">Recently Added</button>';
    var ctrlMeta = document.getElementById('lc').parentNode;
    ctrlMeta.parentNode.insertBefore(sortWrap, ctrlMeta.nextSibling);

    sortWrap.addEventListener('click', function (e) {
      var b = e.target.closest('.sort-btn'); if (!b) return;
      var isActive = b.classList.contains('active');
      var clicked  = b.getAttribute('data-sort');
      document.querySelectorAll('.sort-btn').forEach(function (x) { x.classList.remove('active'); });
      if (isActive && clicked !== 'default') {
        document.querySelector('.sort-btn[data-sort="default"]').classList.add('active');
        sortMode = 'default';
      } else {
        b.classList.add('active');
        sortMode = clicked;
      }
      apply(true);
    });
  }

  // ── Build submit floating button ─────────────────────────────
  function buildSubmitBtn() {
    if (document.getElementById('submit-btn')) return;
    var btn = document.createElement('button');
    btn.id = 'submit-btn';
    btn.title = 'Suggest a tool';
    btn.innerHTML = '+';
    btn.setAttribute('aria-label', 'Suggest a tool');
    document.body.appendChild(btn);
    btn.addEventListener('click', openSubmitModal);
  }

  // ── Help (?) floating button + Help & Feedback modal ─────────
  function buildHelpBtn() {
    if (document.getElementById('help-btn')) return;
    var btn = document.createElement('button');
    btn.id = 'help-btn'; btn.type = 'button';
    btn.title = 'Help & feedback'; btn.textContent = '?';
    btn.setAttribute('aria-label', 'Help and feedback'); btn.setAttribute('aria-haspopup', 'dialog');
    document.body.appendChild(btn);
    btn.addEventListener('click', openHelpModal);
  }
  function buildHelpModal() {
    if (document.getElementById('help-overlay')) return;
    var o = document.createElement('div');
    o.id = 'help-overlay'; o.className = 'modal-overlay';
    o.setAttribute('role', 'dialog'); o.setAttribute('aria-modal', 'true'); o.setAttribute('aria-label', 'Help and feedback');
    o.innerHTML =
      '<div class="modal-box" id="help-modal" tabindex="-1">' +
        '<button class="modal-close" id="help-close" aria-label="Close">\u00d7</button>' +
        '<div class="modal-title">Help &amp; Feedback</div>' +
        '<div class="modal-sub">A quick guide to Mr. Resource.</div>' +
        '<ul class="help-list">' +
          '<li><span class="help-ic">\uD83D\uDD0D</span><span><b>Search</b>Type a tool or category name; results update as you type.</span></li>' +
          '<li><span class="help-ic">\uD83C\uDFF7\uFE0F</span><span><b>Categories &amp; quick filters</b>Tap a category button or a #tag to narrow the list.</span></li>' +
          '<li><span class="help-ic">\u2195\uFE0F</span><span><b>Sort</b>Switch between Default, A \u2192 Z and Recently Added.</span></li>' +
          '<li><span class="help-ic">\uD83D\uDD17</span><span><b>Open &amp; share</b>Tap a card to open the tool, or use Share to send it to someone.</span></li>' +
          '<li><span class="help-ic">\u25A6</span><span><b>Workspace</b>The grid button opens a full-screen workspace: add tools or links and view them side by side.</span></li>' +
          '<li><span class="help-ic">\uFF0B</span><span><b>Suggest a tool</b>The + button sends a tool to the developer for review.</span></li>' +
        '</ul>' +
        '<div class="modal-actions">' +
          '<button class="modal-submit" id="help-fb">\uD83D\uDCAC Send feedback</button>' +
          '<button class="modal-cancel" id="help-cancel">Close</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(o);
    o.addEventListener('click', function (e) { if (e.target === o) closeHelpModal(); });
    document.getElementById('help-close').addEventListener('click', function () { closeHelpModal(); });
    document.getElementById('help-cancel').addEventListener('click', function () { closeHelpModal(); });
    document.getElementById('help-fb').addEventListener('click', function () { closeHelpModal(true); openFeedbackModal(); });
    o.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeHelpModal(); });
  }
  var helpOpener = null;
  function openHelpModal() {
    buildHelpModal();
    helpOpener = document.activeElement;
    document.getElementById('help-overlay').classList.add('open');
    document.body.style.overflow = 'hidden';
    setTimeout(function () { var el = document.getElementById('help-modal'); if (el) el.focus({ preventScroll: true }); }, 80);
  }
  function closeHelpModal(skipFocus) {
    var o = document.getElementById('help-overlay');
    if (o) o.classList.remove('open');
    document.body.style.overflow = '';
    if (!skipFocus && helpOpener && helpOpener.focus) setTimeout(function () { helpOpener.focus(); }, 50);
  }

  // ── Submit modal ─────────────────────────────────────────────
  function buildSubmitModal() {
    if (document.getElementById('submit-overlay')) return;
    var overlay = document.createElement('div');
    overlay.id = 'submit-overlay';
    overlay.className = 'modal-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Suggest a tool');
    overlay.innerHTML =
      '<div class="modal-box" id="submit-modal">' +
        '<button class="modal-close" id="s-close" aria-label="Close">\u00d7</button>' +
        '<div class="modal-title">Suggest a Tool</div>' +
        '<div class="modal-sub">Seen something useful? Share it — the developer will review it before adding.</div>' +
        '<div id="submit-form">' +
          '<div class="modal-field">' +
            '<label class="modal-label" for="s-name">Tool name</label>' +
            '<input class="modal-input" type="text" id="s-name" placeholder="e.g. Notion" maxlength="80" autocomplete="off"/>' +
            '<div class="modal-err" id="s-name-err"></div>' +
          '</div>' +
          '<div class="modal-field">' +
            '<label class="modal-label" for="s-url">Website URL</label>' +
            '<input class="modal-input" type="url" id="s-url" placeholder="https://example.com" maxlength="500" autocomplete="off" inputmode="url"/>' +
            '<div class="modal-err" id="s-url-err"></div>' +
          '</div>' +
          '<div class="modal-err" id="s-global-err"></div>' +
          '<div class="modal-actions">' +
            '<button class="modal-submit" id="s-submit">Submit</button>' +
            '<button class="modal-cancel" id="s-cancel">Cancel</button>' +
          '</div>' +
        '</div>' +
        '<div class="modal-success" id="submit-success">' +
          '<div class="modal-success-icon">✓</div>' +
          '<div class="modal-success-text">Thank you! Your suggestion is under review.</div>' +
        '</div>' +
      '</div>';
    document.body.appendChild(overlay);

    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) closeSubmitModal();
    });
    document.getElementById('s-cancel').addEventListener('click', closeSubmitModal);
    document.getElementById('s-close').addEventListener('click', closeSubmitModal);
    document.getElementById('s-submit').addEventListener('click', handleSubmit);
    overlay.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeSubmitModal();
      // Guard: skip when focus is already on a button (submit/cancel/close) — they
      // fire their own click handler, calling handleSubmit twice causes double-submit
      if (e.key === 'Enter' && e.target.closest('.modal-box') && e.target.tagName !== 'BUTTON') handleSubmit();
    });
  }

  function openSubmitModal() {
    buildSubmitModal();
    var overlay = document.getElementById('submit-overlay');
    document.getElementById('submit-form').style.display = '';
    document.getElementById('submit-success').style.display = 'none';
    document.getElementById('s-name').value = '';
    document.getElementById('s-url').value = '';
    // Always re-enable button when modal opens (in case previous submit left it disabled)
    var sb = document.getElementById('s-submit');
    if (sb) { sb.disabled = false; sb.textContent = 'Submit'; }
    clearModalErrors();
    overlay.classList.add('open');
    document.body.style.overflow = 'hidden';
    setTimeout(function () {
      var inp = document.getElementById('s-name');
      if (inp) inp.focus();
    }, 80);
  }

  function closeSubmitModal() {
    var overlay = document.getElementById('submit-overlay');
    if (overlay) overlay.classList.remove('open');
    document.body.style.overflow = '';
    // Restore focus to the FAB — without this keyboard/screen-reader users
    // are left with no active focus point after the modal closes
    var fab = document.getElementById('submit-btn');
    if (fab) setTimeout(function () { fab.focus(); }, 50);
  }

  function clearModalErrors() {
    ['s-name-err', 's-url-err', 's-global-err'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.textContent = '';
    });
    ['s-name', 's-url'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.classList.remove('error');
    });
  }

  function handleSubmit() {
    clearModalErrors();
    var nameInput  = document.getElementById('s-name');
    var urlInput   = document.getElementById('s-url');
    var submitBtn  = document.getElementById('s-submit');
    var globalErr  = document.getElementById('s-global-err');

    var name   = sanitizeText(nameInput.value, 80);
    var rawUrl = urlInput.value.trim();
    var valid  = true;

    if (!name) {
      document.getElementById('s-name-err').textContent = 'Tool name is required.';
      nameInput.classList.add('error'); valid = false;
    }
    var urlCheck = validateURL(rawUrl);
    if (!urlCheck.ok) {
      document.getElementById('s-url-err').textContent = urlCheck.msg;
      urlInput.classList.add('error'); valid = false;
    }
    if (!valid) return;

    var rlCheck = checkRateLimit();
    if (!rlCheck.ok) { globalErr.textContent = rlCheck.msg; return; }

    if (!WORKER_URL) {
      globalErr.textContent = 'Submission is not yet configured. Try again soon.';
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = 'Submitting…';

    fetch(WORKER_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name, url: urlCheck.url })
    })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, data: d }; }); })
      .then(function (result) {
        if (!result.ok) {
          throw new Error(result.data.error || 'Submission failed.');
        }
        document.getElementById('submit-form').style.display = 'none';
        document.getElementById('submit-success').style.display = '';
        setTimeout(closeSubmitModal, 3000);
      })
      .catch(function (err) {
        globalErr.textContent = err.message || 'Submission failed. Please try again.';
        submitBtn.disabled = false;
        submitBtn.textContent = 'Submit';
      });
  }

  // ── Feedback box ─────────────────────────────────────────────
  var FB_CATS = [['idea', '\uD83D\uDCA1 Idea / suggestion'], ['bug', '\uD83D\uDC1E Bug / something broken'], ['tool', '\uD83D\uDEE0\uFE0F Problem with a tool'], ['other', '\uD83D\uDCAC Other']];

  function fbRateLimit() {                          // 3 messages per 10 minutes per browser (server must enforce its own)
    var key = 'mr_fb_rl', now = Date.now(), data;
    try { data = JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { data = null; }
    if (!data || now > data.reset) data = { count: 0, reset: now + 600000 };
    if (data.count >= 3) return { ok: false, msg: 'You have sent a few messages already — please try again in ' + Math.ceil((data.reset - now) / 60000) + ' minute(s).' };
    data.count++;
    try { localStorage.setItem(key, JSON.stringify(data)); } catch (e) {}
    return { ok: true };
  }

  function fbClean(s, max, multiline) {
    s = String(s == null ? '' : s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
    s = multiline ? s.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n') : s.replace(/\s+/g, ' ');
    return s.trim().slice(0, max);
  }

  // Custom dropdown — identical look and behaviour on iOS, Android and desktop (native <select> differs per OS)
  function fbDdIsOpen() { var m = document.getElementById('fb-dd-menu'); return !!(m && !m.hidden); }
  function fbDdToggle(open) {
    var m = document.getElementById('fb-dd-menu'), b = document.getElementById('fb-dd-btn');
    if (!m || !b) return;
    m.hidden = !open; b.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) { var sel = m.querySelector('[aria-selected="true"]') || m.firstChild; if (sel) sel.focus({ preventScroll: true }); }
  }
  function fbSetCat(key) {
    var c = FB_CATS.filter(function (x) { return x[0] === key; })[0] || FB_CATS[0];
    document.getElementById('fb-cat').value = c[0];
    document.getElementById('fb-dd-val').textContent = c[1];
    Array.prototype.forEach.call(document.querySelectorAll('#fb-dd-menu [role="option"]'), function (li) {
      li.setAttribute('aria-selected', li.getAttribute('data-k') === c[0] ? 'true' : 'false');
    });
  }
  function fbDdInit() {
    var menu = document.getElementById('fb-dd-menu'), btn = document.getElementById('fb-dd-btn');
    FB_CATS.forEach(function (c) {
      var li = document.createElement('li');
      li.className = 'fb-dd-opt'; li.setAttribute('role', 'option'); li.setAttribute('tabindex', '-1'); li.setAttribute('data-k', c[0]);
      var ck = document.createElement('span'); ck.className = 'fb-dd-check'; ck.setAttribute('aria-hidden', 'true'); ck.textContent = '\u2713\uFE0E';
      var tx = document.createElement('span'); tx.textContent = c[1];
      li.appendChild(ck); li.appendChild(tx); menu.appendChild(li);
    });
    fbSetCat('idea');
    btn.addEventListener('click', function () { fbDdToggle(!fbDdIsOpen()); });
    btn.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); fbDdToggle(true); }
    });
    menu.addEventListener('click', function (e) {
      var li = e.target.closest('[role="option"]'); if (!li) return;
      fbSetCat(li.getAttribute('data-k')); fbDdToggle(false); btn.focus({ preventScroll: true });
    });
    menu.addEventListener('keydown', function (e) {
      var items = Array.prototype.slice.call(menu.querySelectorAll('[role="option"]')), i = items.indexOf(document.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); fbDdToggle(false); btn.focus(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); items[Math.min(items.length - 1, i + 1)].focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); items[Math.max(0, i - 1)].focus(); }
      else if (e.key === 'Home') { e.preventDefault(); items[0].focus(); }
      else if (e.key === 'End') { e.preventDefault(); items[items.length - 1].focus(); }
      else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (i > -1) { fbSetCat(items[i].getAttribute('data-k')); fbDdToggle(false); btn.focus(); } }
      else if (e.key === 'Tab') fbDdToggle(false);
    });
  }

  function buildFeedbackModal() {
    if (document.getElementById('fb-overlay')) return;
    var overlay = document.createElement('div');
    overlay.id = 'fb-overlay';
    overlay.className = 'modal-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Send feedback');
    overlay.innerHTML =
      '<div class="modal-box" id="fb-modal" tabindex="-1">' +
        '<button class="modal-close" id="fb-close" aria-label="Close">\u00d7</button>' +
        '<div class="modal-title">Send Feedback</div>' +
        '<div class="modal-sub">Found a bug, have an idea, or a tool that needs fixing? Tell the developer. Please don\u2019t include personal details \u2014 feedback is stored in a public repository.</div>' +
        '<div id="fb-form">' +
          '<div class="modal-field"><label class="modal-label" for="fb-dd-btn">Type</label><input type="hidden" id="fb-cat" value="idea"/>' +
            '<div class="fb-dd" id="fb-dd"><button type="button" class="modal-input fb-dd-btn" id="fb-dd-btn" aria-haspopup="listbox" aria-expanded="false" aria-controls="fb-dd-menu"><span class="fb-dd-val" id="fb-dd-val"></span><svg class="fb-dd-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>' +
            '<ul class="fb-dd-menu" id="fb-dd-menu" role="listbox" aria-label="Feedback type" hidden></ul></div></div>' +
          '<div class="modal-field"><label class="modal-label" for="fb-msg">Your message</label>' +
            '<textarea class="modal-input" id="fb-msg" rows="5" maxlength="1000" placeholder="What should be improved or fixed?"></textarea>' +
            '<div class="modal-err" id="fb-msg-err"></div><div class="fb-hint" id="fb-hint">Enter to send \u00b7 Shift+Enter for a new line</div><div class="fb-counter" id="fb-counter">0 / 1000</div></div>' +
          '<div class="modal-field"><label class="modal-label" for="fb-name">Name <span style="opacity:.6">(optional)</span></label>' +
            '<input class="modal-input" type="text" id="fb-name" maxlength="40" autocomplete="off"/></div>' +
          '<div class="fb-hp" aria-hidden="true"><label>Leave this empty<input type="text" id="fb-hp" tabindex="-1" autocomplete="off"/></label></div>' +
          '<div class="modal-err" id="fb-global-err"></div>' +
          '<div class="modal-actions">' +
            '<button class="modal-submit" id="fb-submit">Send</button>' +
            '<button class="modal-cancel" id="fb-cancel">Cancel</button>' +
          '</div>' +
        '</div>' +
        '<div class="modal-success" id="fb-success" role="status" aria-live="polite">' +
          '<div class="fb-heart-wrap" aria-hidden="true"><svg class="fb-spark" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg><svg class="fb-spark" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg><svg class="fb-spark" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg><svg class="fb-spark" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg><svg class="fb-spark" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg><svg class="fb-spark" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg><svg class="fb-heart" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg></div>' +
          '<div class="fb-success-title">Thank you! Your feedback is meaningful to us.</div>' +
          '<div class="modal-success-text">It will help the developer improve your experience next time. It went to a private inbox and is not published on the site.</div>' +
        '</div>' +
      '</div>';
    document.body.appendChild(overlay);
    overlay.addEventListener('click', function (e) {
      if (fbDdIsOpen() && !e.target.closest('#fb-dd')) { fbDdToggle(false); return; }   // outside tap closes the dropdown first, not the whole box
      if (e.target === overlay) closeFeedbackModal();
    });
    fbDdInit();
    document.getElementById('fb-cancel').addEventListener('click', closeFeedbackModal);
    document.getElementById('fb-close').addEventListener('click', closeFeedbackModal);
    document.getElementById('fb-submit').addEventListener('click', handleFeedback);
    document.getElementById('fb-msg').addEventListener('input', function () {
      document.getElementById('fb-counter').textContent = this.value.length + ' / 1000';
    });
    // Enter = send, Shift+Enter = new line. Only on devices with a real keyboard/mouse: a phone keyboard has no Shift,
    // so there Enter must stay a new line and the Send button sends.
    document.getElementById('fb-msg').addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return;
      if (!(window.matchMedia && window.matchMedia('(hover:hover) and (pointer:fine)').matches)) return;
      e.preventDefault(); e.stopPropagation();
      handleFeedback();
    });
    overlay.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { if (fbDdIsOpen()) { fbDdToggle(false); document.getElementById('fb-dd-btn').focus(); } else closeFeedbackModal(); }
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) handleFeedback();   // plain Enter = new line in the message box
    });
  }

  var fbOpener = null;
  function openFeedbackModal() {
    buildFeedbackModal();
    fbOpener = document.activeElement;
    document.getElementById('fb-form').style.display = '';
    document.getElementById('fb-success').style.display = 'none';
    ['fb-msg', 'fb-name', 'fb-hp'].forEach(function (id) { document.getElementById(id).value = ''; });
    document.getElementById('fb-counter').textContent = '0 / 1000';
    document.getElementById('fb-msg-err').textContent = '';
    document.getElementById('fb-global-err').textContent = '';
    var sb = document.getElementById('fb-submit'); sb.disabled = false; sb.textContent = 'Send';
    document.getElementById('fb-overlay').classList.add('open');
    document.body.style.overflow = 'hidden';
    fbDdToggle(false);
    // Touch devices: don't auto-focus the textarea (it pops the keyboard and shifts the box differently per OS)
    var fine = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    setTimeout(function () { var el = document.getElementById(fine ? 'fb-msg' : 'fb-modal'); if (el) el.focus({ preventScroll: true }); }, 80);
  }

  function closeFeedbackModal() {
    var o = document.getElementById('fb-overlay');
    fbDdToggle(false);
    if (o) o.classList.remove('open');
    document.body.style.overflow = '';
    if (fbOpener && fbOpener.focus) setTimeout(function () { fbOpener.focus(); }, 50);
  }

  function handleFeedback() {
    var msgEl = document.getElementById('fb-msg'), errEl = document.getElementById('fb-msg-err'), gErr = document.getElementById('fb-global-err');
    var btn = document.getElementById('fb-submit');
    if (btn.disabled) return;
    errEl.textContent = ''; gErr.textContent = ''; msgEl.classList.remove('error');
    var message = fbClean(msgEl.value, 1000, true);
    var name = fbClean(document.getElementById('fb-name').value, 40, false);
    var cat = document.getElementById('fb-cat').value;
    if (!FB_CATS.some(function (c) { return c[0] === cat; })) cat = 'other';
    if (message.length < 10) { errEl.textContent = 'Please write at least 10 characters.'; msgEl.classList.add('error'); return; }
    if (document.getElementById('fb-hp').value) {                      // honeypot filled = bot: pretend success, send nothing
      document.getElementById('fb-form').style.display = 'none'; document.getElementById('fb-success').style.display = 'block'; return;
    }
    var rl = fbRateLimit(); if (!rl.ok) { gErr.textContent = rl.msg; return; }
    if (!WORKER_URL) { gErr.textContent = 'Feedback is not configured yet. Try again soon.'; return; }
    btn.disabled = true; btn.textContent = 'Sending\u2026';
    fetch(WORKER_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'feedback', category: cat, message: message, name: name, hp: '' })
    })
      .then(function (r) {
        if (r.status === 429) throw new Error('Too many messages \u2014 please try again later.');
        if (!r.ok) throw new Error('Could not send feedback right now. Please try again later.');
        document.getElementById('fb-form').style.display = 'none';
        document.getElementById('fb-success').style.display = 'block';
        setTimeout(closeFeedbackModal, 4500);
      })
      .catch(function (err) {
        gErr.textContent = err.message || 'Could not send feedback right now. Please try again later.';
        btn.disabled = false; btn.textContent = 'Send';
      });
  }

  Array.prototype.forEach.call(document.querySelectorAll('.js-fb-open'), function (b) { b.addEventListener('click', openFeedbackModal); });

  // ── Build a single card ──────────────────────────────────────
  function buildCard(tool, color) {
    var toolIndex = allTools.indexOf(tool);
    var isNew = !!(tool.newUntil && new Date(tool.newUntil) > new Date());

    var searchStr = [
      tool.name, tool.description,
      getCatIds(tool).join(' '),
      tool.url,
      (tool.tags || []).map(function (t) { return '#' + t; }).join(' ')
    ].join(' ').toLowerCase();

    var card = document.createElement('div');
    card.className = 'card';
    card.setAttribute('data-s', searchStr);
    card.setAttribute('data-idx', toolIndex);
    card.style.setProperty('--ca', color);

    if (tool.url) {
      card.setAttribute('data-url', tool.url);
      card.setAttribute('role', 'link');
      card.setAttribute('tabindex', '0');
    }

    var nameEl = document.createElement('div');
    nameEl.className = 'tool-name';
    var nameTxt = document.createElement('span'); nameTxt.className = 'tool-name-text'; nameTxt.textContent = tool.name; nameEl.appendChild(nameTxt);
    if (isNew) {
      var badge = document.createElement('span');
      badge.className = 'new-badge';
      badge.textContent = 'New';
      nameEl.appendChild(badge);
    }

    var descEl = document.createElement('div');
    descEl.className = 'tool-desc';
    var rawDesc = String(tool.description || '');
    var warnText = '', warnLabel = 'Warning';
    if (tool.warning) {                            // editable warning (admin): text + optional custom label
      warnText = String(tool.warning);
      if (tool.warningLabel) warnLabel = String(tool.warningLabel).slice(0, 16);
    } else {
      var warnM = /^\s*(?:\u26A0\uFE0F?\s*)?SECURITY WARNING\s*:\s*/i.exec(rawDesc);   // legacy: warning stored inside the description
      if (warnM) { warnText = rawDesc.slice(warnM[0].length); rawDesc = ''; }
    }
    descEl.textContent = rawDesc;
    if (rawDesc) descEl.title = rawDesc;

    card.appendChild(nameEl);
    if (warnText) {
      var wb = document.createElement('span');
      wb.className = 'warn-badge'; wb.textContent = '\u26A0 ' + warnLabel; wb.title = 'Flagged tool \u2014 read the warning before visiting';
      nameEl.appendChild(wb);
      card.classList.add('is-warn');
    }
    if (rawDesc || !warnText) card.appendChild(descEl);
    if (warnText) {
      var warnEl = document.createElement('div');
      warnEl.className = 'tool-warn'; warnEl.setAttribute('role', 'note'); warnEl.textContent = warnText;
      card.appendChild(warnEl);
    }

    if (tool.url) {
      var domain = tool.url.replace(/https?:\/\//, '').split('/')[0];
      var link = document.createElement('a');
      link.className = 'tool-link';
      link.href = tool.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = domain + ' \u2197';
      card.appendChild(link);

      var actions = document.createElement('div');
      actions.className = 'card-actions';
      var shareBtn = document.createElement('button');
      shareBtn.className = 'ca-btn share-btn';
      shareBtn.title = 'Share';
      shareBtn.innerHTML = '\u2197\uFE0E Share';
      (function (n, d, u) {
        shareBtn.addEventListener('click', function (e) {
          e.stopPropagation(); e.preventDefault(); shareCard(n, d, u);
        });
      })(tool.name, tool.description, tool.url);
      actions.appendChild(shareBtn);
      card.appendChild(actions);
    } else {
      var noLink = document.createElement('span');
      noLink.className = 'no-link';
      noLink.textContent = 'Search on Google';
      card.appendChild(noLink);
    }
    return card;
  }

  // ── Card click / keyboard ────────────────────────────────────
  document.addEventListener('click', function (e) {
    if (e.target.closest('button') || e.target.closest('a')) return;
    var card = e.target.closest('.card[data-url]'); if (!card) return;
    window.open(card.getAttribute('data-url'), '_blank', 'noopener,noreferrer');
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') {
      // Don't intercept Enter on buttons or links — they handle it natively.
      // Without this guard, pressing Enter on the Share button inside a card
      // would simultaneously trigger the share action AND open the card URL.
      if (e.target.closest('button') || e.target.closest('a')) return;
      var card = e.target.closest('.card[data-url]');
      if (card) window.open(card.getAttribute('data-url'), '_blank', 'noopener,noreferrer');
    }
    var tag = document.activeElement.tagName;
    if (e.key === '/' && tag !== 'INPUT' && tag !== 'TEXTAREA') {
      e.preventDefault(); document.getElementById('srch').focus();
    }
    if (e.key === 'Escape') {
      // Close any open modal first (handles case where focus drifted outside the modal)
      var openOverlay = document.querySelector('.modal-overlay.open');
      if (openOverlay) { closeSubmitModal(); return; }
      document.activeElement.blur();
    }
  });

  // ── Count ────────────────────────────────────────────────────
  function updateCount(n) {
    var lc = document.getElementById('lc'); if (!lc) return;
    lc.innerHTML = n === TOTAL
      ? '<em>' + TOTAL + '</em> tools'
      : 'Showing <em>' + n + '</em> of <em>' + TOTAL + '</em> tools';
  }

  // ── toolMatches — supports multi-category ────────────────────
  function toolMatches(tool, q) {
    if (activeFilters.length > 0) {
      var catIds = getCatIds(tool);
      // 1 filter = union (show all tools in that cat)
      // 2+ filters = intersection (only tools in ALL selected cats)
      var hit;
      if (activeFilters.length === 1) {
        hit = catIds.indexOf(activeFilters[0]) !== -1;
      } else {
        hit = activeFilters.every(function (af) { return catIds.indexOf(af) !== -1; });
      }
      if (!hit) return false;
    }
    var s = [
      tool.name, tool.description,
      getCatIds(tool).join(' '),
      tool.url,
      (tool.tags || []).map(function (t) { return '#' + t; }).join(' ')
    ].join(' ').toLowerCase();
    if (q && s.indexOf(q) === -1) return false;
    if (at !== 'all' && s.indexOf(at) === -1) return false;
    return true;
  }

  // ── Core apply ───────────────────────────────────────────────
  function apply(flash) {
    var q        = document.getElementById('srch').value.toLowerCase().trim();
    var catsEl   = document.getElementById('cats');
    var flatView = document.getElementById('flat-view');
    var flatGrid = document.getElementById('flat-grid');
    var mfv      = document.getElementById('multi-filter-view');

    // ── MODE 1: Multi-filter merged view (2+ categories, default sort) ──
    if (activeFilters.length > 1 && sortMode === 'default') {
      catsEl.classList.add('hidden');
      flatView.classList.add('hidden');
      if (mfv) {
        mfv.classList.remove('hidden');
        // Build label for the header from selected category names
        var filterLabels = activeFilters.map(function (fid) {
          var c = allCategories.find(function (x) { return x.id === fid; }) || {};
          return (c.icon ? c.icon + ' ' : '') + (c.short || c.label || fid);
        });
        // Find tools that exist in ALL selected categories (intersection)
        var matched = allTools.filter(function (tool) {
          var catIds = getCatIds(tool);
          var allMatch = activeFilters.every(function (af) { return catIds.indexOf(af) !== -1; });
          if (!allMatch) return false;
          if (q) {
            var s = [tool.name, tool.description, catIds.join(' '), tool.url,
                     (tool.tags || []).map(function (t) { return '#' + t; }).join(' ')].join(' ').toLowerCase();
            if (s.indexOf(q) === -1) return false;
          }
          if (at !== 'all') {
            var s2 = [tool.name, tool.description, catIds.join(' '), tool.url,
                      (tool.tags || []).map(function (t) { return '#' + t; }).join(' ')].join(' ').toLowerCase();
            if (s2.indexOf(at) === -1) return false;
          }
          return true;
        });
        // Render the single merged section
        mfv.innerHTML = '';
        var sec = document.createElement('section');
        sec.className = 'cat';
        var hdr = document.createElement('div');
        hdr.className = 'cat-hdr';
        hdr.innerHTML =
          '<div class="cat-title" style="font-size:.95rem;">Tools in: <span style="opacity:.65;font-weight:500;">' +
          escHtml(filterLabels.join(' \u0026 ')) + '</span></div>' +
          '<div class="cat-cnt">' + matched.length + '</div>';
        sec.appendChild(hdr);
        var grid = document.createElement('div');
        grid.className = 'grid';
        matched.forEach(function (tool) {
          var cat = getPrimaryCat(tool);
          var card = buildCard(tool, cat.color || '#3b719f');
          if (flash) { card.classList.remove('flash'); void card.offsetWidth; card.classList.add('flash'); }
          grid.appendChild(card);
        });
        sec.appendChild(grid);
        mfv.appendChild(sec);
        document.getElementById('nores').classList[matched.length ? 'remove' : 'add']('show');
        updateCount(matched.length);
      }
      return;
    }

    // ── MODE 2: Flat sorted view (A→Z or Recently Added) ──
    if (sortMode === 'az' || sortMode === 'recent') {
      catsEl.classList.add('hidden');
      if (mfv) mfv.classList.add('hidden');
      flatView.classList.remove('hidden');
      flatGrid.innerHTML = '';

      var matched = allTools.filter(function (tool) { return toolMatches(tool, q); });
      if (sortMode === 'az') {
        matched.sort(function (a, b) { return a.name.toLowerCase().localeCompare(b.name.toLowerCase()); });
      } else {
        matched.sort(function (a, b) { return allTools.indexOf(b) - allTools.indexOf(a); });
      }
      matched.forEach(function (tool) {
        var cat  = getPrimaryCat(tool);
        var card = buildCard(tool, cat.color || '#3b719f');
        if (flash) { card.classList.remove('flash'); void card.offsetWidth; card.classList.add('flash'); }
        flatGrid.appendChild(card);
      });
      var hasAny = matched.length > 0;
      document.getElementById('nores').classList[hasAny ? 'remove' : 'add']('show');
      updateCount(matched.length);
      return;
    }

    // ── MODE 3: Default grouped-by-category view ──
    catsEl.classList.remove('hidden');
    flatView.classList.add('hidden');
    if (mfv) mfv.classList.add('hidden');

    var any = false, vis = 0;
    var visIndices = new Set();
    document.querySelectorAll('.cat').forEach(function (sec) {
      var cid = sec.getAttribute('data-id');
      if (activeFilters.length === 1 && activeFilters.indexOf(cid) === -1) {
        sec.classList.add('hidden'); return;
      }
      var hasVis = false;
      sec.querySelectorAll('.card').forEach(function (c) {
        var s = c.getAttribute('data-s') || '';
        var cardIdx = c.getAttribute('data-idx');
        var match = (!q || s.indexOf(q) !== -1) && (at === 'all' || s.indexOf(at) !== -1);
        if (match) {
          c.classList.remove('hidden'); hasVis = true; any = true;
          if (cardIdx !== null && !visIndices.has(cardIdx)) { visIndices.add(cardIdx); vis++; }
          if (flash) { c.classList.remove('flash'); void c.offsetWidth; c.classList.add('flash'); }
        } else {
          c.classList.add('hidden');
        }
      });
      if (hasVis) sec.classList.remove('hidden'); else sec.classList.add('hidden');
    });
    document.getElementById('nores').classList[any ? 'remove' : 'add']('show');
    updateCount(vis);
  }

  document.getElementById('srch').addEventListener('input', function () { apply(false); });

  // ── Multi-select category filter ─────────────────────────────
  function onFbClick(e) {
    var b = e.target.closest('.fb'); if (!b) return;
    var fid = b.getAttribute('data-f');
    if (fid === 'all') {
      activeFilters = [];
      document.querySelectorAll('.fb').forEach(function (x) { x.classList.remove('active'); });
      b.classList.add('active');
    } else {
      var idx = activeFilters.indexOf(fid);
      if (idx === -1) { activeFilters.push(fid); b.classList.add('active'); }
      else { activeFilters.splice(idx, 1); b.classList.remove('active'); }
      syncAllBtn();
    }
    apply(true);
  }
  document.getElementById('fwrap').addEventListener('click', onFbClick);
  document.getElementById('pin-all').addEventListener('click', onFbClick);

  // ── Tag pill toggle ──────────────────────────────────────────
  document.getElementById('tags-row').addEventListener('click', function (e) {
    var b = e.target.closest('.tag-pill'); if (!b) return;
    var tag = b.getAttribute('data-tag');
    if (b.classList.contains('active')) { b.classList.remove('active'); at = 'all'; }
    else {
      document.querySelectorAll('.tag-pill').forEach(function (x) { x.classList.remove('active'); });
      b.classList.add('active'); at = tag;
    }
    apply(true);
  });

  // ── Scroll to top ────────────────────────────────────────────
  window.addEventListener('scroll', function () {
    document.getElementById('topbtn').classList[window.scrollY > 300 ? 'add' : 'remove']('vis');
  }, { passive: true });

  // Click handler lives here — inline onclick removed from index.html
  document.getElementById('topbtn').addEventListener('click', function () {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

})();
