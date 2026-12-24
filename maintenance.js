/* Mr. Resource — maintenance mode + live-update watcher (user side).
   Deliberately standalone: it does not use app.js, styles.css or any library, so the maintenance screen still appears when the
   rest of the site is broken or crashed. State comes from settings.json ({ maintenance: { on, until, label, note } }) which the
   admin panel writes. Everything shown is built with textContent inside a shadow root, so nothing from settings.json can run. */
(function () {
  'use strict';
  var FILE = 'settings.json', CACHE = 'mr_maint_v1', POLL_OFF = 30000, POLL_ON = 20000, MARK = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="48 48 760 740" aria-hidden="true" focusable="false"><defs><clipPath id="cm"><path clip-rule="evenodd" d="M0 0H900V900H0Z M380 235H570Q620 235 620 285V330Q620 380 570 380H380Q330 380 330 330V285Q330 235 380 235Z"/></clipPath></defs><path fill="#E6F8FA" fill-rule="evenodd" d="M 120 65 H 560 C 680 65 770 165 770 290 C 770 400 730 470 665 505 L 778 612 Q 812 648 772 678 Q 765 682 750 682 H 420 V 665 H 120 Q 65 665 65 610 V 565 Q 65 510 120 510 H 228 A 27.5 27.5 0 0 0 228 455 H 105 A 37.5 37.5 0 0 1 105 380 H 228 A 30 30 0 0 0 228 320 H 105 A 40 40 0 0 1 105 240 H 228 A 27.5 27.5 0 0 0 228 185 H 120 Q 65 185 65 130 Q 65 65 120 65 Z M 380 235 H 570 Q 620 235 620 285 V 330 Q 620 380 570 380 H 380 Q 330 380 330 330 V 285 Q 330 235 380 235 Z"/><g clip-path="url(#cm)"><polygon points="375,392 725,610 552,622 490,722" fill="#E6F8FA" stroke="#E6F8FA" stroke-width="70" stroke-linejoin="round"/></g><polygon points="375,392 725,610 552,622 490,722" fill="#57C7D6" stroke="#57C7D6" stroke-width="10" stroke-linejoin="round"/></svg>';
  var skew = 0, host = null, tickT = 0, pollT = 0, cur = null, elCount, elAt, elLabel, elNote;
  var html = document.documentElement;

  function str(v, n) { return String(v == null ? '' : v).replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n); }
  function parse(txt) {
    try {
      var d = JSON.parse(txt), m = d && d.maintenance;
      if (m && m.on === true) {
        var u = m.until ? Date.parse(m.until) : NaN;
        if (m.auto === true && isFinite(u) && Date.now() + skew >= u) return { on: false };   // scheduled auto turn-off
        return { on: true, auto: m.auto === true, until: isFinite(u) ? u : 0, label: str(m.label, 40), note: str(m.note, 240) };
      }
    } catch (e) {}
    return { on: false };
  }
  function remember(s) { try { localStorage.setItem(CACHE, JSON.stringify(s.on ? s : { on: false })); } catch (e) {} }
  function recall() { try { var s = JSON.parse(localStorage.getItem(CACHE) || 'null'); if (s && s.on === true && !(s.auto && +s.until && Date.now() >= +s.until)) return { on: true, auto: s.auto === true, until: +s.until || 0, label: str(s.label, 40), note: str(s.note, 240) }; } catch (e) {} return null; }

  function el(root, tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; if (root) root.appendChild(e); return e; }

  var CSS = ':host{all:initial}*{box-sizing:border-box;margin:0}' +
    '.wrap{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:max(20px,env(safe-area-inset-top)) max(20px,env(safe-area-inset-right)) max(20px,env(safe-area-inset-bottom)) max(20px,env(safe-area-inset-left));overflow:auto;-webkit-overflow-scrolling:touch;color:#E6F8FA;background:#0B141D radial-gradient(ellipse 80% 60% at 50% 0%,rgba(87,199,214,.16),rgba(11,20,29,0) 70%);font-family:"DM Sans",-apple-system,BlinkMacSystemFont,"Segoe UI","Helvetica Neue",Arial,sans-serif;-webkit-text-size-adjust:100%}' +
    '.card{width:min(560px,100%);margin:auto;text-align:center;padding:clamp(26px,6vw,44px) clamp(18px,5vw,40px);border-radius:24px;background:rgba(255,255,255,.045);border:1px solid rgba(230,248,250,.12);box-shadow:0 24px 70px rgba(0,0,0,.45)}' +
    '.mark{width:clamp(64px,18vw,92px);margin:0 auto 18px}.mark svg{display:block;width:100%;height:auto}' +
    '.pill{display:inline-flex;align-items:center;gap:8px;padding:6px 14px;border-radius:999px;background:rgba(245,184,75,.12);border:1px solid rgba(245,184,75,.42);color:#F5B84B;font-size:.74rem;font-weight:700;letter-spacing:.14em;text-transform:uppercase}' +
    '.dot{width:8px;height:8px;border-radius:50%;background:#F5B84B;animation:p 1.6s ease-in-out infinite}@keyframes p{0%,100%{opacity:1}50%{opacity:.35}}' +
    'h1{font-family:"Syne","Trebuchet MS",system-ui,sans-serif;font-weight:800;font-size:clamp(1.55rem,6vw,2.3rem);line-height:1.15;margin:16px 0 10px;color:#fff}' +
    'p{color:#9fb3c6;font-size:clamp(.9rem,3.4vw,1.02rem);line-height:1.6;overflow-wrap:anywhere}' +
    '.box{margin:22px auto 0;padding:16px 14px;border-radius:16px;background:rgba(87,199,214,.08);border:1px solid rgba(87,199,214,.28)}' +
    '.k{font-size:.72rem;letter-spacing:.14em;text-transform:uppercase;color:#72879E;font-weight:700;margin-bottom:6px}' +
    '.v{font-family:"Syne","Trebuchet MS",system-ui,sans-serif;font-weight:800;font-size:clamp(1.5rem,7.5vw,2.4rem);color:#57C7D6;font-variant-numeric:tabular-nums;line-height:1.2;overflow-wrap:anywhere}' +
    '.at{margin-top:6px;font-size:.84rem;color:#9fb3c6}.note{margin-top:18px;padding:12px 14px;border-radius:12px;background:rgba(255,255,255,.05);color:#cfe0ee;font-size:.92rem;line-height:1.55;white-space:pre-wrap;overflow-wrap:anywhere}' +
    '.foot{margin-top:22px;font-size:.78rem;color:#72879E}.hidden{display:none!important}@media (prefers-reduced-motion:reduce){.dot{animation:none}}';

  function build() {
    host = document.createElement('div'); host.id = 'mr-maintenance';
    var root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
    var st = document.createElement('style'); st.textContent = CSS; root.appendChild(st);
    var wrap = el(root, 'div', 'wrap'); wrap.setAttribute('role', 'alert');
    var card = el(wrap, 'div', 'card');
    var mk = el(card, 'div', 'mark'); mk.innerHTML = MARK;            // static string defined above, never settings data
    var pill = el(card, 'span', 'pill'); el(pill, 'span', 'dot'); el(pill, 'span', null, 'Maintenance');
    el(card, 'h1', null, 'We’ll be right back');
    el(card, 'p', null, 'Mr. Resource is under maintenance right now.');
    var box = el(card, 'div', 'box');
    elLabel = el(box, 'div', 'k', 'Check back after');
    elCount = el(box, 'div', 'v', '');
    elAt = el(box, 'div', 'at', '');
    elNote = el(card, 'div', 'note hidden', '');
    html.appendChild(host);
  }

  function fmt(ms) {
    var s = Math.max(0, Math.ceil(ms / 1000)), d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60), x = s % 60;
    if (d) return d + 'd ' + h + 'h ' + m + 'm';
    if (h) return h + 'h ' + m + 'm ' + (x < 10 ? '0' : '') + x + 's';
    return m + 'm ' + (x < 10 ? '0' : '') + x + 's';
  }
  function whenText(t) {
    var d = new Date(t), now = new Date(), same = d.toDateString() === now.toDateString();
    try { return 'around ' + (same ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })); } catch (e) { return ''; }
  }
  function tick() {
    if (!cur || !host) return;
    if (!cur.until) {                                                // admin gave no time estimate
      elLabel.textContent = ''; elCount.textContent = 'Please check back a little later'; elCount.style.fontSize = 'clamp(1.1rem,5vw,1.5rem)'; elAt.textContent = '';
      return;
    }
    var left = cur.until - (Date.now() + skew);
    if (left <= 0 && cur.auto && !preview) { apply({ on: false }); return; }
    if (left > 0) {
      elLabel.textContent = 'Check back after'; elCount.style.fontSize = ''; elCount.textContent = fmt(left);
      elAt.textContent = (cur.label ? 'About ' + cur.label + ' · ' : '') + whenText(cur.until);
    } else {
      elLabel.textContent = ''; elCount.style.fontSize = 'clamp(1.1rem,5vw,1.5rem)'; elCount.textContent = 'Taking a little longer than expected'; elAt.textContent = 'Please check back shortly.';
    }
  }
  function show(s) {
    cur = s;
    if (!host) build();
    html.classList.add('mr-maint'); window.__MR_MAINT = true;
    if (!document.getElementById('mr-maint-style')) {
      var st = document.createElement('style'); st.id = 'mr-maint-style';
      st.textContent = 'html.mr-maint body{display:none!important}html.mr-maint{background:#0B141D!important}';
      (document.head || html).appendChild(st);
    }
    if (s.note) { elNote.textContent = s.note; elNote.classList.remove('hidden'); } else { elNote.textContent = ''; elNote.classList.add('hidden'); }
    try { document.title = 'Under maintenance · Mr. Resource'; } catch (e) {}
    clearInterval(tickT); tickT = setInterval(tick, 1000); tick();
  }
  function hide() {
    clearInterval(tickT); cur = null; window.__MR_MAINT = false;
    html.classList.remove('mr-maint');
    if (host && host.parentNode) host.parentNode.removeChild(host); host = null;
    var st = document.getElementById('mr-maint-style'); if (st && st.parentNode) st.parentNode.removeChild(st);
  }

  var preview = /[?&]preview-maintenance(?:=(\d+))?/.exec(location.search);
  if (preview) { var mins = +preview[1] || 0; show({ on: true, until: mins ? Date.now() + mins * 60000 : 0, label: '', note: '' }); return; }

  var first = recall(); if (first) show(first);                      // returning visitor: no flash of the real site

  function apply(s) {
    remember(s);
    if (s.on) { show(s); return; }
    if (cur) { hide(); try { location.reload(); } catch (e) {} }     // maintenance just ended → load the real site
  }
  function check() {
    clearTimeout(pollT);
    fetch(FILE + '?_=' + Date.now(), { cache: 'no-store' })
      .then(function (r) {
        var d = Date.parse(r.headers.get('Date') || '');               // server clock, so a wrong device clock cannot end maintenance early
        if (isFinite(d)) skew = Math.abs(d - Date.now()) > 5000 ? d - Date.now() : 0;
        return r.ok ? r.text() : Promise.reject(new Error('status'));
      })
      .then(function (txt) { apply(parse(txt)); }, function () { /* offline or file missing: keep showing whatever we show now */ })
      .then(function () { pollT = setTimeout(check, cur ? POLL_ON : POLL_OFF); });
  }
  check();
  document.addEventListener('visibilitychange', function () { if (!document.hidden) check(); });

  /* ── live-update watcher: when index.html points at newer css/js versions, reload once the visitor is idle ── */
  var lastAct = Date.now(), pending = false;
  ['pointerdown', 'keydown', 'touchstart', 'wheel', 'scroll'].forEach(function (ev) { window.addEventListener(ev, function () { lastAct = Date.now(); }, { passive: true, capture: true }); });
  function versions(doc) {
    var out = [];
    Array.prototype.forEach.call(doc.querySelectorAll('script[src],link[rel="stylesheet"][href]'), function (n) {
      var u = n.getAttribute('src') || n.getAttribute('href') || '';
      if (/^(https?:)?\/\//i.test(u)) return;
      if (/[?&]v=/.test(u)) out.push(u);
    });
    return out.sort().join('|');
  }
  var mine = versions(document);
  function watch() {
    if (window.__MR_MAINT || !mine) return;
    fetch(location.pathname + '?_=' + Date.now(), { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.text() : ''; })
      .then(function (txt) {
        if (!txt) return;
        var theirs = versions(new DOMParser().parseFromString(txt, 'text/html'));
        if (theirs && theirs !== mine) pending = true;
      }).catch(function () {});
  }
  function busy() {
    var a = document.activeElement, t = a && a.tagName;
    return t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT' || !!(a && a.isContentEditable) || (document.body && document.body.style.overflow === 'hidden');
  }
  setInterval(function () {
    if (!pending) return;
    if (document.hidden || (Date.now() - lastAct > 20000 && !busy())) {
      var last = 0; try { last = +sessionStorage.getItem('mr_reload_ts') || 0; } catch (e) {}
      if (Date.now() - last < 60000) return;                          // never loop
      try { sessionStorage.setItem('mr_reload_ts', String(Date.now())); } catch (e) {}
      location.reload();
    }
  }, 5000);
  setInterval(watch, 90000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) watch(); });
})();
