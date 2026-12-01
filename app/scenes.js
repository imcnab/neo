'use strict';

/* ================================================================== */
/*  SCENES — the binder and the one-scene page, for a book of scene    */
/*  files (book.json "storage": "scenes-md")                           */
/* ================================================================== */

// A book of scene files opens the way Scrivener shows one: the left pane
// lists each chapter's scenes by title (the binder), and the page shows one
// scene at a time. View → Scenes switches between one scene, the current
// chapter (scene titles as quiet dividers) and NEO's whole book.
//
// The page is still NEO's own: every chapter's body stays in #chapters, and
// the scene view only hides what isn't the current scene (data-svoff on the
// other paragraphs, a class on the other chapters). So typing, undo,
// spellcheck, find and saving all work as they always have, and a save
// writes only the scene that changed (scene-store.js). The marks are the
// screen's: captureBody leaves them out.
//
// Inside the scene the page keeps to the scene: Backspace at its very start
// and Delete at its very end don't reach into the scene next door, and ⌘A
// selects the scene. A caret that lands in another scene (a find result, a
// card clicked) brings that scene up. ⌥⌘↓ and ⌥⌘↑ go to the next and the
// previous scene.

let currentScene = null; // { ch, id } in a book of scene files
const SCENE_VIEWS = ['scene', 'chapter', 'book'];

// the view this device uses for books of scene files (DEVICE_LOOK)
function sceneViewMode() {
  if (!sceneBook()) return 'book';
  const v = library && library.sceneView;
  return SCENE_VIEWS.includes(v) ? v : 'scene';
}

// the scenes of a chapter, in order
function scenesOf(chId) {
  const ch = book && book.chapters && book.chapters[chId];
  return ch && Array.isArray(ch.scenes) ? ch.scenes : [];
}
// the chapters that hold scenes, in the book's order
const sceneChapters = () => (book ? book.chapterOrder.filter((c) => STORY_KINDS.includes(chapterKind(c)) && scenesOf(c).length) : []);

// a body's elements, grouped by scene: [{ id, brk, els }]
function sceneGroups(chId, body) {
  const groups = [{ id: firstSceneId(chId) || null, brk: null, els: [] }];
  for (const el of body ? body.children : []) {
    if (el.classList.contains('scene-break')) groups.push({ id: el.dataset.scene || null, brk: el, els: [] });
    else groups[groups.length - 1].els.push(el);
  }
  return groups;
}

// a scene's title: its own, else its first words, else "Untitled scene"
function sceneTitle(id, chId) {
  const own = sceneMeta[id] && typeof sceneMeta[id].title === 'string' ? sceneMeta[id].title.trim() : '';
  if (own) return own;
  const body = chId ? chapterBodyEl(chId) : null;
  const g = body ? sceneGroups(chId, body).find((x) => x.id === id) : null;
  const first = g ? g.els.map((p) => p.textContent.replace(/\s+/g, ' ').trim()).find(Boolean) : '';
  return first ? (first.length > 48 ? first.slice(0, 47).trimEnd() + '…' : first) : t('Untitled scene');
}

// which scene the caret (or a node) is in: { ch, id }
function sceneAt(node) {
  const el = node && (node.nodeType === Node.TEXT_NODE ? node.parentElement : node);
  const body = el && el.closest && el.closest('#chapters .chapter-body');
  if (!body) return null;
  const chId = body.closest('.chapter').dataset.id;
  let top = el;
  while (top && top.parentElement !== body) top = top.parentElement;
  if (!top) return { ch: chId, id: firstSceneId(chId) || null };
  const g = sceneGroups(chId, body).find((x) => x.els.includes(top) || x.brk === top);
  return { ch: chId, id: g ? g.id : firstSceneId(chId) || null };
}

/*  THE PAGE  */

