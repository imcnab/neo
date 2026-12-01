// NEO — a Scrivener import, in a process of its own (main.js: import:scrivener)
//
// A big project (hundreds of documents, years of snapshots) takes a while
// to read, and NEO's main process must never wait on it: the window stays
// free while this runs, and main.js ends it if it overruns.
//
// Message in:  { source, libraryDir, opts }  source: a .scriv folder or a backup .zip
//              (or { source, bookDir, opts } to import into that folder)
// Message out: { ok: true, report } or { ok: false, error }
//
// With a library: the book this project was imported into before (its
// .import/scrivener-map.json names the project) is updated; a project seen
// for the first time gets a new book folder.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { importScrivener, unpackBackup } = require('./scrivener.js');

// the project's own id, from its .scrivx (without reading the whole project)
function projectIdentifier(project) {
  const scrivx = fs.readdirSync(project).find((f) => f.endsWith('.scrivx'));
  if (!scrivx) throw new Error('This isn’t a Scrivener project (no .scrivx file inside).');
  const head = fs.readFileSync(path.join(project, scrivx), 'utf8').slice(0, 4000);
  const m = /<ScrivenerProject\b[^>]*\bIdentifier="([^"]+)"/.exec(head);
  return m ? m[1] : null;
}

// the library's book for this project, or a new folder for it
function bookFor(libraryDir, identifier, name) {
  if (identifier) {
    for (const f of fs.readdirSync(libraryDir)) {
      if (!f.startsWith('book-')) continue;
      try {
        const map = JSON.parse(fs.readFileSync(path.join(libraryDir, f, '.import', 'scrivener-map.json'), 'utf8'));
        if (map.project === identifier) return { bookDir: path.join(libraryDir, f), created: false };
      } catch { /* not an imported book */ }
    }
  }
  const slug = String(name).replace(/\.zip$/i, '').replace(/\.scriv$/i, '').normalize('NFD').replace(/\p{M}/gu, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
  const id = 'book-' + (slug ? slug + '-' : '') + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
  return { bookDir: path.join(libraryDir, id), created: true };
}

async function run({ source, bookDir, libraryDir, opts }) {
  let project = source;
  let tmp = null;
  try {
    const isZip = fs.statSync(source).isFile() && fs.readFileSync(source).subarray(0, 2).toString() === 'PK';
    if (isZip) {
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-scrivener-'));
      project = await unpackBackup(path.resolve(source), tmp);
    }
    let created = false;
    if (!bookDir) ({ bookDir, created } = bookFor(libraryDir, projectIdentifier(project), path.basename(source)));
    const o = { ...(opts || {}) };
    if (o.now) o.now = new Date(o.now);
    o.sourceLabel = o.sourceLabel || path.basename(source);
    const r = importScrivener(project, bookDir, o);
    return {
      bookId: path.basename(bookDir),
      created,
      text: r.text,
      nothingChanged: r.nothingChanged,
      added: r.added.length,
      updated: r.updated.length,
      conflicts: r.conflicts,
      moved: r.moved.length,
      removed: r.removed.length,
      unchanged: r.unchanged,
      proposed: r.proposed,
      words: r.words
    };
  } finally {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.parentPort) {
  process.parentPort.once('message', async (e) => {
    try {
      process.parentPort.postMessage({ ok: true, report: await run(e.data) });
    } catch (err) {
      process.parentPort.postMessage({ ok: false, error: String((err && err.message) || err) });
    }
  });
}

module.exports = { run, bookFor, projectIdentifier };
