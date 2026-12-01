// NEO — the series in reading order, and the spoiler horizon
//
// The library is the series. Its books, in reading order, are the ones in
// series.json ({ "books": ["book-…", …] }) when the library has one, else
// the books of scene files on the shelves, shelf by shelf. Every scene gets
// a position: [book, chapter, scene], counted from 1, where chapters are
// the story chapters in chapterOrder (a part's title page doesn't count)
// and scenes are the chapter's scene list.
//
// A horizon is a position written b1 (the end of book 1), b1/ch05 (the end
// of its fifth chapter) or b1/ch05/s3 (the end of that chapter's third
// scene). visible(item, hat, horizon) is the one answer to "may this hat
// see this?", for scenes, chapters, bible entries and findings, and every
// tool server call goes through it. It fails closed: a bible entry with no
// `revealed` is hidden from every hat that has a horizon.
//
// Hats: blind (the blind reader: up to the horizon), editor (to the end of
// the horizon's book), series (up to the horizon, or everything without
// one), author (everything; never used for reviews).
//
// Plain Node: no Electron, nothing written.

'use strict';

const fs = require('fs');
const path = require('path');

const ALL = Infinity;
const HATS = ['blind', 'editor', 'series', 'author'];

const readJson = (f, fallback) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fallback; } };
const readText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };

/*  HORIZONS  */

// 'b1' | 'b1/ch05' | 'b1/ch05/s3' → [book, chapter, scene] (Infinity for
// "to the end"); '' / null / 'all' → no horizon at all
function parseHorizon(h) {
  if (h === null || h === undefined || h === '' || h === 'all') return [ALL, ALL, ALL];
  const m = /^b(\d+)(?:\/ch(\d+)(?:\/s(\d+))?)?$/i.exec(String(h).trim());
  if (!m) throw new Error('Not a horizon: ' + h + ' (write b1, b1/ch05 or b1/ch05/s3)');
  return [Number(m[1]), m[2] ? Number(m[2]) : ALL, m[3] ? Number(m[3]) : ALL];
}
function formatPos(p) {
  if (!p || p[0] === ALL) return 'all';
  const pad = (n) => String(n).padStart(2, '0');
  return 'b' + p[0] + (p[1] === ALL ? '' : '/ch' + pad(p[1]) + (p[2] === ALL ? '' : '/s' + p[2]));
}
function cmp(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}
const limited = (H) => H[0] !== ALL;

// what a hat may see, as a horizon: the blind reader and the editor need
// one; the series reviewer may have one; the author sees everything
function hatHorizon(hat, horizon) {
  if (!HATS.includes(hat)) throw new Error('Unknown hat: ' + hat);
  if (hat === 'author') return [ALL, ALL, ALL];
  const H = parseHorizon(horizon);
  if ((hat === 'blind' || hat === 'editor') && !limited(H)) throw new Error('The ' + hat + ' hat needs a horizon (b1, b1/ch05…)');
  if (hat === 'editor') return [H[0], ALL, ALL];
  return H;
}

/*  THE SERIES  */

// a scene's Markdown as a reader meets it: an empty paragraph is a space
const readerText = (md) => String(md || '').replace(/^&nbsp;$/gm, '').replace(/\n{3,}/g, '\n\n').trim();

function bookOrder(libraryDir) {
  const own = readJson(path.join(libraryDir, 'series.json'), null);
  if (own && Array.isArray(own.books)) return own.books;
  const lib = readJson(path.join(libraryDir, 'library.json'), {}) || {};
  const ids = [];
  for (const s of lib.shelves || []) for (const id of s.bookIds || []) if (!ids.includes(id)) ids.push(id);
  return ids;
}

// minimal front matter: --- key: value --- (values JSON when they parse)
function frontMatter(text) {
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(text || '');
  const data = {};
  if (!m) return { data, body: text || '' };
  for (const line of m[1].split('\n')) {
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (!kv) continue;
    let v = kv[2].trim();
    try { v = JSON.parse(v); } catch { /* a plain string */ }
    data[kv[1]] = v;
  }
  return { data, body: text.slice(m[0].length) };
}

function loadBible(libraryDir) {
  const root = path.join(libraryDir, 'bible');
  const out = [];
  let types = [];
  try { types = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('_')).map((d) => d.name); } catch { return out; }
  for (const type of types.sort()) {
    for (const f of fs.readdirSync(path.join(root, type)).filter((x) => x.endsWith('.md')).sort()) {
      const { data, body } = frontMatter(readText(path.join(root, type, f)));
      const aliases = Array.isArray(data.aliases) ? data.aliases : typeof data.aliases === 'string' && data.aliases ? data.aliases.split(',').map((s) => s.trim()) : [];
      let revealedPos = null;
      try { revealedPos = data.revealed ? parseHorizon(data.revealed) : null; } catch { revealedPos = null; }
      // (a horizon names the end of a span; an entry is revealed at its start)
      out.push({ kind: 'bible', type, key: type + '/' + f.replace(/\.md$/, ''), name: String(data.name || f.replace(/\.md$/, '')), aliases, revealed: data.revealed || null, revealedPos, body: body.trim() });
    }
  }
  return out;
}

