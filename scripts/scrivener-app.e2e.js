// End-to-end tests for File → Import Scrivener Project… (C1–C3): a made-up
// Scrivener project becomes a book of scene files on the shelf and opens,
// the epigraph proposal is answered once for all, a re-import of the same
// project changes no file and says so, a scene changed both here and in
// Scrivener keeps both texts, and a backup .zip updates the same book.
// Run with `npm run test:e2e -- scrivener-app`.

'use strict';

const { app, BrowserWindow, dialog } = require('electron');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { paras, U, writeProject, baseTexts, baseChapters } = require('./fixtures/scrivener-fixture.js');

for (const name of fs.readdirSync(os.tmpdir())) {
  const pid = /^neo-scrivapp-test-(\d+)-/.exec(name);
  if (!pid || +pid[1] === process.pid) continue;
  try { process.kill(+pid[1], 0); continue; } catch (err) { if (err.code === 'EPERM') continue; }
  fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true });
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `neo-scrivapp-test-${process.pid}-`));
app.setPath('userData', path.join(tmp, 'app'));
app.setPath('documents', tmp);
const lib = path.join(tmp, 'NEO Library');
fs.mkdirSync(lib, { recursive: true });
fs.writeFileSync(path.join(lib, 'library.json'), JSON.stringify({
  authorName: '', penNames: [], firstRunDone: true, moreFeatures: true, pageTheme: 'night',
  shelves: [{ id: 'shelf-1', name: 'Works in Progress', bookIds: [] }]
}));
const proj = path.join(tmp, 'src', 'Test.scriv');
writeProject(proj, { chapters: baseChapters(), texts: baseTexts(), statusOf: { [U.s1]: '2' } });

// the file picker and the report are answered here
let picked = proj;
const boxes = [];
const answer = 0; // the first button: make them epigraphs
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked] });
dialog.showMessageBox = async (_win, opts) => { boxes.push(opts); return { response: answer }; };

const loadFile = BrowserWindow.prototype.loadFile;
BrowserWindow.prototype.loadFile = function (file, opts) {
  return loadFile.call(this, path.resolve(__dirname, '..', file), opts);
};
require('../main.js');

let wc;
const js = (code) => wc.executeJavaScript(code, true);
const tick = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
const books = () => fs.readdirSync(lib).filter((f) => f.startsWith('book-'));
const dirOf = () => path.join(lib, books()[0]);
const bookJson = () => JSON.parse(fs.readFileSync(path.join(dirOf(), 'book.json'), 'utf8'));
const map = () => JSON.parse(fs.readFileSync(path.join(dirOf(), '.import', 'scrivener-map.json'), 'utf8'));
const sceneMd = (id) => fs.readFileSync(path.join(dirOf(), 'scenes', id + '.md'), 'utf8');
const stamps = () => {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== 'snapshots') walk(f); } else out[path.relative(dirOf(), f)] = fs.statSync(f).mtimeMs;
    }
  };
  walk(dirOf());
  return out;
};
const importNow = async () => { await js(`importScrivenerProject()`); await tick(600); };

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('importing makes a book of scene files on the shelf, matching the binder, and opens it', async () => {
  await importNow();
  assert.equal(books().length, 1);
  const b = bookJson();
  assert.equal(b.storage, 'scenes-md');
  assert.deepEqual(b.chapterOrder.map((c) => b.chapters[c].title), ['Act 1', 'Chapter 01', 'Chapter 02', 'Chapter 03 draft']);
  assert.equal(b.chapterKinds[b.chapterOrder[0]], 'part');
  assert.deepEqual(b.chapterOrder.map((c) => b.chapters[c].scenes.length), [0, 3, 1, 2]);
  assert.ok(await js(`library.shelves[0].bookIds.includes(${JSON.stringify(books()[0])})`), 'on the shelf');
  assert.equal(await js(`book && book.id`), books()[0], 'and open');
  assert.ok((await js(`document.getElementById('chapters').textContent`)).includes('We came in at dusk'));
  assert.ok(await js(`bookWordCount()`) > 20);
  assert.equal(boxes.length, 1);
  assert.equal(boxes[0].message, 'Imported from Scrivener');
});

test('one answer confirms the epigraph proposal, and it is not asked again', async () => {
  assert.match(boxes[0].detail, /epigraph/);
  const epi = map().scenes[U.epi].id;
  const m = JSON.parse(fs.readFileSync(path.join(dirOf(), 'scenes', epi + '.meta.json'), 'utf8'));
  assert.equal(m.type, 'epigraph');
  assert.equal(m.typeProposal.decision, 'accepted');
  assert.equal(await js(`sceneTypeOf(${JSON.stringify(epi)})`), 'epigraph', 'the open book knows');
});

test('re-importing an unchanged project writes no file and says nothing changed', async () => {
  await js(`flushAllSaves()`);
  await tick(800);
  const before = stamps();
  boxes.length = 0;
  await importNow();
  assert.equal(boxes.length, 1);
  assert.equal(boxes[0].message, 'Updated from Scrivener');
  assert.match(boxes[0].detail, /Nothing changed/);
  assert.equal(books().length, 1, 'the same book');
  await tick(800);
  const after = stamps();
  const changed = Object.keys(after).filter((f) => after[f] !== before[f] && f !== 'book.json');
  assert.deepEqual(changed, []);
});

test('a scene changed here and in Scrivener keeps both texts', async () => {
  const s3 = map().scenes[U.s3].id;
  await js(`(() => {
    const p = [...document.querySelectorAll('#chapters .chapter-body p')].find((x) => x.textContent.includes('all at once'));
    p.textContent = 'Night fell, rewritten in NEO.';
    syncChapter(p.closest('.chapter-body'), p.closest('.chapter').dataset.id);
  })()`);
  await js(`flushAllSaves()`);
  await tick(800);
  assert.equal(sceneMd(s3), 'Night fell, rewritten in NEO.\n');
  const texts = baseTexts();
  texts[U.s3] = paras('Night fell, rewritten in Scrivener.');
  writeProject(proj, { chapters: baseChapters(), texts, statusOf: { [U.s1]: '2' } });
  boxes.length = 0;
  await importNow();
  assert.match(boxes[0].detail, /both are kept/);
  assert.equal(sceneMd(s3), 'Night fell, rewritten in NEO.\n');
  const b = bookJson();
  const list = b.chapters[map().scenes[U.s3] && b.chapterOrder[2]].scenes;
  assert.equal(list[0], s3);
  assert.equal(sceneMd(list[1]), 'Night fell, rewritten in Scrivener.\n');
  const page = await js(`document.getElementById('chapters').textContent`);
  assert.ok(page.includes('rewritten in NEO') && page.includes('rewritten in Scrivener'));
});

test('a backup .zip of the project updates the same book', async () => {
  const JSZip = require('jszip');
  const zip = new JSZip();
  const add = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) add(path.join(d, e.name), rel + e.name + '/');
      else zip.file(rel + e.name, fs.readFileSync(path.join(d, e.name)));
    }
  };
  add(proj, 'Test.scriv/');
  picked = path.join(tmp, 'src', 'Test.scriv.zip');
  fs.writeFileSync(picked, await zip.generateAsync({ type: 'nodebuffer' }));
  boxes.length = 0;
  await importNow();
  assert.equal(books().length, 1);
  assert.match(boxes[0].detail, /Nothing changed/);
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
    await js(`document.getElementById('firstrun').hidden = true`);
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
