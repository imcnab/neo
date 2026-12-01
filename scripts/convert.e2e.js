// End-to-end test for Book → Convert to Scene Files…: a made-up book kept
// as chapter files is converted in place, and the book exports the same
// before and after (Markdown, Word and EPUB). Run with
// `npm run test:e2e -- convert`.

'use strict';

const { app, BrowserWindow, dialog } = require('electron');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

for (const name of fs.readdirSync(os.tmpdir())) {
  const pid = /^neo-convert-test-(\d+)-/.exec(name);
  if (!pid || +pid[1] === process.pid) continue;
  try { process.kill(+pid[1], 0); continue; } catch (err) { if (err.code === 'EPERM') continue; }
  fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true });
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `neo-convert-test-${process.pid}-`));
app.setPath('userData', path.join(tmp, 'app'));
app.setPath('documents', tmp);
const lib = path.join(tmp, 'NEO Library');
const BOOK = 'book-convert-test';
const dir = path.join(lib, BOOK);
fs.mkdirSync(path.join(dir, 'chapters'), { recursive: true });
fs.writeFileSync(path.join(lib, 'library.json'), JSON.stringify({
  authorName: '', penNames: [], firstRunDone: true, moreFeatures: true, pageTheme: 'night',
  shelves: [{ id: 'shelf-1', name: 'Works in Progress', bookIds: [BOOK] }]
}));
const CHAPTERS = {
  'ch-a': '<p>An opening line, <i>quietly</i>.</p><p>A second paragraph with <b>bold</b> words.</p><p class="scene-break">***</p><p>The next scene starts here.</p>',
  'ch-b': '<p>Chapter two begins.</p><p class="scene-break">***</p><p>Its second scene.</p><p class="scene-break">***</p><p>And a third, “with quotes” — and a dash.</p>'
};
for (const [id, html] of Object.entries(CHAPTERS)) fs.writeFileSync(path.join(dir, 'chapters', id + '.html'), html);
fs.writeFileSync(path.join(dir, 'book.json'), JSON.stringify({
  id: BOOK, title: 'Chapter Files', author: 'Test', created: '2026-12-01T00:00:00Z',
  chapterOrder: ['ch-a', 'ch-b'], chapterTitles: { 'ch-a': 'Alpha', 'ch-b': 'Beta' },
  tabNames: { notes: 'Notes', outline: 'Outline' }
}, null, 2));
// the confirmation answers Convert
dialog.showMessageBox = async () => ({ response: 0 });
const loadFile = BrowserWindow.prototype.loadFile;
BrowserWindow.prototype.loadFile = function (file, opts) {
  return loadFile.call(this, path.resolve(__dirname, '..', file), opts);
};
require('../main.js');

let wc;
const js = (code) => wc.executeJavaScript(code, true);
const tick = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// the book's exports, minus what changes from one run to the next
const exportsNow = () => js(`(async () => {
  const d = bookExportData();
  const docx = buildDocxEntries(bookExportData()).find((e) => e.path === 'word/document.xml').content;
  const epub = (await buildEpubEntries(bookExportData())).filter((e) => /ch\\d+\\.xhtml$/.test(e.path)).map((e) => e.content).join('\\n');
  return { md: buildMd(d), docx, epub, words: bookWordCount() };
})()`);
let before;

test('the book as chapter files', async () => {
  before = await exportsNow();
  assert.ok(before.md.includes('quietly') && before.epub.includes('third'));
  assert.ok(!(await js(`sceneBook()`)));
});

test('converting writes scene files, keeps the chapter files aside, and reopens the book', async () => {
  await js(`convertBookToScenes()`);
  for (let i = 0; i < 60 && !fs.existsSync(path.join(dir, 'chapters.converted')); i++) await tick(100);
  await tick(800);
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'book.json'), 'utf8'));
  assert.equal(m.storage, 'scenes-md');
  assert.deepEqual(m.chapterOrder, ['ch-a', 'ch-b']);
  assert.deepEqual(Object.values(m.chapters).map((c) => c.scenes.length), [2, 3]);
  assert.equal(m.chapters['ch-b'].title, 'Beta');
  assert.equal(fs.readdirSync(path.join(dir, 'scenes')).filter((f) => f.endsWith('.md')).length, 5);
  assert.ok(!fs.existsSync(path.join(dir, 'chapters')));
  assert.equal(fs.readFileSync(path.join(dir, 'chapters.converted', 'ch-a.html'), 'utf8'), CHAPTERS['ch-a']);
  assert.ok(await js(`!!book && book.id === ${JSON.stringify(BOOK)} && sceneBook()`), 'the book is open again, as scene files');
  const snaps = fs.readdirSync(dir).filter((f) => /snap/i.test(f));
  assert.ok(snaps.length, 'a snapshot was taken first');
});

test('the book exports the same as before', async () => {
  const after = await exportsNow();
  assert.equal(after.words, before.words);
  assert.equal(after.md, before.md);
  assert.equal(after.docx, before.docx);
  assert.equal(after.epub, before.epub);
});

test('converting again is refused, and nothing changes', async () => {
  const json = fs.readFileSync(path.join(dir, 'book.json'), 'utf8');
  await js(`convertBookToScenes()`);
  await tick(500);
  assert.equal(fs.readFileSync(path.join(dir, 'book.json'), 'utf8'), json);
});

test('in a library that is a series, a new book is made of scene files and joins the series', async () => {
  const plain = await js(`window.neo.createBook({ title: 'Plain' })`);
  assert.equal(plain.storage, undefined);
  fs.writeFileSync(path.join(lib, 'series.json'), JSON.stringify({ books: [BOOK] }));
  const made = await js(`window.neo.createBook({ title: 'Sequel' })`);
  assert.equal(made.storage, 'scenes-md');
  assert.ok(fs.existsSync(path.join(lib, made.id, 'scenes')) && !fs.existsSync(path.join(lib, made.id, 'chapters')));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(lib, 'series.json'), 'utf8')).books, [BOOK, made.id]);
});

async function main() {
  await app.whenReady();
  let failed = 0;
  try {
    let win;
    while (!(win = BrowserWindow.getAllWindows()[0])) await tick(50);
    wc = win.webContents;
    win.setBounds({ width: 1200, height: 800 });
    while (!(await js(`typeof library !== 'undefined' && !!library`).catch(() => false))) await tick(50);
    await tick(300);
    await js(`(async () => { document.getElementById('firstrun').hidden = true; await openBook(${JSON.stringify(BOOK)}); })()`);
    await tick(500);
    win.focus();
    for (const t of tests) {
      try {
        await t.fn();
        console.log('ok   ' + t.name);
      } catch (err) {
        failed++;
        console.log('FAIL ' + t.name + '\n     ' + String(err.message).replace(/\n/g, '\n     '));
      }
    }
  } catch (err) {
    failed++;
    console.log('FAIL setup\n     ' + (err && err.stack || err));
  }
  console.log(`${tests.length - failed} passed, ${failed} failed`);
  app.exit(failed ? 1 : 0);
}
main();
