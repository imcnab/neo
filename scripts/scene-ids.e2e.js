// End-to-end tests for scene ids (a book stored as scene files): every
// scene break on the page names the scene under it (data-scene), the ids
// are unique in the book, and a scene keeps its id through undo, a card
// moved to another chapter, a chapter joined to another and a chapter split.
// A book of chapter files gets no ids. Run with `npm run test:e2e -- scene-ids`.

'use strict';

const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

for (const name of fs.readdirSync(os.tmpdir())) {
  const pid = /^neo-sceneids-test-(\d+)-/.exec(name);
  if (!pid || +pid[1] === process.pid) continue;
  try { process.kill(+pid[1], 0); continue; } catch (err) { if (err.code === 'EPERM') continue; }
  fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true });
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `neo-sceneids-test-${process.pid}-`));
app.setPath('userData', path.join(tmp, 'app'));
app.setPath('documents', tmp);
fs.mkdirSync(path.join(tmp, 'NEO Library'));
fs.writeFileSync(path.join(tmp, 'NEO Library', 'library.json'), JSON.stringify({
  authorName: '', penNames: [], firstRunDone: true, moreFeatures: true, pageTheme: 'night',
  shelves: [{ id: 'shelf-1', name: 'Works in Progress', bookIds: [] }]
}));
const loadFile = BrowserWindow.prototype.loadFile;
BrowserWindow.prototype.loadFile = function (file, opts) {
  return loadFile.call(this, path.resolve(__dirname, '..', file), opts);
};
require('../main.js');

