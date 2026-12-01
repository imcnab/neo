'use strict';

// SCENE STORE: the chapter handlers for a book of scene files
// (book.json "storage": "scenes-md"). The window still reads and writes a
// chapter as one piece of HTML with a p.scene-break between scenes; here
// that piece is cut at the breaks and each scene goes to its own file,
// written only when its text changed:
//
//   book.json             chapters[chId] = { title, scenes: [scene ids] }
//   scenes/<id>.md        one scene's text (scenes.js), no front matter
//   scenes/<id>.meta.json title, type, status, synopsis, notes, source (A4)
//   archive/removed/<day>/<id>.md   a scene no chapter holds any more
//
// Every break the window sends carries its scene's id (data-scene, see
// SCENE IDS in app/typing-rules.js); the first scene of a chapter has no
// break, and its id comes from the window (opts.firstScene) or book.json.
// A scene that leaves every chapter is moved to archive/removed/, never
// deleted, and its words are handed back so the window can keep them in
// Darlings when the page no longer has them.
//
// Plain Node, no Electron: main.js passes its durable writers in `io`, and
// the tests run it on a folder of their own.

const fs = require('fs');
const path = require('path');
const { sceneToMd, mdToSceneHtml, sceneProblems, splitChapter, canonicalChapter, breakHtml } = require('./scenes.js');

const isSceneBook = (meta) => !!(meta && meta.storage === 'scenes-md');

// a scene id is one plain name inside scenes/
const safeId = (id) => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) && !id.includes('..');
const newSceneId = () => 'sc-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

const plainIo = {
  readJSON: (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } },
  writeJSON: (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2)),
  writeFile: (file, text) => fs.writeFileSync(file, text),
  log: () => {}
};

function sceneFile(dir, id, ext = '.md') {
  if (!safeId(id)) throw new Error('Invalid scene id');
  return path.join(dir, 'scenes', id + ext);
}
const readText = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };

function readMeta(dir, io) {
  return io.readJSON(path.join(dir, 'book.json'), null);
}
const sceneIdsOf = (meta, chId) => {
  const ch = meta && meta.chapters && meta.chapters[chId];
  return ch && Array.isArray(ch.scenes) ? ch.scenes.filter(safeId) : [];
};

// the chapter as the window holds it: its scenes, a break between
function assemble(dir, ids) {
  return ids.map((id, k) => (k ? breakHtml(id) : '') + mdToSceneHtml(readText(sceneFile(dir, id)) || '')).join('');
}

function readChapter(dir, chId, io = plainIo) {
  return assemble(dir, sceneIdsOf(readMeta(dir, io), chId));
}

// one stamp per chapter: its scene list and each scene file's time and
// size, so refreshFromDisk sees a scene changed (by git, by hand) or the
// chapter's scenes changed, without reading any text
function chapterStamps(dir, io = plainIo) {
  const meta = readMeta(dir, io);
  const out = {};
  for (const chId of Object.keys((meta && meta.chapters) || {})) {
    const ids = sceneIdsOf(meta, chId);
    out[chId] = ids.join(',') + '|' + ids.map((id) => {
      try { const st = fs.statSync(sceneFile(dir, id)); return st.mtimeMs + ':' + st.size; } catch { return '-'; }
    }).join(',');
  }
  return out;
}

// the day's folder in archive/removed for scenes no chapter holds
function archiveScene(dir, id, now) {
  const day = (now || new Date()).toISOString().slice(0, 10);
  const dest = path.join(dir, 'archive', 'removed', day);
  const moved = [];
  for (const ext of ['.md', '.meta.json']) {
    const from = sceneFile(dir, id, ext);
    if (!fs.existsSync(from)) continue;
    fs.mkdirSync(dest, { recursive: true });
    let to = path.join(dest, id + ext);
    for (let n = 2; fs.existsSync(to); n++) to = path.join(dest, `${id}-${n}${ext}`);
    fs.renameSync(from, to);
    moved.push(to);
  }
  return moved;
}