function applySceneView() {
  const wrap = $('#chapters');
  if (!wrap) return;
  const mode = sceneViewMode();
  wrap.classList.toggle('sv-scene', mode === 'scene');
  wrap.classList.toggle('sv-chapter', mode === 'chapter');
  // the book's title page belongs to the whole book only
  const paper = $('#paper');
  if (paper) paper.classList.toggle('sv-narrow', mode !== 'book');
  for (const old of wrap.querySelectorAll('.sv-title')) old.remove();
  if (mode === 'book') {
    for (const el of wrap.querySelectorAll('[data-svoff]')) el.removeAttribute('data-svoff');
    for (const el of wrap.querySelectorAll('.chapter.sv-off')) el.classList.remove('sv-off');
    for (const el of wrap.querySelectorAll('p.scene-break[data-svlabel]')) el.removeAttribute('data-svlabel');
    return;
  }
  if (!currentScene || !book.chapterOrder.includes(currentScene.ch) || !scenesOf(currentScene.ch).includes(currentScene.id)) {
    const sel = getSelection();
    currentScene = (sel.rangeCount && sceneAt(sel.anchorNode)) || null;
    if (!currentScene || !currentScene.id) {
      const first = sceneChapters()[0];
      currentScene = first ? { ch: first, id: scenesOf(first)[0] } : null;
    }
  }
  const ch = currentScene ? currentScene.ch : null;
  for (const sec of wrap.querySelectorAll(':scope > .chapter')) sec.classList.toggle('sv-off', sec.dataset.id !== ch);
  for (const body of wrap.querySelectorAll(':scope > .chapter > .chapter-body')) {
    const chId = body.closest('.chapter').dataset.id;
    for (const g of sceneGroups(chId, body)) {
      const on = mode === 'chapter' ? chId === ch : chId === ch && g.id === currentScene.id;
      for (const el of g.brk ? [g.brk, ...g.els] : g.els) {
        const off = !on || (mode === 'scene' && el === g.brk);
        if (off !== el.hasAttribute('data-svoff')) el.toggleAttribute('data-svoff', off);
      }
      // the chapter view's dividers name the scene that starts there
      if (g.brk) {
        const label = mode === 'chapter' && g.id ? sceneTitle(g.id, chId) : null;
        if (label) g.brk.dataset.svlabel = label; else g.brk.removeAttribute('data-svlabel');
      }
    }
  }
  // the one scene's title above it
  if (mode === 'scene' && ch) {
    const sec = wrap.querySelector(`.chapter[data-id="${CSS.escape(ch)}"]`);
    const body = sec && sec.querySelector('.chapter-body');
    if (body) {
      const title = document.createElement('div');
      title.className = 'sv-title';
      title.textContent = sceneTitle(currentScene.id, ch);
      title.title = t('Rename it in the chapter list');
      sec.insertBefore(title, body);
    }
  }
  markBinderCurrent();
}

// one scene on the page, the caret at its start (or `caret: 'end'`, or
// `caret: false` to leave it where it is)
function showScene(chId, id, { caret = 'start' } = {}) {
  if (!sceneBook() || !chId || !id) return;
  currentScene = { ch: chId, id };
  applySceneView();
  const body = chapterBodyEl(chId);
  const g = body ? sceneGroups(chId, body).find((x) => x.id === id) : null;
  if (!g) return;
  if (!g.els.length) {
    const p = document.createElement('p');
    p.innerHTML = '<br>';
    if (g.brk) g.brk.after(p); else body.prepend(p);
    g.els.push(p);
  }
  if (caret) {
    body.focus({ preventScroll: true });
    if (caret === 'end') caretToEnd(g.els[g.els.length - 1]); else caretIntoStart(g.els[0]);
  }
  const top = g.brk && sceneViewMode() !== 'scene' ? g.brk : body.closest('.chapter');
  if (top && caret) top.scrollIntoView({ block: 'start' });
  if (caret && sceneViewMode() !== 'scene') revealCaret();
}

// the scene before or after the current one, across chapters
function stepScene(dir) {
  const all = sceneChapters().flatMap((c) => scenesOf(c).map((id) => ({ ch: c, id })));
  const sel = getSelection();
  const here = (sel.rangeCount && sceneAt(sel.anchorNode)) || currentScene;
  const at = here ? all.findIndex((s) => s.ch === here.ch && s.id === here.id) : -1;
  const next = all[at + dir];
  if (next) showScene(next.ch, next.id, { caret: dir < 0 ? 'end' : 'start' });
}

function setSceneView(mode) {
  if (!SCENE_VIEWS.includes(mode) || !library) return;
  const sel = getSelection();
  const here = sel.rangeCount ? sceneAt(sel.anchorNode) : null;
  if (here && here.id) currentScene = here;
  library.sceneView = mode;
  writeLibrary(library);
  applySceneView();
  reportViewState();
  if (sceneBook()) revealCaret();
}

