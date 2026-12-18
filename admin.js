// CONFIG
// ═══════════════════════════════════════════════════════
var GH = { owner:'deepvoidx', repo:'Mr.Resource', branch:'main' };
var MAX_ATTEMPTS = 3;
var LOCK_MS      = 5 * 60 * 1000;  // 5 min lockout
var UNDO_MS      = 10000; // 10 seconds


// ═══════════════════════════════════════════════════════
// STATE
// ═══════════════════════════════════════════════════════

var S = {
  token:null, ghUser:'', activeTab:'home',
  toolsData:null, toolsSha:null,
  pendingData:null, pendingSha:null,
  editToolIdx:-1,
  toolsSortMode:'default',
  bulkSelected:new Set(),
  undoTimer:null,
  undoProgressAnim:null,
  _pendingAction:null
};

// ═══════════════════════════════════════════════════════
// SECURITY: rate-limit login attempts
// ═══════════════════════════════════════════════════════
function getLoginState() {
  try { return JSON.parse(sessionStorage.getItem('a_ls') || 'null'); } catch(e){return null;}
}
function setLoginState(s) { sessionStorage.setItem('a_ls', JSON.stringify(s)); }

function checkLockout() {
  var ls = getLoginState();
  if (!ls) return false;
  if (ls.locked && Date.now() < ls.lockedUntil) {
    var mins = Math.ceil((ls.lockedUntil - Date.now()) / 60000);
    document.getElementById('lockout-msg').style.display = 'block';
    document.getElementById('lockout-msg').textContent = 'Too many failed attempts. Try again in ' + mins + ' min.';
    document.getElementById('login-btn').disabled = true;
    var clrEl = document.getElementById('lockout-clear'); if(clrEl) clrEl.style.display='block';
    return true;
  }
  if (ls.locked && Date.now() >= ls.lockedUntil) {
    sessionStorage.removeItem('a_ls');
    document.getElementById('lockout-msg').style.display = 'none';
    document.getElementById('login-btn').disabled = false;
  }
  return false;
}

function recordFailedAttempt() {
  var ls = getLoginState() || { attempts:0 };
  ls.attempts = (ls.attempts || 0) + 1;
  if (ls.attempts >= MAX_ATTEMPTS) {
    ls.locked = true; ls.lockedUntil = Date.now() + LOCK_MS;
  }
  setLoginState(ls);
  checkLockout();
}

function clearLoginState() { sessionStorage.removeItem('a_ls'); }

// ═══════════════════════════════════════════════════════
// SESSION
// ═══════════════════════════════════════════════════════
function startSession(token, user) {
  S.token = token; S.ghUser = user;
  sessionStorage.setItem('a_tok', token);
  sessionStorage.setItem('a_usr', user);
}


function logout() {
  S.token = null; S.toolsData = null; S.pendingData = null;
  S.activeTab = 'home'; S.toolsSortMode = 'default';
  S.bulkSelected.clear();
  sessionStorage.removeItem('a_tok');
  sessionStorage.removeItem('a_usr');
  stopDeployPolling();


  historyLoaded = false;
  var spinner = '<div class="flex center gap8" style="padding:20px;justify-content:center;"><div class="spinner"></div><span style="color:var(--mute);">Loading\u2026</span></div>';
  ['pending-list','tools-list','cats-list','history-list','favs-list'].forEach(function(id){
    var el=document.getElementById(id); if(el){el.innerHTML='';el.classList.add('hidden');}
  });
  ['pending-loading','tools-loading','cats-loading','history-loading'].forEach(function(id){
    var el=document.getElementById(id); if(el){el.innerHTML=spinner;el.classList.remove('hidden');}
  });
  var se=document.getElementById('stats-content'); if(se) se.innerHTML=spinner;
  var pe=document.getElementById('pending-empty'); if(pe) pe.classList.add('hidden');

  document.querySelectorAll('.tab-btn').forEach(function(b){ b.classList.remove('active'); });
  document.querySelectorAll('.tab-content').forEach(function(c){ c.classList.remove('active'); });
  var homeBtn=document.querySelector('.tab-btn[data-tab="home"]');
  var homeTab=document.getElementById('tab-home');
  if(homeBtn) homeBtn.classList.add('active');
  if(homeTab) homeTab.classList.add('active');
  requestAnimationFrame(function(){
    var a=document.querySelector('.tab-btn.active'); if(a) moveLiquidIndicator(a);
  });
  ['pending-count','tools-tab-count','cats-tab-count','tools-count','cats-count'].forEach(function(id){
    var el=document.getElementById(id); if(el) el.innerHTML='';
  });

  document.getElementById('admin-panel').style.display='none';
  document.getElementById('login-screen').style.display='flex';
  document.getElementById('pat-input').value='';
  var lb=document.getElementById('login-btn');
  if(lb){lb.disabled=false;lb.textContent='Sign In';}
  document.getElementById('login-err').textContent='';
}

// Activity listeners removed

// ═══════════════════════════════════════════════════════
// GITHUB API
// ═══════════════════════════════════════════════════════
function apiHeaders() {
  return { 'Authorization':'Bearer '+S.token, 'Accept':'application/vnd.github.v3+json', 'Content-Type':'application/json' };
}

function apiGet(path) {
  return fetch('https://api.github.com/repos/'+GH.owner+'/'+GH.repo+'/contents/'+path+'?ref='+GH.branch, {
    headers: apiHeaders(),
    cache: 'no-store'
  }).then(function(r){
    if (!r.ok) return r.text().then(function(t){ throw new Error(r.status+': '+t); });
    return r.json().then(function(d){
      var raw = d.content.replace(/\n/g,'');
      var content;
      try { content = JSON.parse(decodeURIComponent(escape(atob(raw)))); }
      catch(e){ content = JSON.parse(atob(raw)); }
      return { content:content, sha:d.sha };
    });
  });
}

function apiPut(path, content, sha, message) {
  var str = JSON.stringify(content, null, 2);
  var encoded = btoa(unescape(encodeURIComponent(str)));
  var body = { message:message, content:encoded, branch:GH.branch };
  if (sha) body.sha = sha;
  return fetch('https://api.github.com/repos/'+GH.owner+'/'+GH.repo+'/contents/'+path, {
    method:'PUT', headers:apiHeaders(), body:JSON.stringify(body)
  }).then(function(r){
    if (!r.ok) return r.text().then(function(t){ throw new Error(r.status+': '+t); });
    // Any write to GitHub means a new commit → history is stale
    historyLoaded = false;
    return r.json().then(function(j){ try { liveOwn(j && j.commit && j.commit.sha); } catch (e) {} return j; });
  });
}

function validateGHToken(token) {
  return fetch('https://api.github.com/repos/'+GH.owner+'/'+GH.repo, {
    headers:{ 'Authorization':'Bearer '+token, 'Accept':'application/vnd.github.v3+json' }
  }).then(function(r){ return r.ok; });
}

function getGHUser(token) {
  return fetch('https://api.github.com/user', {
    headers:{ 'Authorization':'Bearer '+token, 'Accept':'application/vnd.github.v3+json' }
  }).then(function(r){ return r.ok ? r.json() : null; });
}

// ═══════════════════════════════════════════════════════
// SECURITY HELPERS
// ═══════════════════════════════════════════════════════
function esc(str) {
  return String(str||'')
    .replace(/&/g,'&amp;').replace(/</g,'&lt;')
    .replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}
function safeHref(raw) {
  var url = String(raw||'').trim().replace(/^[\s\u0000-\u001F\u00AD]+/,'');
  if (!url || /^(javascript|data|vbscript|file|blob|about|\w+script):/i.test(url)) return '#blocked';
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  try {
    var p = new URL(url);
    return (['http:','https:'].includes(p.protocol)) ? p.href : '#blocked';
  } catch(e) { return '#blocked'; }
}

function sanitize(str, max) {
  return String(str||'').trim().slice(0, max||300).replace(/[\x00-\x1F\x7F]/g,'');
}

function validateURL(raw) {
  var url = String(raw||'').trim();
  if (!url) return { ok:false, msg:'URL required.' };
  if (/^(javascript|data|vbscript|file|blob|about):/i.test(url)) return { ok:false, msg:'Invalid URL protocol.' };
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  try {
    var p = new URL(url);
    if (!['http:','https:'].includes(p.protocol)) return { ok:false, msg:'Only http/https allowed.' };
    if (!p.hostname || !p.hostname.includes('.')) return { ok:false, msg:'Invalid hostname.' };
    return { ok:true, url:p.href };
  } catch(e){ return { ok:false, msg:'Invalid URL.' }; }
}

function safeColor(raw) {
  var c = String(raw||'').trim();
  return /^#[0-9a-fA-F]{6}$/.test(c) ? c : '#3b719f';
}

// ═══════════════════════════════════════════════════════
// CRYPTO HELPERS
// ═══════════════════════════════════════════════════════



// ═══════════════════════════════════════════════════════
// SESSION TRACKING
// ═══════════════════════════════════════════════════════




// ═══════════════════════════════════════════════════════
// TAB COUNTS
// ═══════════════════════════════════════════════════════
function updateTabCounts() {
  var tc = S.toolsData ? S.toolsData.tools.length : 0;
  var cc = S.toolsData ? S.toolsData.categories.length : 0;
  var el1 = document.getElementById('tools-tab-count');
  var el2 = document.getElementById('cats-tab-count');
  if (el1) el1.innerHTML = tc ? '<span class="badge-count">'+tc+'</span>' : '';
  if (el2) el2.innerHTML = cc ? '<span class="badge-count">'+cc+'</span>' : '';
  var el3 = document.getElementById('favs-tab-count');
  if (el3) { var wn = 1 + ((typeof workspaces !== 'undefined' && workspaces) ? workspaces.length : 0); el3.innerHTML = '<span class="badge-count">'+wn+'</span>'; }   // pinned My Favourites + custom workspaces
}

// ── Call after any data mutation to keep stats current ──
function maybeRefreshStats() {
  if (S.toolsData) renderStats();
}

// ═══════════════════════════════════════════════════════
// TOAST
// ═══════════════════════════════════════════════════════
var toastT;
function toast(msg, icon) {
  var t = document.getElementById('a-toast');
  if (!t) return;
  t.innerHTML = (icon?'<span>'+esc(icon)+'</span>':'') + '<span>'+esc(msg)+'</span>';
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(function(){ t.classList.remove('show'); }, 3000);
}

// ═══════════════════════════════════════════════════════
// LOAD DATA
// ═══════════════════════════════════════════════════════
function loadData() {
  return Promise.all([
    apiGet('tools.json').then(function(d){ S.toolsData = d.content; S.toolsSha = d.sha; sortCatsAZ(S.toolsData && S.toolsData.categories); }),
    apiGet('pending.json').catch(function(){
      // pending.json might not exist yet
      S.pendingData = { pending:[] }; S.pendingSha = null;
    }).then(function(d){ if(d){ S.pendingData = d.content; S.pendingSha = d.sha; } }),
    apiGet('feedback.json').then(function(d){ S.feedbackData = d.content; S.feedbackSha = d.sha; })
      .catch(function(){ S.feedbackData = { feedback:[] }; S.feedbackSha = null; }),   // file may not exist yet
    favLoadRemote()
  ]).then(function(){
    S.loadedAt = new Date();
    renderPending();
    renderFeedback();
    renderTools();
    renderCategories();
    renderFavourites();
    updateTabCounts();
    renderStats();
    if (S.activeTab==='history') fetchHistory();
  }).catch(function(e){
    toast('Failed to load data: ' + e.message, '❌');
  });
}

// ═══════════════════════════════════════════════════════
// UNDO SYSTEM
// ═══════════════════════════════════════════════════════
function scheduleWithUndo(msg, actionFn, onSuccess, onRevert) {
  cancelUndo();
  var el   = document.getElementById('undo-toast');
  var prog = document.getElementById('ut-progress');
  var msgEl = document.getElementById('ut-msg');
  if (!el || !prog || !msgEl) {
    actionFn().then(onSuccess).catch(function(e){ toast('Error: '+e.message,'❌'); if(onRevert) onRevert(); });
    return;
  }
  // Store so commitNow() can fire immediately if user taps ✕
  S._pendingAction = { actionFn: actionFn, onSuccess: onSuccess, onRevert: onRevert };
  msgEl.textContent = msg;
  el.classList.add('show');
  prog.style.transition = 'none';
  prog.style.width = '100%';
  requestAnimationFrame(function(){ requestAnimationFrame(function(){
    prog.style.transition = 'width '+UNDO_MS+'ms linear';
    prog.style.width = '0%';
  }); });
  S.undoTimer = setTimeout(function(){
    el.classList.remove('show'); S.undoTimer = null;
    S._pendingAction = null;
    actionFn().then(onSuccess).catch(function(e){
      toast('Error: '+e.message, '❌');
      if (onRevert) onRevert();
    });
  }, UNDO_MS);
}
function cancelUndo() {
  if (S.undoTimer) {
    clearTimeout(S.undoTimer); S.undoTimer = null;
    S._pendingAction = null;
    var el = document.getElementById('undo-toast');
    if (el) el.classList.remove('show');
  }
}

// Dismiss without undoing — fires the pending action immediately
function commitNow() {
  if (S.undoTimer) {
    clearTimeout(S.undoTimer); S.undoTimer = null;
    var el = document.getElementById('undo-toast');
    if (el) el.classList.remove('show');
    // Fire the queued action right away
    if (S._pendingAction) {
      var pa = S._pendingAction;
      S._pendingAction = null;
      pa.actionFn().then(pa.onSuccess).catch(function(e){
        toast('Error: '+e.message,'❌');
        if (pa.onRevert) pa.onRevert();
      });
    }
  }
}

function wireUndoListeners() {
  var undoBtn  = document.getElementById('ut-undo');
  var closeBtn = document.getElementById('ut-close');
  if (undoBtn)  undoBtn.addEventListener('click', function(){
    var pa = S._pendingAction;           // grab before cancelUndo() clears it
    cancelUndo();
    if (pa && typeof pa.onRevert === 'function') pa.onRevert();   // restore the snapshot so UI + stats match GitHub again
    toast('Action undone','↩️');
  });
  if (closeBtn) closeBtn.addEventListener('click', function(){ commitNow(); });
}