// scenes the chapter held before and no chapter holds now
function strayScenes(dir, meta, before, now) {
  const held = new Set();
  for (const c of Object.keys(meta.chapters || {})) for (const id of sceneIdsOf(meta, c)) held.add(id);
  const removed = [];
  for (const id of before) {
    if (held.has(id) || now.includes(id)) continue;
    const md = readText(sceneFile(dir, id));
    if (md === null) continue;
    removed.push({ id, html: mdToSceneHtml(md), words: md.trim() !== '' && md.trim() !== '&nbsp;' });
  }
  return removed;
}

// `expected` is the chapter as the window last read or wrote it (see
// chapter:write in main.js): when the files hold something else, nothing is
// written and that text is handed back, as for a chapter file.
function writeChapter(dir, chId, html, expected, opts = {}, io = plainIo) {
  const meta = readMeta(dir, io);
  if (!isSceneBook(meta)) throw new Error('Not a book of scene files');
  meta.chapters = meta.chapters && typeof meta.chapters === 'object' ? meta.chapters : {};
  const before = sceneIdsOf(meta, chId);
  if (typeof expected === 'string') {
    const cur = assemble(dir, before);
    if (opts.diverged && opts.diverged(cur, canonicalChapter(expected), canonicalChapter(html))) return { conflict: cur };
  }
  const segs = splitChapter(html);
  const first = safeId(opts.firstScene) ? opts.firstScene : before[0] || newSceneId();
  const ids = [];
  const problems = new Set();
  segs.forEach((s, k) => {
    let id = k ? s.id : first;
    if (!safeId(id) || ids.includes(id)) id = newSceneId(); // (the window heals these first)
    ids.push(id);
    for (const p of sceneProblems(s.html)) problems.add(p);
  });
  fs.mkdirSync(path.join(dir, 'scenes'), { recursive: true });
  const written = [];
  segs.forEach((s, k) => {
    const file = sceneFile(dir, ids[k]);
    const md = sceneToMd(s.html);
    if (readText(file) === md) return; // unchanged: never rewritten
    io.writeFile(file, md);
    written.push(ids[k]);
  });
  // the chapter's scene list, written only when it changed
  const entry = meta.chapters[chId] || {};
  const title = entry.title !== undefined ? entry.title : ((meta.chapterTitles || {})[chId] || '');
  let removed = [];
  if (JSON.stringify(entry.scenes) !== JSON.stringify(ids) || entry.title !== title) {
    meta.chapters[chId] = { ...entry, title, scenes: ids };
    removed = strayScenes(dir, meta, before, ids);
    io.writeJSON(path.join(dir, 'book.json'), meta);
    for (const r of removed) archiveScene(dir, r.id, opts.now);
  }
  const out = { written };
  if (removed.length) out.removed = removed;
  if (problems.size) out.problems = [...problems];
  return out;
}

// a chapter leaves the book: its entry goes, and its scenes that no other
// chapter holds go to archive/removed/ (their words handed back)
function deleteChapter(dir, chId, opts = {}, io = plainIo) {
  const meta = readMeta(dir, io);
  if (!isSceneBook(meta) || !meta.chapters || !meta.chapters[chId]) return { removed: [] };
  const before = sceneIdsOf(meta, chId);
  delete meta.chapters[chId];
  const removed = strayScenes(dir, meta, before, []);
  io.writeJSON(path.join(dir, 'book.json'), meta);
  for (const r of removed) archiveScene(dir, r.id, opts.now);
  return { removed };
}

// book.json for the window: chapter titles from chapters[], where the
// importer keeps them, when Neo's own list lacks them
function metaForWindow(meta) {
  if (!isSceneBook(meta)) return meta;
  meta.chapterTitles = meta.chapterTitles && typeof meta.chapterTitles === 'object' ? meta.chapterTitles : {};
  for (const [chId, ch] of Object.entries(meta.chapters || {})) {
    if (meta.chapterTitles[chId] === undefined && ch && typeof ch.title === 'string') meta.chapterTitles[chId] = ch.title;
  }
  return meta;
}
// and back: a title changed in the window is the chapter's title in chapters[]
function metaFromWindow(meta) {
  if (!isSceneBook(meta)) return meta;
  for (const [chId, ch] of Object.entries(meta.chapters || {})) {
    const title = (meta.chapterTitles || {})[chId];
    if (ch && typeof title === 'string' && ch.title !== title) meta.chapters[chId] = { ...ch, title };
  }
  return meta;
}

