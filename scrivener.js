'use strict';

// SCRIVENER IMPORT: a Scrivener 3 project (.scriv folder) read into the
// scene-per-file book layout of the series design:
//
//   <book folder>/
//     book.json                     Neo's book.json, "storage": "scenes-md":
//                                   chapterOrder (parts are chapterKinds
//                                   "part"), chapters[chId] = { title, scenes },
//                                   sceneTypes (the writer's own scene types)
//     scenes/<id>.md                one scene, plain Markdown, no front matter
//     scenes/<id>.meta.json         title, type, status, synopsis, notes, source
//     history/<id>/<date>.md        Scrivener's snapshots, then one per re-import
//                                   (snapshots/ is Neo's, for whole-book snapshots)
//     archive/scrivener/...         everything outside the manuscript worth keeping
//     archive/removed/<date>/...    scenes that left Scrivener's manuscript
//     .import/scrivener-map.json    Scrivener UUID -> app id, and what was imported
//     .import/last-report.md        what the last import did
//
// The import runs as often as the writer likes while Scrivener is still
// where the book is written. Everything is keyed on Scrivener's binder
// UUIDs, so a re-import updates scenes it knows, adds new ones, records
// moves and archives scenes that left the manuscript. It never deletes
// words: a scene file it is about to change is snapshotted first, and a
// scene that disappears is moved to archive/removed/.
//
// Fields the app owns (tags, story dates, a scene type the writer chose,
// anything else in a .meta.json or book.json) are kept across re-imports.
// The importer only rewrites its own fields.
//
// Plain Node, no dependencies (jszip only when handed a backup .zip).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FORMAT_VERSION = 1;
const DEFAULT_TYPE = 'scene';

/*  XML  */

// Just enough XML for a .scrivx: elements, attributes, text, CDATA,
// comments and the five entities plus numeric ones.
function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e.toLowerCase()];
  });
}

function parseXml(src) {
  const rootNode = { name: '#root', attrs: {}, children: [], text: '' };
  const stack = [rootNode];
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(src))) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.text += m[1];
    else if (m[2]) {
      if (stack.length > 1) stack.pop();
    } else if (m[3]) {
      const attrs = {};
      for (const a of m[4].matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]] = decodeEntities(a[2] !== undefined ? a[2] : a[3]);
      const node = { name: m[3], attrs, children: [], text: '' };
      top.children.push(node);
      if (!m[5]) stack.push(node);
    } else if (m[6] !== undefined) top.text += decodeEntities(m[6]);
  }
  return rootNode.children[0];
}

const child = (node, name) => node && node.children.find((c) => c.name === name);
const kids = (node, name) => (node ? node.children.filter((c) => !name || c.name === name) : []);
const textOf = (node, name) => {
  const c = child(node, name);
  return c ? c.text.trim() : '';
};

/*  RTF  */

const CP1252 = { 0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x0192, 0x84: 0x201e, 0x85: 0x2026, 0x86: 0x2020, 0x87: 0x2021, 0x88: 0x02c6, 0x89: 0x2030, 0x8a: 0x0160, 0x8b: 0x2039, 0x8c: 0x0152, 0x8e: 0x017d, 0x91: 0x2018, 0x92: 0x2019, 0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014, 0x98: 0x02dc, 0x99: 0x2122, 0x9a: 0x0161, 0x9b: 0x203a, 0x9c: 0x0153, 0x9e: 0x017e, 0x9f: 0x0178 };
const cp1252 = (b) => String.fromCharCode(CP1252[b] || b);

// Groups whose text is never part of the document.
const SKIP_DESTINATIONS = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'listtable', 'listoverridetable', 'pict', 'header', 'footer', 'headerl', 'headerr', 'footerl', 'footerr', 'fldinst', 'object', 'themedata', 'colorschememapping', 'latentstyles', 'datastore', 'xmlnstbl', 'revtbl', 'rsidtbl', 'generator', 'mmathPr', 'pgdsctbl', 'NeXTGraphic']);
const SYMBOLS = { emdash: '\u2014', endash: '\u2013', lquote: '\u2018', rquote: '\u2019', ldblquote: '\u201c', rdblquote: '\u201d', bullet: '\u2022', emspace: ' ', enspace: ' ', qmspace: ' ', tab: '\t' };