// The whole series, read from disk: { books, scenes (in reading order), bible }
function loadSeries(libraryDir) {
  const books = [];
  const scenes = [];
  let n = 0;
  for (const id of bookOrder(libraryDir)) {
    const dir = path.join(libraryDir, id);
    const meta = readJson(path.join(dir, 'book.json'), null);
    if (!meta || meta.storage !== 'scenes-md' || !Array.isArray(meta.chapterOrder)) continue;
    n++;
    const book = { kind: 'book', id, n, title: meta.title || id, dir, chapters: [] };
    let c = 0;
    let part = null;
    for (const chId of meta.chapterOrder) {
      const ch = (meta.chapters || {})[chId] || {};
      const title = ch.title || (meta.chapterTitles || {})[chId] || '';
      if ((meta.chapterKinds || {})[chId] === 'part') { part = title; continue; }
      c++;
      const chapter = { kind: 'chapter', id: chId, n: c, title, part, pos: [n, c, 1], scenes: [] };
      part = null;
      (ch.scenes || []).forEach((sid, k) => {
        const sm = readJson(path.join(dir, 'scenes', sid + '.meta.json'), {}) || {};
        const scene = {
          kind: 'scene', id: sid, book: n, bookId: id, chapter: c, chapterId: chId, n: k + 1,
          pos: [n, c, k + 1], title: sm.title || '', type: sm.type || 'scene',
          file: path.join(dir, 'scenes', sid + '.md'),
          get text() { return readText(this.file) || ''; }
        };
        chapter.scenes.push(scene);
        scenes.push(scene);
      });
      book.chapters.push(chapter);
    }
    books.push(book);
  }
  return { books, scenes, bible: loadBible(libraryDir) };
}

/*  THE ONE ANSWER  */

// may `hat` see `item` with this horizon? item: a scene, chapter or book
// from loadSeries, a bible entry, or a finding ({ kind: 'finding', pos })
function visible(item, hat, horizon) {
  const H = Array.isArray(horizon) ? horizon : hatHorizon(hat, horizon);
  if (!item) return false;
  switch (item.kind) {
    case 'scene':
    case 'chapter':
    case 'finding':
      return !!item.pos && cmp(item.pos, H) <= 0;
    case 'book':
      return item.n <= H[0];
    case 'bible':
      if (!limited(H)) return true;
      return !!item.revealedPos && cmp(startOf(item.revealedPos), H) <= 0;
    default:
      return false; // anything unknown stays hidden
  }
}
// where a span begins: b2 → b2/ch01/s1, b2/ch03 → b2/ch03/s1
function startOf(p) { return [p[0], p[1] === ALL ? 1 : p[1], p[2] === ALL ? 1 : p[2]]; }

/*  THE LEAK CHECK  */

// Names a reviewer at this horizon can't have met: capitalised words found
// only in scenes past it, and the names and aliases of bible entries
// revealed past it. (Phase 1: the bible starts nearly empty, so the
// manuscript itself is the main source.)
function futureNames(series, horizon) {
  const H = Array.isArray(horizon) ? horizon : parseHorizon(horizon);
  const before = new Set();
  const after = new Set();
  const words = (t) => t.match(/\b[A-Z][\p{L}'’-]{2,}\b/gu) || [];
  for (const s of series.scenes) {
    const into = cmp(s.pos, H) <= 0 ? before : after;
    for (const w of words(s.text)) into.add(w);
  }
  const names = new Set([...after].filter((w) => !before.has(w)));
  for (const e of series.bible) {
    if (visible(e, 'series', H)) continue;
    for (const n of [e.name, ...e.aliases]) if (n && !before.has(n)) names.add(n);
  }
  return names;
}
function findLeaks(text, names) {
  const hits = [];
  for (const n of names) {
    const re = new RegExp('(^|[^\\p{L}])' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\p{L}])', 'u');
    if (re.test(text)) hits.push(n);
  }
  return hits.sort();
}

module.exports = { HATS, parseHorizon, formatPos, cmp, hatHorizon, loadSeries, loadBible, frontMatter, visible, futureNames, findLeaks, readerText, bookOrder };