/*  SCENE METADATA (A4)  */

const META_DEFAULTS = { title: '', type: 'scene', status: '', synopsis: '', notes: '' };

function readSceneMeta(dir, id, io = plainIo) {
  const m = io.readJSON(sceneFile(dir, id, '.meta.json'), null);
  return { ...META_DEFAULTS, ...(m && typeof m === 'object' ? m : {}), id };
}
// `changes` are merged into what is on disk: keys the window doesn't know
// (the importer's source, words, a later phase's fields) are kept. Written
// only when something changed.
function writeSceneMeta(dir, id, changes, io = plainIo) {
  const file = sceneFile(dir, id, '.meta.json');
  const cur = io.readJSON(file, null);
  const base = cur && typeof cur === 'object' ? cur : {};
  const next = { ...base, ...(changes || {}), id };
  if (cur && JSON.stringify(cur) === JSON.stringify(next)) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  io.writeJSON(file, next);
  return true;
}

// every scene's metadata in the book, by id (the window reads them at open)
function listSceneMeta(dir, io = plainIo) {
  const out = {};
  let names = [];
  try { names = fs.readdirSync(path.join(dir, 'scenes')); } catch { return out; }
  for (const f of names) {
    if (!f.endsWith('.meta.json')) continue;
    const id = f.slice(0, -'.meta.json'.length);
    if (safeId(id)) out[id] = readSceneMeta(dir, id, io);
  }
  return out;
}

/*  CONVERTING A BOOK OF CHAPTER FILES  */

// A book kept as chapters/<id>.html becomes a book of scene files, in
// place. The scene files and the new book.json are written first; the
// chapter files then move to chapters.converted/ (never deleted). A book
// whose chapters hold what a scene file can't (footnotes, headings…) is
// left as it is, with a sentence saying why; so is a book already
// converted. Returns { scenes, chapters } or { error }.
function convertBook(dir, io = plainIo) {
  const meta = readMeta(dir, io);
  if (!meta) return { error: 'There is no book.json in this book.' };
  if (isSceneBook(meta) || fs.existsSync(path.join(dir, 'chapters.converted'))) return { error: 'This book is already kept as scene files.' };
  const order = Array.isArray(meta.chapterOrder) ? meta.chapterOrder : [];
  const plan = [];
  const problems = new Set();
  for (const chId of order) {
    if (!safeId(chId)) return { error: 'A chapter of this book has a name scene files can\'t use (' + chId + ').' };
    let html = '';
    try { html = fs.readFileSync(path.join(dir, 'chapters', chId + '.html'), 'utf8'); } catch { /* an empty chapter */ }
    const segs = splitChapter(html).map((seg, k) => {
      for (const p of sceneProblems(seg.html)) problems.add(p);
      return { id: k && safeId(seg.id) ? seg.id : newSceneId(), md: sceneToMd(seg.html) };
    });
    // (an id twice over gets a fresh one)
    const seen = new Set();
    for (const seg of segs) { if (seen.has(seg.id)) seg.id = newSceneId(); seen.add(seg.id); }
    plan.push({ chId, segs });
  }
  if (problems.size) return { error: [...problems].join(' ') + ' The book stays as it is.' };
  fs.mkdirSync(path.join(dir, 'scenes'), { recursive: true });
  let scenes = 0;
  const chapters = {};
  for (const { chId, segs } of plan) {
    for (const seg of segs) { io.writeFile(sceneFile(dir, seg.id), seg.md); scenes++; }
    chapters[chId] = { title: (meta.chapterTitles || {})[chId] || '', scenes: segs.map((x) => x.id) };
  }
  io.writeJSON(path.join(dir, 'book.json'), { ...meta, storage: 'scenes-md', chapters });
  if (fs.existsSync(path.join(dir, 'chapters'))) fs.renameSync(path.join(dir, 'chapters'), path.join(dir, 'chapters.converted'));
  return { scenes, chapters: plan.length };
}

module.exports = {
  convertBook,
  listSceneMeta,
  isSceneBook, splitChapter, readChapter, writeChapter, deleteChapter, chapterStamps,
  canonicalChapter, metaForWindow, metaFromWindow, readSceneMeta, writeSceneMeta, safeId
};