// RTF to Markdown with a deliberately small vocabulary: paragraphs,
// *italics* and **bold** (and "* * *" scene breaks, which the importer
// turns into scene boundaries). Fonts, sizes, colours,
// indents and spacing are dropped. Text the writer typed (including
// literal *asterisk* italics carried over from Obsidian) is kept as is.
function rtfToParagraphs(rtf) {
  const paras = [];
  let runs = [];
  let isListItem = false;
  let state = { skip: false, b: false, i: false, uc: 1, list: false };
  const stack = [];
  let pendingSkip = 0;
  let i = 0;
  const n = rtf.length;

  const emit = (s) => {
    if (state.skip || !s) return;
    if (pendingSkip > 0) {
      const drop = Math.min(pendingSkip, s.length);
      pendingSkip -= drop;
      s = s.slice(drop);
      if (!s) return;
    }
    const last = runs[runs.length - 1];
    if (last && last.b === state.b && last.i === state.i) last.text += s;
    else runs.push({ text: s, b: state.b, i: state.i });
  };
  const endPara = () => {
    paras.push({ runs, list: isListItem });
    runs = [];
    isListItem = false;
  };

  while (i < n) {
    const c = rtf[i];
    if (c === '{') {
      stack.push(state);
      state = { ...state };
      i++;
      if (rtf.startsWith('\\*', i)) state.skip = true;
      continue;
    }
    if (c === '}') {
      state = stack.pop() || state;
      i++;
      continue;
    }
    if (c === '\r' || c === '\n') {
      i++;
      continue;
    }
    if (c !== '\\') {
      let j = i;
      while (j < n && !'\\{}\r\n'.includes(rtf[j])) j++;
      emit(rtf.slice(i, j));
      i = j;
      continue;
    }
    // a control symbol or word
    const next = rtf[i + 1];
    if (next === '\n' || next === '\r') {
      if (!state.skip) endPara();
      i += 2;
      continue;
    }
    if (next === '\\' || next === '{' || next === '}') {
      emit(next);
      i += 2;
      continue;
    }
    if (next === "'") {
      const byte = parseInt(rtf.substr(i + 2, 2), 16);
      if (pendingSkip > 0) pendingSkip--;
      else emit(cp1252(byte));
      i += 4;
      continue;
    }
    if (next === '~') {
      emit('\u00a0');
      i += 2;
      continue;
    }
    if (next === '-' || next === '_' || next === ':' || next === '|') {
      if (next === '_') emit('\u2011');
      i += 2;
      continue;
    }
    if (next === '*') {
      state.skip = true;
      i += 2;
      continue;
    }
    const m = /^\\([a-zA-Z]+)(-?\d+)? ?/.exec(rtf.slice(i, i + 40));
    if (!m) {
      i += 2;
      continue;
    }
    i += m[0].length;
    const word = m[1];
    const arg = m[2] === undefined ? null : parseInt(m[2], 10);
    if (SKIP_DESTINATIONS.has(word) || word === 'expandedcolortbl') {
      state.skip = true;
      continue;
    }
    if (state.skip) continue;
    switch (word) {
      case 'par':
      case 'sect':
      case 'page':
        endPara();
        break;
      case 'line':
        emit('\n');
        break;
      case 'pard':
        break;
      case 'plain':
        state.b = false;
        state.i = false;
        break;
      case 'b':
        state.b = arg !== 0;
        break;
      case 'i':
        state.i = arg !== 0;
        break;
      case 'uc':
        state.uc = arg || 0;
        break;
      case 'u': {
        const code = arg < 0 ? arg + 65536 : arg;
        if (code === 0x2028 || code === 0x2029) emit('\n');
        else emit(String.fromCharCode(code));
        pendingSkip = state.uc;
        break;
      }
      case 'listtext':
        // the bullet Cocoa writes before a list item: the item becomes "- "
        isListItem = true;
        state.skip = true;
        break;
      default:
        if (SYMBOLS[word]) emit(SYMBOLS[word]);
    }
  }
  if (runs.length) endPara();
  return paras;
}

function renderRuns(runs) {
  let out = '';
  for (const r of runs) {
    const text = r.text.replace(/\t/g, ' ');
    if (!r.b && !r.i) {
      out += text;
      continue;
    }
    const lead = text.match(/^\s*/)[0];
    const trail = text.slice(lead.length).match(/\s*$/)[0];
    const core = text.slice(lead.length, text.length - trail.length);
    if (!core) {
      out += text;
      continue;
    }
    const mark = r.b && r.i ? '***' : r.b ? '**' : '*';
    out += lead + mark + core + mark + trail;
  }
  return out;
}