// after the page's breaks change (a new *** made with Enter, a scene moved):
// the scene view follows a new scene made inside the one on the page
function sceneViewAfterSync(body, chId) {
  if (!sceneBook() || sceneViewMode() !== 'scene' || !currentScene || currentScene.ch !== chId) {
    if (sceneBook() && sceneViewMode() !== 'book') applySceneView();
    return;
  }
  // a break that isn't hidden sits inside the scene on the page: it was just made there
  const fresh = [...body.querySelectorAll(':scope > p.scene-break')].filter((b) => !b.hasAttribute('data-svoff'));
  if (fresh.length) {
    const sel = getSelection();
    const here = sel.rangeCount ? sceneAt(sel.anchorNode) : null;
    currentScene = here && here.id ? here : { ch: chId, id: fresh[fresh.length - 1].dataset.scene };
    for (const p of body.querySelectorAll(':scope > [data-svoff]')) p.removeAttribute('data-svoff');
    applySceneView();
    renderNav();
    return;
  }
  applySceneView();
}

// a new scene after this one, with its own file and a title to fill in
function newSceneAfter(chId, id) {
  const body = chapterBodyEl(chId);
  if (!body) return;
  const groups = sceneGroups(chId, body);
  const g = groups.find((x) => x.id === id) || groups[groups.length - 1];
  snapshotStructure('new scene');
  const brk = newSceneBreak();
  const p = document.createElement('p');
  p.innerHTML = '<br>';
  const last = g.els.length ? g.els[g.els.length - 1] : g.brk;
  if (last) last.after(brk, p); else body.append(brk, p);
  refreshSceneList(chId, body);
  syncChapter(body, chId);
  showScene(chId, brk.dataset.scene);
  renderNav();
  // the binder row's title waits to be typed
  setTimeout(() => renameSceneInBinder(brk.dataset.scene), 0);
}

// the page keeps to the scene on it
document.addEventListener('keydown', (e) => {
  if (!sceneBook() || !book || currentTab !== 'manuscript') return;
  const mode = sceneViewMode();
  // a caret just put into a hidden scene (by a find, a card, a script):
  // that scene comes up before the key lands, so nothing is typed out of sight
  if (mode !== 'book') {
    const s = getSelection();
    if (s.rangeCount) sceneShowNode(s.anchorNode);
  }
  // ⌥⌘↓ / ⌥⌘↑ (Ctrl+Alt off the Mac): the next or previous scene
  if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && e.altKey && (IS_MAC ? e.metaKey : e.ctrlKey) && !e.shiftKey) {
    e.preventDefault();
    e.stopPropagation();
    stepScene(e.key === 'ArrowDown' ? 1 : -1);
    return;
  }
  if (mode !== 'scene') return;
  const sel = getSelection();
  if (!sel.rangeCount) return;
  const body = sel.anchorNode && (sel.anchorNode.nodeType === Node.TEXT_NODE ? sel.anchorNode.parentElement : sel.anchorNode);
  const inBody = body && body.closest && body.closest('#chapters .chapter-body');
  if (!inBody) return;
  const shown = [...inBody.children].filter((el) => !el.hasAttribute('data-svoff'));
  if (!shown.length) return;
  if ((IS_MAC ? e.metaKey : e.ctrlKey) && !e.altKey && !e.shiftKey && keyLetter(e) === 'a') {
    e.preventDefault();
    e.stopPropagation();
    const r = document.createRange();
    r.setStartBefore(shown[0].firstChild || shown[0]);
    r.setEndAfter(shown[shown.length - 1].lastChild || shown[shown.length - 1]);
    sel.removeAllRanges();
    sel.addRange(r);
    return;
  }
  if ((e.key !== 'Backspace' && e.key !== 'Delete') || e.metaKey || e.ctrlKey || e.altKey) return;
  if (!sel.isCollapsed) {
    // a selection that reaches a hidden scene goes no further than this one
    const r = sel.getRangeAt(0);
    const hidden = [...inBody.querySelectorAll(':scope > [data-svoff]')].some((el) => r.intersectsNode(el));
    if (hidden) { e.preventDefault(); e.stopPropagation(); }
    return;
  }
  const r = sel.getRangeAt(0);
  const edge = document.createRange();
  if (e.key === 'Backspace') {
    const first = shown[0];
    if (!first.contains(r.startContainer) && first !== r.startContainer) return;
    edge.selectNodeContents(first);
    edge.setEnd(r.startContainer, r.startOffset);
  } else {
    const last = shown[shown.length - 1];
    if (!last.contains(r.startContainer) && last !== r.startContainer) return;
    edge.selectNodeContents(last);
    edge.setStart(r.startContainer, r.startOffset);
  }
  if (edge.toString().length === 0) { e.preventDefault(); e.stopPropagation(); }
}, true);