// ═══════════════════════════════════════════════════════
// PREVIEW CARD
// ═══════════════════════════════════════════════════════
function buildPreviewCard(name, desc, url, catId) {
  var cat = (S.toolsData && S.toolsData.categories)
    ? (S.toolsData.categories.find(function(c){ return c.id===catId; })||{}) : {};
  var color = safeColor(cat.color || '#3b719f');
  var domain = '';
  try { domain = new URL(/^https?:\/\//.test(url)?url:'https://'+url).hostname; } catch(e){ domain=url; }
  var div = document.createElement('div');
  div.className = 'preview-wrap';
  div.innerHTML =
    '<div class="preview-label">Preview — how it will look on the site</div>' +
    '<div class="preview-card">' +
      '<div class="preview-card-accent" style="background:'+esc(color)+';box-shadow:0 0 8px '+esc(color)+';"></div>' +
      '<div class="preview-card-shine"></div>' +
      (cat.label ? '<span class="preview-cat-badge" style="background:'+esc(color)+'22;border-color:'+esc(color)+'55;color:'+esc(color)+';">'+esc(cat.icon||'')+'&nbsp;'+esc(cat.short||cat.label)+'</span>' : '') +
      '<div class="preview-tool-name">'+esc(name||'Tool name…')+'</div>' +
      '<div class="preview-tool-desc">'+esc(desc||'Description will appear here…')+'</div>' +
      (domain ? '<div class="preview-tool-link">'+esc(domain)+' ↗</div>' : '') +
    '</div>';
  return div;
}

// ═══════════════════════════════════════════════════════
// BULK SELECT
// ═══════════════════════════════════════════════════════
function updateBulkBar() {
  var n = S.bulkSelected.size;
  var totalCbs = document.querySelectorAll('.bulk-cb').length;
  document.getElementById('bulk-count').textContent = n + ' selected';
  var allCb = document.getElementById('bulk-all');
  if (allCb) { allCb.checked = n > 0 && n === totalCbs; allCb.indeterminate = n > 0 && n < totalCbs; }
  // Show / hide bulk action bar based on selection count
  var bar = document.getElementById('bulk-bar');
  if (bar) bar.classList.toggle('show', n > 0);
}

// ═══════════════════════════════════════════════════════
// ── PENDING TAB ──
// ═══════════════════════════════════════════════════════
function renderPending() {
  var list = document.getElementById('pending-list');
  var empty = document.getElementById('pending-empty');
  var loading = document.getElementById('pending-loading');
  loading.classList.add('hidden');

  var items = (S.pendingData && S.pendingData.pending) ? S.pendingData.pending : [];
  var pending = items.filter(function(i){ return i.status === 'pending'; });

  document.getElementById('pending-count').innerHTML = pending.length ? '<span class="badge-count">'+pending.length+'</span>' : '';

  if (!pending.length) {
    list.classList.add('hidden'); empty.classList.remove('hidden'); return;
  }
  empty.classList.add('hidden'); list.classList.remove('hidden');
  S.bulkSelected.clear(); updateBulkBar();
  list.innerHTML = '';

  pending.forEach(function(item, idx) {
    var card = document.createElement('div');
    card.className = 'pend-card glass';
    var date = '';
    try { date = new Date(item.submittedAt).toLocaleDateString(); } catch(e){}

    // Build category checkboxes
    var cats = S.toolsData ? S.toolsData.categories : [];
    var catChecks = cats.map(function(c){
      return '<label class="cat-check" data-cid="'+esc(c.id)+'">' +
        '<input type="checkbox" value="'+esc(c.id)+'"/>'+esc(c.icon)+' '+esc(c.short||c.label)+
        '</label>';
    }).join('');

    card.innerHTML =
      '<div class="pend-header">' +
        '<input type="checkbox" class="bulk-cb" data-id="'+esc(item.id)+'" style="margin-top:2px;width:16px;height:16px;cursor:pointer;flex-shrink:0;-webkit-tap-highlight-color:transparent;"/>' +
        '<div style="flex:1;">' +
          '<div class="pend-name">'+esc(item.name)+'</div>' +
          '<div class="pend-url"><a href="'+safeHref(item.url)+'" target="_blank" rel="noopener noreferrer">'+esc(item.url)+'</a></div>' +
          '<div class="pend-meta">Submitted: '+esc(date)+' &nbsp;·&nbsp; ID: '+esc(item.id)+'</div>' +
        '</div>' +
        '<span class="badge badge-pending">Pending</span>' +
      '</div>' +
      '<div class="pend-fields">' +
        '<div><label>Edit Name</label><input class="pf-name" type="text" value="'+esc(item.name)+'" maxlength="100"/></div>' +
        '<div><label>Edit URL</label><input class="pf-url" type="url" value="'+esc(item.url)+'" maxlength="500"/></div>' +
        '<div style="grid-column:1/-1"><label>Description</label><input class="pf-desc" type="text" maxlength="400" placeholder="Short description…"/></div>' +
        '<div style="grid-column:1/-1"><label>Tags (comma separated)</label><input class="pf-tags" type="text" placeholder="ai, free, creative"/></div>' +
      '</div>' +
      '<div><label>Categories</label><div class="pend-cats pf-cats">'+catChecks+'</div></div>' +
      '<div style="display:flex;gap:8px;margin-top:14px;flex-wrap:wrap;align-items:center;">' +
        '<button class="btn btn-ghost btn-sm pf-preview-btn" style="font-size:.8rem;">👁 Preview</button>' +
        '<button class="btn btn-ok btn-sm pf-approve">✓ Approve</button>' +
        '<button class="btn btn-danger btn-sm pf-reject">✗ Reject</button>' +
      '</div>' +
      '<div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap;align-items:center;">' +
        '<label class="cat-check pf-new-lbl" style="flex-shrink:0;"><input type="checkbox" class="pf-new-check"/> Mark as New</label>' +
        '<select class="pf-new-expires" style="font-size:.74rem;padding:3px 6px;border-radius:7px;background:rgba(255,255,255,.04);border:1px solid var(--g-bdr);color:var(--txt);">' +
          '<option value="7">1 week</option>' +
          '<option value="30" selected>1 month</option>' +
          '<option value="90">3 months</option>' +
          '<option value="99999">Forever</option>' +
        '</select>' +
      '</div>' +
      '<div class="pf-preview" style="margin-top:8px;"></div>' +
      '<div class="pf-err" style="color:#f87171;font-size:.76rem;margin-top:6px;min-height:14px;"></div>';

    list.appendChild(card);

    // Wire category checkboxes — multi-select (exclude new-tag label)
    card.querySelectorAll('.pf-cats .cat-check').forEach(function(lbl){
      lbl.addEventListener('click', function(e){
        if (e.target.tagName === 'INPUT') {
          lbl.classList.toggle('checked', e.target.checked);
          return;
        }
        e.preventDefault();
        var cb = lbl.querySelector('input');
        cb.checked = !cb.checked;
        lbl.classList.toggle('checked', cb.checked);
      });
    });

    // Wire new-tag checkbox separately
    var pfNewLbl = card.querySelector('.pf-new-lbl');
    pfNewLbl.addEventListener('click', function(e){
      if (e.target.tagName === 'INPUT') { pfNewLbl.classList.toggle('checked', e.target.checked); return; }
      e.preventDefault();
      var cb = pfNewLbl.querySelector('input'); cb.checked = !cb.checked;
      pfNewLbl.classList.toggle('checked', cb.checked);
    });

    // Bulk checkbox
    card.querySelector('.bulk-cb').addEventListener('change', function(){
      var id = this.getAttribute('data-id');
      if (this.checked) S.bulkSelected.add(id); else S.bulkSelected.delete(id);
      card.classList.toggle('sel', this.checked);
      updateBulkBar();
    });

    // Preview button — toggle open/close
    card.querySelector('.pf-preview-btn').addEventListener('click', function(){
      var prev = card.querySelector('.pf-preview');
      var btn  = this;
      // If preview is visible, hide it (toggle off)
      if (prev.children.length > 0) {
        prev.innerHTML = '';
        btn.textContent = '👁 Preview';
        btn.classList.remove('active');
        return;
      }
      // Show preview
      var name  = sanitize(card.querySelector('.pf-name').value, 100);
      var desc  = sanitize(card.querySelector('.pf-desc').value, 400);
      var url   = card.querySelector('.pf-url').value;
      var catEl = card.querySelector('.cat-check.checked input');
      var catId = catEl ? catEl.value : '';
      prev.appendChild(buildPreviewCard(name, desc, url, catId));
      btn.textContent = '👁 Hide Preview';
      btn.classList.add('active');
    });
    // Approve
    card.querySelector('.pf-approve').addEventListener('click', function(){
      approvePending(item, card);
    });

    // Reject
    card.querySelector('.pf-reject').addEventListener('click', function(){
      if (!confirm('Reject and remove this submission?')) return;
      rejectPending(item, card);
    });
  });
}

function approvePending(item, card) {
  var nameVal = sanitize(card.querySelector('.pf-name').value, 100);
  var rawUrl  = card.querySelector('.pf-url').value;
  var desc    = sanitize(card.querySelector('.pf-desc').value, 400);
  var tagsRaw = card.querySelector('.pf-tags').value;
  var errEl   = card.querySelector('.pf-err');

  var urlRes = validateURL(rawUrl);
  if (!nameVal) { errEl.textContent='Name is required.'; return; }
  if (!urlRes.ok) { errEl.textContent=urlRes.msg; return; }

  var cats = [];
  card.querySelectorAll('.cat-check.checked input').forEach(function(inp){ cats.push(inp.value); });
  if (!cats.length) { errEl.textContent='Select at least one category.'; return; }

  var tags = tagsRaw.split(',').map(function(t){ return t.trim().replace(/^#/,'').toLowerCase().slice(0,30); }).filter(Boolean).slice(0,15);

  var btn = card.querySelector('.pf-approve');
  btn.disabled = true; btn.textContent = 'Saving…';
  errEl.textContent = '';

  // Store primary category + categories array for multi-cat support
  var toolEntry = { name:nameVal, description:desc, url:urlRes.url, category:cats[0], tags:tags };
  if (cats.length > 1) toolEntry.categories = cats;
  var pfNewChk = card.querySelector('.pf-new-check');
  var pfNewExp = card.querySelector('.pf-new-expires');
  if (pfNewChk && pfNewChk.checked && pfNewExp) {
    var pfDays = parseInt(pfNewExp.value, 10) || 30;
    toolEntry.newUntil = pfDays >= 99999 ? '9999-12-31T23:59:59.000Z' : new Date(Date.now() + pfDays*86400000).toISOString();
  }

  // Add to tools.json
  var tools = S.toolsData;
  tools.tools.push(toolEntry);

  apiPut('tools.json', tools, S.toolsSha, 'Approve tool: '+nameVal)
    .then(function(res){
      S.toolsSha = res.content.sha;
      // Remove from pending
      return removePendingItem(item.id);
    })
    .then(function(){
      toast('✓ "'+nameVal+'" added to the site!', '✅');
      btn.disabled=false; btn.textContent='✓ Approve';
      renderPending(); renderTools(); updateTabCounts(); maybeRefreshStats();
    })
    .catch(function(e){
      btn.disabled=false; btn.textContent='✓ Approve';
      errEl.textContent='Error: '+e.message;
    });
}

function rejectPending(item, card) {
  var btn = card.querySelector('.pf-reject');
  btn.disabled=true; btn.textContent='Removing…';
  removePendingItem(item.id)
    .then(function(){ toast('Submission rejected.', '🗑️'); renderPending(); maybeRefreshStats(); })
    .catch(function(e){ btn.disabled=false; btn.textContent='✗ Reject'; toast('Error: '+e.message,'❌'); });
}

function removePendingItem(id) {
  var data = S.pendingData || { pending:[] };
  data.pending = data.pending.filter(function(i){ return i.id !== id; });
  return apiPut('pending.json', data, S.pendingSha, 'Remove pending item: '+id)
    .then(function(res){ S.pendingSha = res.content.sha; S.pendingData = data; });
}

// Bulk-all checkbox
document.getElementById('bulk-all').addEventListener('change', function(){
  document.querySelectorAll('.bulk-cb').forEach(function(cb){
    cb.checked = document.getElementById('bulk-all').checked;
    var id = cb.getAttribute('data-id');
    if(cb.checked) S.bulkSelected.add(id); else S.bulkSelected.delete(id);
    cb.closest('.pend-card').classList.toggle('sel', cb.checked);
  });
  updateBulkBar();
});
document.getElementById('bulk-approve-btn').addEventListener('click', function(){
  if (!S.bulkSelected.size) return;
  toast('Use individual Approve to set categories per tool before approving.', 'ℹ️');
});
document.getElementById('bulk-reject-btn').addEventListener('click', function(){
  var ids = Array.from(S.bulkSelected);
  if (!ids.length) return;
  if (!confirm('Reject '+ids.length+' submission(s)? This removes them from the queue.')) return;
  var data = S.pendingData || { pending:[] };
  var snap = JSON.parse(JSON.stringify(data));
  data.pending = data.pending.filter(function(i){ return !ids.includes(i.id); });
  apiPut('pending.json', data, S.pendingSha, 'Bulk reject '+ids.length+' submissions')
    .then(function(res){ S.pendingSha=res.content.sha; S.pendingData=data;
      toast('Rejected '+ids.length+' submission(s)','🗑️'); S.bulkSelected.clear(); renderPending(); maybeRefreshStats(); })
    .catch(function(e){ toast('Error: '+e.message,'❌'); S.pendingData=snap; });
});

// ═══════════════════════════════════════════════════════
// ── TOOLS EDITOR TAB ──
// ═══════════════════════════════════════════════════════
var toolsSearchQ = '';

// ── Search helpers: prefix-first, matches from the very first letter ──
function normSearch(s) {
  s = String(s||'').toLowerCase();
  try { s = s.normalize('NFKD').replace(/[\u0300-\u036f]/g,''); } catch(e){}
  return s;
}
function toolHost(url) {
  var u = String(url||'').trim();
  try { return new URL(/^https?:\/\//i.test(u) ? u : 'https://'+u).hostname.replace(/^www\./i,'').toLowerCase(); }
  catch(e){ return normSearch(u.replace(/^https?:\/\//i,'').replace(/^www\./i,'').split('/')[0]); }
}
function toolCatIds(t) {
  return Array.isArray(t.categories) && t.categories.length ? t.categories : (t.category ? [t.category] : []);
}
function wordStarts(hay, q) {
  var w = hay.split(/[^a-z0-9]+/);
  for (var i = 0; i < w.length; i++) if (w[i] && w[i].indexOf(q) === 0) return true;
  return false;
}
// field score: starts-with > a word starts with > contains anywhere (any length, so 1 letter already narrows)
function scoreText(hay, q, base) {
  if (!hay) return 0;
  if (hay.indexOf(q) === 0) return base;
  if (wordStarts(hay, q)) return base - 10;
  var p = hay.indexOf(q);
  if (p !== -1) return base - 30 - Math.min(p, 20) * 0.5;   // anywhere in the text; the earlier, the better
  return 0;
}
// ── Admin search rules ──
//   1 letter  -> only names STARTING with that letter (A-Z)
//   2+ chars  -> names CONTAINING it anywhere (start > word start > middle), A-Z inside each group
//   #word     -> tag search
//   several words -> every word must appear somewhere in the name
function nameMatchScore(name, term) {
  var n = normSearch(name);
  if (!term) return 1;
  if (term.length === 1) return n.indexOf(term) === 0 ? 100 : 0;
  if (n.indexOf(term) === 0) return 100;
  if (wordStarts(n, term)) return 90;
  return n.indexOf(term) !== -1 ? 80 : 0;
}
function tagMatchScore(t, term) {
  if (!term) return 1;
  var tags = t.tags || [], best = 0, i, s;
  for (i = 0; i < tags.length; i++) { s = scoreText(normSearch(tags[i]), term, 60); if (s > best) best = s; }
  return best;
}
function toolTermScore(t, term, catMap, loose) {
  if (term.charAt(0) === '#') return tagMatchScore(t, term.slice(1));
  if (loose) {                                   // part of a multi-word query: plain "contains"
    var n = normSearch(t.name), p = n.indexOf(term);
    return p === 0 ? 100 : (p > 0 ? 80 : 0);
  }
  return nameMatchScore(t.name, term);
}
// every typed word must match; higher = better
function toolSearchScore(t, q, catMap) {
  var terms = normSearch(q).trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return 1;
  var total = 0, loose = terms.length > 1;
  for (var i = 0; i < terms.length; i++) {
    var s = toolTermScore(t, terms[i], catMap, loose);
    if (!s) return 0;
    total += s;
  }
  return total;
}
// shared ordering for any search result list: best match first, then A-Z
function byScoreThenName(a, b) {
  return (b.s - a.s) || String(a.t.name||'').toLowerCase().localeCompare(String(b.t.name||'').toLowerCase()) || (a.i - b.i);
}
// security-warning convention: description starts with "SECURITY WARNING:"
var WARN_RE = /^\s*(?:\u26A0\uFE0F?\s*)?SECURITY WARNING\s*:\s*/i;
function isWarnDesc(d) { return WARN_RE.test(String(d||'')); }
function stripWarn(d) { return String(d||'').replace(WARN_RE, ''); }
// effective warning of a tool: editable `warning` (+ optional `warningLabel`) first, legacy description prefix as fallback
function toolWarn(t) {
  if (!t) return null;
  if (t.warning) return { text:String(t.warning), label:String(t.warningLabel||'Warning').slice(0,16), legacy:false };
  var m = WARN_RE.exec(String(t.description||''));
  return m ? { text:String(t.description).slice(m[0].length), label:'Warning', legacy:true } : null;
}
function toolDescForEdit(t) { var w = toolWarn(t); return (w && w.legacy) ? '' : String((t && t.description) || ''); }
var toolsRenderRaf = 0;
function scheduleToolsRender(q) {
  toolsSearchQ = q;
  if (toolsRenderRaf) return;
  toolsRenderRaf = requestAnimationFrame(function(){ toolsRenderRaf = 0; renderTools(toolsSearchQ); });
}


function renderTools(q) {
  q = (q !== undefined) ? q : toolsSearchQ;
  toolsSearchQ = q;
  var loading = document.getElementById('tools-loading');
  var list = document.getElementById('tools-list');
  loading.classList.add('hidden');
  list.classList.remove('hidden');

  var tools = (S.toolsData && S.toolsData.tools) ? S.toolsData.tools : [];
  document.getElementById('tools-count').textContent = tools.length; updateTabCounts();

  var catMap = {};
  ((S.toolsData && S.toolsData.categories) || []).forEach(function(c){ catMap[c.id] = c; });
  var rank = new Map();
  var filtered = tools.filter(function(t, i){
    if (!q) return true;
    var sc = toolSearchScore(t, q, catMap);
    if (sc > 0) rank.set(t, { s:sc, i:i });
    return sc > 0;
  });
  filtered = filtered.slice();
  if (q && S.toolsSortMode === 'default') {
    filtered.sort(function(a, b){ var ra = rank.get(a), rb = rank.get(b); return (rb.s - ra.s) || String(a.name||'').toLowerCase().localeCompare(String(b.name||'').toLowerCase()) || (ra.i - rb.i); });
  }
  // Sort / Filter
  if (S.toolsSortMode === 'new') {
    var now = new Date();
    filtered = filtered.filter(function(t){ return !!(t.newUntil && new Date(t.newUntil) > now); });
  } else if (S.toolsSortMode === 'az') {
    filtered.sort(function(a,b){ return a.name.toLowerCase().localeCompare(b.name.toLowerCase()); });
  } else if (S.toolsSortMode === 'category') {
    filtered.sort(function(a,b){ return (a.category||'').localeCompare(b.category||''); });
  } else if (S.toolsSortMode === 'recent') {
    filtered.reverse();
  }

  document.getElementById('tools-count').textContent = q ? (filtered.length + ' of ' + tools.length) : tools.length;
  list.innerHTML = '';
  if (!filtered.length) {
    list.innerHTML = '<div class="empty-state"><div class="empty-icon">🔍</div><div>No tools found</div></div>';
    return;
  }

  filtered.forEach(function(tool){
    var idx = S.toolsData.tools.indexOf(tool);
    var selCatIds = Array.isArray(tool.categories)&&tool.categories.length ? tool.categories : (tool.category?[tool.category]:[]);
    var catMetaStr = selCatIds.map(function(cid){
      var c = S.toolsData.categories.find(function(x){ return x.id===cid; })||{};
      return (c.icon||'')+'\u00a0'+(c.short||c.label||cid);
    }).join(' · ');
    var row = document.createElement('div');
    row.className = 'tool-row glass';
    var isToolNew = !!(tool.newUntil && new Date(tool.newUntil) > new Date());
    var newDaysLeft = '';
    if (isToolNew) {
      var daysLeft = Math.ceil((new Date(tool.newUntil) - new Date()) / 86400000);
      newDaysLeft = daysLeft <= 1 ? '· expires today' : '· '+daysLeft+'d left';
    }
    row.innerHTML =
      '<div style="flex:1;min-width:0;">' +
        '<div class="tool-row-name"><span class="tool-row-name-text">'+esc(tool.name)+'</span>'+(isToolNew?'<span class="tool-row-new">NEW</span><span class="tool-row-new-days">'+esc(newDaysLeft)+'</span>':'')+(toolWarn(tool)?'<span class="tool-row-warn" title="Security warning — open the editor to read or change it">\u26A0 '+esc(toolWarn(tool).label)+'</span>':'')+'</div>' +
        '<div class="tool-row-meta">'+esc(catMetaStr)+'&nbsp;·&nbsp;'+esc((tool.url||'').replace(/^https?:\/\//,'').split('/')[0])+'</div>' +
      '</div>' +
      '<div class="tool-row-badge">'+esc(tool.tags&&tool.tags.length?'#'+tool.tags.slice(0,2).join(' #'):'–')+'</div>' +
      '<button class="btn btn-ghost btn-sm fav-star'+(favIndex(tool)!==-1?' on':'')+'" data-action="fav" title="'+(favIndex(tool)!==-1?'Remove from My Favourites':'Add to My Favourites')+'" aria-label="Toggle favourite" aria-pressed="'+(favIndex(tool)!==-1)+'">'+(favIndex(tool)!==-1?'★':'☆')+'</button>' +
      '<button class="btn btn-ghost btn-sm" data-action="expand" style="font-size:.9rem;">⌄</button>' +
      '<button class="btn btn-ghost btn-sm" title="Edit">✎</button>' +
      '<button class="btn btn-danger btn-sm" title="Delete">🗑</button>';

    // Wrap in container for inline-edit
    var wrapper = document.createElement('div');
    wrapper.style.marginBottom = '8px';

    // Inline edit panel
    var inlineEdit = document.createElement('div');
    inlineEdit.className = 'inline-edit';
    wrapper.appendChild(row);
    wrapper.appendChild(inlineEdit);
    list.appendChild(wrapper);

    // Expand/collapse
    row.querySelector('[data-action=expand]').addEventListener('click', function(e){
      e.stopPropagation();
      buildInlineEdit();
      var open = inlineEdit.classList.toggle('open');
      this.textContent = open ? '⌃' : '⌄';
    });

    row.querySelector('[data-action=fav]').addEventListener('click', function(e){
      e.stopPropagation();
      var on = favToggle(tool);
      this.textContent = on ? '★' : '☆';
      this.classList.toggle('on', on);
      this.setAttribute('aria-pressed', String(on));
      this.title = on ? 'Remove from My Favourites' : 'Add to My Favourites';
      toast(on ? 'Added to My Favourites' : 'Removed from My Favourites', on ? '⭐' : '☆');
    });

    var inlineBuilt = false;
    function buildInlineEdit() {
      if (inlineBuilt) return; inlineBuilt = true;
    var selCats = Array.isArray(tool.categories)&&tool.categories.length ? tool.categories : (tool.category?[tool.category]:[]);
    var catOpts = (S.toolsData.categories||[]).map(function(c){
      var chk = selCats.indexOf(c.id)!==-1;
      return '<label class="cat-check'+(chk?' checked':'')+'"><input type="checkbox" value="'+esc(c.id)+'"'+(chk?' checked':'')+'/>'+esc(c.icon)+' '+esc(c.short||c.label)+'</label>';
    }).join('');
    inlineEdit.innerHTML =
      '<div class="ie-grid">' +
        '<div><label>Name</label><input class="ie-name" type="text" value="'+esc(tool.name)+'" maxlength="100"/></div>' +
        '<div><label>URL</label><input class="ie-url" type="url" value="'+esc(tool.url||'')+'" maxlength="500"/></div>' +
        '<div style="grid-column:1/-1"><label>Description</label><input class="ie-desc" type="text" value="'+esc(toolDescForEdit(tool))+'" maxlength="400"/></div>' +
        '<div><label>⚠ Warning label <span style="opacity:.7">(tag text — empty = “Warning”)</span></label><input class="ie-warn-label" type="text" maxlength="16" placeholder="Warning" value="'+esc(toolWarn(tool)&&toolWarn(tool).label!=='Warning'?toolWarn(tool).label:'')+'"/></div>' +
        '<div style="grid-column:1/-1"><label>⚠ Warning text <span style="opacity:.7">(empty = tool is not flagged)</span></label><textarea class="ie-warn" maxlength="400" rows="2">'+esc(toolWarn(tool)?toolWarn(tool).text:'')+'</textarea></div>' +
        '<div style="grid-column:1/-1"><label>Tags</label><input class="ie-tags" type="text" value="'+esc((tool.tags||[]).join(', '))+'"/></div>' +
        '<div style="grid-column:1/-1"><label>Categories</label><div class="pend-cats ie-cats">'+catOpts+'</div></div>' +
        '<div style="grid-column:1/-1"><label>New Tag</label>' +
          '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:4px;">' +
            '<label class="cat-check ie-new-lbl'+(tool.newUntil && new Date(tool.newUntil) > new Date() ? ' checked' : '')+'">' +
              '<input type="checkbox" class="ie-new-check"'+(tool.newUntil && new Date(tool.newUntil) > new Date() ? ' checked' : '')+'/> Mark as New' +
            '</label>' +
            '<select class="ie-new-expires" style="font-size:.74rem;padding:3px 6px;border-radius:7px;background:rgba(255,255,255,.04);border:1px solid var(--g-bdr);color:var(--txt);">' +
              '<option value="7">1 week</option><option value="14">2 weeks</option><option value="30" selected>1 month</option><option value="90">3 months</option><option value="99999">Never</option>' +
            '</select>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="ie-err" style="color:#f87171;font-size:.76rem;min-height:14px;margin-bottom:6px;"></div>' +
      '<div class="ie-actions"><button class="btn btn-ghost btn-sm ie-cancel">Cancel</button><button class="btn btn-primary btn-sm ie-save">Save</button></div>';

    // inline cat checkboxes
    inlineEdit.querySelectorAll('.cat-check').forEach(function(lbl){
      lbl.addEventListener('click', function(e){
        if(e.target.tagName==='INPUT'){lbl.classList.toggle('checked',e.target.checked);return;}
        e.preventDefault(); var cb=lbl.querySelector('input'); cb.checked=!cb.checked; lbl.classList.toggle('checked',cb.checked);
      });
    });

    // Inline save
    inlineEdit.querySelector('.ie-save').addEventListener('click', function(){
      var nv = sanitize(inlineEdit.querySelector('.ie-name').value,100);
      var ru = inlineEdit.querySelector('.ie-url').value;
      var dv = sanitize(inlineEdit.querySelector('.ie-desc').value,400);
      var wTxt = sanitize(String(inlineEdit.querySelector('.ie-warn').value||'').replace(/\s+/g,' '),400);
      var wLbl = sanitize(inlineEdit.querySelector('.ie-warn-label').value,16);
      var tv = inlineEdit.querySelector('.ie-tags').value;
      var ee = inlineEdit.querySelector('.ie-err');
      var ur = validateURL(ru);
      if(!nv){ee.textContent='Name required.';return;}
      if(!ur.ok){ee.textContent=ur.msg;return;}
      var cats=[];
      inlineEdit.querySelectorAll('.cat-check.checked input').forEach(function(i){cats.push(i.value);});
      if(!cats.length){ee.textContent='Select a category.';return;}
      var tags=tv.split(',').map(function(t){return t.trim().replace(/^#/,'').toLowerCase().slice(0,30);}).filter(Boolean).slice(0,15);
      var updated={name:nv,description:dv,url:ur.url,category:cats[0],tags:tags};
      if(wTxt){ updated.warning=wTxt; if(wLbl && wLbl.toLowerCase()!=='warning') updated.warningLabel=wLbl; }   // editable warning travels with the tool
      if(cats.length>1) updated.categories=cats;
      // Handle new-tag toggle in inline edit
      var ieNewChk = inlineEdit.querySelector('.ie-new-check');
      var ieNewExp = inlineEdit.querySelector('.ie-new-expires');
      if(ieNewChk && ieNewChk.checked && ieNewExp){
        var ieDays = parseInt(ieNewExp.value,10)||30;
        updated.newUntil = ieDays>=99999 ? '9999-12-31T23:59:59.000Z' : new Date(Date.now()+ieDays*86400000).toISOString();
      }
      // If checkbox unchecked, newUntil is intentionally omitted (removes tag)
      ee.textContent='';
      var original=JSON.parse(JSON.stringify(S.toolsData.tools[idx]));
      S.toolsData.tools[idx]=updated;
      inlineEdit.classList.remove('open');
      row.querySelector('[data-action=expand]').textContent='⌄';
      renderTools(toolsSearchQ); maybeRefreshStats();
      scheduleWithUndo(
        'Edit to "'+nv+'" saved — undo?',
        function(){ return apiPut('tools.json',S.toolsData,S.toolsSha,'Edit tool: '+nv).then(function(res){S.toolsSha=res.content.sha;}); },
        function(){ toast('Updated "'+nv+'"','✅'); maybeRefreshStats(); },
        function(){ S.toolsData.tools[idx]=original; renderTools(toolsSearchQ); maybeRefreshStats(); }
      );
    });
    inlineEdit.querySelector('.ie-cancel').addEventListener('click', function(){
      inlineEdit.classList.remove('open');
      row.querySelector('[data-action=expand]').textContent='⌄';
    });

    }

    row.querySelector('[title=Edit]').addEventListener('click', function(e){
      e.stopPropagation(); openToolModal(idx);
    });
    row.querySelector('[title=Delete]').addEventListener('click', function(e){
      e.stopPropagation();
      if (!confirm('Delete "'+tool.name+'"?')) return;
      deleteTool(idx);
    });
  });
}

function openToolModal(idx) {
  S.editToolIdx = idx;
  var isNewTool = idx === -1;
  document.getElementById('tool-modal-title').textContent = isNewTool ? 'Add Tool' : 'Edit Tool';
  document.getElementById('tm-err').textContent = '';
  document.getElementById('tm-save').textContent = isNewTool ? 'Save Tool(s)' : 'Save Changes';

  var singleMode = document.getElementById('tm-single-mode');
  var multiMode  = document.getElementById('tm-multi-mode');

  if (isNewTool) {
    // Multi-add mode
    singleMode.style.display = 'none';
    multiMode.classList.remove('hidden');
    document.getElementById('tm-rows').innerHTML = '';
    tmRowCount = 0;
    tmAddRow(); // start with one blank row
    document.getElementById('tm-add-another').onclick = function(){ tmAddRow(); };
  } else {
    // Single edit mode
    singleMode.style.display = '';
    multiMode.classList.add('hidden');

    var tool = S.toolsData.tools[idx];
    document.getElementById('tm-name').value = tool.name || '';
    document.getElementById('tm-url').value  = tool.url  || '';
    var wI = toolWarn(tool);
    document.getElementById('tm-desc').value = toolDescForEdit(tool);
    document.getElementById('tm-warn').value = wI ? wI.text : '';
    document.getElementById('tm-warn-label').value = (wI && wI.label !== 'Warning') ? wI.label : '';
    document.getElementById('tm-tags').value = (tool.tags||[]).join(', ');

    // New tag
    var newChk = document.getElementById('tm-new-check');
    var newLbl = document.getElementById('tm-new-lbl');
    if (newChk) {
      var isCurrentlyNew = !!(tool.newUntil && new Date(tool.newUntil) > new Date());
      newChk.checked = isCurrentlyNew;
      if (newLbl) newLbl.classList.toggle('checked', isCurrentlyNew);
    }

    var catsEl = document.getElementById('tm-cats');
    catsEl.innerHTML = '';
    var categories = S.toolsData.categories || [];
    categories.forEach(function(cat){
      var lbl = document.createElement('label');
      var selCats = Array.isArray(tool.categories) && tool.categories.length
        ? tool.categories : (tool.category ? [tool.category] : []);
      var isChk = selCats.indexOf(cat.id) !== -1;
      lbl.className = 'cat-check' + (isChk ? ' checked' : '');
      lbl.dataset.cid = cat.id;
      lbl.innerHTML = '<input type="checkbox" value="'+esc(cat.id)+'"'+(isChk?' checked':'')+'/>'+esc(cat.icon)+' '+esc(cat.short||cat.label);
      lbl.addEventListener('click', function(e){
        if (e.target.tagName === 'INPUT') { lbl.classList.toggle('checked', e.target.checked); return; }
        e.preventDefault();
        var cb = lbl.querySelector('input'); cb.checked = !cb.checked;
        lbl.classList.toggle('checked', cb.checked);
      });
      catsEl.appendChild(lbl);
    });

    // Snapshot for change detection — include expiry value so period changes are detected
    var currentExpiry = (tool.newUntil && new Date(tool.newUntil) > new Date())
      ? Math.round((new Date(tool.newUntil) - Date.now()) / 86400000)
      : 0;
    S._editSnap = JSON.stringify({
      name: tool.name||'', url: tool.url||'', desc: toolDescForEdit(tool), warn: wI ? wI.text : '', wlabel: (wI && wI.label !== 'Warning') ? wI.label : '',
      tags: (tool.tags||[]).join(', '),
      cats: (Array.isArray(tool.categories)&&tool.categories.length ? tool.categories : (tool.category?[tool.category]:[])).slice().sort().join(','),
      newUntil: !!(tool.newUntil && new Date(tool.newUntil) > new Date()),
      expiryDays: currentExpiry
    });
  }
  document.getElementById('tool-modal').classList.remove('hidden');
}

function closeToolModal(){
  document.getElementById('tool-modal').classList.add('hidden');
  // Always reset save button so modal can be reused immediately
  var btn = document.getElementById('tm-save');
  if (btn) { btn.disabled=false; btn.textContent='Save Tool'; }
  document.getElementById('tm-err').textContent='';
}

var tmRowCount = 0;
var bmRowCount = 0; // fix: was an implicit global (missing var declaration)
function tmAddRow() {
  tmRowCount++;
  var rowEl = document.createElement('div');
  rowEl.className = 'bm-tool-row';
  rowEl.style.marginBottom = '12px';
  var hdr = document.createElement('div');
  hdr.className = 'bm-tool-row-hdr';
  hdr.innerHTML = '<span class="bm-tool-num" style="font-weight:600;font-size:.82rem;color:#c1cbd7;">Tool '+tmRowCount+'</span>' +
    '<button class="btn btn-danger btn-sm bm-remove-btn" type="button" style="margin-left:auto;">🗑 Remove</button>';
  hdr.querySelector('.bm-remove-btn').addEventListener('click', function(){
    rowEl.remove();
    document.querySelectorAll('#tm-rows .bm-tool-row').forEach(function(r,i){
      var n=r.querySelector('.bm-tool-num'); if(n) n.textContent='Tool '+(i+1);
    });
  });
  rowEl.appendChild(hdr);
  var grid = document.createElement('div');
  grid.className = 'bm-tool-grid';
  grid.innerHTML =
    '<div><label>Name *</label><input class="bm-name" type="text" maxlength="100" placeholder="Tool name"/></div>' +
    '<div><label>URL *</label><input class="bm-url" type="url" maxlength="500" placeholder="https://example.com"/></div>' +
    '<div class="bm-full"><label>Description</label><input class="bm-desc" type="text" maxlength="400" placeholder="Short description…"/></div>' +
    '<div class="bm-full"><label>Tags (comma separated, no #)</label><input class="bm-tags" type="text" placeholder="ai, free, creative"/></div>' +
    '<div class="bm-full" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:4px;">' +
      '<label class="cat-check bm-new-lbl"><input type="checkbox" class="bm-new-check"/> Mark as New</label>' +
      '<select class="bm-new-expires" style="font-size:.74rem;padding:3px 6px;border-radius:7px;background:rgba(255,255,255,.04);border:1px solid var(--g-bdr);color:var(--txt);">' +
        '<option value="7">1 week</option><option value="30" selected>1 month</option><option value="90">3 months</option><option value="99999">Forever</option>' +
      '</select>' +
    '</div>';
  grid.querySelectorAll('.bm-new-lbl').forEach(function(lbl){
    lbl.addEventListener('click', function(e){
      if (e.target.tagName==='INPUT'){ lbl.classList.toggle('checked',e.target.checked); return; }
      e.preventDefault(); var cb=lbl.querySelector('input'); cb.checked=!cb.checked; lbl.classList.toggle('checked',cb.checked);
    });
  });
  rowEl.appendChild(grid);
  var catLabel = document.createElement('div');
  catLabel.style.cssText = 'font-size:.76rem;color:var(--mute);margin:8px 0 4px;';
  catLabel.textContent = 'Categories *';
  rowEl.appendChild(catLabel);
  var catWrap = document.createElement('div');
  catWrap.className = 'bm-tool-cats pend-cats';
  bmBuildCatChecks(catWrap);
  rowEl.appendChild(catWrap);
  var errEl = document.createElement('div');
  errEl.className = 'bm-row-err';
  errEl.style.cssText = 'color:#f87171;font-size:.76rem;min-height:14px;margin-top:4px;';
  rowEl.appendChild(errEl);
  document.getElementById('tm-rows').appendChild(rowEl);
}

document.getElementById('tm-cancel').addEventListener('click', closeToolModal);
document.getElementById('tm-close-x').addEventListener('click', closeToolModal);
document.getElementById('tool-modal').addEventListener('click', function(e){ if(e.target===this) closeToolModal(); });

// Fix: tm-new-lbl needs the same e.preventDefault() pattern as every other cat-check label.
// Without it, clicking the label fires the handler AND bubbles from the checkbox,
// double-toggling the checked state and preventing tag removal.
(function(){
  var lbl = document.getElementById('tm-new-lbl');
  if (!lbl) return;
  lbl.addEventListener('click', function(e){
    if (e.target.tagName === 'INPUT') { lbl.classList.toggle('checked', e.target.checked); return; }
    e.preventDefault();
    var cb = lbl.querySelector('input');
    cb.checked = !cb.checked;
    lbl.classList.toggle('checked', cb.checked);
  });
})();

document.getElementById('tm-save').addEventListener('click', function(){
  var errEl = document.getElementById('tm-err');
  errEl.textContent = '';
  var isNewTool = S.editToolIdx === -1;

  // ── MULTI-ADD MODE ──
  if (isNewTool) {
    var rows = document.querySelectorAll('#tm-rows .bm-tool-row');
    if (!rows.length) { errEl.textContent='Add at least one tool.'; return; }
    var tools = [], hasError = false;
    rows.forEach(function(row){
      var nv=sanitize(row.querySelector('.bm-name').value,100);
      var ru=row.querySelector('.bm-url').value;
      var dv=sanitize(row.querySelector('.bm-desc').value,400);
      var tv=row.querySelector('.bm-tags').value;
      var re=row.querySelector('.bm-row-err');
      var cats=[];
      row.querySelectorAll('.bm-tool-cats .cat-check.checked input').forEach(function(i){cats.push(i.value);});
      var ur=validateURL(ru);
      if(!nv){re.textContent='Name required.';hasError=true;return;}
      if(!ur.ok){re.textContent=ur.msg;hasError=true;return;}
      if(!cats.length){re.textContent='Select a category.';hasError=true;return;}
      var tags=tv.split(',').map(function(t){return t.trim().replace(/^#/,'').toLowerCase().slice(0,30);}).filter(Boolean).slice(0,15);
      var tool={name:nv,description:dv,url:ur.url,category:cats[0],tags:tags};
      if(cats.length>1) tool.categories=cats;
      var nc=row.querySelector('.bm-new-check'),ne=row.querySelector('.bm-new-expires');
      if(nc&&nc.checked&&ne){var d=parseInt(ne.value,10)||30;tool.newUntil=d>=99999?'9999-12-31T23:59:59.000Z':new Date(Date.now()+d*86400000).toISOString();}
      tools.push(tool);
    });
    if(hasError){errEl.textContent='Fix the errors above before saving.';return;}
    var snapLen=S.toolsData.tools.length;
    tools.forEach(function(t){S.toolsData.tools.push(t);});
    closeToolModal(); renderTools(); updateTabCounts(); maybeRefreshStats();
    scheduleWithUndo(
      tools.length+' tool(s) will be added — undo?',
      function(){return apiPut('tools.json',S.toolsData,S.toolsSha,'Add '+tools.length+' tool(s)').then(function(r){S.toolsSha=r.content.sha;});},
      function(){toast('Added '+tools.length+' tool(s)!','✅');maybeRefreshStats();},
      function(){S.toolsData.tools.splice(snapLen,tools.length);renderTools();updateTabCounts();maybeRefreshStats();}
    );
    return;
  }

  // ── SINGLE EDIT MODE — change detection ──
  var nameVal=sanitize(document.getElementById('tm-name').value,100);
  var rawUrl=document.getElementById('tm-url').value;
  var desc=sanitize(document.getElementById('tm-desc').value,400);
  var warnTxt=sanitize(String(document.getElementById('tm-warn').value||'').replace(/\s+/g,' '),400);
  var warnLbl=sanitize(document.getElementById('tm-warn-label').value,16);
  var tagsRaw=document.getElementById('tm-tags').value;
  var urlRes=validateURL(rawUrl);
  if(!nameVal){errEl.textContent='Name required.';return;}
  if(!urlRes.ok){errEl.textContent=urlRes.msg;return;}
  var catEls=document.querySelectorAll('#tm-cats .cat-check.checked input');
  if(!catEls.length){errEl.textContent='Select at least one category.';return;}
  var catIds=Array.from(catEls).map(function(el){return el.value;});
  var tags=tagsRaw.split(',').map(function(t){return t.trim().replace(/^#/,'').toLowerCase().slice(0,30);}).filter(Boolean).slice(0,15);
  var newChk=document.getElementById('tm-new-check');
  var nowNew=!!(newChk&&newChk.checked);

  // Change detection
  var newExp=document.getElementById('tm-new-expires');
  var selectedDays = (newChk&&newChk.checked&&newExp) ? (parseInt(newExp.value,10)||30) : 0;
  var nowSnap=JSON.stringify({
    name:nameVal,url:urlRes.url,desc:desc,warn:warnTxt,wlabel:(warnTxt&&warnLbl&&warnLbl.toLowerCase()!=='warning')?warnLbl:'',tags:tags.join(', '),
    cats:catIds.slice().sort().join(','),
    newUntil:nowNew,
    expiryDays:selectedDays
  });
  if(nowSnap===S._editSnap){errEl.textContent='No changes to save.';return;}

  var tool={name:nameVal,description:desc,url:urlRes.url,category:catIds[0],tags:tags};
  if(warnTxt){ tool.warning=warnTxt; if(warnLbl && warnLbl.toLowerCase()!=='warning') tool.warningLabel=warnLbl; }   // editable warning travels with the tool
  if(catIds.length>1) tool.categories=catIds;
  if(newChk&&newChk.checked&&newExp){
    var days=parseInt(newExp.value,10)||30;
    tool.newUntil=days>=99999?'9999-12-31T23:59:59.000Z':new Date(Date.now()+days*86400000).toISOString();
  }
  var snapTools=JSON.parse(JSON.stringify(S.toolsData.tools));
  S.toolsData.tools[S.editToolIdx]=tool;
  closeToolModal(); renderTools(); updateTabCounts(); maybeRefreshStats();
  scheduleWithUndo(
    '"'+nameVal+'" changes saved — undo?',
    function(){return apiPut('tools.json',S.toolsData,S.toolsSha,'Edit tool: '+nameVal).then(function(r){S.toolsSha=r.content.sha;});},
    function(){toast('Updated "'+nameVal+'"','✅');maybeRefreshStats();},
    function(){S.toolsData.tools=snapTools;renderTools();updateTabCounts();maybeRefreshStats();}
  );
});

function deleteTool(idx) {
  var tool = S.toolsData.tools[idx];
  var snap = JSON.parse(JSON.stringify(S.toolsData));
  S.toolsData.tools.splice(idx,1);
  renderTools(toolsSearchQ); updateTabCounts(); maybeRefreshStats();
  scheduleWithUndo(
    '"'+tool.name+'" will be deleted in 10s…',
    function(){ return apiPut('tools.json',S.toolsData,S.toolsSha,'Delete tool: '+tool.name).then(function(r){S.toolsSha=r.content.sha;}); },
    function(){ toast('Deleted "'+tool.name+'"','🗑️'); maybeRefreshStats(); },
    function(){ S.toolsData=snap; renderTools(toolsSearchQ); updateTabCounts(); maybeRefreshStats(); }
  );
}

// add-tool is handled by the FAB (#add-tool-fab)

function bmBuildCatChecks(container) {
  container.innerHTML = '';
  (S.toolsData.categories || []).forEach(function(cat) {
    var lbl = document.createElement('label');
    lbl.className = 'cat-check';
    lbl.dataset.cid = cat.id;
    lbl.innerHTML = '<input type="checkbox" value="' + esc(cat.id) + '"/>' + esc(cat.icon) + ' ' + esc(cat.short || cat.label);
    lbl.addEventListener('click', function(e) {
      if (e.target.tagName === 'INPUT') { lbl.classList.toggle('checked', e.target.checked); return; }
      e.preventDefault();
      var cb = lbl.querySelector('input'); cb.checked = !cb.checked;
      lbl.classList.toggle('checked', cb.checked);
    });
    container.appendChild(lbl);
  });
}

function bmAddRow() {
  bmRowCount++;
  var rowEl = document.createElement('div');
  rowEl.className = 'bm-tool-row';

  var hdr = document.createElement('div');
  hdr.className = 'bm-tool-row-hdr';
  hdr.innerHTML =
    '<span class="bm-tool-num">Tool ' + bmRowCount + '</span>' +
    '<button class="bm-remove-btn" type="button">🗑 Remove</button>';
  hdr.querySelector('.bm-remove-btn').addEventListener('click', function() {
    rowEl.remove(); renumberRows();
  });
  rowEl.appendChild(hdr);

  var grid = document.createElement('div');
  grid.className = 'bm-tool-grid';
  grid.innerHTML =
    '<div><label>Name *</label><input class="bm-name" type="text" maxlength="100" placeholder="Tool name"/></div>' +
    '<div><label>URL *</label><input class="bm-url" type="url" maxlength="500" placeholder="https://example.com"/></div>' +
    '<div class="bm-full"><label>Description</label><input class="bm-desc" type="text" maxlength="400" placeholder="Short description…"/></div>' +
    '<div class="bm-full"><label>Tags (comma separated, no #)</label><input class="bm-tags" type="text" placeholder="ai, free, creative"/></div>' +
    '<div class="bm-full" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:4px;">' +
      '<label class="cat-check bm-new-lbl"><input type="checkbox" class="bm-new-check"/> Mark as New</label>' +
      '<select class="bm-new-expires" style="font-size:.74rem;padding:3px 6px;border-radius:7px;background:rgba(255,255,255,.04);border:1px solid var(--g-bdr);color:var(--txt);">' +
        '<option value="7">1 week</option>' +
        '<option value="30" selected>1 month</option>' +
        '<option value="90">3 months</option>' +
        '<option value="99999">Forever</option>' +
      '</select>' +
    '</div>';
  // Wire new-tag checkbox in bulk add row
  grid.querySelectorAll('.bm-new-lbl').forEach(function(lbl){
    lbl.addEventListener('click', function(e){
      if (e.target.tagName === 'INPUT') { lbl.classList.toggle('checked', e.target.checked); return; }
      e.preventDefault();
      var cb = lbl.querySelector('input'); cb.checked = !cb.checked;
      lbl.classList.toggle('checked', cb.checked);
    });
  });
  rowEl.appendChild(grid);

  var catLabel = document.createElement('div');
  catLabel.className = 'bm-cat-label';
  catLabel.textContent = 'Categories *';
  rowEl.appendChild(catLabel);

  var catWrap = document.createElement('div');
  catWrap.className = 'bm-tool-cats pend-cats';
  bmBuildCatChecks(catWrap);
  rowEl.appendChild(catWrap);

  var errEl = document.createElement('div');
  errEl.className = 'bm-row-err';
  rowEl.appendChild(errEl);

  document.getElementById('bm-rows').appendChild(rowEl);
}

function renumberRows() {
  document.querySelectorAll('#bm-rows .bm-tool-row').forEach(function(row, i) {
    var n = row.querySelector('.bm-tool-num');
    if (n) n.textContent = 'Tool ' + (i + 1);
  });
}

function closeBulkModal() {
  document.getElementById('bulk-modal').classList.add('hidden');
}

function openBulkModal() {
  bmRowCount = 0;
  document.getElementById('bm-rows').innerHTML = '';
  document.getElementById('bm-err').textContent = '';
  bmBuildCatChecks(document.getElementById('bm-global-cats'));
  bmAddRow();
  document.getElementById('bulk-modal').classList.remove('hidden');
}

document.getElementById('bm-apply-all').addEventListener('click', function() {
  var globalIds = [];
  document.querySelectorAll('#bm-global-cats .cat-check.checked input').forEach(function(i) { globalIds.push(i.value); });
  if (!globalIds.length) { document.getElementById('bm-err').textContent = 'Select at least one category in the "Apply to all" strip first.'; return; }
  document.getElementById('bm-err').textContent = '';
  document.querySelectorAll('#bm-rows .bm-tool-row').forEach(function(row) {
    row.querySelectorAll('.bm-tool-cats .cat-check').forEach(function(lbl) {
      var cb = lbl.querySelector('input');
      if (globalIds.indexOf(cb.value) !== -1) { cb.checked = true; lbl.classList.add('checked'); }
    });
  });
});

document.getElementById('bm-add-row').addEventListener('click', function() { bmAddRow(); });

document.getElementById('bm-save').addEventListener('click', function() {
  var errEl = document.getElementById('bm-err');
  errEl.textContent = '';
  document.querySelectorAll('#bm-rows .bm-row-err').forEach(function(e) { e.textContent = ''; });

  var rows = document.querySelectorAll('#bm-rows .bm-tool-row');
  if (!rows.length) { errEl.textContent = 'Add at least one tool.'; return; }

  var tools = [], hasError = false;
  rows.forEach(function(row) {
    var nameVal = sanitize(row.querySelector('.bm-name').value, 100);
    var rawUrl  = row.querySelector('.bm-url').value;
    var desc    = sanitize(row.querySelector('.bm-desc').value, 400);
    var tagsRaw = row.querySelector('.bm-tags').value;
    var rowErr  = row.querySelector('.bm-row-err');
    var cats = [];
    row.querySelectorAll('.bm-tool-cats .cat-check.checked input').forEach(function(cb) { cats.push(cb.value); });
    var urlRes = validateURL(rawUrl);
    if (!nameVal)     { rowErr.textContent = 'Name is required.';             hasError = true; return; }
    if (!urlRes.ok)   { rowErr.textContent = urlRes.msg;                      hasError = true; return; }
    if (!cats.length) { rowErr.textContent = 'Select at least one category.'; hasError = true; return; }
    var tags = tagsRaw.split(',').map(function(t) { return t.trim().replace(/^#/, '').toLowerCase().slice(0,30); }).filter(Boolean).slice(0,15);
    var tool = { name: nameVal, description: desc, url: urlRes.url, category: cats[0], tags: tags };
    if (cats.length > 1) tool.categories = cats;
    var bmNewChk = row.querySelector('.bm-new-check');
    var bmNewExp = row.querySelector('.bm-new-expires');
    if (bmNewChk && bmNewChk.checked && bmNewExp) {
      var bmDays = parseInt(bmNewExp.value, 10) || 30;
      tool.newUntil = bmDays >= 99999 ? '9999-12-31T23:59:59.000Z' : new Date(Date.now() + bmDays*86400000).toISOString();
    }
    tools.push(tool);
  });

  if (hasError) { errEl.textContent = 'Fix the errors above before saving.'; return; }

  var snapLen = S.toolsData.tools.length;
  tools.forEach(function(t) { S.toolsData.tools.push(t); });
  closeBulkModal();
  renderTools(); updateTabCounts(); maybeRefreshStats();

  scheduleWithUndo(
    tools.length + ' tool(s) will be added — undo?',
    function(){ return apiPut('tools.json', S.toolsData, S.toolsSha, 'Bulk add '+tools.length+' tool(s)').then(function(res){ S.toolsSha=res.content.sha; }); },
    function(){ toast('Added '+tools.length+' tool(s)!','✅'); maybeRefreshStats(); },
    function(){ S.toolsData.tools.splice(snapLen, tools.length); renderTools(); updateTabCounts(); maybeRefreshStats(); }
  );
});

document.getElementById('bm-cancel').addEventListener('click', closeBulkModal);
document.getElementById('bm-close').addEventListener('click', closeBulkModal);
document.getElementById('bulk-modal').addEventListener('click', function(e) { if (e.target === this) closeBulkModal(); });

// ── Bulk New Tag ──────────────────────────────────────────────
var bnSelected = new Set();

function openBulkNewModal() {
  bnSelected.clear();
  document.getElementById('bn-search').value = '';
  document.getElementById('bn-err').textContent = '';
  document.getElementById('bulk-new-modal').classList.remove('hidden');
  renderBnList('');
}
function closeBulkNewModal() {
  document.getElementById('bulk-new-modal').classList.add('hidden');
}
var bnSortMode = 'default';
function renderBnList(q) {
  var list = document.getElementById('bn-tool-list');
  var tools = (S.toolsData && S.toolsData.tools) ? S.toolsData.tools : [];
  var filtered = q ? tools.filter(function(t){
    return toolSearchScore(t, q, {}) > 0;
  }) : tools.slice();
  if (q && bnSortMode === 'default') {
    filtered = filtered.map(function(t, i){ return { t:t, s:toolSearchScore(t, q, {}), i:i }; }).sort(byScoreThenName).map(function(r){ return r.t; });
  }
  if (bnSortMode === 'az') {
    filtered = filtered.slice().sort(function(a,b){ return a.name.toLowerCase().localeCompare(b.name.toLowerCase()); });
  } else if (bnSortMode === 'recent') {
    filtered = filtered.slice().reverse();
  }
  list.innerHTML = '';
  filtered.forEach(function(tool) {
    var idx = tools.indexOf(tool);
    var isNew = !!(tool.newUntil && new Date(tool.newUntil) > new Date());
    var daysLeft = isNew ? Math.ceil((new Date(tool.newUntil)-new Date())/86400000) : 0;
    var row = document.createElement('label');
    row.style.cssText = 'display:flex;align-items:center;gap:10px;padding:7px 10px;border-radius:7px;cursor:pointer;-webkit-tap-highlight-color:transparent;';
    if (bnSelected.has(idx)) row.classList.add('bn-selected');
    var cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.setAttribute('data-idx', idx);
    cb.checked = bnSelected.has(idx);
    cb.style.cssText = 'width:16px;height:16px;flex-shrink:0;cursor:pointer;accent-color:#3b719f;';
    var nameSpan = document.createElement('span');
    nameSpan.style.cssText = 'flex:1;font-size:.82rem;color:#dee6ef;';
    nameSpan.textContent = tool.name;
    row.appendChild(cb);
    row.appendChild(nameSpan);
    if (isNew) {
      var badge = document.createElement('span');
      badge.style.cssText = 'font-size:.66rem;color:#6ee7b7;border:1px solid rgba(16,185,129,.4);border-radius:4px;padding:1px 5px;flex-shrink:0;';
      badge.textContent = 'NEW·'+daysLeft+'d';
      row.appendChild(badge);
    }
    cb.addEventListener('change', function(){
      if (this.checked) { bnSelected.add(idx); row.classList.add('bn-selected'); }
      else { bnSelected.delete(idx); row.classList.remove('bn-selected'); }
      document.getElementById('bn-selected-count').textContent = bnSelected.size + ' selected';
    });
    list.appendChild(row);
  });
  document.getElementById('bn-selected-count').textContent = bnSelected.size + ' selected';
}

document.getElementById('bn-search').addEventListener('input', function(){ renderBnList(this.value); });
document.querySelectorAll('.bn-sort-btn').forEach(function(btn){
  btn.addEventListener('click', function(){
    var wasActive = btn.classList.contains('active');
    var clicked = btn.getAttribute('data-bnsort');
    document.querySelectorAll('.bn-sort-btn').forEach(function(b){ b.classList.remove('active'); });
    // Toggle: clicking active non-default sort reverts to default
    if (wasActive && clicked !== 'default') {
      document.querySelector('.bn-sort-btn[data-bnsort="default"]').classList.add('active');
      bnSortMode = 'default';
    } else {
      btn.classList.add('active');
      bnSortMode = clicked;
    }
    renderBnList(document.getElementById('bn-search').value);
  });
});
document.getElementById('bn-select-all').addEventListener('click', function(){
  var tools = (S.toolsData && S.toolsData.tools) ? S.toolsData.tools : [];
  var q = document.getElementById('bn-search').value;
  var filtered = q ? tools.filter(function(t){
    return toolSearchScore(t, q, {}) > 0;
  }) : tools;
  var allSelected = filtered.every(function(t){ return bnSelected.has(tools.indexOf(t)); });
  if (allSelected) {
    // Deselect all visible
    filtered.forEach(function(t){ bnSelected.delete(tools.indexOf(t)); });
    document.getElementById('bn-select-all').textContent = 'Select All Visible';
  } else {
    filtered.forEach(function(t){ bnSelected.add(tools.indexOf(t)); });
    document.getElementById('bn-select-all').textContent = 'Deselect All';
  }
  renderBnList(q);
});
document.getElementById('bn-cancel').addEventListener('click', closeBulkNewModal);
document.getElementById('bulk-new-modal').addEventListener('click', function(e){ if(e.target===this) closeBulkNewModal(); });
document.getElementById('bulk-new-btn').addEventListener('click', openBulkNewModal);
document.getElementById('bn-save').addEventListener('click', function(){
  var errEl = document.getElementById('bn-err');
  if (!bnSelected.size) { errEl.textContent = 'Select at least one tool.'; return; }
  var days = parseInt(document.getElementById('bn-expires').value, 10) || 30;
  var until = new Date(Date.now() + days * 86400000).toISOString();
  var snap = JSON.parse(JSON.stringify(S.toolsData.tools));
  bnSelected.forEach(function(idx){
    if (S.toolsData.tools[idx]) S.toolsData.tools[idx].newUntil = until;
  });
  var count = bnSelected.size;
  closeBulkNewModal();
  renderTools(toolsSearchQ);
  scheduleWithUndo(
    count+' tool(s) marked as New — undo?',
    function(){ return apiPut('tools.json', S.toolsData, S.toolsSha, 'Bulk new tag: '+count+' tools').then(function(r){ S.toolsSha=r.content.sha; }); },
    function(){ toast(count+' tool(s) marked as New!','🆕'); },
    function(){ S.toolsData.tools=snap; renderTools(toolsSearchQ); }
  );
});
document.querySelectorAll('.sort-btn-sm').forEach(function(btn){
  btn.addEventListener('click', function(){
    var isActive  = btn.classList.contains('active');
    var clicked   = btn.getAttribute('data-sort');
    document.querySelectorAll('.sort-btn-sm').forEach(function(b){ b.classList.remove('active'); });
    // Toggle: clicking the active non-default sort resets to Default
    if (isActive && clicked !== 'default') {
      document.querySelector('.sort-btn-sm[data-sort="default"]').classList.add('active');
      S.toolsSortMode = 'default';
    } else {
      btn.classList.add('active');
      S.toolsSortMode = clicked;
    }
    renderTools(toolsSearchQ);
  });
});
(function(){
  var ts = document.getElementById('tools-search');
  ts.addEventListener('input',  function(){ scheduleToolsRender(this.value); });
  ts.addEventListener('search', function(){ scheduleToolsRender(this.value); });
  ts.addEventListener('keydown', function(e){ if (e.key === 'Escape' && this.value) { this.value = ''; scheduleToolsRender(''); } });
})();

// ═══════════════════════════════════════════════════════
// ── CATEGORIES TAB ──
// ═══════════════════════════════════════════════════════
var editCatIdx = -1;
var catsSearchQ = '';
var catsRenderRaf = 0;

function catMatches(cat, q) {
  var terms = normSearch(q).trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  var names = [normSearch(cat.label), normSearch(cat.short), normSearch(cat.id)];
  var desc = normSearch(cat.description);
  return terms.every(function(term){
    for (var i = 0; i < names.length; i++) {
      if (term.length === 1 ? names[i].indexOf(term) === 0 : names[i].indexOf(term) !== -1) return true;
    }
    return term.length >= 3 && desc.indexOf(term) !== -1;   // philosophy text only for 3+ chars
  });
}

// effective philosophy: edited copy saved on the category (tools.json) wins, code default is the fallback
function getPhil(cat) {
  if (!cat) return null;
  if (cat.philosophy && typeof cat.philosophy === 'object') return cat.philosophy;
  return (window.MR_PHILOSOPHY || {})[cat.id] || null;
}
function normPhil(p) {
  p = p || {};
  function one(v, max) { return sanitize(String(v == null ? '' : v).replace(/\s+/g, ' '), max); }
  function many(a, max, n) { return (Array.isArray(a) ? a : []).map(function(x){ return one(x, max); }).filter(Boolean).slice(0, n); }
  return { summary: one(p.summary, 200), purpose: one(p.purpose, 600), belongs: many(p.belongs, 200, 15), not: many(p.not, 200, 15),
           test: one(p.test, 400), flags: one(p.flags, 500), note: one(p.note, 400) };
}
function philIsEmpty(p) { return !(p.summary || p.purpose || p.belongs.length || p.not.length || p.test || p.flags || p.note); }

function philosophyHtml(cat) {
  var p = getPhil(cat);
  if (!p) return '';
  function ul(a){ return '<ul>' + (a || []).map(function(x){ return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>'; }
  return '<details class="cat-phil"><summary>📖 Full philosophy — what belongs &amp; what doesn’t</summary>' +
    '<p><b>Purpose.</b> ' + esc(p.purpose) + '</p>' +
    '<b>Belongs</b>' + ul(p.belongs) + '<b>Does NOT belong</b>' + ul(p.not) +
    '<p><b>Litmus test.</b> ' + esc(p.test) + '</p>' +
    '<p><b>Red flags.</b> ' + esc(p.flags) + '</p>' +
    (p.note ? '<p class="cat-phil-note"><b>Audit leads.</b> ' + esc(p.note) + '</p>' : '') +
  '</details>';
}

function renderCategories(q) {
  q = (q !== undefined) ? q : catsSearchQ;
  catsSearchQ = q;
  var loading = document.getElementById('cats-loading');
  var list = document.getElementById('cats-list');
  loading.classList.add('hidden');
  list.classList.remove('hidden');

  var cats = (S.toolsData && S.toolsData.categories) ? S.toolsData.categories : [];
  var shownCats = 0;
  document.getElementById('cats-count').textContent = cats.length; updateTabCounts();
  list.innerHTML = '';

  cats.forEach(function(cat, idx){
    if (q && !catMatches(cat, q)) return;
    shownCats++;
    var toolCount = S.toolsData.tools.filter(function(t){
      if (Array.isArray(t.categories) && t.categories.length) return t.categories.indexOf(cat.id)!==-1;
      return t.category===cat.id;
    }).length;
    var sc = safeColor(cat.color);
    var isFirst = idx === 0 || !!q;                 // reordering is disabled while a search filter is active
    var isLast  = idx === cats.length - 1 || !!q;
    var row = document.createElement('div');
    row.className = 'cat-row glass';
    row.innerHTML =
      '<div class="cat-icon-preview" style="background:'+sc+'22;border:1px solid '+sc+'55">'+esc(cat.icon||'')+'</div>' +
      '<div style="flex:1;min-width:0;">' +
        '<div style="font-weight:600;color:#dee6ef;font-size:.88rem;">'+esc(cat.label)+'</div>' +
        '<div style="font-size:.72rem;color:var(--mute);">ID: '+esc(cat.id)+'&nbsp;·&nbsp;'+toolCount+' tools</div>' +
        '<div class="cat-desc'+(cat.description?'':' empty')+'"'+(cat.description?' title="'+esc(cat.description)+'"':'')+'>'+(cat.description?esc(cat.description):'No philosophy yet — tap ✎ to describe what belongs here.')+'</div>' +
        philosophyHtml(cat) +
      '</div>' +
      '<div style="width:14px;height:14px;border-radius:50%;background:'+sc+';flex-shrink:0;"></div>' +
      '<div class="cat-move-btns">' +
        '<button class="btn btn-ghost btn-sm cat-move-up" title="Move up"'+(isFirst?' disabled':'')+' style="padding:4px 7px;font-size:.8rem;">▲</button>' +
        '<button class="btn btn-ghost btn-sm cat-move-dn" title="Move down"'+(isLast?' disabled':'')+' style="padding:4px 7px;font-size:.8rem;">▼</button>' +
      '</div>' +
      '<button class="btn btn-ghost btn-sm" title="Edit">✎</button>' +
      '<button class="btn btn-danger btn-sm" title="Delete">🗑</button>';

    row.querySelector('.cat-move-up').addEventListener('click', function(){ if(!isFirst) moveCat(idx, idx-1); });
    row.querySelector('.cat-move-dn').addEventListener('click', function(){ if(!isLast)  moveCat(idx, idx+1); });
    row.querySelector('[title=Edit]').addEventListener('click', function(){ openCatModal(idx); });
    row.querySelector('[title=Delete]').addEventListener('click', function(){
      var soloCount = S.toolsData.tools.filter(function(t){ var ids = toolCatIds(t); return ids.length && ids.every(function(x){ return x === cat.id; }); }).length;
      if (toolCount>0 && !confirm(toolCount+' tools use this category'+(soloCount ? ' ('+soloCount+' of them have no other category and will become uncategorised, hidden on the public site until you re-assign them)' : '')+'. Still delete it?')) return;
      if (!confirm('Delete category "'+cat.label+'"?')) return;
      deleteCat(idx);
    });
    list.appendChild(row);
  });
  if (q) document.getElementById('cats-count').textContent = shownCats + ' of ' + cats.length;
  if (!shownCats) list.innerHTML = '<div class="empty-state"><div class="empty-icon">🔍</div><div>No categories found</div></div>';
}

(function(){
  var cs = document.getElementById('cats-search');
  function go(v){ catsSearchQ = v; if (catsRenderRaf) return; catsRenderRaf = requestAnimationFrame(function(){ catsRenderRaf = 0; renderCategories(catsSearchQ); }); }
  cs.addEventListener('input',  function(){ go(this.value); });
  cs.addEventListener('search', function(){ go(this.value); });
  cs.addEventListener('keydown', function(e){ if (e.key === 'Escape' && this.value) { this.value = ''; go(''); } });
})();

// Categories are always kept A→Z (by the name shown in the admin list). Sorted in place, so list positions stay valid.
function sortCatsAZ(arr) {
  if (!Array.isArray(arr)) return;
  arr.sort(function(a, b){
    return String((a && (a.label || a.short || a.id)) || '').localeCompare(String((b && (b.label || b.short || b.id)) || ''), 'en', { sensitivity: 'base', numeric: true });
  });
}

function moveCat(fromIdx, toIdx) {
  var snap = JSON.parse(JSON.stringify(S.toolsData));
  var cats = S.toolsData.categories;
  var tmp = cats[fromIdx]; cats[fromIdx] = cats[toIdx]; cats[toIdx] = tmp;
  renderCategories();
  apiPut('tools.json', S.toolsData, S.toolsSha, 'Reorder categories')
    .then(function(res){ S.toolsSha = res.content.sha; toast('Category order saved', '✅'); })
    .catch(function(e){ toast('Error: '+e.message, '❌'); S.toolsData = snap; renderCategories(); });
}

function openCatModal(idx) {
  editCatIdx = idx;
  var isNew = idx === -1;
  document.getElementById('cat-modal-title').textContent = isNew ? 'Add Category' : 'Edit Category';
  document.getElementById('cm-err').textContent = '';
  var cat = isNew ? { id:'', label:'', short:'', icon:'📦', color:'#3b719f' }
                  : S.toolsData.categories[idx];
  // Show ID field only when creating — it's a permanent slug that can't change
  var idRow = document.getElementById('cm-id-row');
  if (idRow) idRow.style.display = isNew ? '' : 'none';
  document.getElementById('cm-id').value = cat.id||'';
  document.getElementById('cm-id').disabled = !isNew;
  document.getElementById('cm-label').value = cat.label||'';
  document.getElementById('cm-short').value = cat.short||'';
  document.getElementById('cm-desc').value = cat.description||'';
  var ph = normPhil(isNew ? null : getPhil(cat));
  document.getElementById('cm-p-summary').value = ph.summary;
  document.getElementById('cm-p-purpose').value = ph.purpose;
  document.getElementById('cm-p-belongs').value = ph.belongs.join('\n');
  document.getElementById('cm-p-not').value = ph.not.join('\n');
  document.getElementById('cm-p-test').value = ph.test;
  document.getElementById('cm-p-flags').value = ph.flags;
  document.getElementById('cm-p-note').value = ph.note;
  document.getElementById('cm-icon').value = cat.icon||'';
  document.getElementById('cm-color').value = cat.color||'#3b719f';
  document.getElementById('cm-color-text').value = cat.color||'#3b719f';
  document.getElementById('cat-modal').classList.remove('hidden');
}

function closeCatModal(){
  document.getElementById('cat-modal').classList.add('hidden');
  var btn = document.getElementById('cm-save');
  if (btn) { btn.disabled=false; btn.textContent='Save Category'; }
  document.getElementById('cm-err').textContent='';
}

document.getElementById('cm-cancel').addEventListener('click', closeCatModal);
document.getElementById('cat-modal').addEventListener('click', function(e){ if(e.target===this) closeCatModal(); });

// Sync color picker and text
document.getElementById('cm-color').addEventListener('input', function(){
  document.getElementById('cm-color-text').value = this.value;
});
document.getElementById('cm-color-text').addEventListener('input', function(){
  if (/^#[0-9a-fA-F]{6}$/.test(this.value)) document.getElementById('cm-color').value = this.value;
});

document.getElementById('cm-save').addEventListener('click', function(){
  var id    = sanitize(document.getElementById('cm-id').value,40).replace(/\s+/g,'-').toLowerCase();
  var label = sanitize(document.getElementById('cm-label').value,60);
  var short = sanitize(document.getElementById('cm-short').value,20);
  var icon  = sanitize(document.getElementById('cm-icon').value,4);
  var color = document.getElementById('cm-color').value;
  var desc  = sanitize(String(document.getElementById('cm-desc').value||'').replace(/\s+/g,' '),400);
  var phil = normPhil({
    summary: document.getElementById('cm-p-summary').value, purpose: document.getElementById('cm-p-purpose').value,
    belongs: String(document.getElementById('cm-p-belongs').value||'').split(/\r?\n/), not: String(document.getElementById('cm-p-not').value||'').split(/\r?\n/),
    test: document.getElementById('cm-p-test').value, flags: document.getElementById('cm-p-flags').value, note: document.getElementById('cm-p-note').value
  });
  var codeDefault = (window.MR_PHILOSOPHY || {})[id];
  var storePhil = !philIsEmpty(phil) && !(codeDefault && JSON.stringify(phil) === JSON.stringify(normPhil(codeDefault)));   // unchanged code default is not duplicated into tools.json
  var errEl = document.getElementById('cm-err');

  if (!id)    { errEl.textContent='ID required.'; return; }
  if (!label) { errEl.textContent='Label required.'; return; }
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) { errEl.textContent='Invalid colour (use #rrggbb).'; return; }

  // Check duplicate ID for new category
  if (editCatIdx===-1 && S.toolsData.categories.find(function(c){ return c.id===id; })) {
    errEl.textContent='ID "'+id+'" already exists.'; return;
  }

  var cat = { id:id, label:label, short:short||label, icon:icon||'📦', color:color };
  if (desc) cat.description = desc;
  if (storePhil) cat.philosophy = phil;
  var btn = document.getElementById('cm-save');
  btn.disabled=true; btn.textContent='Saving…'; errEl.textContent='';

  var isNew = editCatIdx===-1;
  var prevCat = isNew ? null : JSON.parse(JSON.stringify(S.toolsData.categories[editCatIdx]));
  var catsBackup = JSON.parse(JSON.stringify(S.toolsData.categories));   // whole list, restored if the save fails
  if (isNew) { S.toolsData.categories.push(cat); }
  else {
    S.toolsData.categories[editCatIdx] = Object.assign(S.toolsData.categories[editCatIdx], cat);
    if (!desc) delete S.toolsData.categories[editCatIdx].description;   // cleared in the form = removed
    if (!storePhil) delete S.toolsData.categories[editCatIdx].philosophy;   // empty or back to the code default
  }
  sortCatsAZ(S.toolsData.categories);                                       // new / renamed category lands in its A→Z place

  apiPut('tools.json', S.toolsData, S.toolsSha, (isNew?'Add':'Edit')+' category: '+label)
    .then(function(res){
      S.toolsSha=res.content.sha;
      toast((isNew?'Added':'Updated')+' category "'+label+'"','✅');
      btn.disabled=false; btn.textContent='Save Category';
      closeCatModal(); renderCategories(); renderTools(); maybeRefreshStats();
    })
    .catch(function(e){
      btn.disabled=false; btn.textContent='Save Category';
      errEl.textContent='Error: '+e.message;
      S.toolsData.categories = catsBackup;
    });
});

function deleteCat(idx) {
  var cat = S.toolsData.categories[idx];
  var snap = JSON.parse(JSON.stringify(S.toolsData));
  S.toolsData.categories.splice(idx,1);
  S.toolsData.tools.forEach(function(t){
    var ids = toolCatIds(t);
    if (ids.indexOf(cat.id) === -1) return;
    var rest = ids.filter(function(x){ return x !== cat.id; });
    if (rest.length) { t.category = rest[0]; if (rest.length > 1) t.categories = rest; else delete t.categories; }
    else { t.category = ''; delete t.categories; }          // now uncategorised (shown in Stats)
  });
  renderCategories(); renderTools(); maybeRefreshStats();
  scheduleWithUndo(
    'Category "'+cat.label+'" will be deleted in 10s…',
    function(){ return apiPut('tools.json',S.toolsData,S.toolsSha,'Delete category: '+cat.label).then(function(r){S.toolsSha=r.content.sha;}); },
    function(){ toast('Deleted category','🗑️'); maybeRefreshStats(); },
    function(){ S.toolsData=snap; renderCategories(); renderTools(); maybeRefreshStats(); }
  );
}

(function(){
  var catFab = document.getElementById('add-cat-fab');
  if (!catFab) return;
  catFab.addEventListener('click', function(){
    catFab.classList.remove('water-pop');
    void catFab.offsetWidth;
    catFab.classList.add('water-pop');
    catFab.addEventListener('animationend', function onEnd(){
      catFab.classList.remove('water-pop');
      catFab.removeEventListener('animationend', onEnd);
    });
    openCatModal(-1);
  });
})();

// ═══════════════════════════════════════════════════════
// TABS
// ═══════════════════════════════════════════════════════
document.querySelectorAll('.tab-btn').forEach(function(btn){
  btn.addEventListener('click', function(){
    document.querySelectorAll('.tab-btn').forEach(function(b){ b.classList.remove('active'); });
    document.querySelectorAll('.tab-content').forEach(function(c){ c.classList.remove('active'); });
    btn.classList.add('active');
    var tab = btn.getAttribute('data-tab');
    document.getElementById('tab-'+tab).classList.add('active');
    S.activeTab = tab;
    window.scrollTo(0, 0);
    // Stop deploy polling whenever we leave the History tab
    if (tab !== 'history') stopDeployPolling();
    // Move liquid glass indicator
    moveLiquidIndicator(btn);
    // Show FAB on relevant tab
    var fab    = document.getElementById('add-tool-fab');
    var catFab2 = document.getElementById('add-cat-fab');
    if (fab)     fab.classList.toggle('visible', tab === 'tools');
    if (catFab2) catFab2.classList.toggle('visible', tab === 'categories');
    if (tab === 'history') {
      // Always fetch fresh — deploy status changes over time
      historyLoaded = false;
      fetchHistory();
    }
    // Heavy renders start one frame later, so the pill's first frame is painted before the main thread gets busy
    requestAnimationFrame(function(){ setTimeout(function(){
      if (S.activeTab !== tab) return;                      // user already moved on
      if (tab === 'stats') renderStats();
      if (tab === 'home') locRefresh();                     // cheap: only changed files are re-read
      if (tab === 'favourites') renderFavourites();
      if (tab === 'feedback') loadFeedback();
    }, 0); });
    if (tab === 'preview') {
      requestAnimationFrame(function(){
        var activeBtn = document.querySelector('.device-btn.active');
        var device = activeBtn ? activeBtn.getAttribute('data-device') : 'desktop';
        applyPreviewDevice(device);
      });
    }
  });
});

// ═══════════════════════════════════════════════════════
// FEEDBACK TAB  (feedback.json — written by the Worker, read/managed here)
// ═══════════════════════════════════════════════════════
var fbFilter = 'all';
var FB_CAT_LABELS = { idea:'💡 Idea', bug:'🐞 Bug', tool:'🛠 Tool issue', other:'💬 Other' };

// Always re-read the file right before writing, so feedback that arrived meanwhile is never overwritten.
function fbMutate(label, mutator) {
  return apiGet('feedback.json')
    .catch(function(e){ if (/^404/.test(String(e.message))) return { content:{ feedback:[] }, sha:null }; throw e; })
    .then(function(d){
      var data = (d.content && Array.isArray(d.content.feedback)) ? d.content : { feedback:[] };
      mutator(data);
      return apiPut('feedback.json', data, d.sha, label).then(function(res){ S.feedbackData = data; S.feedbackSha = res.content.sha; });
    });
}

function loadFeedback() {
  renderFeedback();                                   // show cached copy immediately, then refresh
  return apiGet('feedback.json')
    .then(function(d){ S.feedbackData = d.content; S.feedbackSha = d.sha; })
    .catch(function(e){
      if (/^404/.test(String(e.message))) { S.feedbackData = { feedback:[] }; S.feedbackSha = null; }
      else toast('Could not refresh feedback: ' + e.message, '⚠️');
    })
    .then(renderFeedback);
}

function renderFeedback() {
  var list = document.getElementById('fb-list');
  if (!list) return;
  var loading = document.getElementById('fb-loading'), empty = document.getElementById('fb-empty');
  var all = (S.feedbackData && Array.isArray(S.feedbackData.feedback)) ? S.feedbackData.feedback : [];
  var unread = all.filter(function(x){ return x.status !== 'read'; }).length;
  var tabEl = document.getElementById('fb-tab-count');
  if (tabEl) tabEl.innerHTML = unread ? '<span class="badge-count">'+unread+'</span>' : '';
  if (!S.feedbackData) return;                        // still loading
  loading.classList.add('hidden');

  var items = all.slice().sort(function(a, b){ return String(b.submittedAt||'').localeCompare(String(a.submittedAt||'')); });
  var shown = items.filter(function(x){ return fbFilter === 'all' || (fbFilter === 'new' ? x.status !== 'read' : x.status === 'read'); });
  document.getElementById('fb-count').textContent = fbFilter === 'all' ? (all.length + (unread ? ' · ' + unread + ' unread' : '')) : (shown.length + ' of ' + all.length);
  document.getElementById('fb-markall-btn').disabled = !unread;

  list.innerHTML = '';
  if (!shown.length) {
    list.classList.add('hidden'); empty.classList.remove('hidden');
    document.getElementById('fb-empty-text').textContent = all.length ? 'Nothing in this view' : 'No feedback yet';
    return;
  }
  empty.classList.add('hidden'); list.classList.remove('hidden');

  shown.forEach(function(item){
    var isNew = item.status !== 'read';
    var card = document.createElement('div');
    card.className = 'fb-card glass' + (isNew ? ' unread' : '');
    var head = document.createElement('div'); head.className = 'fb-head';
    var cat = document.createElement('span'); cat.className = 'fb-cat'; cat.textContent = FB_CAT_LABELS[item.category] || FB_CAT_LABELS.other;
    head.appendChild(cat);
    if (isNew) { var nb = document.createElement('span'); nb.className = 'fb-new'; nb.textContent = 'NEW'; head.appendChild(nb); }
    var meta = document.createElement('span'); meta.className = 'fb-meta';
    var when = item.submittedAt ? new Date(item.submittedAt) : null;
    meta.textContent = (item.name ? item.name + ' · ' : '') + (when && !isNaN(when) ? when.toLocaleString() : '');
    head.appendChild(meta);
    var msg = document.createElement('div'); msg.className = 'fb-msg'; msg.textContent = String(item.message || '');   // textContent: user text is never parsed as HTML
    var acts = document.createElement('div'); acts.className = 'fb-actions';
    var tg = document.createElement('button'); tg.className = 'btn btn-ghost btn-sm'; tg.textContent = isNew ? '✓ Mark read' : '↺ Mark unread';
    var del = document.createElement('button'); del.className = 'btn btn-danger btn-sm'; del.textContent = '🗑 Delete';
    acts.appendChild(tg); acts.appendChild(del);
    card.appendChild(head); card.appendChild(msg); card.appendChild(acts);
    list.appendChild(card);

    tg.addEventListener('click', function(){
      tg.disabled = true;
      fbMutate((isNew ? 'Mark feedback read' : 'Mark feedback unread'), function(data){
        data.feedback.forEach(function(x){ if (x.id === item.id) x.status = isNew ? 'read' : 'new'; });
      }).then(renderFeedback).catch(function(e){ tg.disabled = false; toast('Error: ' + e.message, '❌'); });
    });
    del.addEventListener('click', function(){
      if (!confirm('Delete this feedback permanently?')) return;
      del.disabled = true;
      fbMutate('Delete feedback', function(data){
        data.feedback = data.feedback.filter(function(x){ return x.id !== item.id; });
      }).then(function(){ renderFeedback(); toast('Feedback deleted', '🗑️'); })
        .catch(function(e){ del.disabled = false; toast('Error: ' + e.message, '❌'); });
    });
  });
}

document.getElementById('fb-markall-btn').addEventListener('click', function(){
  var btn = this; btn.disabled = true;
  fbMutate('Mark all feedback read', function(data){ data.feedback.forEach(function(x){ x.status = 'read'; }); })
    .then(function(){ renderFeedback(); toast('All feedback marked read', '✅'); })
    .catch(function(e){ btn.disabled = false; toast('Error: ' + e.message, '❌'); });
});
document.querySelectorAll('[data-fbf]').forEach(function(b){
  b.addEventListener('click', function(){
    fbFilter = b.getAttribute('data-fbf');
    document.querySelectorAll('[data-fbf]').forEach(function(x){ x.classList.toggle('active', x === b); });
    renderFeedback();
  });
});

// ── Liquid glass tab indicator ────────────────────────────────
// Positions come from layout values (offsetLeft / offsetWidth), so the :active scale of a pressed tab cannot skew them.
// Every move starts from where the pill is drawn right now, the previous animation is cancelled first, and the pill is
// committed to its exact final box straight away — rapid taps, tab-count badges changing a tab's width, resizes and
// rotation can never leave it half on one tab and half on another.
var liq = { anim:null, btn:null, tl:null, tw:null };
function liqSet(ind, l, w) { ind.style.left = l + 'px'; ind.style.width = w + 'px'; }
function liqStop() {
  var a = liq.anim; liq.anim = null;
  if (a) { try { a.onfinish = null; a.oncancel = null; a.cancel(); } catch (e) {} }
}
function liqReveal(bar, l, w) {                       // keep the active tab inside the scrollable bar
  var pad = 16, v0 = bar.scrollLeft, v1 = v0 + bar.clientWidth, to = null;
  if (l - pad < v0) to = Math.max(0, l - pad);
  else if (l + w + pad > v1) to = l + w + pad - bar.clientWidth;
  if (to == null) return;
  try { bar.scrollTo({ left: to, behavior: 'smooth' }); } catch (e) { bar.scrollLeft = to; }
}
// The pill's real box (left/width) is always committed to the target first; the animation only moves a TRANSFORM
// (translateX + scaleX, origin = left edge) from the old box back to identity. Transforms run on the compositor, so a
// busy main thread (tab content rendering, GitHub calls) can no longer freeze the pill half-way between two tabs.
function moveLiquidIndicator(activeBtn, instant) {
  var ind = document.getElementById('tab-indicator');
  var bar = document.querySelector('.tabs-bar');
  if (!ind || !bar || !activeBtn) return;
  var tl = activeBtn.offsetLeft, tw = activeBtn.offsetWidth;
  if (!tw) return;                                    // panel hidden (login screen): the observer re-places it once visible
  liq.btn = activeBtn;
  var placed = ind.style.width !== '', cl = tl, cw = tw;
  if (placed) {                                       // box drawn right now, including a running animation (sub-pixel exact)
    var ir = ind.getBoundingClientRect(), br = bar.getBoundingClientRect();
    if (ir.width >= 1) { cl = ir.left - br.left + bar.scrollLeft - bar.clientLeft; cw = ir.width; } else placed = false;
  }
  liqStop();                                          // drop the old animation; inline left/width already hold its target
  liqSet(ind, tl, tw); liq.tl = tl; liq.tw = tw;      // final box is committed now
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (instant || reduce || !placed || !ind.animate || (Math.abs(cl - tl) < .5 && Math.abs(cw - tw) < .5)) { liqReveal(bar, tl, tw); return; }
  var toRight = tl > cl;
  var sl = toRight ? cl : tl, sw = (toRight ? (tl + tw) : (cl + cw)) - sl;       // stretched span covering both tabs
  var a;
  try {
    a = ind.animate([
      { transform: 'translateX(' + (cl - tl) + 'px) scaleX(' + (cw / tw) + ')' },
      { transform: 'translateX(' + (sl - tl) + 'px) scaleX(' + (sw / tw) + ')', offset: .42 },
      { transform: 'translateX(0px) scaleX(1)' }
    ], { duration: 420, easing: 'cubic-bezier(.4,0,.2,1)' });
  } catch (e) { liqReveal(bar, tl, tw); return; }
  liq.anim = a;
  a.onfinish = a.oncancel = function () { if (liq.anim === a) liq.anim = null; };
  liqReveal(bar, tl, tw);
}
// Keep the pill glued to the active tab whenever tab widths change (count badges, fonts, resize, rotation)
(function () {
  var raf = 0, bar = document.querySelector('.tabs-bar');
  function sync() {
    raf = 0; var a = document.querySelector('.tab-btn.active'); if (!a) return;
    if (a === liq.btn && a.offsetLeft === liq.tl && a.offsetWidth === liq.tw) return;   // nothing really moved: let the running animation finish
    moveLiquidIndicator(a, true);
  }
  function sched() { if (!raf) raf = requestAnimationFrame(sync); }
  if (window.ResizeObserver && bar) {
    var ro = new ResizeObserver(sched);
    ro.observe(bar);
    Array.prototype.forEach.call(document.querySelectorAll('.tab-btn'), function (b) { ro.observe(b); });
  }
  window.addEventListener('resize', sched);
  window.addEventListener('orientationchange', sched);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(sched);
  sched();
})();

// ── FAB: Add Tool floating button ─────────────────────────────
(function(){
  var fab = document.getElementById('add-tool-fab');
  if (!fab) return;
  fab.addEventListener('click', function(){
    fab.classList.remove('water-pop');
    void fab.offsetWidth; // reflow to restart animation
    fab.classList.add('water-pop');
    fab.addEventListener('animationend', function onEnd(){
      fab.classList.remove('water-pop');
      fab.removeEventListener('animationend', onEnd);
    });
    openToolModal(-1);
  });
})();

// ── Device toggle for site preview ────────────────────────────
function applyPreviewDevice(device) {
  var wrap  = document.getElementById('preview-wrap');
  var frame = document.getElementById('site-preview-frame');
  if (!wrap || !frame) return;

  // Measure container BEFORE any style changes to avoid feedback loop
  var containerW = wrap.getBoundingClientRect().width || 1280;
  var containerH = wrap.getBoundingClientRect().height ||
                   (window.innerHeight - 160);

  // Reset all transforms and sizing first
  frame.style.transform       = '';
  frame.style.transformOrigin = '';
  frame.style.width           = '';
  frame.style.borderRadius    = '';
  wrap.style.height           = '';
  wrap.className = 'preview-wrap ' + device;

  var DEVICE_W = device === 'mobile' ? 390
               : device === 'tablet' ? 768
               : 1280;

  frame.style.width        = DEVICE_W + 'px';
  frame.style.borderRadius = device === 'mobile' ? '20px'
                           : device === 'tablet' ? '14px' : '12px';

  // Scale to fit container for all device modes
  var scale = Math.min(1, containerW / DEVICE_W);
  frame.style.transform       = 'scale(' + scale + ')';
  frame.style.transformOrigin = 'top left';

  // Set wrap height so content below doesn't overlap
  var frameH = Math.max(containerH, 400);
  wrap.style.height = Math.round(frameH * scale) + 'px';
  wrap.style.overflow = 'hidden';
}

document.querySelectorAll('.device-btn').forEach(function(btn){
  btn.addEventListener('click', function(){
    document.querySelectorAll('.device-btn').forEach(function(b){ b.classList.remove('active'); });
    btn.classList.add('active');
    applyPreviewDevice(btn.getAttribute('data-device'));
  });
});

// ═══════════════════════════════════════════════════════
// ── MY FAVOURITES (admin-only; kept in this browser, never published) ──
// ═══════════════════════════════════════════════════════
var FAV_KEY = 'mr_admin_favs_v1';
var favs = [];
var favsSearchQ = '';
var favAddQ = '';
var WS_KEY = 'mr_admin_ws_v1';
var workspaces = [];            // [{ id, name, tools:[{k,n}] }] — purpose-based groups of tools
var wsOpen = Object.create(null);
var wsEditId = null;            // null = creating, else id being renamed
var favPickWs = null;           // null = picker adds to favourites, else workspace id
var wsLinkWs = null, wsLinkId = null;   // link modal: target workspace / link being edited

// Stable identity for a tool: host + path of its URL (name if it has no URL)
function favKey(tool) {
  var raw = String((tool && tool.url) || '').trim();
  if (!raw) return 'n:' + String((tool && tool.name) || '').toLowerCase().slice(0, 100);
  try {
    var p = new URL(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw);
    if (!/[a-z0-9]/i.test(p.hostname)) throw new Error('no host');       // junk URLs such as "." fall back to the name key
    return (p.hostname.replace(/^www\./i, '') + p.pathname.replace(/\/+$/, '')).toLowerCase().slice(0, 300);
  } catch (e) { return 'n:' + String((tool && tool.name) || '').toLowerCase().slice(0, 100); }
}
// Storage is untrusted input: validate shape, length and duplicates
function favClean(arr) {
  var out = [], seen = Object.create(null);
  if (!Array.isArray(arr)) return out;
  arr.forEach(function(x){
    if (!x || typeof x.k !== 'string') return;
    var k = x.k.slice(0, 300);
    if (!k || seen[k]) return;
    seen[k] = true;
    out.push({ k:k, n:String(x.n || '').replace(/[\x00-\x1F\x7F]/g, '').slice(0, 100) });
  });
  return out.slice(0, 2000);
}
function favLoad() { try { return favClean(JSON.parse(localStorage.getItem(FAV_KEY) || '[]')); } catch (e) { return []; } }
// Workspaces: storage is untrusted input — validate ids, names, tool lists and sizes
function wsNewId() {
  var a = new Uint8Array(8);
  try { crypto.getRandomValues(a); } catch (e) { for (var i = 0; i < 8; i++) a[i] = Math.floor(Math.random() * 256); }
  return 'w' + Array.prototype.map.call(a, function(b){ return ('0' + b.toString(16)).slice(-2); }).join('');
}
function wsCleanName(n) { return String(n == null ? '' : n).replace(/[\x00-\x1F\x7F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40); }
function wsCleanLinks(arr) {
  var out = [], seen = Object.create(null);
  if (!Array.isArray(arr)) return out;
  arr.forEach(function(l){
    if (!l || out.length >= 100) return;
    var v = validateURL(String(l.url == null ? '' : l.url).slice(0, 500)); if (!v.ok) return;     // http/https only
    var id = (typeof l.id === 'string' && /^[a-z0-9_-]{1,40}$/i.test(l.id)) ? l.id : wsNewId();
    if (seen[id]) id = wsNewId();
    seen[id] = true;
    out.push({ id:id, title:String(l.title == null ? '' : l.title).replace(/[\x00-\x1F\x7F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60), url:v.url.slice(0, 500) });
  });
  return out;
}
function wsClean(arr) {
  var out = [], seen = Object.create(null);
  if (!Array.isArray(arr)) return out;
  arr.forEach(function(w){
    if (!w || out.length >= 50) return;
    var name = wsCleanName(w.name); if (!name) return;
    var id = (typeof w.id === 'string' && /^[a-z0-9_-]{1,40}$/i.test(w.id)) ? w.id : wsNewId();
    if (seen[id]) id = wsNewId();
    seen[id] = true;
    out.push({ id:id, name:name, tools:favClean(w.tools).slice(0, 500), links:wsCleanLinks(w.links) });
  });
  return out;
}
function wsLoad() { try { return wsClean(JSON.parse(localStorage.getItem(WS_KEY) || '[]')); } catch (e) { return []; } }
function wsFind(id) { for (var i = 0; i < workspaces.length; i++) if (workspaces[i].id === id) return workspaces[i]; return null; }
function wsNameTaken(name, exceptId) {
  var n = name.toLowerCase();
  return workspaces.some(function(w){ return w.id !== exceptId && w.name.toLowerCase() === n; });
}
function wsHas(ws, tool) { var k = favKey(tool); return ws.tools.some(function(f){ return f.k === k; }); }
function wsToggleTool(ws, tool) {              // returns true when the tool is now in the workspace
  var k = favKey(tool), i = -1;
  for (var j = 0; j < ws.tools.length; j++) if (ws.tools[j].k === k) { i = j; break; }
  if (i === -1) { if (ws.tools.length >= 500) { toast('A workspace holds up to 500 tools', '⚠️'); return false; } ws.tools.push({ k:k, n:String(tool.name || '').slice(0, 100) }); favSave(); return true; }
  ws.tools.splice(i, 1); favSave(); return false;
}
function favPayload() { return { v:1, favourites:favs.map(function(f){ return { k:f.k, n:f.n }; }), workspaces:workspaces.map(function(w){ return { id:w.id, name:w.name, tools:w.tools.map(function(f){ return { k:f.k, n:f.n }; }), links:w.links.map(function(l){ return { id:l.id, title:l.title, url:l.url }; }) }; }) }; }
var FAV_FILE = 'admin-favourites.json';
var favRemote = { sha:null, state:'unknown' };        // unknown | ok | missing | error
var favPushT = 0, favPushing = false, favDirty = false, favRetries = 0;
function favStatus(txt, bad) {
  var el = document.getElementById('fav-sync'); if (!el) return;
  el.textContent = txt; el.style.color = bad ? '#f87171' : 'var(--mute)';
}
// Debounced commit of the favourites list into the repo; one write at a time, one retry path for sha conflicts
function favPush() {
  if (!S.token || favRemote.state === 'unknown' || favRemote.state === 'error') { favStatus('Not synced to the repo — kept in this browser only.', true); return; }
  if (favPushing) { favDirty = true; return; }
  favPushing = true; favDirty = false;
  var payload = favPayload();
  favStatus('Saving to the repo…');
  apiPut(FAV_FILE, payload, favRemote.sha, 'Update favourites')
    .then(function(res){ favRemote.sha = res.content.sha; favRemote.state = 'ok'; favRetries = 0; favStatus('Saved permanently in the repo ✓'); })
    .catch(function(e){
      if (/^(409|422)/.test(e.message) && favRetries < 3) {
        favRetries++;
        return apiGet(FAV_FILE).then(function(d){ favRemote.sha = d.sha; favRemote.state = 'ok'; favDirty = true; })
          .catch(function(){ favStatus('Sync failed — kept in this browser.', true); });
      }
      favStatus('Sync failed — kept in this browser. ' + String(e.message || '').slice(0, 60), true);
    })
    .then(function(){ favPushing = false; if (favDirty) favPush(); });
}
function favSave() {
  var ok = true;
  try { localStorage.setItem(FAV_KEY, JSON.stringify(favs)); localStorage.setItem(WS_KEY, JSON.stringify(workspaces)); }
  catch (e) { ok = false; toast('Could not save favourites in this browser — relying on the repo copy', '⚠️'); }
  clearTimeout(favPushT); favPushT = setTimeout(favPush, 1200);
  return ok;
}
// Called once after login: the repo copy is the source of truth; if none exists yet, seed it from this browser
function favLoadRemote() {
  return apiGet(FAV_FILE).then(function(d){
    favRemote.sha = d.sha; favRemote.state = 'ok';
    favs = favClean(d.content && d.content.favourites);
    var needPush = false;
    if (d.content && Array.isArray(d.content.workspaces)) workspaces = wsClean(d.content.workspaces);
    else if (workspaces.length) needPush = true;       // older repo file has no workspaces yet: keep the local ones and publish them
    try { localStorage.setItem(FAV_KEY, JSON.stringify(favs)); localStorage.setItem(WS_KEY, JSON.stringify(workspaces)); } catch (e) {}
    favStatus('Saved permanently in the repo ✓');
    if (needPush) favPush();
    renderFavourites();
  }).catch(function(e){
    if (/^404/.test(String(e.message))) {
      favRemote.state = 'missing';
      if (favs.length) { favStatus('Creating the permanent copy…'); favPush(); } else favStatus('Saved permanently in the repo once you add a favourite.');
    } else { favRemote.state = 'error'; favStatus('Could not reach the repo copy — showing this browser’s list.', true); }
  });
}
favs = favLoad();
workspaces = wsLoad();
// one-off cleanup: the removed Analytics tab stored a URL here
try { localStorage.removeItem('mr_analytics_url'); } catch (e) {}

function favIndex(tool) {
  var k = favKey(tool);
  for (var i = 0; i < favs.length; i++) if (favs[i].k === k) return i;
  return -1;
}
// returns true when the tool is now a favourite
function favToggle(tool) {
  var i = favIndex(tool), on = (i === -1);
  if (on) favs.push({ k:favKey(tool), n:String(tool.name || '').slice(0, 100) });
  else favs.splice(i, 1);
  favSave(); updateTabCounts(); renderFavourites();
  return on;
}
// If a tool's URL was edited, re-link the saved item by name so it is not lost
function favSync() {
  if (!S.toolsData) return;
  var keys = Object.create(null), names = Object.create(null), changed = false;
  (S.toolsData.tools || []).forEach(function(t){
    keys[favKey(t)] = true;
    var n = String(t.name || '').toLowerCase();
    if (!names[n]) names[n] = t;
  });
  favs.forEach(function(f){
    if (keys[f.k]) return;
    var t = names[String(f.n || '').toLowerCase()];
    if (!t) return;
    var nk = favKey(t);
    if (nk !== f.k && !favs.some(function(o){ return o !== f && o.k === nk; })) { f.k = nk; changed = true; }
  });
  workspaces.forEach(function(w){
    w.tools.forEach(function(f){
      if (keys[f.k]) return;
      var t = names[String(f.n || '').toLowerCase()]; if (!t) return;
      var nk = favKey(t);
      if (nk !== f.k && !w.tools.some(function(o){ return o !== f && o.k === nk; })) { f.k = nk; changed = true; }
    });
  });
  if (changed) favSave();
}

function favShare(name, desc, url) {
  var full = name + ' — ' + (desc || '') + (url ? '\n' + url : '');
  if (navigator.share) { navigator.share({ title:name, text:desc || '', url:url }).catch(function(){}); return; }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(full).then(function(){ toast('Copied to clipboard', '📋'); }, function(){ toast('Copy failed', '⚠️'); });
  } else toast('Sharing not supported on this browser', '⚠️');
}

// Same card as the public page: accent bar, name (+New), description, domain link, actions
function buildFavCard(tool, wsId) {
  var cats = S.toolsData.categories || [];
  var pc = cats.find(function(c){ return c.id === toolCatIds(tool)[0]; }) || {};
  var card = document.createElement('div');
  card.className = 'fcard';
  card.style.setProperty('--ca', safeColor(pc.color));
  var href = safeHref(tool.url), linked = !!tool.url && href !== '#blocked';
  if (linked) { card.setAttribute('data-url', href); card.setAttribute('role', 'link'); card.setAttribute('tabindex', '0'); }

  var nameEl = document.createElement('div'); nameEl.className = 'fcard-name'; nameEl.textContent = tool.name || '';
  if (tool.newUntil && new Date(tool.newUntil) > new Date()) {
    var b = document.createElement('span'); b.className = 'fcard-new'; b.textContent = 'New'; nameEl.appendChild(b);
  }
  var wInfo = toolWarn(tool);
  if (wInfo) { var wb = document.createElement('span'); wb.className = 'fcard-warn'; wb.textContent = '\u26A0 ' + wInfo.label; nameEl.appendChild(wb); card.classList.add('is-warn'); }
  var dText = (wInfo && wInfo.legacy) ? '' : (tool.description || '');
  var descEl = document.createElement('div'); descEl.className = 'fcard-desc'; descEl.textContent = dText; if (dText) descEl.title = dText;
  card.appendChild(nameEl); if (dText || !wInfo) card.appendChild(descEl);
  if (wInfo) { var wEl = document.createElement('div'); wEl.className = 'fcard-warnbox'; wEl.textContent = wInfo.text; card.appendChild(wEl); }

  if (linked) {
    var a = document.createElement('a');
    a.className = 'fcard-link'; a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer';
    a.textContent = toolHost(tool.url) + ' \u2197';
    card.appendChild(a);
  } else {
    var nl = document.createElement('span'); nl.className = 'fcard-nolink'; nl.textContent = 'No link'; card.appendChild(nl);
  }
  var act = document.createElement('div'); act.className = 'fcard-actions';
  if (linked) {
    var sh = document.createElement('button'); sh.type = 'button'; sh.className = 'fcard-btn'; sh.textContent = '\u2197\uFE0E Share';
    sh.addEventListener('click', function(e){ e.stopPropagation(); favShare(tool.name, tool.description, href); });
    act.appendChild(sh);
  }
  var rm = document.createElement('button'); rm.type = 'button'; rm.className = 'fcard-btn rm';
  if (wsId) {
    rm.textContent = '\u2715 Remove'; rm.title = 'Remove from this workspace (stays in the catalogue)';
    rm.addEventListener('click', function(e){ e.stopPropagation(); var w = wsFind(wsId); if (!w) return; if (wsHas(w, tool)) wsToggleTool(w, tool); renderWorkspaces(); toast('Removed from ' + w.name, '\u2715'); });
  } else {
    rm.textContent = '★ Remove';
    rm.addEventListener('click', function(e){ e.stopPropagation(); favToggle(tool); renderTools(toolsSearchQ); toast('Removed from My Favourites', '☆'); });
  }
  act.appendChild(rm);
  card.appendChild(act);
  return card;
}

function renderFavourites() {
  var list = document.getElementById('favs-list');
  if (!list) return;
  renderWorkspaces();
  var empty = document.getElementById('favs-empty'), missEl = document.getElementById('favs-missing');
  var cnt = document.getElementById('favs-count');
  list.innerHTML = '';
  if (!S.toolsData) { empty.classList.add('hidden'); missEl.classList.add('hidden'); return; }
  favSync();
  var byKey = Object.create(null);
  (S.toolsData.tools || []).forEach(function(t){ var k = favKey(t); if (!byKey[k]) byKey[k] = t; });
  var items = [], missing = 0;
  favs.forEach(function(f){ var t = byKey[f.k]; if (t) items.push(t); else missing++; });
  items.reverse();                                   // newest favourite first
  var q = favsSearchQ, shown = items;
  if (q) {
    var catMap = {}; (S.toolsData.categories || []).forEach(function(c){ catMap[c.id] = c; });
    shown = items.map(function(t, i){ return { t:t, s:toolSearchScore(t, q, catMap), i:i }; }).filter(function(r){ return r.s > 0; }).sort(byScoreThenName).map(function(r){ return r.t; });
  }
  if (cnt) cnt.textContent = q ? (shown.length + ' of ' + items.length) : items.length;
  updateTabCounts();

  if (missing) {
    missEl.classList.remove('hidden'); missEl.innerHTML = '';
    var m = document.createElement('span');
    m.textContent = '⚠ ' + missing + ' saved favourite' + (missing > 1 ? 's' : '') + ' no longer match a tool in the catalogue (deleted or renamed).';
    var btn = document.createElement('button'); btn.type = 'button'; btn.className = 'btn btn-ghost btn-sm'; btn.textContent = 'Clear them';
    btn.addEventListener('click', function(){
      favs = favs.filter(function(f){ return !!byKey[f.k]; }); favSave(); updateTabCounts(); renderFavourites();
    });
    missEl.appendChild(m); missEl.appendChild(btn);
  } else missEl.classList.add('hidden');

  empty.classList.toggle('hidden', shown.length > 0);
  if (!shown.length) {
    empty.innerHTML = q ? '<div class="empty-icon">🔍</div><div>No favourites match your search</div>'
                        : '<div class="empty-icon">⭐</div><div>No favourites yet — tap ☆ on any tool in the Tools tab, or use “＋ Add tools”.</div>';
    return;
  }
  var frag = document.createDocumentFragment();
  shown.forEach(function(t){ frag.appendChild(buildFavCard(t)); });
  list.appendChild(frag);
}

// ── workspaces UI ──
function wsToolMap() {
  var byKey = Object.create(null);
  ((S.toolsData && S.toolsData.tools) || []).forEach(function(t){ var k = favKey(t); if (!byKey[k]) byKey[k] = t; });
  return byKey;
}
function wsFillBody(w, body) {
  body.innerHTML = '';
  var byKey = wsToolMap(), items = [], missing = 0;
  w.tools.forEach(function(f){ var t = byKey[f.k]; if (t) items.push(t); else missing++; });
  if (missing) {
    var m = document.createElement('div'); m.className = 'fav-missing';
    var sp = document.createElement('span'); sp.textContent = '⚠ ' + missing + ' saved tool' + (missing > 1 ? 's' : '') + ' no longer match the catalogue.';
    var cb = document.createElement('button'); cb.type = 'button'; cb.className = 'btn btn-ghost btn-sm'; cb.textContent = 'Clear them';
    cb.addEventListener('click', function(){ w.tools = w.tools.filter(function(f){ return !!byKey[f.k]; }); favSave(); renderWorkspaces(); });
    m.appendChild(sp); m.appendChild(cb); body.appendChild(m);
  }
  if (!items.length && !w.links.length) {
    var h0 = document.createElement('div'); h0.className = 'ws-hint'; h0.textContent = 'Nothing here yet. Use “＋ Add tools” or “＋ Link”.'; body.appendChild(h0); return;
  }
  var grid = document.createElement('div'); grid.className = 'fav-grid';
  w.links.forEach(function(l){ var lc = buildLinkCard(w, l); if (lc) grid.appendChild(lc); });
  items.forEach(function(t){ grid.appendChild(buildFavCard(t, w.id)); });
  body.appendChild(grid);
  if (!items.length) { var h1 = document.createElement('div'); h1.className = 'ws-hint'; h1.textContent = 'No tools yet. Tap “＋ Add tools”.'; body.appendChild(h1); }
}
// Custom link (admin-only) shown as a card, same look as tool cards
function buildLinkCard(w, l) {
  var href = safeHref(l.url); if (href === '#blocked') return null;
  var host = toolHost(l.url), label = l.title || host;
  var card = document.createElement('div'); card.className = 'fcard fcard-custom';
  card.style.setProperty('--ca', '#38bdf8');
  card.setAttribute('data-url', href); card.setAttribute('role', 'link'); card.setAttribute('tabindex', '0');
  var nameEl = document.createElement('div'); nameEl.className = 'fcard-name'; nameEl.textContent = label;
  var tag = document.createElement('span'); tag.className = 'fcard-new'; tag.textContent = 'Link'; nameEl.appendChild(tag);
  var desc = document.createElement('div'); desc.className = 'fcard-desc'; desc.textContent = l.url; desc.title = l.url;
  var a = document.createElement('a'); a.className = 'fcard-link'; a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = host + ' \u2197';
  var act = document.createElement('div'); act.className = 'fcard-actions';
  function btn(txt, cls, fn) { var b = document.createElement('button'); b.type = 'button'; b.className = 'fcard-btn' + (cls ? ' ' + cls : ''); b.textContent = txt; b.addEventListener('click', function(e){ e.stopPropagation(); fn(); }); act.appendChild(b); }
  btn('\u2197\uFE0E Share', '', function(){ favShare(label, '', href); });
  btn('\u270E Edit', '', function(){ openWsLinkModal(w.id, l.id); });
  btn('\u2715 Remove', 'rm', function(){ w.links = w.links.filter(function(x){ return x.id !== l.id; }); favSave(); renderWorkspaces(); toast('Link removed', '\u2715'); });
  card.appendChild(nameEl); card.appendChild(desc); card.appendChild(a); card.appendChild(act);
  return card;
}
function wsCount(w) { var byKey = wsToolMap(), n = 0; w.tools.forEach(function(f){ if (byKey[f.k]) n++; }); return n; }
function renderWorkspaces() {
  var list = document.getElementById('ws-list'); if (!list) return;
  var empty = document.getElementById('ws-empty'), cnt = document.getElementById('ws-count');
  list.innerHTML = '';
  if (cnt) cnt.textContent = workspaces.length + 1;      // +1 = the pinned My Favourites workspace
  if (empty) empty.classList.toggle('hidden', workspaces.length > 0);
  updateTabCounts();
  if (!S.toolsData) return;
  var frag = document.createDocumentFragment();
  workspaces.forEach(function(w){
    var open = !!wsOpen[w.id];
    var box = document.createElement('div'); box.className = 'ws' + (open ? ' open' : ''); box.setAttribute('data-ws', w.id);
    var head = document.createElement('div'); head.className = 'ws-head';
    var tg = document.createElement('button'); tg.type = 'button'; tg.className = 'ws-toggle';
    tg.setAttribute('aria-expanded', open ? 'true' : 'false'); tg.setAttribute('aria-controls', 'wsb-' + w.id);
    tg.innerHTML = '<svg class="ws-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';
    var nm = document.createElement('span'); nm.className = 'ws-name'; nm.textContent = w.name; nm.title = w.name;
    var bd = document.createElement('span'); bd.className = 'ws-badge'; bd.textContent = wsCount(w);
    tg.appendChild(nm); tg.appendChild(bd);
    if (w.links.length) { var lbg = document.createElement('span'); lbg.className = 'ws-badge'; lbg.textContent = '🔗 ' + w.links.length; lbg.title = w.links.length + ' link(s)'; tg.appendChild(lbg); }
    var act = document.createElement('div'); act.className = 'ws-actions';
    function mk(label, cls, aria, fn){ var b = document.createElement('button'); b.type = 'button'; b.className = 'btn btn-sm ' + cls; b.textContent = label; b.setAttribute('aria-label', aria + ' ' + w.name); b.addEventListener('click', fn); act.appendChild(b); }
    mk('＋ Add tools', 'btn-primary', 'Add tools to', function(){ favPickWs = w.id; openFavPicker(); });
    mk('＋ Link', 'btn-ghost', 'Add link to', function(){ openWsLinkModal(w.id, null); });
    mk('Rename', 'btn-ghost', 'Rename', function(){ openWsNameModal(w.id); });
    mk('Delete', 'btn-danger', 'Delete', function(){
      if (!confirm('Delete workspace "' + w.name + '"? The tools stay in the catalogue and in your favourites.')) return;
      workspaces = workspaces.filter(function(x){ return x.id !== w.id; }); delete wsOpen[w.id]; favSave(); renderWorkspaces(); toast('Workspace deleted', '🗑');
    });
    head.appendChild(tg); head.appendChild(act);
    var body = document.createElement('div'); body.className = 'ws-body'; body.id = 'wsb-' + w.id; body.hidden = !open;
    if (open) wsFillBody(w, body);
    tg.addEventListener('click', function(){
      var now = !wsOpen[w.id]; wsOpen[w.id] = now;
      box.classList.toggle('open', now); tg.setAttribute('aria-expanded', now ? 'true' : 'false'); body.hidden = !now;
      if (now) wsFillBody(w, body); else body.innerHTML = '';
    });
    box.appendChild(head); box.appendChild(body); frag.appendChild(box);
  });
  list.appendChild(frag);
}
function openWsNameModal(id) {
  wsEditId = id || null;
  var w = id ? wsFind(id) : null;
  document.getElementById('ws-name-title').textContent = w ? 'Rename workspace' : 'New workspace';
  var inp = document.getElementById('ws-name-input'); inp.value = w ? w.name : '';
  document.getElementById('ws-name-err').textContent = '';
  document.getElementById('ws-name-modal').classList.remove('hidden');
  setTimeout(function(){ inp.focus(); inp.select(); }, 60);
}
function closeWsNameModal() { document.getElementById('ws-name-modal').classList.add('hidden'); wsEditId = null; }
function saveWsName() {
  var inp = document.getElementById('ws-name-input'), err = document.getElementById('ws-name-err');
  var name = wsCleanName(inp.value);
  if (!name) { err.textContent = 'Please enter a name.'; return; }
  if (wsEditId) { var cur = wsFind(wsEditId); if (cur && cur.name === name) { closeWsNameModal(); return; } }   // nothing changed: no save, no notification
  if (wsNameTaken(name, wsEditId)) { err.textContent = 'You already have a workspace with that name.'; return; }
  var wasEdit = !!wsEditId;
  if (wsEditId) { var w = wsFind(wsEditId); if (!w) { closeWsNameModal(); return; } w.name = name; }
  else {
    if (workspaces.length >= 50) { err.textContent = 'You can have up to 50 workspaces.'; return; }
    var nw = { id:wsNewId(), name:name, tools:[], links:[] }; workspaces.push(nw); wsOpen[nw.id] = true;
  }
  favSave(); closeWsNameModal(); renderWorkspaces(); toast(wasEdit ? 'Workspace name updated' : 'Workspace created', '🗂');
}
function openWsLinkModal(wid, lid) {
  var w = wsFind(wid); if (!w) return;
  wsLinkWs = wid; wsLinkId = lid || null;
  var l = null; if (lid) w.links.forEach(function(x){ if (x.id === lid) l = x; });
  document.getElementById('ws-link-title').textContent = l ? 'Edit link' : 'Add link to “' + w.name + '”';
  document.getElementById('ws-link-name').value = l ? l.title : '';
  document.getElementById('ws-link-url').value = l ? l.url : '';
  document.getElementById('ws-link-err').textContent = '';
  document.getElementById('ws-link-modal').classList.remove('hidden');
  setTimeout(function(){ document.getElementById(l ? 'ws-link-name' : 'ws-link-url').focus(); }, 60);
}
function closeWsLinkModal() { document.getElementById('ws-link-modal').classList.add('hidden'); wsLinkWs = null; wsLinkId = null; }
function saveWsLink() {
  var w = wsFind(wsLinkWs), err = document.getElementById('ws-link-err'); if (!w) { closeWsLinkModal(); return; }
  var title = String(document.getElementById('ws-link-name').value || '').replace(/[\x00-\x1F\x7F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  var v = validateURL(document.getElementById('ws-link-url').value);
  if (!v.ok) { err.textContent = v.msg; return; }
  if (wsLinkId) {
    var unchanged = w.links.some(function(x){ return x.id === wsLinkId && x.title === title && x.url === v.url.slice(0, 500); });
    if (unchanged) { closeWsLinkModal(); return; }                      // nothing changed: no save, no notification
    w.links.forEach(function(x){ if (x.id === wsLinkId) { x.title = title; x.url = v.url.slice(0, 500); } });
  }
  else {
    if (w.links.length >= 100) { err.textContent = 'A workspace holds up to 100 links.'; return; }
    w.links.push({ id:wsNewId(), title:title, url:v.url.slice(0, 500) });
  }
  wsOpen[w.id] = true; favSave(); closeWsLinkModal(); renderWorkspaces(); toast('Link saved', '🔗');
}
document.getElementById('ws-link-cancel').addEventListener('click', closeWsLinkModal);
document.getElementById('ws-link-save').addEventListener('click', saveWsLink);
document.getElementById('ws-link-modal').addEventListener('click', function(e){ if (e.target === this) closeWsLinkModal(); });
['ws-link-name', 'ws-link-url'].forEach(function(id){
  document.getElementById(id).addEventListener('keydown', function(e){
    if (e.key === 'Enter') { e.preventDefault(); saveWsLink(); } else if (e.key === 'Escape') closeWsLinkModal();
  });
});
document.getElementById('ws-new-btn').addEventListener('click', function(){ openWsNameModal(null); });
document.getElementById('ws-name-cancel').addEventListener('click', closeWsNameModal);
document.getElementById('ws-name-save').addEventListener('click', saveWsName);
document.getElementById('ws-name-modal').addEventListener('click', function(e){ if (e.target === this) closeWsNameModal(); });
document.getElementById('ws-name-input').addEventListener('keydown', function(e){
  if (e.key === 'Enter') { e.preventDefault(); saveWsName(); } else if (e.key === 'Escape') closeWsNameModal();
});
// tool cards inside workspaces: same click / keyboard behaviour as everywhere else
document.getElementById('ws-list').addEventListener('click', function(e){
  if (e.target.closest('button') || e.target.closest('a')) return;
  var c = e.target.closest('.fcard[data-url]'); if (!c) return;
  window.open(c.getAttribute('data-url'), '_blank', 'noopener,noreferrer');
});
document.getElementById('ws-list').addEventListener('keydown', function(e){
  if (e.key !== 'Enter' || e.target.closest('button') || e.target.closest('a')) return;
  var c = e.target.closest('.fcard[data-url]'); if (!c) return;
  window.open(c.getAttribute('data-url'), '_blank', 'noopener,noreferrer');
});

// card click / keyboard — same behaviour as the public page
document.getElementById('favs-list').addEventListener('click', function(e){
  if (e.target.closest('button') || e.target.closest('a')) return;
  var c = e.target.closest('.fcard[data-url]'); if (!c) return;
  window.open(c.getAttribute('data-url'), '_blank', 'noopener,noreferrer');
});
document.getElementById('favs-list').addEventListener('keydown', function(e){
  if (e.key !== 'Enter' || e.target.closest('button') || e.target.closest('a')) return;
  var c = e.target.closest('.fcard[data-url]'); if (!c) return;
  window.open(c.getAttribute('data-url'), '_blank', 'noopener,noreferrer');
});
(function(){
  var fs = document.getElementById('favs-search');
  function go(v){ favsSearchQ = v; renderFavourites(); }
  fs.addEventListener('input',  function(){ go(this.value); });
  fs.addEventListener('search', function(){ go(this.value); });
  fs.addEventListener('keydown', function(e){ if (e.key === 'Escape' && this.value) { this.value = ''; go(''); } });
})();

// ── add-tools picker ──
function renderFavPicker() {
  var list = document.getElementById('fav-add-list');
  var tools = (S.toolsData && S.toolsData.tools) || [];
  var catMap = {}; ((S.toolsData && S.toolsData.categories) || []).forEach(function(c){ catMap[c.id] = c; });
  var rows = [];
  tools.forEach(function(t, i){
    var sc = favAddQ ? toolSearchScore(t, favAddQ, catMap) : 1;
    if (sc > 0) rows.push({ t:t, s:sc, i:i });
  });
  if (favAddQ) rows.sort(byScoreThenName);
  var pwSort = favPickWs ? wsFind(favPickWs) : null, nAdded = 0;
  function azName(a, b) { return String(a.t.name || '').localeCompare(String(b.t.name || ''), undefined, { sensitivity:'base' }); }
  if (pwSort) {                                   // workspace picker: already-added tools on top (A–Z), then the rest (A–Z, or by relevance while searching)
    var added = [], rest = [];
    rows.forEach(function(r){ (wsHas(pwSort, r.t) ? added : rest).push(r); });
    added.sort(azName); if (!favAddQ) rest.sort(azName);
    nAdded = added.length; rows = added.concat(rest);
  }
  list.innerHTML = '';
  if (!rows.length) { list.innerHTML = '<div class="empty-state" style="padding:24px 10px;"><div>No tools found</div></div>'; return; }
  var frag = document.createDocumentFragment();
  function sep(txt) { var d = document.createElement('div'); d.className = 'fav-pick-sep'; d.textContent = txt; frag.appendChild(d); }
  rows.forEach(function(r, idx){
    var t = r.t;
    if (pwSort && nAdded && idx === 0) sep('Already in this workspace (' + nAdded + ')');
    if (pwSort && nAdded && idx === nAdded && rows.length > nAdded) sep(favAddQ ? 'Other matches' : 'All tools A–Z');
    var lbl = document.createElement('label'); lbl.className = 'fav-pick-row';
    var cb = document.createElement('input'); cb.type = 'checkbox';
    var pw = favPickWs ? wsFind(favPickWs) : null;
    cb.checked = pw ? wsHas(pw, t) : favIndex(t) !== -1;
    cb.addEventListener('change', function(){
      if (pw) { cb.checked = wsToggleTool(pw, t); }
      else { var on = favToggle(t); cb.checked = on; renderTools(toolsSearchQ); }
    });
    var nm = document.createElement('span'); nm.className = 'fav-pick-name'; nm.textContent = t.name || '';
    var hs = document.createElement('span'); hs.className = 'fav-pick-host'; hs.textContent = toolHost(t.url);
    lbl.appendChild(cb); lbl.appendChild(nm); lbl.appendChild(hs);
    frag.appendChild(lbl);
  });
  list.appendChild(frag);
}
function openFavPicker() {
  if (!S.toolsData) { toast('Data is still loading', '⏳'); return; }
  var pwo = favPickWs ? wsFind(favPickWs) : null;
  if (favPickWs && !pwo) favPickWs = null;
  document.getElementById('fav-add-title').textContent = pwo ? '🗂 Add to “' + pwo.name + '”' : '⭐ Add to My Favourites';
  favAddQ = ''; document.getElementById('fav-add-search').value = '';
  renderFavPicker();
  document.getElementById('fav-add-modal').classList.remove('hidden');
  setTimeout(function(){ document.getElementById('fav-add-search').focus(); }, 60);
}
function closeFavPicker() { document.getElementById('fav-add-modal').classList.add('hidden'); favPickWs = null; renderFavourites(); }
document.getElementById('fav-add-btn').addEventListener('click', function(){ favPickWs = null; openFavPicker(); });
// Pinned "My Favourites" workspace: collapse / expand like the other workspaces
(function(){
  var box = document.getElementById('ws-fav-box'), tg = document.getElementById('ws-fav-toggle'), body = document.getElementById('ws-fav-body');
  if (!box || !tg || !body) return;
  tg.addEventListener('click', function(){
    var now = !box.classList.contains('open');
    box.classList.toggle('open', now); tg.setAttribute('aria-expanded', now ? 'true' : 'false'); body.hidden = !now;
  });
})();
document.getElementById('fav-add-done').addEventListener('click', closeFavPicker);
document.getElementById('fav-add-x').addEventListener('click', closeFavPicker);
document.getElementById('fav-add-modal').addEventListener('click', function(e){ if (e.target === this) closeFavPicker(); });
(function(){
  var ps = document.getElementById('fav-add-search'), raf = 0;
  function go(v){ favAddQ = v; if (raf) return; raf = requestAnimationFrame(function(){ raf = 0; renderFavPicker(); }); }
  ps.addEventListener('input',  function(){ go(this.value); });
  ps.addEventListener('search', function(){ go(this.value); });
})();

// ── backup / restore (browser storage is per-device) ──
function favIoMsg(t, bad) { var m = document.getElementById('fav-io-msg'); m.textContent = t; m.style.color = bad ? '#f87171' : 'var(--mute)'; }
document.getElementById('fav-io-btn').addEventListener('click', function(){
  document.getElementById('fav-io-text').value = JSON.stringify(favPayload(), null, 1);
  favIoMsg(favs.length + ' favourite(s) and ' + workspaces.length + ' workspace(s) in this browser.');
  document.getElementById('fav-io-modal').classList.remove('hidden');
});
function closeFavIo() { document.getElementById('fav-io-modal').classList.add('hidden'); }
document.getElementById('fav-io-close').addEventListener('click', closeFavIo);
document.getElementById('fav-io-modal').addEventListener('click', function(e){ if (e.target === this) closeFavIo(); });
document.getElementById('fav-io-copy').addEventListener('click', function(){
  var ta = document.getElementById('fav-io-text');
  ta.value = JSON.stringify(favPayload(), null, 1);
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(ta.value).then(function(){ favIoMsg('Copied.'); }, function(){ ta.select(); favIoMsg('Select all and copy manually.', true); });
  } else { ta.select(); favIoMsg('Select all and copy manually.', true); }
});
document.getElementById('fav-io-import').addEventListener('click', function(){
  var raw = document.getElementById('fav-io-text').value;
  if (raw.length > 400000) { favIoMsg('That is too large to be a favourites backup.', true); return; }
  var data;
  try { data = JSON.parse(raw); } catch (e) { favIoMsg('Not valid JSON.', true); return; }
  var arr = Array.isArray(data) ? data : (data && data.favourites);
  var clean = favClean(arr);
  var cleanWs = (data && !Array.isArray(data)) ? wsClean(data.workspaces) : [];
  if (!clean.length && !cleanWs.length) { favIoMsg('No valid favourites or workspaces found in that text.', true); return; }
  var before = favs.length, wsBefore = workspaces.length;
  favs = favClean(favs.concat(clean));
  cleanWs.forEach(function(iw){                       // merge by name: union the tools, otherwise add as a new workspace
    var ex = null; workspaces.forEach(function(w){ if (w.name.toLowerCase() === iw.name.toLowerCase()) ex = w; });
    if (ex) { ex.tools = favClean(ex.tools.concat(iw.tools)).slice(0, 500); var have = Object.create(null); ex.links.forEach(function(l){ have[l.url] = true; }); iw.links.forEach(function(l){ if (!have[l.url] && ex.links.length < 100) ex.links.push(l); }); }
    else if (workspaces.length < 50) workspaces.push({ id:wsNewId(), name:iw.name, tools:iw.tools, links:iw.links });
  });
  favSave(); updateTabCounts(); renderFavourites(); renderTools(toolsSearchQ);
  favIoMsg('Imported — ' + (favs.length - before) + ' new favourite(s) (' + favs.length + ' total), ' + (workspaces.length - wsBefore) + ' new workspace(s).');
});

// ── Category philosophy hint: shown on hover (desktop) / tap (mobile) of any category chip ──
(function(){
  var hint = document.createElement('div');
  hint.id = 'cat-hint'; hint.setAttribute('role', 'status'); hint.setAttribute('aria-live', 'polite');
  document.body.appendChild(hint);
  var timer;
  function hide() { hint.classList.remove('show'); }
  function show(chip) {
    var inp = chip.querySelector('input');
    if (!inp || !S.toolsData) return;
    var cat = (S.toolsData.categories || []).find(function(c){ return c.id === inp.value; });
    if (!cat) return;                                  // e.g. the "Mark as New" chips
    hint.innerHTML = '';
    var b = document.createElement('b'); b.textContent = (cat.icon || '') + ' ' + (cat.label || cat.id);
    var d = document.createElement('span');
    var ph = getPhil(cat);
    d.textContent = cat.description ? cat.description : (ph && ph.summary ? ph.summary : 'No philosophy written yet — add one from the Categories tab (✎).');
    hint.appendChild(b); hint.appendChild(d);
    hint.classList.add('show');
    clearTimeout(timer); timer = setTimeout(hide, 6000);
  }
  document.addEventListener('mouseover', function(e){ var c = e.target.closest && e.target.closest('.cat-check'); if (c) show(c); });
  document.addEventListener('mouseout',  function(e){ var c = e.target.closest && e.target.closest('.cat-check'); if (c) { clearTimeout(timer); timer = setTimeout(hide, 250); } });
  document.addEventListener('click',     function(e){ var c = e.target.closest && e.target.closest('.cat-check'); if (c) show(c); else hide(); });
})();

// ═══════════════════════════════════════════════════════
// ── HISTORY TAB ──
// ═══════════════════════════════════════════════════════
var historyLoaded    = false;
var deployPollTimer  = null;        // auto-refresh timer while a deploy is in progress
var DEPLOY_POLL_MS   = 18000;       // poll every 18 s while building; stops once settled

function startDeployPolling() {
  if (deployPollTimer) return;      // already running
  deployPollTimer = setInterval(function() {
    if (S.activeTab !== 'history') { stopDeployPolling(); return; }
    historyLoaded = false;
    fetchHistory(true);
  }, DEPLOY_POLL_MS);
}

function stopDeployPolling() {
  if (deployPollTimer) { clearInterval(deployPollTimer); deployPollTimer = null; }
}

// A message GitHub writes itself when files are dragged into its web UI ("Add files via upload", "Update app.js"…)
var histFiles = Object.create(null);          // sha -> [{ f, s }] changed files (cached)
function histIsGeneric(m) { return /via upload$/i.test(m) || /^(update|create|delete) [\w./-]+\.\w+$/i.test(m); }
function histEnrich(commits) {
  var todo = commits.filter(function(c){ var m = c.commit && c.commit.message ? c.commit.message.split('\n')[0] : ''; return c.sha && histIsGeneric(m) && !histFiles[c.sha]; }).slice(0, 12);
  return Promise.all(todo.map(function(c){
    return fetch('https://api.github.com/repos/'+GH.owner+'/'+GH.repo+'/commits/'+encodeURIComponent(c.sha), { headers:apiHeaders() })
      .then(function(r){ return r.ok ? r.json() : null; })
      .then(function(d){ if (d && Array.isArray(d.files)) histFiles[c.sha] = d.files.slice(0, 200).map(function(x){ return { f:String(x.filename || '').slice(0, 120), s:String(x.status || '') }; }); })
      .catch(function(){});
  }));
}
function histHeadline(msg, files) {
  if (!files || !files.length || !histIsGeneric(msg)) return { title:msg, sub:'' };
  var st = {}; files.forEach(function(x){ st[x.s] = 1; });
  var verb = (st.added && !st.modified && !st.removed && !st.renamed) ? 'Added' : (st.removed && !st.added && !st.modified && !st.renamed) ? 'Removed' : 'Updated';
  var names = files.map(function(x){ return x.f; });
  var shown = names.slice(0, 3).join(', ');
  return { title: verb + (names.length > 3 ? ' ' + names.length + ' files: ' + shown + ' +' + (names.length - 3) + ' more' : ': ' + shown), sub:msg };
}

// ── Lines-of-code counter (Home tab): every code file in the repo, refreshed automatically ──
// Counts EVERY text file in the repo (html/css/js, the .json data files the admin panel edits, docs, config…).
// Only known binary formats / lockfiles are skipped by name; anything else that turns out to be binary (NUL byte) is skipped by content.
var LOC_SKIP = /\.(png|jpe?g|gif|webp|avif|bmp|ico|icns|tiff?|psd|svg|woff2?|ttf|otf|eot|pdf|zip|gz|tgz|bz2|7z|rar|mp3|mp4|m4a|wav|ogg|webm|mov|avi|mkv|wasm|bin|exe|dll|so|dylib|class|jar|map)$/i, LOC_LOCK = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|composer\.lock)$/i, LOC_CACHE_KEY = 'mr_loc_cache_v1', LOC_LAST_KEY = 'mr_loc_last_v1';
var loc = { busy:false, again:false, total:null, shown:0, anim:0 };
function locBlobLines(b64) {                      // -1 = binary file (not counted)
  var bin = atob(String(b64 || '').replace(/\s/g, '')), n = 0;
  for (var i = 0; i < bin.length; i++) { var cc = bin.charCodeAt(i); if (cc === 0) return -1; if (cc === 10) n++; }
  if (bin.length && bin.charCodeAt(bin.length - 1) !== 10) n++;
  return n;
}
function locLoadCache() {
  try { var o = JSON.parse(localStorage.getItem(LOC_CACHE_KEY) || '{}'), out = Object.create(null);
    if (o && typeof o === 'object') Object.keys(o).forEach(function(k){ if (/^[0-9a-f]{40}$/.test(k) && typeof o[k] === 'number' && o[k] >= -1 && o[k] < 1e7) out[k] = o[k]; });
    return out; } catch (e) { return Object.create(null); }
}
function locRender(total, files, prevTotal, partial) {
  var numEl = document.getElementById('loc-num'), subEl = document.getElementById('loc-sub'), list = document.getElementById('loc-files');
  if (!numEl) return;
  var from = loc.shown, t0 = performance.now(), reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  cancelAnimationFrame(loc.anim);
  function step(now) {
    var k = reduce ? 1 : Math.min(1, (now - t0) / 700), v = Math.round(from + (total - from) * (1 - Math.pow(1 - k, 3)));
    numEl.textContent = v.toLocaleString(); loc.shown = v;
    if (k < 1) loc.anim = requestAnimationFrame(step);
  }
  loc.anim = requestAnimationFrame(step);
  var d = prevTotal == null ? 0 : total - prevTotal;
  subEl.className = 'loc-sub' + (d > 0 ? ' up' : '');
  subEl.textContent = 'across ' + files.length + ' file' + (files.length === 1 ? '' : 's') + (d ? ' · ' + (d > 0 ? '+' : '\u2212') + Math.abs(d).toLocaleString() + ' since last time' : '') + (partial ? ' · some files could not be read' : '');
  list.innerHTML = '';
  files.slice().sort(function(a, b){ return b.n - a.n; }).forEach(function(f){
    var r = document.createElement('div'); r.className = 'loc-row';
    var a = document.createElement('span'); a.textContent = f.path; a.title = f.path;
    var b = document.createElement('span'); b.textContent = f.n.toLocaleString();
    r.appendChild(a); r.appendChild(b); list.appendChild(r);
  });
}
function locRefresh() {
  if (!S.token) return;
  if (loc.busy) { loc.again = true; return; }
  loc.busy = true;
  var base = 'https://api.github.com/repos/' + GH.owner + '/' + GH.repo, cache = locLoadCache(), fresh = Object.create(null), partial = false;
  fetch(base + '/git/trees/' + encodeURIComponent(GH.branch) + '?recursive=1', { headers:apiHeaders(), cache:'no-store' })
    .then(function(r){ if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(function(t){
      if (t.truncated) partial = true;               // GitHub cut the listing (huge repo): say so instead of silently under-counting
      var files = (t.tree || []).filter(function(x){
        return x.type === 'blob' && !LOC_SKIP.test(x.path) && !LOC_LOCK.test(x.path) && !/(^|\/)(node_modules|\.git)\//.test(x.path) && !/\.min\.(js|css)$/i.test(x.path) && (x.size || 0) < 3000000 && /^[0-9a-f]{40}$/.test(x.sha);
      });
      return Promise.all(files.map(function(f){
        if (cache[f.sha] != null) { fresh[f.sha] = cache[f.sha]; return cache[f.sha] < 0 ? null : { path:f.path, n:cache[f.sha] }; }
        return fetch(base + '/git/blobs/' + f.sha, { headers:apiHeaders() })
          .then(function(r){ if (!r.ok) throw new Error(r.status); return r.json(); })
          .then(function(b){ var n = locBlobLines(b.content); fresh[f.sha] = n; return n < 0 ? null : { path:f.path, n:n }; })
          .catch(function(){ partial = true; return null; });
      }));
    })
    .then(function(res){
      var files = res.filter(Boolean), total = files.reduce(function(a, f){ return a + f.n; }, 0);
      var prev = loc.total;
      if (prev == null) { try { var l = parseInt(localStorage.getItem(LOC_LAST_KEY), 10); if (l >= 0) prev = l; } catch (e) {} }
      locRender(total, files, prev, partial);
      loc.total = total;
      try { if (!partial) localStorage.setItem(LOC_LAST_KEY, String(total)); localStorage.setItem(LOC_CACHE_KEY, JSON.stringify(fresh)); } catch (e) {}
    })
    .catch(function(){ var s = document.getElementById('loc-sub'); if (s && loc.total == null) s.textContent = 'Could not count lines right now.'; })
    .then(function(){ loc.busy = false; if (loc.again) { loc.again = false; locRefresh(); } });
}

// ── Live deploy watcher: no manual refresh needed ──
var PENDING_MAX_MS = 150000;     // how long a freshly pushed commit may show as "Deploying" before GitHub lists its build
var live = { head:null, status:null, eff:null, timer:0, busy:false, deployedFor:null, failedFor:null, own:null, pendingFor:null, pendingAt:0 };
function deployEffStatus(st, bc, head) {          // push -> build gap counts as Deploying; used by the live watcher AND the History tab
  if (st === 'built' && bc && head && bc !== head && live.pendingFor === head && (Date.now() - live.pendingAt) < PENDING_MAX_MS) return 'building';
  return st;
}
function setDeployBadge(status) {
  setHistDot(status === 'built' ? 'live' : (status === 'building' || status === 'queued') ? 'building' : status === 'errored' ? 'failed' : '');
  var badge = document.getElementById('deploy-status-badge'); if (!badge) return;
  if (badge._st === status) { pulseAll(); return; }          // unchanged: leave the running pulse alone
  badge._st = status;
  if (status === 'built') {
    badge.innerHTML = '<span class="badge-dot" style="background:#10b981;box-shadow:0 0 5px #10b981;"></span> Live';
    badge.className = 'deploy-badge live'; badge.style.display = 'inline-flex';
  } else if (status === 'building' || status === 'queued') {
    badge.innerHTML = '<span class="badge-dot deploy-dot-pulse" style="background:#f59e0b;"></span> Deploying…';
    badge.className = 'deploy-badge building'; badge.style.display = 'inline-flex';
  } else if (status === 'errored') {
    badge.innerHTML = '<span class="badge-dot" style="background:#ef4444;"></span> Deploy Failed';
    badge.className = 'deploy-badge failed'; badge.style.display = 'inline-flex';
  } else { badge.style.display = 'none'; }
  pulseAll();
}
function startPulse(el) {
  if (!el || el._pulse || !el.animate) return;
  try {
    el._pulse = el.animate([{ opacity:1 }, { opacity:.25 }, { opacity:1 }], { duration:1200, iterations:Infinity, easing:'ease-in-out' });
    el.classList.add('pulse-js');                      // switches the CSS fallback animation off
  } catch (e) { el._pulse = null; }
}
function stopPulse(el) { if (el && el._pulse) { try { el._pulse.cancel(); } catch (e) {} el._pulse = null; el.classList.remove('pulse-js'); } }
function pulseAll() { Array.prototype.forEach.call(document.querySelectorAll('.deploy-dot-pulse, .tab-dot.building'), startPulse); }
var histDotState = '';
function setHistDot(state) {                       // '', 'building' (yellow), 'live' (green), 'failed' (red)
  var d = document.getElementById('hist-dot'); if (!d) return;
  if (d._init && histDotState === state) { if (state === 'building') startPulse(d); return; }   // same state: never restart the blink
  d._init = true;
  histDotState = state;
  stopPulse(d);
  d.className = 'tab-dot' + (state ? ' ' + state : '');
  if (state === 'building') startPulse(d);
  d.title = state === 'building' ? 'Deploying…' : state === 'live' ? 'Deployed' : state === 'failed' ? 'Deploy failed' : '';
}
function liveSchedule(ms) { clearTimeout(live.timer); live.timer = setTimeout(liveCheck, ms); }
function liveOwn(sha) { live.own = sha || null; liveSchedule(2500); }     // called after our own commit so the check runs right away
function liveReloadPreview() {
  var f = document.getElementById('site-preview-frame'), src = f && f.getAttribute('src');
  if (src) { try { f.src = src; } catch (e) {} }
}
function liveCheck() {
  if (!S.token) { liveSchedule(1500); return; }          // not signed in yet: cheap local re-check, no network
  if (document.hidden || live.busy) { liveSchedule(15000); return; }
  live.busy = true;
  Promise.all([
    fetch('https://api.github.com/repos/'+GH.owner+'/'+GH.repo+'/commits?per_page=1', { headers:apiHeaders(), cache:'no-store' }).then(function(r){ return r.ok ? r.json() : null; }).catch(function(){ return null; }),
    apiGetPagesDeployments()
  ]).then(function(res){
    var head = res[0] && res[0][0] && res[0][0].sha || null;
    var b = res[1] && res[1][0] || null, st = b ? b.status : null;
    var bc = b ? (typeof b.commit === 'string' ? b.commit : (b.commit && b.commit.sha) || null) : null;
    if (!head) return;
    var wasBuilding = live.status === 'building' || live.status === 'queued';
    var first = live.head === null;
    var headChanged = !first && head !== live.head;
    if (headChanged) { live.pendingFor = head; live.pendingAt = Date.now(); }
    // Between the push and the moment GitHub lists the new build, the newest build is still the OLD commit's "built".
    // Show that gap as Deploying (yellow) too — but never for longer than PENDING_MAX_MS.
    var eff = deployEffStatus(st, bc, head);
    setDeployBadge(eff);
    var statusChanged = !first && st !== live.status;
    var deployed = st === 'built' && (bc ? (bc === head && live.deployedFor !== bc) : wasBuilding);
    var failed = st === 'errored' && bc === head && live.failedFor !== bc;
    if (first) { if (st === 'built' && bc) live.deployedFor = bc; if (st === 'errored') live.failedFor = bc; locRefresh(); }
    else {
      if (headChanged && head !== live.own && !deployed) toast('New update detected', '🔄');
      if (deployed) { live.deployedFor = bc || head; toast('Deployed — live now', '🚀'); liveReloadPreview(); }
      else if (failed) { live.failedFor = bc; toast('Deploy failed — check History', '⚠️'); }
      if (headChanged || deployed || failed) locRefresh();
      if (headChanged || deployed || failed || statusChanged) { historyLoaded = false; if (S.activeTab === 'history') fetchHistory(true); }
    }
    live.head = head; live.status = st; live.eff = eff;
  }).catch(function(){}).then(function(){
    live.busy = false;
    liveSchedule(live.eff === 'building' || live.eff === 'queued' ? 4000 : 10000);
  });
}
// iOS freezes timers in background tabs: re-check the moment the page is visible / focused / back online
document.addEventListener('visibilitychange', function(){ if (!document.hidden) liveSchedule(300); });
window.addEventListener('focus', function(){ liveSchedule(300); });
window.addEventListener('pageshow', function(){ liveSchedule(300); });
window.addEventListener('online', function(){ liveSchedule(300); });
liveSchedule(4000);

function apiGetCommits() {
  return fetch('https://api.github.com/repos/'+GH.owner+'/'+GH.repo+'/commits?per_page=20',{
    headers:apiHeaders(), cache:'no-store'
  }).then(function(r){ if(!r.ok) throw new Error(r.status); return r.json(); });
}

function apiGetPagesDeployments() {
  // /pages/builds is the stable GitHub Pages API — returns status:"built"|"building"|"errored"
  // and commit.sha for reliable SHA matching against commit history
  return fetch('https://api.github.com/repos/'+GH.owner+'/'+GH.repo+'/pages/builds?per_page=10',{
    headers:apiHeaders(), cache:'no-store'
  }).then(function(r){ return r.ok ? r.json() : null; })
    .catch(function(){ return null; });
}

function fetchHistory(silent) {
  if (historyLoaded) return;
  var loading = document.getElementById('history-loading');
  var list    = document.getElementById('history-list');
  if (!silent) { loading.classList.remove('hidden'); list.classList.add('hidden'); }
  if (!S.token) {
    list.innerHTML='<div class="empty-state"><div>Sign in first.</div></div>';
    loading.classList.add('hidden'); list.classList.remove('hidden');
    return;
  }

  Promise.all([apiGetCommits(), apiGetPagesDeployments()])
    .then(function(results){ return histEnrich(results[0] || []).then(function(){ return results; }); })
    .then(function(results){
      var commits     = results[0] || [];
      var deployments = results[1];
      historyLoaded = true;
      loading.classList.add('hidden');
      list.classList.remove('hidden');
      list.innerHTML = '';

      if (!commits.length) {
        list.innerHTML='<div class="empty-state"><div class="empty-icon">📋</div><div>No commits found</div></div>';
        return;
      }

      // ── Deploy status: use latest build directly (no SHA matching) ──────────
      // /pages/builds returns build.commit as a plain SHA string, not an object,
      // so build.commit.sha was always undefined. Also, pages builds fire on ANY
      // push to main, not just tools.json — SHAs almost never matched anyway.
      // Fix: read latestBuild status directly for the badge; compare timestamps
      // for per-commit dots (100 % reliable regardless of which file triggered it).
      var latestBuild       = (deployments && Array.isArray(deployments) && deployments.length) ? deployments[0] : null;
      var latestBuildStatus = latestBuild ? latestBuild.status : null;
      // updated_at = when the build finished; created_at = when it started
      var latestBuildTime   = latestBuild ? (latestBuild.updated_at || latestBuild.created_at || null) : null;

      var lbc = latestBuild ? (typeof latestBuild.commit === 'string' ? latestBuild.commit : (latestBuild.commit && latestBuild.commit.sha) || null) : null;
      setDeployBadge(deployEffStatus(latestBuildStatus, lbc, commits[0] && commits[0].sha));

      // ── Auto-poll while a build is in progress, stop once settled ──────────
      if (latestBuildStatus === 'building' || latestBuildStatus === 'queued') {
        startDeployPolling();
      } else {
        stopDeployPolling();
      }

      commits.forEach(function(c, idx){
        var item = document.createElement('div');
        item.className = 'history-item glass';
        var sha    = (c.sha||'').slice(0,7);
        var fullSha= c.sha||'';
        var msg    = c.commit&&c.commit.message ? c.commit.message.split('\n')[0] : '';
        var hl = histHeadline(msg, histFiles[c.sha]);
        var author = c.commit&&c.commit.author ? c.commit.author.name : '';
        // DD/MM/YY HH:MM format
        var date = '';
        try {
          var d = new Date(c.commit.author.date);
          var dd  = String(d.getDate()).padStart(2,'0');
          var mm  = String(d.getMonth()+1).padStart(2,'0');
          var yy  = String(d.getFullYear()).slice(2);
          var hh  = String(d.getHours()).padStart(2,'0');
          var min = String(d.getMinutes()).padStart(2,'0');
          date = dd+'/'+mm+'/'+yy+' '+hh+':'+min;
        } catch(e){}

        // ── Per-commit deploy dot: time-based comparison ─────────────────────
        // Compare when the commit was authored vs when the latest Pages build finished.
        var commitDate = null;
        try { commitDate = c.commit && c.commit.author ? new Date(c.commit.author.date) : null; } catch(e){}
        var buildDate  = latestBuildTime ? new Date(latestBuildTime) : null;

        var depStatus;
        if (latestBuildStatus === 'built' && buildDate && commitDate) {
          // Commits authored at or before the finished build → deployed
          depStatus = commitDate <= buildDate ? 'live' : 'old';
        } else if ((latestBuildStatus === 'building' || latestBuildStatus === 'queued') && idx === 0) {
          depStatus = 'building';
        } else if (latestBuildStatus === 'errored' && idx === 0) {
          depStatus = 'failed';
        } else if (latestBuildStatus === 'built') {
          // Build exists but no timestamp available — assume most recent is live
          depStatus = idx === 0 ? 'live' : 'old';
        } else {
          depStatus = 'old';
        }

        var dotColor  = depStatus === 'live'     ? '#10b981'
                      : depStatus === 'building' ? '#f59e0b'
                      : depStatus === 'failed'   ? '#ef4444'
                      : '#6b7280';
        var dotTitle  = depStatus === 'live'     ? 'Deployed to GitHub Pages'
                      : depStatus === 'building' ? 'Deploying…'
                      : depStatus === 'failed'   ? 'Deploy failed'
                      : idx === 0 ? 'Awaiting deploy'
                      : 'Older commit';

        // Build deploy label — "Deployed" on commit rows, "Live" only on the header badge
        var deployLabel = '';
        if (depStatus === 'building') {
          deployLabel = '<span class="history-deploy-label building">⏳ Deploying…</span>';
        } else if (depStatus === 'live') {
          deployLabel = '<span class="history-deploy-label live">✓ Deployed</span>';
        } else if (depStatus === 'failed') {
          deployLabel = '<span class="history-deploy-label failed">✗ Failed</span>';
        }

        item.innerHTML =
          '<div class="deploy-dot'+(depStatus==='building'?' deploy-dot-pulse':'')+'" title="'+dotTitle+'" style="width:8px;height:8px;border-radius:50%;background:'+dotColor+';flex-shrink:0;margin-top:6px;'+(depStatus==='live'?'box-shadow:0 0 6px '+dotColor+';':'')+'"></div>'+
          '<a href="'+safeHref(c.html_url||'#')+'" target="_blank" rel="noopener noreferrer" class="history-sha">'+esc(sha)+'</a>'+
          '<div style="flex:1;min-width:0;">'+
            '<div class="history-msg">'+esc(hl.title)+'</div>'+
            (hl.sub ? '<div class="history-meta" style="opacity:.7;">GitHub message: '+esc(hl.sub)+'</div>' : '')+
            '<div class="history-meta">'+
              '<span class="history-author">'+esc(author)+'</span>'+
              '&nbsp;·&nbsp;'+esc(date)+
              (deployLabel ? '&nbsp;·&nbsp;'+deployLabel : '')+
            '</div>'+
          '</div>';
        list.appendChild(item);
      });
      pulseAll();
    })
    .catch(function(e){
      loading.classList.add('hidden'); list.classList.remove('hidden');
      list.innerHTML='<div class="empty-state"><div class="empty-icon">⚠️</div><div>Failed: '+esc(e.message)+'</div></div>';
    });
}

// ═══════════════════════════════════════════════════════
// ── STATS TAB ──
// ═══════════════════════════════════════════════════════
function renderStats() {
  var el = document.getElementById('stats-content');
  if (!el) return;
  if (!S.toolsData) {
    el.innerHTML='<div class="empty-state"><div class="empty-icon">⏳</div><div>Loading data…</div></div>';
    loadData().then(function(){ renderStats(); });
    return;
  }
  // Everything below is derived from the live in-memory lists on every call.
  var tools = S.toolsData.tools || [];
  var cats  = S.toolsData.categories || [];
  var pending = (S.pendingData&&S.pendingData.pending) ? S.pendingData.pending.filter(function(i){return i.status==='pending';}).length : 0;
  var catCounts = Object.create(null);
  cats.forEach(function(c){ catCounts[c.id]=0; });
  var uncategorised = 0, newCount = 0, now = new Date();
  tools.forEach(function(t){
    var seen = Object.create(null), hit = false;
    toolCatIds(t).forEach(function(cid){
      if (seen[cid] || !(cid in catCounts)) return;   // ignore duplicates and ids of deleted categories
      seen[cid] = true; catCounts[cid]++; hit = true;
    });
    if (!hit) uncategorised++;
    if (t.newUntil && new Date(t.newUntil) > now) newCount++;
  });
  var emptyCats = cats.filter(function(c){ return !catCounts[c.id]; }).length;
  var rows = cats.map(function(c, i){ return { cat:c, count:catCounts[c.id]||0, i:i }; })
                  .sort(function(a,b){ return (b.count-a.count) || (a.i-b.i); });
  var maxC = Math.max(uncategorised, rows.length ? rows[0].count : 0) || 1;
  var recent = tools.slice(-6).reverse();

  var html =
    '<div class="stats-grid">' +
      '<div class="stat-card"><div class="stat-card-num">'+tools.length+'</div><div class="stat-card-label">Total Tools</div></div>' +
      '<div class="stat-card"><div class="stat-card-num">'+cats.length+'</div><div class="stat-card-label">Categories</div></div>' +
      '<div class="stat-card"><div class="stat-card-num">'+pending+'</div><div class="stat-card-label">Pending</div></div>' +
      '<div class="stat-card"><div class="stat-card-num">'+newCount+'</div><div class="stat-card-label">Tagged New</div></div>' +
      '<div class="stat-card"><div class="stat-card-num">'+emptyCats+'</div><div class="stat-card-label">Empty Categories</div></div>' +
      '<div class="stat-card'+(uncategorised?' warn':'')+'"><div class="stat-card-num">'+uncategorised+'</div><div class="stat-card-label">Uncategorised</div></div>' +
    '</div>' +
    '<h2 style="margin-bottom:12px;font-size:.88rem;color:#c1cbd7;">Tools per Category</h2>' +
    '<div class="bar-chart">';

  if (uncategorised) {
    html+='<div class="bar-row"><div class="bar-label" title="Tools with no valid category — hidden on the public site">⚠&nbsp;Uncategorised</div>'+
      '<div class="bar-track"><div class="bar-fill warn-bar" style="width:0%;" data-pct="'+Math.round((uncategorised/maxC)*100)+'"></div></div>'+
      '<div class="bar-count">'+uncategorised+'</div></div>';
  }
  rows.forEach(function(r){
    var cat=r.cat, count=r.count, pct=Math.round((count/maxC)*100);
    html+='<div class="bar-row"><div class="bar-label" title="'+esc(cat.label)+'">'+esc(cat.icon||'')+'&nbsp;'+esc(cat.short||cat.label)+'</div>'+
      '<div class="bar-track"><div class="bar-fill" style="width:0%;background:'+safeColor(cat.color||'#3b719f')+'" data-pct="'+pct+'"></div></div>'+
      '<div class="bar-count">'+count+'</div></div>';
  });

  html+='</div><h2 style="margin:20px 0 12px;font-size:.88rem;color:#c1cbd7;">Recently Added</h2><div class="recent-tools-grid">';
  recent.forEach(function(t){
    var first = toolCatIds(t)[0];
    var cat=(cats.find(function(c){return c.id===first;})||{});
    html+='<div class="recent-tool-card glass"><div class="recent-tool-name">'+esc(t.name)+'</div>'+
      '<div class="recent-tool-cat">'+esc(cat.icon||'')+'&nbsp;'+esc(cat.short||cat.label||'Uncategorised')+'</div></div>';
  });
  html+='</div>';
  html+='<div class="stats-foot">A tool in several categories is counted once in each, so bar totals can exceed Total Tools. ' +
    (S.loadedAt ? 'Loaded from GitHub at '+esc(S.loadedAt.toLocaleTimeString())+'; ' : '') + 'edits you make here update these numbers instantly.</div>';
  el.innerHTML=html;
  requestAnimationFrame(function(){ requestAnimationFrame(function(){
    el.querySelectorAll('.bar-fill').forEach(function(b){
      b.style.transition='width .8s cubic-bezier(.22,.68,0,1.2)'; b.style.width=b.getAttribute('data-pct')+'%';
    });
  }); });
}

// ═══════════════════════════════════════════════════════
// LOGIN
// ═══════════════════════════════════════════════════════
function doLogin() {
  if (checkLockout()) return;
  var pat = document.getElementById('pat-input').value.trim();
  var errEl = document.getElementById('login-err');
  var btn = document.getElementById('login-btn');

  pat = pat.replace(/[\x00-\x1F\x7F]/g,'');
  if (!pat) { errEl.textContent='Password is required.'; return; }
  btn.disabled=true; btn.textContent='Verifying…'; errEl.textContent='';

  var timeoutId;
  var timeoutP = new Promise(function(_,reject){ timeoutId=setTimeout(function(){ reject(new Error('Connection timed out.')); },10000); });

  function onLoginSuccess(token, user) {
    clearTimeout(timeoutId);
    clearLoginState();
    startSession(token, user ? user.login || user : 'admin');
    document.getElementById('login-screen').style.display='none';
    document.getElementById('admin-panel').style.display='flex';
    document.getElementById('gh-user').textContent = 'Signed in as @'+(user ? user.login||user : 'admin');
    return loadData();
  }

  Promise.race([validateGHToken(pat), timeoutP])
    .then(function(ok){
      clearTimeout(timeoutId);
      if (!ok) {
        recordFailedAttempt();
        errEl.textContent='Incorrect token. Please try again.';
        btn.disabled=false; btn.textContent='Sign In';
        return;
      }
      return getGHUser(pat).then(function(user){
        return onLoginSuccess(pat, user);
      });
    })
    .catch(function(e){
      clearTimeout(timeoutId); recordFailedAttempt();
      errEl.textContent=e.message||'Connection failed. Try again.';
      btn.disabled=false; btn.textContent='Sign In';
    });
}

document.getElementById('login-btn').addEventListener('click', doLogin);
document.getElementById('pat-input').addEventListener('keydown', function(e){
  if (e.key==='Enter') doLogin();
});

document.getElementById('logout-btn').addEventListener('click', function(){ logout(); });
document.getElementById('pat-input').addEventListener('input', function(){
  this.value = this.value.replace(/[\x00-\x1F\x7F]/g,'');
});
document.getElementById('clear-lockout-btn').addEventListener('click', function(){
  sessionStorage.removeItem('a_ls');
  document.getElementById('lockout-msg').style.display='none';
  document.getElementById('lockout-clear').style.display='none';
  document.getElementById('login-btn').disabled=false;
  document.getElementById('login-err').textContent='';
});

document.getElementById('refresh-btn').addEventListener('click', function(){
  var btn = document.getElementById('refresh-btn');
  btn.disabled=true; btn.textContent='↻ Loading…';
  historyLoaded=false;
  loadData().then(function(){
    if (S.activeTab==='stats') renderStats();
    if (S.activeTab==='history') { historyLoaded=false; fetchHistory(); }
    toast('Data refreshed', '✅');
  }).catch(function(e){
    toast('Refresh failed: '+e.message, '❌');
  }).finally(function(){
    btn.disabled=false; btn.textContent='↻ Refresh';
  });
});

// ═══════════════════════════════════════════════════════
// INIT — restore session if tab still open
// ═══════════════════════════════════════════════════════
(function init(){
  wireUndoListeners();
  checkLockout();
  var tok = sessionStorage.getItem('a_tok');
  var usr = sessionStorage.getItem('a_usr');
  if (tok) {
    S.token=tok; S.ghUser=usr||'admin';
    document.getElementById('login-screen').style.display='none';
    document.getElementById('admin-panel').style.display='flex';
    document.getElementById('gh-user').textContent='Signed in as @'+S.ghUser;
    loadData();
    requestAnimationFrame(function(){
      requestAnimationFrame(function(){
        var active = document.querySelector('.tab-btn.active');
        if (active) moveLiquidIndicator(active);
      });
    });
  }
})();

// ── Save buttons stay disabled until something actually changed ──
function dirtyGuard(modalId, btnId, isDirty) {
  var modal = document.getElementById(modalId), btn = document.getElementById(btnId);
  if (!modal || !btn) return;
  var base = null;
  function snap() {
    var parts = [];
    Array.prototype.forEach.call(modal.querySelectorAll('input,textarea,select'), function(el, i){
      if (el.type === 'search' || el.type === 'button' || el.type === 'submit') return;
      parts.push(i + '=' + ((el.type === 'checkbox' || el.type === 'radio') ? (el.checked ? '1' : '0') : el.value));
    });
    return parts.join('\u0001');
  }
  function apply() {
    if (modal.classList.contains('hidden')) return;
    if (btn.disabled && /…|\.\.\./.test(btn.textContent)) return;            // a save is already running
    var dirty = isDirty ? !!isDirty() : (base !== snap());
    btn.disabled = !dirty;
    if (dirty) btn.removeAttribute('title'); else btn.title = 'No changes to save';
  }
  new MutationObserver(function(){                                         // runs right after the modal was opened and filled in
    if (modal.classList.contains('hidden')) { base = null; return; }
    if (base === null) base = snap();
    apply();
  }).observe(modal, { attributes:true, attributeFilter:['class'] });
  ['input', 'change'].forEach(function(ev){ modal.addEventListener(ev, apply); });
  modal.addEventListener('click', function(e){ if (!e.target.closest('.modal-actions')) setTimeout(apply, 0); });
}
dirtyGuard('tool-modal', 'tm-save');
dirtyGuard('cat-modal', 'cm-save');
dirtyGuard('bulk-modal', 'bm-save');
dirtyGuard('bulk-new-modal', 'bn-save', function(){ return (parseInt(document.getElementById('bn-selected-count').textContent, 10) || 0) > 0; });
dirtyGuard('ws-name-modal', 'ws-name-save');
dirtyGuard('ws-link-modal', 'ws-link-save');
dirtyGuard('fav-io-modal', 'fav-io-import');