const SCENE_BREAK_LINE = /^\s*(#|\*\s*\*\s*\*|\*{3,}|~{1,}|-{3,}|\u2042|\u2234)\s*$/;

// Markdown that a reader would take for structure is escaped, so a line
// that happens to start "1. " or "# " stays a paragraph. Asterisks are left
// alone on purpose: they are the writer's italics.
function escapeLineStart(s) {
  return s.replace(/^(#{1,6}\s|>|[-+]\s)/, '\\$1').replace(/^(\d+)([.)]\s)/, '$1\\$2');
}

function rtfToMarkdown(rtf, opts = {}) {
  const breakLine = opts.sceneBreak || SCENE_BREAK_LINE;
  const out = [];
  for (const p of rtfToParagraphs(rtf)) {
    const text = renderRuns(p.runs).replace(/[ \u00a0]+$/gm, '').replace(/^[ \t]+/, '');
    if (!text.trim()) continue;
    if (breakLine.test(text)) {
      if (out.length && out[out.length - 1] !== '* * *') out.push('* * *');
      continue;
    }
    out.push(p.list ? '\\- ' + text.trim() : escapeLineStart(text));
  }
  while (out[out.length - 1] === '* * *') out.pop();
  // one paragraph per line, a blank line between. A list item stays a
  // paragraph with its dash escaped: prose has no list element.
  return out.length ? out.join('\n\n') + '\n' : '';
}

const wordCount = (md) => (md.replace(/[*#>_`\\-]/g, ' ').match(/[\p{L}\p{N}][\p{L}\p{N}'\u2019]*/gu) || []).length;

/*  READING THE PROJECT  */

function findScrivx(scrivPath) {
  if (scrivPath.endsWith('.scrivx')) return scrivPath;
  const f = fs.readdirSync(scrivPath).find((x) => x.endsWith('.scrivx'));
  if (!f) throw new Error('No .scrivx file in ' + scrivPath + '. Is this a Scrivener 3 project?');
  return path.join(scrivPath, f);
}

function readProject(scrivPath) {
  const scrivx = findScrivx(scrivPath);
  const dir = path.dirname(scrivx);
  const xml = parseXml(fs.readFileSync(scrivx, 'utf8'));
  if (!xml || xml.name !== 'ScrivenerProject') throw new Error('Not a Scrivener project file: ' + scrivx);
  const dataDir = path.join(dir, 'Files', 'Data');
  if (!fs.existsSync(dataDir)) throw new Error('This looks like a Scrivener 2 project (no Files/Data). Open it in Scrivener 3 once to update it, then import again.');

  const statuses = {};
  for (const s of kids(child(child(xml, 'StatusSettings'), 'StatusItems'), 'Status')) statuses[s.attrs.ID] = s.text.trim();
  const labels = {};
  for (const l of kids(child(child(xml, 'LabelSettings'), 'Labels'), 'Label')) labels[l.attrs.ID] = l.text.trim();
  const sectionTypes = {};
  for (const t of kids(child(child(xml, 'SectionTypes'), 'TypeDefinitions'), 'Type')) sectionTypes[t.attrs.ID] = t.text.trim();
  const templateFolder = textOf(xml, 'TemplateFolderUUID');

  const read = (uuid, name) => {
    const f = path.join(dataDir, uuid, name);
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
  };

  const toItem = (node, parent) => {
    const md = child(node, 'MetaData');
    const uuid = node.attrs.UUID || node.attrs.ID;
    const statusId = textOf(md, 'StatusID');
    const labelId = textOf(md, 'LabelID');
    const item = {
      uuid,
      type: node.attrs.Type,
      title: textOf(node, 'Title') || 'Untitled',
      created: node.attrs.Created || null,
      modified: node.attrs.Modified || null,
      status: statusId && statuses[statusId] && statusId !== '-1' ? statuses[statusId] : null,
      label: labelId && labels[labelId] && labelId !== '-1' ? labels[labelId] : null,
      sectionType: sectionTypes[textOf(md, 'SectionType')] || null,
      includeInCompile: textOf(md, 'IncludeInCompile') === 'Yes',
      parent,
      children: []
    };
    item.binderPath = (parent ? parent.binderPath + '/' : '') + item.title;
    const rtf = read(uuid, 'content.rtf');
    item.text = rtf ? rtfToMarkdown(rtf) : '';
    item.synopsis = (read(uuid, 'synopsis.txt') || '').trim();
    const notes = read(uuid, 'notes.rtf');
    item.notes = notes ? rtfToMarkdown(notes).trim() : '';
    const files = fs.existsSync(path.join(dataDir, uuid)) ? fs.readdirSync(path.join(dataDir, uuid)) : [];
    item.media = files.filter((f) => /^content\./.test(f) && !/\.(rtf|txt)$/.test(f)).map((f) => path.join(dataDir, uuid, f));
    item.snapshots = readSnapshots(dir, uuid);
    item.children = kids(child(node, 'Children'), 'BinderItem').map((c) => toItem(c, item));
    return item;
  };

  const binder = kids(child(xml, 'Binder'), 'BinderItem').map((b) => toItem(b, null));
  return { dir, identifier: xml.attrs.Identifier || null, creator: xml.attrs.Creator || null, modified: xml.attrs.Modified || null, binder, templateFolder };
}

function readSnapshots(dir, uuid) {
  const sdir = path.join(dir, 'Snapshots', uuid + '.snapshots');
  if (!fs.existsSync(sdir)) return [];
  const index = fs.existsSync(path.join(sdir, 'index.xml')) ? parseXml(fs.readFileSync(path.join(sdir, 'index.xml'), 'utf8')) : null;
  const out = [];
  const seen = new Set();
  for (const s of kids(index, 'Snapshot')) {
    const date = textOf(s, 'Date');
    const stamp = date.replace(/[: ]/g, '-').replace(/-([+-]\d{4})$/, '$1');
    const file = path.join(sdir, stamp + '.rtf');
    if (!fs.existsSync(file)) continue;
    seen.add(path.basename(file));
    out.push({ stamp, date, title: textOf(s, 'Title'), text: rtfToMarkdown(fs.readFileSync(file, 'utf8')) });
  }
  for (const f of fs.readdirSync(sdir).filter((x) => x.endsWith('.rtf') && !seen.has(x)).sort()) {
    out.push({ stamp: f.slice(0, -4), date: null, title: '', text: rtfToMarkdown(fs.readFileSync(path.join(sdir, f), 'utf8')) });
  }
  return out;
}

/*  PLANNING THE BOOK  */

// Neo-style ids. The Scrivener UUID never becomes an id: it lives in the
// map, so the book stays the app's own after the import is retired.
let idSeq = 0;
const newId = (prefix) => prefix + '-' + Date.now().toString(36) + (idSeq++).toString(36) + '-' + Math.random().toString(36).slice(2, 6);

// Draft folder > parts > chapters > scenes. A manuscript without part
// folders gets one unnamed part. A text document standing where a chapter
// would be is a chapter of its own; its text (split at scene breaks) and
// any documents under it are its scenes. Folders deeper than a chapter
// are flattened into it, in binder order.
function planBook(project, opts = {}) {
  const draft = project.binder.find((b) => b.type === 'DraftFolder');
  if (!draft) throw new Error('No Manuscript (Draft) folder in this project.');
  const parts = [];
  const scenes = [];
  const notices = [];

  const hasFolderChildren = draft.children.some((c) => c.type === 'Folder' && c.children.some((g) => g.type === 'Folder' || g.children.length));
  const partNodes = hasFolderChildren ? draft.children : [{ uuid: draft.uuid, title: '', children: draft.children, implicit: true }];

  // A scene break is the boundary between scene files, so a document
  // with breaks in it becomes one scene per piece (keyed uuid#2, #3...).
  const sceneFrom = (item, chapter) => {
    const pieces = item.text.split(/\n\n\* \* \*\n\n/);
    return pieces.map((text, k) => {
      if (k > 0 && !text.endsWith('\n')) text += '\n';
      if (pieces.length > 1 && k < pieces.length - 1) text += '\n';
      return {
        key: item.uuid + (pieces.length > 1 && k > 0 ? '#' + (k + 1) : ''),
        uuid: item.uuid,
        piece: pieces.length > 1 ? k + 1 : null,
        binderPath: item.binderPath,
        title: pieces.length > 1 && k > 0 ? item.title + ' (' + (k + 1) + ')' : item.title,
        text: text.trim() ? text.trim() + '\n' : '',
        status: item.status,
        label: item.label,
        synopsis: k === 0 ? item.synopsis : '',
        notes: k === 0 ? item.notes : '',
        sectionType: item.sectionType,
        created: item.created,
        modified: item.modified,
        snapshots: k === 0 ? item.snapshots : [],
        chapter: chapter.key
      };
    });
  };

  const scenesUnder = (node, chapter) => {
    const out = [];
    for (const c of node.children) {
      if (c.type === 'Folder') {
        if (c.text.trim()) out.push(...sceneFrom(c, chapter));
        notices.push('Folder "' + c.title + '" inside chapter "' + chapter.title + '" was flattened into the chapter.');
        out.push(...scenesUnder(c, chapter));
      } else if (c.type === 'Text') {
        out.push(...sceneFrom(c, chapter));
        if (c.children.length) out.push(...scenesUnder(c, chapter));
      } else notices.push('Skipped a ' + c.type + ' item "' + c.title + '" in chapter "' + chapter.title + '".');
    }
    return out;
  };

  for (const p of partNodes) {
    const part = { key: p.implicit ? null : p.uuid, title: p.title, chapters: [] };
    for (const c of p.children) {
      const chapter = { key: c.uuid, title: c.title, scenes: [] };
      let found;
      if (c.type === 'Folder') {
        found = [];
        if (c.text.trim()) found.push(...sceneFrom(c, chapter));
        found.push(...scenesUnder(c, chapter));
      } else if (c.type === 'Text') {
        // a single-document chapter: split at its scene breaks
        found = sceneFrom(c, chapter);
        found.push(...scenesUnder(c, chapter));
      } else {
        notices.push('Skipped a ' + c.type + ' item "' + c.title + '" in the manuscript.');
        continue;
      }
      chapter.scenes = found.map((s) => s.key);
      scenes.push(...found);
      part.chapters.push(chapter);
    }
    parts.push(part);
  }

  // Proposals: a short first document in a chapter with more than one scene
  // is offered as a scene type for the writer to confirm. The type's name
  // and the length are settings, so any book can use it its own way.
  const proposal = opts.proposeShortFirst === false ? null : { type: 'epigraph', maxWords: 120, ...(opts.proposeShortFirst || {}) };
  if (proposal) {
    for (const ch of parts.flatMap((p) => p.chapters)) {
      if (ch.scenes.length < 2) continue;
      const first = scenes.find((s) => s.key === ch.scenes[0]);
      const words = wordCount(first.text);
      if (first.piece === null && words > 0 && words <= proposal.maxWords) first.proposedType = { type: proposal.type, reason: 'First scene in its chapter, ' + words + ' words' };
    }
  }

  return { title: opts.title || draftTitle(project), parts, scenes, notices };
}

function draftTitle(project) {
  return path.basename(project.dir).replace(/\.scriv$/i, '');
}

// Everything outside the manuscript that holds something: top-level
// documents, front matter, research and notes with content, the trash.
// Templates and empty items are skipped.
function planArchive(project) {
  const items = [];
  const skipped = [];
  const visit = (item, trail) => {
    if (item.uuid === project.templateFolder) {
      skipped.push(item.binderPath + ' (templates)');
      return;
    }
    const here = trail.concat(safeName(item.title) + ' (' + item.uuid.slice(0, 8) + ')');
    const hasText = !!item.text.trim() || !!item.synopsis || !!item.notes;
    if (hasText || item.media.length) items.push({ item, dir: trail, name: here[here.length - 1] });
    for (const c of item.children) visit(c, item.children.length ? here : trail);
    if (!hasText && !item.media.length && !item.children.length) skipped.push(item.binderPath + ' (empty)');
  };
  for (const top of project.binder) {
    if (top.type === 'DraftFolder') continue;
    visit(top, []);
  }
  return { items, skipped };
}

function safeName(s) {
  // oxlint-disable-next-line no-control-regex -- control characters can't go in a file name
  return String(s).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/^\.+/, '').trim().slice(0, 80) || 'Untitled';
}

/*  WRITING  */

const hash = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
const readJson = (f, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return fallback;
  }
};
const readText = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null);

// Write only when the bytes differ: the library may be synced, and an
// unchanged file must not look changed to the other machine.
function writeIfChanged(file, content, dry) {
  if (readText(file) === content) return false;
  if (!dry) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, content);
    fs.renameSync(tmp, file);
  }
  return true;
}
const jsonText = (o) => JSON.stringify(o, null, 2) + '\n';

function stampNow(now) {
  const d = now || new Date();
  const p = (x) => String(x).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '-' + p(d.getHours()) + '-' + p(d.getMinutes()) + '-' + p(d.getSeconds());
}

function snapshotText(meta, text) {
  const head = ['---'];
  for (const [k, v] of Object.entries(meta)) if (v) head.push(k + ': ' + JSON.stringify(v));
  head.push('---', '');
  return head.join('\n') + text;
}

function importScrivener(scrivPath, bookDir, opts = {}) {
  const dry = !!opts.dryRun;
  const now = opts.now || new Date();
  const stamp = stampNow(now);
  const project = readProject(scrivPath);
  const plan = planBook(project, opts);
  const archive = planArchive(project);

  const mapPath = path.join(bookDir, '.import', 'scrivener-map.json');
  const prev = readJson(mapPath, {});
  prev.scenes = prev.scenes || {};
  prev.chapters = prev.chapters || {};
  prev.archive = prev.archive || {};
  if (prev.project && project.identifier && prev.project !== project.identifier && !opts.force) {
    throw new Error('This book was imported from a different Scrivener project (' + prev.project + '). Use --force to import anyway.');
  }
  const map = { format: FORMAT_VERSION, project: project.identifier, source: opts.sourceLabel || project.dir, lastImport: now.toISOString(), chapters: {}, scenes: {}, archive: {} };
  const report = { added: [], updated: [], conflicts: [], twins: [], unpaired: [], unchanged: 0, moved: [], removed: [], proposed: [], snapshotsImported: 0, archived: 0, archiveSkipped: archive.skipped, notices: plan.notices, words: 0, written: 0 };
  // every write goes through here, so an import that changed nothing can say so
  const put = (file, content) => {
    const w = writeIfChanged(file, content, dry);
    if (w) report.written++;
    return w;
  };

  // ids: known Scrivener items keep theirs, new ones get new ones
  const chapterId = (key, title) => {
    const id = (prev.chapters[key] && prev.chapters[key].id) || newId('ch');
    map.chapters[key] = { id, title };
    return id;
  };
  const sceneId = (key) => (prev.scenes[key] && prev.scenes[key].id) || newId('sc');

  const chapterOrder = [];
  const chapters = {};
  const partIds = [];
  const where = {};
  for (const part of plan.parts) {
    if (part.key) {
      const pid = chapterId(part.key, part.title);
      chapterOrder.push(pid);
      chapters[pid] = { title: part.title, scenes: [] };
      partIds.push(pid);
    }
    for (const ch of part.chapters) {
      const cid = chapterId(ch.key, ch.title);
      chapterOrder.push(cid);
      chapters[cid] = { title: ch.title, scenes: [] };
      ch.scenes.forEach((key, k) => {
        const id = sceneId(key);
        chapters[cid].scenes.push(id);
        where[key] = { id, chapter: cid, chapterTitle: ch.title, index: k };
      });
    }
  }

  const scenesDir = path.join(bookDir, 'scenes');
  for (const s of plan.scenes) {
    const { id } = where[s.key];
    const mdFile = path.join(scenesDir, id + '.md');
    const metaFile = path.join(scenesDir, id + '.meta.json');
    const before = prev.scenes[s.key];
    const current = readText(mdFile);
    const fresh = s.text;
    report.words += wordCount(fresh);
    // an asterisk with no partner shows as a literal * (or italicises too much)
    const unpaired = fresh.split('\n\n').filter((para) => (para.replace(/\\\*/g, '').match(/\*/g) || []).length % 2).length;
    if (unpaired) report.unpaired.push(s.title + ' (' + where[s.key].chapterTitle + '): ' + unpaired + ' paragraph' + (unpaired === 1 ? '' : 's'));

    if (current === null) {
      put(mdFile, fresh);
      report.added.push(s.title);
    } else if (current === fresh) {
      report.unchanged++;
    } else if (before && before.hash === hash(fresh)) {
      // Scrivener's text is as it was last time: the change was made here. Keep it.
      report.unchanged++;
    } else if (before && before.hash !== hash(current)) {
      // changed here and in Scrivener: the text here stays, and Scrivener's
      // arrives as a scene of its own right after it
      const twin = newId('sc');
      put(path.join(scenesDir, twin + '.md'), fresh);
      put(path.join(scenesDir, twin + '.meta.json'), jsonText({ id: twin, title: s.title + ' (from Scrivener)', type: DEFAULT_TYPE, twinOf: id, words: wordCount(fresh), source: { scrivener: { uuid: s.uuid, piece: s.piece, importedAt: now.toISOString() } } }));
      const list = chapters[where[s.key].chapter].scenes;
      list.splice(list.indexOf(id) + 1, 0, twin);
      report.conflicts.push(s.title + ' (' + where[s.key].chapterTitle + ')');
      report.twins.push(twin);
    } else {
      put(path.join(bookDir, 'history', id, stamp + '.md'), snapshotText({ title: 'Before re-import from Scrivener', date: now.toISOString(), source: 'previous import' }, current));
      put(mdFile, fresh);
      report.updated.push(s.title);
    }

    // Scrivener's own snapshots, once each
    for (const snap of s.snapshots) {
      const f = path.join(bookDir, 'history', id, snap.stamp + '.md');
      if (fs.existsSync(f)) continue;
      put(f, snapshotText({ title: snap.title, date: snap.date, source: 'Scrivener snapshot' }, snap.text));
      report.snapshotsImported++;
    }

    // metadata: the importer's own fields are refreshed, the rest are kept
    const meta = readJson(metaFile, {});
    const next = { id, title: s.title, type: DEFAULT_TYPE, ...meta };
    Object.assign(next, {
      id,
      title: s.title,
      status: s.status,
      synopsis: s.synopsis,
      notes: s.notes,
      label: s.label,
      words: wordCount(fresh),
      source: { ...(meta.source || {}), scrivener: { uuid: s.uuid, piece: s.piece, binderPath: s.binderPath, sectionType: s.sectionType, created: s.created, modified: s.modified } }
    });
    if (s.proposedType) {
      const tp = meta.typeProposal;
      const decided = tp && tp.type === s.proposedType.type && tp.decision;
      if (next.type === DEFAULT_TYPE && !decided) {
        next.typeProposal = { type: s.proposedType.type, reason: s.proposedType.reason, decision: null };
        report.proposed.push({ id, title: s.title, chapter: where[s.key].chapterTitle, type: s.proposedType.type, reason: s.proposedType.reason });
      }
    } else if (next.typeProposal && !next.typeProposal.decision) delete next.typeProposal;
    if (JSON.stringify(next) !== JSON.stringify(readJson(metaFile, null))) put(metaFile, jsonText(next));

    if (before && before.chapter && before.chapter !== where[s.key].chapter) report.moved.push(s.title + ' (now in ' + where[s.key].chapterTitle + ')');
    map.scenes[s.key] = { id, hash: hash(fresh), chapter: where[s.key].chapter };
  }

  // scenes that left the manuscript go to the archive, never away
  for (const [key, was] of Object.entries(prev.scenes)) {
    if (map.scenes[key] || !was || !was.id) continue;
    const dest = path.join(bookDir, 'archive', 'removed', stamp);
    let moved = false;
    for (const ext of ['.md', '.meta.json']) {
      const f = path.join(scenesDir, was.id + ext);
      if (!fs.existsSync(f)) continue;
      moved = true;
      if (!dry) {
        fs.mkdirSync(dest, { recursive: true });
        fs.renameSync(f, path.join(dest, was.id + ext));
      }
    }
    if (moved) {
      report.removed.push(was.id + ' (Scrivener ' + key + ')');
      report.written++;
    }
  }

  // book.json: the structure is Scrivener's, everything else is kept
  const bookFile = path.join(bookDir, 'book.json');
  const book = readJson(bookFile, null);
  if (book) keepAppMade(book, prev, map, chapters, chapterOrder, scenesDir);
  const folder = path.basename(path.resolve(bookDir));
  const types = book && book.sceneTypes && typeof book.sceneTypes === 'object' ? book.sceneTypes : {};
  if (!types[DEFAULT_TYPE]) types[DEFAULT_TYPE] = { label: 'Scene' };
  const kinds = {};
  for (const [cid, kind] of Object.entries((book && book.chapterKinds) || {})) if (chapters[cid] && kind !== 'part') kinds[cid] = kind;
  for (const pid of partIds) kinds[pid] = 'part';
  const nextBook = {
    ...(book || {
      id: folder.startsWith('book-') ? folder : 'book-' + folder,
      title: opts.title || plan.title,
      subtitle: '',
      series: '',
      author: opts.author || '',
      wordGoal: 0,
      created: now.toISOString(),
      tabNames: { notes: 'Notes', outline: 'Outline' }
    }),
    storage: 'scenes-md',
    chapterOrder,
    chapterKinds: kinds,
    chapters,
    sceneTypes: types,
    source: { scrivener: { project: project.identifier, creator: project.creator } }
  };
  // (compared as data: the app writes the same JSON in its own layout)
  if (!book || JSON.stringify({ ...book, modified: 0 }) !== JSON.stringify({ ...nextBook, modified: 0 })) {
    nextBook.modified = now.toISOString();
    put(bookFile, jsonText(nextBook));
  }

  // the archive: a readable mirror of what sits outside the manuscript
  const archiveRoot = path.join(bookDir, 'archive', 'scrivener');
  for (const a of archive.items) {
    const it = a.item;
    const rel = path.join(...a.dir, a.name);
    const was = prev.archive[it.uuid];
    if (was && was.path !== rel && fs.existsSync(path.join(archiveRoot, was.path + '.md')) && !dry) {
      fs.mkdirSync(path.dirname(path.join(archiveRoot, rel)), { recursive: true });
      fs.renameSync(path.join(archiveRoot, was.path + '.md'), path.join(archiveRoot, rel + '.md'));
      report.written++;
    }
    const body = snapshotText({ title: it.title, scrivener: it.uuid, binderPath: it.binderPath, status: it.status, label: it.label, synopsis: it.synopsis }, it.text + (it.notes ? '\n## Notes\n\n' + it.notes + '\n' : ''));
    if (it.text.trim() || it.synopsis || it.notes) if (put(path.join(archiveRoot, rel + '.md'), body)) report.archived++;
    for (const m of it.media) {
      const dest = path.join(archiveRoot, rel + path.extname(m));
      if (!fs.existsSync(dest) || !fs.readFileSync(dest).equals(fs.readFileSync(m))) {
        if (!dry) {
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.copyFileSync(m, dest);
        }
        report.archived++;
        report.written++;
      }
    }
    map.archive[it.uuid] = { path: rel };
  }

  // the map changes only when something in it did (lastImport aside)
  // (or where it was read from: a backup .zip of the same project is the same project)
  const same = JSON.stringify({ ...prev, lastImport: 0, source: 0 }) === JSON.stringify({ ...map, lastImport: 0, source: 0 });
  if (!same) put(mapPath, jsonText(map));
  // nothing changed: nothing written, the last report included
  report.nothingChanged = report.written === 0;
  report.text = reportText(report, plan, project, now, dry, opts);
  if (!report.nothingChanged) writeIfChanged(path.join(bookDir, '.import', 'last-report.md'), report.text, dry);
  report.bookFile = bookFile;
  return report;
}

// Scenes and chapters made in the app (or twins from an earlier import)
// aren't in Scrivener, so its structure alone would drop them from the
// book. Each stays after what came before it last time: a scene after the
// scene before it (wherever Scrivener put that one now), a chapter after
// the chapter before it.
function keepAppMade(book, prev, map, chapters, chapterOrder, scenesDir) {
  const fromScrivener = new Set([...Object.values(prev.scenes), ...Object.values(map.scenes)].map((x) => x && x.id).filter(Boolean));
  const scrivChapters = new Set([...Object.values(prev.chapters), ...Object.values(map.chapters)].map((x) => x && x.id).filter(Boolean));
  const placed = new Set(Object.values(chapters).flatMap((c) => c.scenes));
  const oldOrder = Array.isArray(book.chapterOrder) ? book.chapterOrder : [];
  const oldChapters = book.chapters && typeof book.chapters === 'object' ? book.chapters : {};
  const exists = (id) => fs.existsSync(path.join(scenesDir, id + '.md'));
  // chapters made in the app, after the chapter before them
  let after = null;
  for (const cid of oldOrder) {
    if (chapters[cid]) { after = cid; continue; }
    if (scrivChapters.has(cid) || !oldChapters[cid]) continue;
    const scenes = (oldChapters[cid].scenes || []).filter((id) => !fromScrivener.has(id) && !placed.has(id) && exists(id));
    if (!scenes.length) continue;
    chapters[cid] = { title: oldChapters[cid].title || '', scenes };
    scenes.forEach((id) => placed.add(id));
    chapterOrder.splice(after ? chapterOrder.indexOf(after) + 1 : 0, 0, cid);
    after = cid;
  }
  // scenes made in the app, after the scene before them
  for (const cid of oldOrder) {
    let anchor = null;
    for (const id of (oldChapters[cid] && oldChapters[cid].scenes) || []) {
      if (placed.has(id)) { anchor = id; continue; }
      if (fromScrivener.has(id) || !exists(id)) continue;
      let list;
      let at;
      if (anchor) {
        list = Object.values(chapters).find((c) => c.scenes.includes(anchor)).scenes;
        at = list.indexOf(anchor) + 1;
      } else if (chapters[cid]) {
        list = chapters[cid].scenes;
        at = 0;
      } else continue;
      list.splice(at, 0, id);
      placed.add(id);
      anchor = id;
    }
  }
}

function reportText(r, plan, project, now, dry, opts = {}) {
  const chapters = plan.parts.reduce((n, p) => n + p.chapters.length, 0);
  const parts = plan.parts.filter((p) => p.key).length;
  const L = [];
  L.push('# Scrivener import' + (dry ? ' (dry run, nothing written)' : ''), '');
  L.push('- When: ' + now.toISOString());
  L.push('- From: ' + (opts.sourceLabel || project.dir) + (project.creator ? ' (' + project.creator + ')' : ''));
  L.push('- Book: ' + parts + ' parts, ' + chapters + ' chapters, ' + plan.scenes.length + ' scenes, ' + r.words.toLocaleString('en-US') + ' words');
  L.push('- New scenes: ' + r.added.length + ', updated: ' + r.updated.length + ', unchanged: ' + r.unchanged + ', removed: ' + r.removed.length);
  L.push('- Scrivener snapshots brought in: ' + r.snapshotsImported + ', archive files written: ' + r.archived, '');
  const list = (title, arr) => {
    if (!arr.length) return;
    L.push('## ' + title, '');
    for (const x of arr) L.push('- ' + x);
    L.push('');
  };
  if (r.nothingChanged) L.push('Nothing changed.', '');
  list('Changed both here and in Scrivener (both kept: Scrivener\'s text is the scene right after, titled "(from Scrivener)")', r.conflicts);
  list('Updated from Scrivener (previous text snapshotted)', r.updated);
  list('Moved to another chapter', r.moved);
  list('An asterisk without its partner (check the italics)', r.unpaired);
  list('Gone from the manuscript (moved to archive/removed)', r.removed);
  if (r.proposed.length) {
    L.push('## Scene types to confirm', '');
    L.push('Accept with `npm run import:scrivener -- accept <book folder>` (all) or name scene ids; reject with `reject`.', '');
    for (const p of r.proposed) L.push('- `' + p.id + '` ' + p.chapter + ' / ' + p.title + ': ' + p.type + '? (' + p.reason + ')');
    L.push('');
  }
  list('Not imported', r.archiveSkipped);
  list('Notes', r.notices);
  return L.join('\n');
}

/*  CONFIRMING SCENE TYPES  */

// accept: the proposed type becomes the scene's type and is added to the
// book's scene types. reject: the proposal is kept as declined, so a
// re-import doesn't offer it again.
function decideTypes(bookDir, decision, ids) {
  const scenesDir = path.join(bookDir, 'scenes');
  const bookFile = path.join(bookDir, 'book.json');
  const book = readJson(bookFile, null);
  if (!book) throw new Error('No book.json in ' + bookDir);
  const changed = [];
  for (const f of fs.readdirSync(scenesDir).filter((x) => x.endsWith('.meta.json'))) {
    const meta = readJson(path.join(scenesDir, f), null);
    if (!meta || !meta.typeProposal || meta.typeProposal.decision) continue;
    if (ids.length && !ids.includes(meta.id)) continue;
    meta.typeProposal.decision = decision;
    if (decision === 'accepted') {
      meta.type = meta.typeProposal.type;
      book.sceneTypes = book.sceneTypes || {};
      if (!book.sceneTypes[meta.type]) book.sceneTypes[meta.type] = { label: meta.type[0].toUpperCase() + meta.type.slice(1) };
    }
    writeIfChanged(path.join(scenesDir, f), jsonText(meta));
    changed.push(meta.id + ' ' + meta.title);
  }
  writeIfChanged(bookFile, jsonText(book));
  return changed;
}

/*  BACKUP ZIPS  */

// Scrivener's backups are zips of the .scriv folder. Unpack to a temporary
// folder and hand back the project inside it.
async function unpackBackup(zipFile, intoDir) {
  const JSZip = require('jszip');
  const zip = await JSZip.loadAsync(fs.readFileSync(zipFile));
  for (const [name, entry] of Object.entries(zip.files)) {
    const dest = path.join(intoDir, name);
    if (!dest.startsWith(intoDir + path.sep)) continue;
    if (entry.dir) fs.mkdirSync(dest, { recursive: true });
    else {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, await entry.async('nodebuffer'));
    }
  }
  const find = (d, depth) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name === '__MACOSX') continue;
      const p = path.join(d, e.name);
      if (fs.readdirSync(p).some((x) => x.endsWith('.scrivx'))) return p;
      if (depth < 3) {
        const r = find(p, depth + 1);
        if (r) return r;
      }
    }
    return null;
  };
  if (fs.readdirSync(intoDir).some((x) => x.endsWith('.scrivx'))) return intoDir;
  const found = find(intoDir, 0);
  if (!found) throw new Error('No Scrivener project inside ' + zipFile);
  return found;
}

module.exports = { importScrivener, decideTypes, unpackBackup, readProject, planBook, planArchive, rtfToMarkdown, parseXml, wordCount };
