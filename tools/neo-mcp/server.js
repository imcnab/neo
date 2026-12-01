#!/usr/bin/env node
// NEO's tool server for reviews: a stdio MCP server that hands a reviewer
// the series, and only as much of it as its hat and horizon allow.
//
//   node tools/neo-mcp/server.js --library <path> --hat <blind|editor|series|author>
//                                [--horizon b1/ch05] --run <dir>
//
// The server, not the prompt, decides what the reviewer may see: every
// tool goes through series-model.js visible(), and a hat simply doesn't
// have the tools it shouldn't use (asking for one fails as an unknown
// tool). Everything it serves is appended to <run>/served.jsonl, so a pass
// keeps an exact record of what the reviewer knew. It writes nothing
// outside --run, except the author hat's write tools.
//
//   blind   next_scene, read_notes, write_notes, write_reader_log
//   editor  outline, read_scene, search, bible_list, bible_get, add_finding
//           (to the end of the horizon's book)
//   series  the editor's tools, up to the horizon (or all), and propose_bible_entry
//   author  outline, read_scene, search, bible_list, bible_get,
//           propose_bible_entry, edit_scene (everything; never for reviews)
//
// The blind reader sees what a reader sees: chapter titles and scene text,
// no ids, synopsis, status or type names; an epigraph arrives in its place.

'use strict';

const fs = require('fs');
const path = require('path');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { z } = require('zod');
const sm = require('../../series-model.js');

const TOOLS = {
  blind: ['next_scene', 'read_notes', 'write_notes', 'write_reader_log'],
  editor: ['outline', 'read_scene', 'search', 'bible_list', 'bible_get', 'add_finding'],
  series: ['outline', 'read_scene', 'search', 'bible_list', 'bible_get', 'add_finding', 'propose_bible_entry'],
  author: ['outline', 'read_scene', 'search', 'bible_list', 'bible_get', 'propose_bible_entry', 'edit_scene']
};

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const m = /^--([a-z-]+)$/.exec(argv[i]);
    if (m) out[m[1]] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : '';
  }
  return out;
}

const writeAtomic = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
};
const safeName = (s) => String(s || '').normalize('NFKD').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 60) || 'untitled';
const stamp = (d = new Date()) => d.toISOString().replace(/[:.]/g, '-');

