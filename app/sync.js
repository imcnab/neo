'use strict';

/* ================================================================== */
/*  SYNC — the window's half of keeping the library in git (sync.js,  */
/*  main.js). Main commits and pushes on its own; the window flushes   */
/*  its saves before a pull, takes in what the pull brought, shows the */
/*  quiet status dot, and holds the File → Sync… dialog.               */
/* ================================================================== */

const syncCan = () => !!(window.neo && window.neo.syncPull);
let syncPulling = false;

// Saves flushed and landed, then a pull; what it brought is read in the
// way another device's writes are (refreshFromDisk). A pull never starts
// while a save is out: it waits for the chapter writes to finish.
async function syncPullNow(why) {
  if (!syncCan() || syncPulling) return null;
  syncPulling = true;
  try {
    if (book) flushAllSaves();
    await Promise.allSettled(Object.values(chapterChain));
    const r = await window.neo.syncPull(why);
    if (!r || r.off || r.offline || r.error) return r;
    if (r.changed && r.changed.length) {
      if (book && sceneBook()) sceneMeta = await window.neo.listSceneMeta(book.id);
      await refreshFromDisk();
      if (book && sceneBook()) renderNav();
      if (r.conflicts) toast(t('A scene changed on both computers: both versions are kept, the other one right after yours.'), 8000);
    }
    return r;
  } finally {
    syncPulling = false;
  }
}

// back after 5 minutes away: what the other computer did comes in
window.addEventListener('focus', async () => {
  if (!syncCan()) return;
  const away = await window.neo.syncAway();
  if (away >= 5 * 60 * 1000) syncPullNow('return').catch((err) => window.neo.logError('sync: ' + (err && err.message || err)));
});

/*  THE DOT  */

function paintSyncDot(status) {
  let dot = $('#sync-dot');
  if (!dot) {
    dot = document.createElement('button');
    dot.id = 'sync-dot';
    dot.tabIndex = -1;
    dot.addEventListener('click', () => syncDialog());
    document.body.appendChild(dot);
  }
  const st = status || { state: 'off' };
  dot.hidden = st.state === 'off';
  dot.dataset.state = st.state;
  const lines = [{ synced: t('Synced'), waiting: t('Waiting to sync'), attention: t('Sync needs attention') }[st.state] || ''];
  if (st.note) lines.push(st.note);
  if (st.lastBundle) lines.push(t('Last off-site backup: {time}', { time: new Date(st.lastBundle).toLocaleString() }));
  for (const who of st.others || []) lines.push(t('{who} has work that hasn’t arrived yet.', { who }));
  dot.title = lines.filter(Boolean).join('\n');
  dot.setAttribute('aria-label', lines[0] || '');
}

/*  FILE → SYNC…  */

async function syncDialog() {
  if (!syncCan()) return;
  const info = await window.neo.syncInfo();
  const esc = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const bd = document.createElement('div');
  bd.className = 'modal-backdrop';
  const warn = !info.git ? t('Git isn’t installed on this computer, so sync can’t start. Install it (on the Mac: xcode-select --install), then come back.')
    : info.cloud ? t('The library is inside {cloud}, which would damage the history git keeps. Move the library out of it first (File → Library Folder…).', { cloud: info.cloud }) : '';
  bd.innerHTML = `
    <div class="modal sync-modal" style="width:460px">
      <h2 style="font-size:16px">${t('Sync this library')}</h2>
      ${warn ? `<p class="sync-warn">${esc(warn)}</p>` : ''}
      <label class="sync-row"><input type="checkbox" class="sy-on" ${info.on ? 'checked' : ''} ${warn ? 'disabled' : ''}> ${t('Keep this library in step with the other computer')}</label>
      <div class="sy-body">
        <label class="sync-row"><input type="radio" name="sy-where" value="here" ${info.keepsHere ? 'checked' : ''}> ${t('This computer keeps the shared copy')}</label>
        <input type="text" class="sy-bare" spellcheck="false" value="${esc(info.keepsHere ? info.remote : info.hereBare)}">
        <label class="sync-row"><input type="radio" name="sy-where" value="there" ${info.keepsHere ? '' : 'checked'}> ${t('The shared copy is on the other computer')}</label>
        <input type="text" class="sy-remote" spellcheck="false" placeholder="ssh://desktop/~/Writing/library.git" value="${esc(info.keepsHere ? '' : info.remote)}">
        <p class="sync-hint">${t('Its address over SSH, with the key already set up between the two computers. It stays in this computer’s settings, never in the library.')}</p>
        <label class="sync-row">${t('This computer’s name')} <input type="text" class="sy-label" spellcheck="false" value="${esc(info.label)}" placeholder="${t('the Mac')}"></label>
        <label class="sync-row">${t('Off-site backup folder')}</label>
        <div class="sync-row"><input type="text" class="sy-offsite" spellcheck="false" value="${esc(info.offsite)}" placeholder="${t('a folder in Proton Drive')}"> <button class="sy-choose btn-quiet">${t('Choose…')}</button></div>
      </div>
      <p class="sy-msg sync-hint"></p>
      <div style="text-align:right;margin-top:14px">
        <button class="m-cancel btn-quiet" style="margin-right:10px">${t('Cancel')}</button>
        <button class="m-ok btn-gold">${t('OK')}</button>
      </div>
    </div>`;
  document.body.appendChild(bd);
  const $b = (sel) => bd.querySelector(sel);
  const close = () => bd.remove();
  $b('.m-cancel').onclick = close;
  bd.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
  $b('.sy-choose').onclick = async () => { const f = await window.neo.syncChooseOffsite(); if (f) $b('.sy-offsite').value = f; };
  $b('.m-ok').onclick = async () => {
    const here = bd.querySelector('input[name="sy-where"]:checked').value === 'here';
    $b('.sy-msg').textContent = t('Setting up…');
    $b('.m-ok').disabled = true;
    if ($b('.sy-on').checked && book) { flushAllSaves(); await Promise.allSettled(Object.values(chapterChain)); }
    const r = await window.neo.syncApply({
      on: $b('.sy-on').checked,
      keepsHere: here,
      hereBare: $b('.sy-bare').value,
      remote: $b('.sy-remote').value,
      offsite: $b('.sy-offsite').value.trim(),
      label: $b('.sy-label').value
    });
    $b('.m-ok').disabled = false;
    if (r && r.error) { $b('.sy-msg').textContent = r.error; return; }
    close();
    if (r && r.changed && r.changed.length) await refreshFromDisk();
    if ($b('.sy-on').checked) toast(r && r.pushed ? t('Sync is on, and the library has reached the shared copy.') : t('Sync is on. The library goes to the shared copy as soon as it can be reached.'), 6000);
  };
}

async function backupNow() {
  if (!syncCan()) return;
  if (book) { flushAllSaves(); await Promise.allSettled(Object.values(chapterChain)); }
  const r = await window.neo.syncBackupNow();
  if (r.error) toast(r.error, 6000);
  else toast(r.name ? t('Backed up off-site as {name}.', { name: r.name }) : t('Nothing has changed since the last off-site backup.'), 5000);
}

// at launch: the dot, then what the other computer did since
if (syncCan()) {
  window.neo.syncStatus().then(paintSyncDot).catch(() => {});
}