// the scene holding a node (a find result) comes up, the caret left alone
function sceneShowNode(node) {
  if (!sceneBook() || !book || sceneViewMode() === 'book') return;
  const el = node && (node.nodeType === Node.TEXT_NODE ? node.parentElement : node);
  if (!el || !el.closest || !el.closest('[data-svoff], .chapter.sv-off')) return;
  const here = sceneAt(node);
  if (!here || !here.id) return;
  currentScene = here;
  applySceneView();
}

// a caret that lands in another scene (a find result, an outline card)
// brings that scene up
document.addEventListener('selectionchange', () => {
  if (!sceneBook() || !book || sceneViewMode() === 'book' || currentTab !== 'manuscript') return;
  const sel = getSelection();
  if (!sel.rangeCount) return;
  const node = sel.anchorNode;
  const el = node && (node.nodeType === Node.TEXT_NODE ? node.parentElement : node);
  if (!el || !el.closest || !el.closest('#chapters')) return;
  const hidden = el.closest('[data-svoff], .chapter.sv-off');
  if (!hidden) return;
  const here = sceneAt(node);
  if (!here || !here.id) return;
  currentScene = here;
  applySceneView();
  // a hidden page can't take the focus: whatever tried to put the caret
  // there gets it now that the scene is up
  const body = el.closest('.chapter-body');
  if (body && document.activeElement !== body && !document.activeElement.closest('#searchbar')) {
    const r = sel.getRangeAt(0).cloneRange();
    body.focus({ preventScroll: true });
    sel.removeAllRanges();
    sel.addRange(r);
  }
  const target = el.closest('#chapters .chapter-body > *');
  if (target) target.scrollIntoView({ block: 'center' });
});

/*  THE BINDER  */

const binderFoldKey = () => 'neo.binderFolded.' + (book ? book.id : '');
function binderFolded() {
  try { return new Set(JSON.parse(localStorage.getItem(binderFoldKey()) || '[]')); } catch { return new Set(); }
}
function setBinderFolded(chId, folded) {
  const s = binderFolded();
  if (folded) s.add(chId); else s.delete(chId);
  try { localStorage.setItem(binderFoldKey(), JSON.stringify([...s])); } catch { /* storage can be off */ }
}

let binderDrag = null; // { ch, idx }