let wc;
const js = (code) => wc.executeJavaScript(code, true);
const tick = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
const saved = async () => { await js(`flushAllSaves()`); await tick(700); };
const order = () => js(`book.chapterOrder`);
// the scene ids on a chapter's breaks, in order
const breakIds = (chId) => js(`[...document.querySelectorAll('.chapter[data-id="${chId}"] .chapter-body > p.scene-break')].map((b) => b.dataset.scene || null)`);
const sceneList = (chId) => js(`(book.chapters && book.chapters['${chId}'] || {}).scenes || null`);
const allIds = () => js(`[...document.querySelectorAll('#chapters p.scene-break')].map((b) => b.dataset.scene || null)`);
// the caret at the end of a chapter, then keys
const caretAtEnd = (chId) => js(`(() => {
  const body = document.querySelector('.chapter[data-id="${chId}"] .chapter-body');
  body.focus({ preventScroll: true });
  const r = document.createRange();
  r.selectNodeContents(body.lastElementChild);
  r.collapse(false);
  getSelection().removeAllRanges();
  getSelection().addRange(r);
})()`);
async function press(key) {
  wc.sendInputEvent({ type: 'keyDown', keyCode: key });
  if (key.length === 1) wc.sendInputEvent({ type: 'char', keyCode: key });
  wc.sendInputEvent({ type: 'keyUp', keyCode: key });
  await tick(120);
}
async function typeKeys(text) { for (const c of text) await press(c); }
// a new scene at the end of a chapter, the way a writer makes one: Enter
// twice, then words
async function newSceneAtEnd(chId, words) {
  await caretAtEnd(chId);
  await press('Enter');
  await press('Enter');
  await typeKeys(words);
  await tick(300);
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
let C1;
let C2;

test('a book of chapter files gets no scene ids', async () => {
  await newSceneAtEnd(C1, 'Legacy');
  assert.deepEqual(await breakIds(C1), [null]);
  await saved();
  const dir = path.join(tmp, 'NEO Library', await js('book.id'));
  assert.ok(!fs.readFileSync(path.join(dir, 'chapters', C1 + '.html'), 'utf8').includes('data-scene'));
  // the rest of the tests use a book of scene files, as an import makes one
  const sdir = path.join(tmp, 'NEO Library', 'book-scene-ids');
  fs.mkdirSync(path.join(sdir, 'scenes'), { recursive: true });
  fs.writeFileSync(path.join(sdir, 'scenes', 'sc-firstone.md'), 'The first scene of chapter one.\n');
  fs.writeFileSync(path.join(sdir, 'scenes', 'sc-oneb.md'), 'The second scene of chapter one.\n');
  fs.writeFileSync(path.join(sdir, 'scenes', 'sc-firsttwo.md'), 'The first scene of chapter two.\n');
  fs.writeFileSync(path.join(sdir, 'book.json'), JSON.stringify({
    id: 'book-scene-ids', title: 'Scene Ids', author: 'Test', storage: 'scenes-md', chapterOrder: ['ch-1', 'ch-2'],
    chapters: { 'ch-1': { title: 'One', scenes: ['sc-firstone', 'sc-oneb'] }, 'ch-2': { title: 'Two', scenes: ['sc-firsttwo'] } },
    tabNames: { notes: 'Notes', outline: 'Outline' }
  }));
  await js(`(async () => { await backToShelf(); library.shelves[0].bookIds.push('book-scene-ids'); await openBook('book-scene-ids'); })()`);
  await tick(500);
  [C1, C2] = await order();
});

test('a break typed in a book of scene files carries a scene id, on the page and on disk', async () => {
  await newSceneAtEnd(C1, 'Third');
  await saved();
  const ids = await breakIds(C1);
  assert.equal(ids.length, 2);
  for (const id of ids) assert.match(id, /^sc-/);
  assert.notEqual(ids[0], ids[1]);
  const dir = path.join(tmp, 'NEO Library', await js('book.id'));
  const disk = JSON.parse(fs.readFileSync(path.join(dir, 'book.json'), 'utf8')).chapters[C1].scenes;
  assert.deepEqual(disk, ['sc-firstone', ...ids], 'book.json lists them');
  for (const id of ids) assert.ok(fs.existsSync(path.join(dir, 'scenes', id + '.md')), 'each with a file of its own');
  assert.equal(ids[0], 'sc-oneb', 'a scene read from disk keeps its id');
  assert.deepEqual(await sceneList(C1), ['sc-firstone', ...ids], 'book.chapters lists the scenes');
});

test('ids survive saving and reading the page again', async () => {
  const before = await breakIds(C1);
  await js(`(() => { const b = document.querySelector('.chapter[data-id="${C1}"] .chapter-body'); chapterHTML['${C1}'] = captureBody(b); renderChapters(); })()`);
  await tick(200);
  assert.deepEqual(await breakIds(C1), before);
});

test('a pasted copy of a break gets an id of its own', async () => {
  const [first] = await breakIds(C1);
  await js(`(() => {
    const body = document.querySelector('.chapter[data-id="${C2}"] .chapter-body');
    const copy = document.querySelector('.chapter[data-id="${C1}"] p.scene-break').cloneNode(true);
    body.appendChild(copy);
    const p = document.createElement('p'); p.textContent = 'Pasted scene.'; body.appendChild(p);
    syncChapter(body, '${C2}');
  })()`);
  await saved();
  const ids = await allIds();
  assert.equal(new Set(ids).size, ids.length, 'every id once in the book: ' + ids.join(' '));
  assert.equal((await breakIds(C1))[0], first, 'the original keeps its id');
});

test('undo puts a removed break back with its id', async () => {
  const before = await breakIds(C1);
  await js(`(() => {
    const body = document.querySelector('.chapter[data-id="${C1}"] .chapter-body');
    snapshotStructure('section break removed');
    body.querySelector('p.scene-break').remove();
    syncChapter(body, '${C1}');
  })()`);
  await tick(100);
  assert.equal((await breakIds(C1)).length, before.length - 1);
  await js(`structuralUndo()`);
  await tick(400);
  assert.deepEqual(await breakIds(C1), before);
});

test('a section card moved to another chapter keeps its scene id', async () => {
  const [, moving] = await breakIds(C1); // the third section of chapter one
  await js(`moveSection('${C1}', 2, { ch: '${C2}', before: null })`);
  await tick(200);
  await saved();
  assert.ok(!(await breakIds(C1)).includes(moving), 'gone from chapter one');
  assert.ok((await breakIds(C2)).includes(moving), 'in chapter two with the same id');
  assert.ok((await sceneList(C2)).includes(moving), 'and in its scene list');
  assert.ok(!(await sceneList(C1)).includes(moving));
});

test('a chapter\'s first section moved keeps its id, and the next one becomes the first', async () => {
  const nextUp = (await breakIds(C2))[0];
  await js(`moveSection('${C2}', 0, { ch: '${C1}', before: null })`);
  await tick(200);
  await saved();
  assert.ok((await breakIds(C1)).includes('sc-firsttwo'), 'the old first scene now opens with a break in chapter one');
  assert.equal((await sceneList(C2))[0], nextUp, 'chapter two now starts with the scene that was second');
  assert.ok(!(await breakIds(C2)).includes(nextUp));
});

test('a section set down ahead of a chapter\'s first: both scenes keep their ids', async () => {
  const ids1 = await breakIds(C1);
  const moving = ids1[ids1.length - 1];
  await js(`moveSection('${C1}', ${ids1.length}, { ch: '${C2}', before: 0 })`);
  await tick(200);
  await saved();
  const was = (await sceneList(C2));
  assert.equal(was[0], moving, 'the moved scene opens chapter two');
  const ids = await allIds();
  assert.equal(new Set(ids).size, ids.length);
});

test('joining chapters: the joined chapter\'s first scene keeps its id', async () => {
  const first2 = (await sceneList(C2))[0];
  const ids2 = await breakIds(C2);
  await js(`joinChapter('${C2}', '${C1}')`);
  await tick(600);
  await saved();
  assert.deepEqual(await order(), [C1]);
  const ids1 = await breakIds(C1);
  assert.ok(ids1.includes(first2), 'its first scene is a break in chapter one now');
  for (const id of ids2) assert.ok(ids1.includes(id), 'and its other scenes keep theirs');
  assert.equal(new Set(ids1).size, ids1.length);
  assert.deepEqual(await sceneList(C1), ['sc-firstone', ...ids1]);
});

test('a chapter split at a break: the new chapter opens with that scene\'s id', async () => {
  await newSceneAtEnd(C1, 'Splitting here');
  const ids = await breakIds(C1);
  const last = ids[ids.length - 1];
  // the caret at the start of the last scene, then two Enters: break, then split
  await js(`(() => {
    const body = document.querySelector('.chapter[data-id="${C1}"] .chapter-body');
    const p = body.lastElementChild;
    const r = document.createRange(); r.setStart(p.firstChild || p, 0); r.collapse(true);
    getSelection().removeAllRanges(); getSelection().addRange(r);
  })()`);
  // the scene's break goes and the scene opens a chapter of its own
  await js(`(() => {
    const body = document.querySelector('.chapter[data-id="${C1}"] .chapter-body');
    const brk = [...body.querySelectorAll(':scope > p.scene-break')].pop();
    const block = brk.nextElementSibling;
    const sid = brk.dataset.scene;
    snapshotStructure('chapter split');
    brk.remove();
    splitChapterAt(body, '${C1}', block, getSelection(), 0, sid);
  })()`);
  await tick(500);
  await saved();
  const now = await order();
  assert.equal(now.length, 2);
  assert.equal((await sceneList(now[1]))[0], last);
  assert.ok(!(await breakIds(C1)).includes(last));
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
    await js(`(async () => {
      document.getElementById('firstrun').hidden = true;
      await addImportedBooks([{ name: 'Scene Ids', chapters: [
        { title: 'One', paras: [{ text: 'The first scene of chapter one.' }] },
        { title: 'Two', paras: [{ text: 'The first scene of chapter two.' }] }
      ] }], library.shelves[0]);
      const ids = library.shelves[0].bookIds;
      await openBook(ids[ids.length - 1]);
    })()`);
    await tick(400);
    win.focus();
    [C1, C2] = await order();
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