// Build the server for one hat and horizon. Exported for the tests, which
// talk to it the way a reviewer does.
function createServer({ library, hat, horizon, run }) {
  if (!library || !fs.existsSync(library)) throw new Error('--library: no such folder');
  if (!run) throw new Error('--run: a folder for this pass is needed');
  const H = sm.hatHorizon(hat, horizon);
  fs.mkdirSync(run, { recursive: true });
  const served = path.join(run, 'served.jsonl');
  const series = () => sm.loadSeries(library);
  const see = (item) => sm.visible(item, hat, H);

  const server = new McpServer({ name: 'neo', version: '1.0.0' });
  const reply = (tool, input, value) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    fs.appendFileSync(served, JSON.stringify({ at: new Date().toISOString(), tool, args: input, response: text }) + '\n');
    return { content: [{ type: 'text', text }] };
  };
  // one name for "nothing there": the same whether it's past the horizon or never existed
  const NOT_FOUND = 'Not found.';
  const tool = (name, description, shape, fn) => {
    if (!TOOLS[hat].includes(name)) return;
    server.registerTool(name, { description, inputSchema: shape }, async (input) => reply(name, input, await fn(input || {})));
  };
  // a scene by id, if this hat may see it
  const sceneById = (id) => {
    const s = series().scenes.find((x) => x.id === id);
    return s && see(s) ? s : null;
  };
  const where = (s, ser) => {
    const b = ser.books.find((x) => x.n === s.book);
    const c = b.chapters.find((x) => x.n === s.chapter);
    return { book: b.title, chapter: c.title, position: sm.formatPos(s.pos) };
  };

  /*  THE BLIND READER  */

  const cursorFile = path.join(run, 'cursor.json');
  tool('next_scene', 'The next scene of the book, in reading order, after the last one you read. Says when a chapter ends, and when you have reached the end of what you are to read.', {}, () => {
    const ser = series();
    const list = ser.scenes.filter(see);
    let cur = { read: 0 };
    try { cur = JSON.parse(fs.readFileSync(cursorFile, 'utf8')); } catch { /* the first */ }
    if (cur.read >= list.length) return 'You have reached the end of what you are to read.';
    const s = list[cur.read];
    const prev = list[cur.read - 1];
    const next = list[cur.read + 1];
    const parts = [];
    const book = ser.books.find((b) => b.n === s.book);
    const ch = book.chapters.find((c) => c.n === s.chapter);
    if (!prev || prev.book !== s.book) parts.push('# ' + book.title);
    if (!prev || prev.book !== s.book || prev.chapter !== s.chapter) {
      if (ch.part) parts.push('## ' + ch.part);
      parts.push('## ' + (ch.title || 'Chapter ' + ch.n));
    }
    parts.push(sm.readerText(s.text));
    if (!next) parts.push('[End of chapter. You have reached the end of what you are to read.]');
    else if (next.book !== s.book || next.chapter !== s.chapter) parts.push('[End of chapter.]');
    // (the cursor moves only forward, and it is kept with the pass)
    writeAtomic(cursorFile, JSON.stringify({ read: cur.read + 1 }));
    return parts.join('\n\n');
  });
  const notesFile = path.join(run, 'context.md');
  tool('read_notes', 'Your own running notes (your Context file), as you last wrote them.', {}, () => {
    try { return fs.readFileSync(notesFile, 'utf8'); } catch { return '(No notes yet.)'; }
  });
  tool('write_notes', 'Replace your running notes (your Context file) with this text. Keep what you want to remember.', { text: z.string() }, ({ text }) => {
    writeAtomic(notesFile, String(text));
    return 'Saved.';
  });
  tool('write_reader_log', 'Write your diary and report for a chapter you have just read.', { chapter: z.string().describe('The chapter\'s title, as you met it'), diary: z.string(), report: z.string() }, ({ chapter, diary, report }) => {
    const dir = path.join(run, 'reader-log');
    const n = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.md')).length + 1 : 1;
    writeAtomic(path.join(dir, String(n).padStart(2, '0') + '-' + safeName(chapter) + '.md'), '# ' + chapter + '\n\n## Diary\n\n' + diary.trim() + '\n\n## Report\n\n' + report.trim() + '\n');
    return 'Saved.';
  });

  /*  EDITOR, SERIES REVIEWER, AUTHOR  */

  tool('outline', 'The books, their chapters and each chapter\'s scenes, by title, with each scene\'s id.', {}, () => {
    const ser = series();
    return ser.books.filter(see).map((b) => ({
      book: b.title,
      chapters: b.chapters.filter(see).map((c) => ({ chapter: c.title, part: c.part || undefined, scenes: c.scenes.filter(see).map((s) => ({ id: s.id, title: s.title || null, type: s.type })) })).filter((c) => c.scenes.length)
    }));
  });
  tool('read_scene', 'One scene\'s text, by its id (from outline or search).', { id: z.string() }, ({ id }) => {
    const s = sceneById(id);
    if (!s) return NOT_FOUND;
    return { id: s.id, title: s.title, type: s.type, ...where(s, series()), text: sm.readerText(s.text) };
  });
  tool('search', 'Find a word or phrase in the scenes (any case). Up to 30 places, each with its scene id and a little text around it.', { query: z.string().min(2) }, ({ query }) => {
    const ser = series();
    const q = String(query).toLowerCase();
    const hits = [];
    for (const s of ser.scenes) {
      if (!see(s)) continue;
      const text = sm.readerText(s.text);
      const low = text.toLowerCase();
      let i = low.indexOf(q);
      while (i !== -1 && hits.length < 30) {
        hits.push({ id: s.id, ...where(s, ser), text: text.slice(Math.max(0, i - 80), i + q.length + 80) });
        i = low.indexOf(q, i + q.length);
      }
    }
    return hits.length ? hits : 'No matches.';
  });
  tool('bible_list', 'The series bible: each entry\'s type, key and name.', {}, () => {
    return series().bible.filter(see).map((e) => ({ type: e.type, key: e.key, name: e.name, aliases: e.aliases }));
  });
  tool('bible_get', 'One bible entry, by its key (type/name, from bible_list).', { key: z.string() }, ({ key }) => {
    const e = series().bible.find((x) => x.key === key);
    if (!e || !see(e)) return NOT_FOUND;
    return { type: e.type, key: e.key, name: e.name, aliases: e.aliases, revealed: e.revealed, text: e.body };
  });
  tool('add_finding', 'Record a finding about a scene: quote its words exactly, say what kind of finding it is, and add your note.', {
    scene: z.string().describe('The scene\'s id'),
    quote: z.string().min(1).describe('Words copied exactly from the scene'),
    kind: z.string().describe('continuity, character, pacing, clarity, prose, fact, or another one-word kind'),
    note: z.string()
  }, ({ scene, quote, kind, note }) => {
    const s = sceneById(scene);
    if (!s) return NOT_FOUND;
    if (!sm.readerText(s.text).includes(quote)) return 'That quote isn\'t in the scene, word for word. Copy it exactly.';
    fs.appendFileSync(path.join(run, 'findings.jsonl'), JSON.stringify({ at: new Date().toISOString(), scene, position: sm.formatPos(s.pos), quote, kind, note }) + '\n');
    return 'Recorded.';
  });
  tool('propose_bible_entry', 'Propose a new series bible entry. It waits for the author; nothing goes into the bible itself.', {
    type: z.string().describe('character, place, thing, event…'),
    name: z.string(),
    aliases: z.array(z.string()).optional(),
    revealed: z.string().optional().describe('Where a reader first meets it: b1, b1/ch05 or b1/ch05/s3'),
    text: z.string()
  }, ({ type, name, aliases, revealed, text }) => {
    if (revealed) { try { sm.parseHorizon(revealed); } catch (err) { return err.message; } }
    // the author's proposals wait in the library; a reviewer's stay with its pass
    const root = hat === 'author' ? path.join(library, 'bible', '_proposed') : path.join(run, 'proposed');
    const file = path.join(root, safeName(type), safeName(name) + '.md');
    if (fs.existsSync(file)) return 'There is already a proposal by that name.';
    const front = { name, aliases: aliases || [], revealed: revealed || '', proposedBy: hat, proposed: new Date().toISOString() };
    writeAtomic(file, '---\n' + Object.entries(front).map(([k, v]) => k + ': ' + JSON.stringify(v)).join('\n') + '\n---\n' + text.trim() + '\n');
    return 'Proposed.';
  });
  tool('edit_scene', 'Replace a scene\'s text (Markdown: paragraphs, *italics*, **bold**). The text as it was is kept in the book\'s history first.', { id: z.string(), text: z.string() }, ({ id, text }) => {
    const s = sceneById(id);
    if (!s) return NOT_FOUND;
    const before = s.text;
    const next = String(text).replace(/\r\n/g, '\n').replace(/\n*$/, '\n');
    if (before === next) return 'Unchanged.';
    const bookDir = path.dirname(path.dirname(s.file));
    writeAtomic(path.join(bookDir, 'history', s.id, stamp() + '.md'), '---\ntitle: "Before an edit by the author\'s assistant"\ndate: "' + new Date().toISOString() + '"\n---\n' + before);
    writeAtomic(s.file, next);
    return 'Saved. The open book picks it up on its next look at the disk.';
  });

  return server;
}

async function main() {
  const a = args(process.argv.slice(2));
  const server = createServer({ library: a.library, hat: a.hat, horizon: a.horizon || '', run: a.run });
  await server.connect(new StdioServerTransport());
}

if (require.main === module) {
  main().catch((err) => {
    process.stderr.write('neo-mcp: ' + (err && err.message || err) + '\n');
    process.exit(1);
  });
}

module.exports = { createServer, TOOLS };