// the scenes under each chapter in the left pane (called at the end of renderNav)
function renderBinderScenes() {
  if (!sceneBook()) return;
  const folded = binderFolded();
  for (const item of document.querySelectorAll('#nav-list .nav-item')) {
    const chId = item.dataset.id;
    const ids = scenesOf(chId);
    if (!ids.length || !STORY_KINDS.includes(chapterKind(chId))) continue;
    const row = item.querySelector('.n-row');
    const fold = document.createElement('button');
    fold.className = 'bn-fold';
    fold.tabIndex = -1;
    fold.textContent = folded.has(chId) ? '▸' : '▾';
    fold.setAttribute('aria-label', folded.has(chId) ? t('Show its scenes') : t('Hide its scenes'));
    fold.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      setBinderFolded(chId, !folded.has(chId));
      renderNav();
    });
    row.prepend(fold);
    // a scene dropped on the chapter's row goes to the chapter's end
    row.addEventListener('dragover', (e) => { if (binderDrag) { e.preventDefault(); row.classList.add('bn-drop'); } });
    row.addEventListener('dragleave', () => row.classList.remove('bn-drop'));
    row.addEventListener('drop', (e) => {
      if (!binderDrag) return;
      e.preventDefault();
      e.stopPropagation();
      row.classList.remove('bn-drop');
      moveSceneTo(binderDrag, chId, null);
    });
    if (folded.has(chId)) continue;
    const list = document.createElement('ul');
    list.className = 'bn-scenes';
    ids.forEach((id, idx) => {
      const li = document.createElement('li');
      li.className = 'bn-scene';
      li.dataset.scene = id;
      li.dataset.ch = chId;
      li.draggable = true;
      const label = document.createElement('span');
      label.className = 'bn-title';
      label.textContent = sceneTitle(id, chId);
      if (!(sceneMeta[id] && sceneMeta[id].title)) label.classList.add('bn-untitled');
      const type = sceneTypeOf(id);
      if (type !== 'scene') {
        const tag = document.createElement('span');
        tag.className = 'bn-type';
        tag.textContent = sceneTypeLabel(type);
        li.append(label, tag);
      } else li.append(label);
      const plus = document.createElement('button');
      plus.className = 'bn-plus';
      plus.tabIndex = -1;
      plus.textContent = '+';
      plus.title = t('New scene after this one');
      plus.setAttribute('aria-label', t('New scene after this one'));
      plus.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); switchTab('manuscript'); newSceneAfter(chId, id); });
      li.appendChild(plus);
      li.addEventListener('click', (e) => {
        if (e.target.closest('.bn-plus') || label.isContentEditable) return;
        e.stopPropagation();
        switchTab('manuscript');
        showScene(chId, id);
      });
      li.addEventListener('dblclick', (e) => { e.preventDefault(); e.stopPropagation(); renameSceneInBinder(id); });
      li.addEventListener('dragstart', (e) => {
        e.stopPropagation();
        binderDrag = { ch: chId, idx };
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', id);
      });
      li.addEventListener('dragend', () => { binderDrag = null; });
      li.addEventListener('dragover', (e) => {
        if (!binderDrag) return;
        e.preventDefault();
        e.stopPropagation();
        li.classList.add('bn-drop');
      });
      li.addEventListener('dragleave', () => li.classList.remove('bn-drop'));
      li.addEventListener('drop', (e) => {
        if (!binderDrag) return;
        e.preventDefault();
        e.stopPropagation();
        li.classList.remove('bn-drop');
        moveSceneTo(binderDrag, chId, idx);
      });
      pressable(li, label.textContent);
      list.appendChild(li);
    });
    item.appendChild(list);
  }
  markBinderCurrent();
}

function markBinderCurrent() {
  for (const li of document.querySelectorAll('#nav-list .bn-scene')) {
    const on = !!currentScene && li.dataset.scene === currentScene.id;
    if (li.classList.contains('current') !== on) li.classList.toggle('current', on);
  }
}

// a scene dragged in the binder: before the scene at `before` in that
// chapter (null: at its end). The move is a card move (moveSection), so it
// keeps the scene's id and file and ⌘Z undoes it.
function moveSceneTo(from, toCh, before) {
  if (!from) return;
  const id = scenesOf(from.ch)[from.idx];
  binderDrag = null;
  if (from.ch === toCh && (before === from.idx || before === from.idx + 1)) return;
  moveSection(from.ch, from.idx, { ch: toCh, before });
  refreshSceneList(from.ch, chapterBodyEl(from.ch));
  if (toCh !== from.ch) refreshSceneList(toCh, chapterBodyEl(toCh));
  scheduleMetaSave();
  if (currentScene && currentScene.id === id) currentScene = { ch: toCh, id };
  applySceneView();
  renderNav();
}

// a scene's title, typed in place in the binder. Only its meta file changes.
function renameSceneInBinder(id) {
  const li = document.querySelector(`#nav-list .bn-scene[data-scene="${CSS.escape(id)}"]`);
  if (!li) return;
  const label = li.querySelector('.bn-title');
  const was = (sceneMeta[id] && sceneMeta[id].title) || '';
  label.textContent = was;
  label.classList.remove('bn-untitled');
  label.contentEditable = 'true';
  label.spellcheck = false;
  label.focus();
  const r = document.createRange();
  r.selectNodeContents(label);
  getSelection().removeAllRanges();
  getSelection().addRange(r);
  let done = false;
  const finish = async (keep) => {
    if (done) return;
    done = true;
    label.contentEditable = 'false';
    const title = label.textContent.replace(/\s+/g, ' ').trim();
    if (keep && title !== was) await setSceneTitle(id, title);
    renderNav();
    applySceneView();
  };
  label.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  label.addEventListener('blur', () => finish(true), { once: true });
}

async function setSceneTitle(id, title) {
  if (!book) return;
  sceneMeta[id] = { ...(sceneMeta[id] || { type: 'scene' }), title };
  try { await window.neo.writeSceneMeta(book.id, id, { title }); } catch (err) {
    window.neo.logError('scene title: ' + (err && err.message || err));
    toast(t('NEO couldn’t save the scene’s title. Try again in a moment.'));
  }
}
