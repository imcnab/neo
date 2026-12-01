// End-to-end tests for the binder and the one-scene page (A6) in a book of
// scene files: the left pane lists each chapter's scenes by title, the page
// shows one scene, typing rewrites only that scene's file, a rename touches
// only the scene's meta file, a scene dragged to another chapter keeps its
// id and file and ⌘Z takes it back, the view switch writes nothing, and
// Find brings up the scene it finds in. The book is made up here.
// Run with `npm run test:e2e -- scenes-view`.

'use strict';

const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

for (const name of fs.readdirSync(os.tmpdir())) {
  const pid = /^neo-sceneview-test-(\d+)-/.exec(name);
  if (!pid || +pid[1] === process.pid) continue;
  try { process.kill(+pid[1], 0); continue; } catch (err) { if (err.code === 'EPERM') continue; }
  fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true });
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `neo-sceneview-test-${process.pid}-`));
app.setPath('userData', path.join(tmp, 'app'));
app.setPath('documents', tmp);
const lib = path.join(tmp, 'NEO Library');
const BOOK = 'book-sceneview-test';
const dir = path.join(lib, BOOK);
fs.mkdirSync(path.join(dir, 'scenes'), { recursive: true });
fs.writeFileSync(path.join(lib, 'library.json'), JSON.stringify({
  authorName: '', penNames: [], firstRunDone: true, moreFeatures: true, pageTheme: 'night',
  shelves: [{ id: 'shelf-1', name: 'Works in Progress', bookIds: [BOOK] }]
}));
const SCENES = {
  'sc-v1': 'First scene words about lanterns.\n',
  'sc-v2': 'Second scene words about kettles.\n\nA second paragraph here.\n',
  'sc-v3': 'Third scene, the start of chapter two.\n',
  'sc-v4': 'Fourth scene holds a rare word: quokka.\n'
};
for (const [id, text] of Object.entries(SCENES)) fs.writeFileSync(path.join(dir, 'scenes', id + '.md'), text);
fs.writeFileSync(path.join(dir, 'scenes', 'sc-v2.meta.json'), JSON.stringify({ id: 'sc-v2', title: 'Kettles', type: 'scene' }));
fs.writeFileSync(path.join(dir, 'book.json'), JSON.stringify({
  id: BOOK, title: 'Scene View', author: 'Test', storage: 'scenes-md', created: '2026-12-01T00:00:00Z',
  chapterOrder: ['ch-a', 'ch-b'],
  chapters: { 'ch-a': { title: 'Alpha', scenes: ['sc-v1', 'sc-v2'] }, 'ch-b': { title: 'Beta', scenes: ['sc-v3', 'sc-v4'] } },
  sceneTypes: { scene: { label: 'Scene' } },
  tabNames: { notes: 'Notes', outline: 'Outline' }
}, null, 2));
const loadFile = BrowserWindow.prototype.loadFile;
BrowserWindow.prototype.loadFile = function (file, opts) {
  return loadFile.call(this, path.resolve(__dirname, '..', file), opts);
};
require('../main.js');

let wc;
const js = (code) => wc.executeJavaScript(code, true);
const tick = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
const saved = async () => { await js(`flushAllSaves()`); await tick(700); };
const sceneMd = (id) => fs.readFileSync(path.join(dir, 'scenes', id + '.md'), 'utf8');
const files = () => fs.readdirSync(path.join(dir, 'scenes')).sort();
const stamp = () => files().map((f) => f + ':' + fs.statSync(path.join(dir, 'scenes', f)).mtimeMs).join('|')
  + '|book:' + fs.statSync(path.join(dir, 'book.json')).mtimeMs;
const ageAll = () => {
  for (const f of files()) fs.utimesSync(path.join(dir, 'scenes', f), new Date(2020, 0, 1), new Date(2020, 0, 1));
  fs.utimesSync(path.join(dir, 'book.json'), new Date(2020, 0, 1), new Date(2020, 0, 1));
};
const meta = () => JSON.parse(fs.readFileSync(path.join(dir, 'book.json'), 'utf8'));
// the text on the page a reader can see
const visible = () => js(`[...document.querySelectorAll('#chapters .chapter-body > *')].filter((el) => el.offsetParent !== null).map((el) => el.textContent).join(' | ')`);
const binder = () => js(`[...document.querySelectorAll('#nav-list .nav-item')].map((it) => ({ ch: it.dataset.id, scenes: [...it.querySelectorAll('.bn-scene')].map((li) => li.dataset.scene + '=' + li.querySelector('.bn-title').textContent) }))`);
const clickScene = (id) => js(`document.querySelector('#nav-list .bn-scene[data-scene="${id}"]').click()`);
function keys(text) {
  for (const c of text) {
    wc.sendInputEvent({ type: 'keyDown', keyCode: c });
    wc.sendInputEvent({ type: 'char', keyCode: c });
    wc.sendInputEvent({ type: 'keyUp', keyCode: c });
  }
}
const caretScene = () => js(`(() => { const s = getSelection(); const h = s.rangeCount && sceneAt(s.anchorNode); return h ? h.id : null; })()`);

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('the book opens on its first scene alone', async () => {
  assert.equal(await js(`sceneViewMode()`), 'scene');
  const v = await visible();
  assert.ok(v.includes('lanterns'), v);
  assert.ok(!v.includes('kettles') && !v.includes('chapter two'), v);
  assert.equal(await js(`document.querySelector('#chapters .sv-title').textContent`), 'First scene words about lanterns.');
});

test('the book\'s title page shows only in the whole-book view', async () => {
  const shown = () => js(`getComputedStyle(document.getElementById('title-page')).display !== 'none'`);
  assert.equal(await shown(), false, 'not above a scene');
  await js(`setSceneView('chapter')`);
  assert.equal(await shown(), false, 'not above a chapter');
  await js(`setSceneView('book')`);
  assert.equal(await shown(), true, 'the whole book has it');
  await js(`setSceneView('scene')`);
});

test('the binder lists every scene under its chapter, by title, in order', async () => {
  const b = await binder();
  const a = b.find((x) => x.ch === 'ch-a');
  const c = b.find((x) => x.ch === 'ch-b');
  assert.deepEqual(a.scenes, ['sc-v1=First scene words about lanterns.', 'sc-v2=Kettles']);
  assert.deepEqual(c.scenes.map((s) => s.split('=')[0]), ['sc-v3', 'sc-v4']);
});

test('clicking a scene shows only it, and typing rewrites only its file', async () => {
  await saved();
  ageAll();
  const before = { v1: sceneMd('sc-v1'), v3: sceneMd('sc-v3'), v4: sceneMd('sc-v4') };
  const t1 = fs.statSync(path.join(dir, 'scenes', 'sc-v1.md')).mtimeMs;
  await clickScene('sc-v2');
  await tick(200);
  const v = await visible();
  assert.ok(v.includes('kettles') && v.includes('second paragraph'), v);
  assert.ok(!v.includes('lanterns') && !v.includes('quokka'), v);
  assert.equal(await caretScene(), 'sc-v2');
  await js(`caretToEnd([...document.querySelectorAll('#chapters .chapter-body p')].find((p) => p.textContent.includes('second paragraph')))`);
  keys(' More');
  await tick(1200);
  await saved();
  assert.match(sceneMd('sc-v2'), /paragraph here\. More\n$/);
  assert.equal(sceneMd('sc-v1'), before.v1);
  assert.equal(fs.statSync(path.join(dir, 'scenes', 'sc-v1.md')).mtimeMs, t1, 'the other scene in the chapter is untouched');
  assert.equal(sceneMd('sc-v3'), before.v3);
  assert.equal(sceneMd('sc-v4'), before.v4);
});

test('Backspace at the scene\'s start stays in the scene', async () => {
  const was = await js(`chapterHTML['ch-a']`);
  await js(`caretIntoStart([...document.querySelectorAll('#chapters .chapter-body p')].find((p) => p.textContent.includes('kettles')))`);
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'Backspace' });
  wc.sendInputEvent({ type: 'keyUp', keyCode: 'Backspace' });
  await tick(300);
  await js(`syncChapter(chapterBodyEl('ch-a'), 'ch-a')`);
  assert.equal(await js(`chapterHTML['ch-a']`), was);
});

test('renaming a scene in the binder changes only its meta file', async () => {
  await saved();
  ageAll();
  const before = stamp();
  const bookBefore = fs.readFileSync(path.join(dir, 'book.json'), 'utf8');
  await js(`renameSceneInBinder('sc-v3')`);
  await tick(100);
  keys('Arrival');
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
  wc.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
  await tick(400);
  await saved();
  await tick(600);
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'scenes', 'sc-v3.meta.json'), 'utf8'));
  assert.equal(m.title, 'Arrival');
  const changed = stamp().split('|').filter((x) => !before.split('|').includes(x));
  assert.deepEqual(changed.map((x) => x.split(':')[0]).filter((f) => f !== 'book'), ['sc-v3.meta.json']);
  // book.json may only have kept where the caret was
  const plain = (j) => { const o = JSON.parse(j); delete o.lastPosition; delete o.modified; return o; };
  assert.deepEqual(plain(fs.readFileSync(path.join(dir, 'book.json'), 'utf8')), plain(bookBefore));
  assert.ok((await binder()).find((x) => x.ch === 'ch-b').scenes.includes('sc-v3=Arrival'));
});

test('a scene dragged to another chapter keeps its id and file, and ⌘Z takes it back', async () => {
  await saved();
  const text = sceneMd('sc-v4');
  await js(`(() => {
    const from = document.querySelector('#nav-list .bn-scene[data-scene="sc-v4"]');
    const to = document.querySelector('#nav-list .bn-scene[data-scene="sc-v2"]');
    const dt = new DataTransfer();
    from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
    to.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    to.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    from.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
  })()`);
  await tick(300);
  await saved();
  await tick(600);
  let m = meta();
  assert.deepEqual(m.chapters['ch-a'].scenes, ['sc-v1', 'sc-v4', 'sc-v2']);
  assert.deepEqual(m.chapters['ch-b'].scenes, ['sc-v3']);
  assert.equal(sceneMd('sc-v4'), text, 'the same file, the same words');
  assert.ok(!fs.existsSync(path.join(dir, 'archive')), 'nothing archived');
  assert.deepEqual((await binder()).find((x) => x.ch === 'ch-a').scenes.map((s) => s.split('=')[0]), ['sc-v1', 'sc-v4', 'sc-v2']);
  await js(`structuralUndo()`);
  await tick(300);
  await saved();
  await tick(600);
  m = meta();
  assert.deepEqual(m.chapters['ch-a'].scenes, ['sc-v1', 'sc-v2']);
  assert.deepEqual(m.chapters['ch-b'].scenes, ['sc-v3', 'sc-v4']);
  assert.deepEqual(await js(`book.chapters['ch-b'].scenes`), ['sc-v3', 'sc-v4'], 'and the page knows it');
  assert.equal(sceneMd('sc-v4'), text);
});

test('switching Scene, Chapter and Whole Book changes no file and keeps the caret\'s scene', async () => {
  await clickScene('sc-v2');
  await tick(200);
  await saved();
  ageAll();
  const before = stamp();
  await js(`setSceneView('chapter')`);
  await tick(200);
  let v = await visible();
  assert.ok(v.includes('lanterns') && v.includes('kettles') && !v.includes('chapter two'), v);
  assert.equal(await js(`document.querySelector('p.scene-break[data-scene="sc-v2"]').dataset.svlabel`), 'Kettles');
  await js(`setSceneView('book')`);
  await tick(200);
  v = await visible();
  assert.ok(v.includes('lanterns') && v.includes('chapter two') && v.includes('quokka'), v);
  await js(`setSceneView('scene')`);
  await tick(200);
  v = await visible();
  assert.ok(v.includes('kettles') && !v.includes('lanterns'), v);
  assert.equal(await caretScene(), 'sc-v2');
  await saved();
  await tick(600);
  assert.equal(stamp(), before);
  assert.equal(JSON.parse(fs.readFileSync(path.join(lib, 'library.json'), 'utf8')).sceneView || 'scene', 'scene');
});

test('⌥⌘↓ goes to the next scene, across chapters', async () => {
  await clickScene('sc-v2');
  await tick(100);
  await js(`stepScene(1)`);
  await tick(200);
  assert.equal(await caretScene(), 'sc-v3');
  assert.ok((await visible()).includes('chapter two'));
  await js(`stepScene(-1)`);
  await tick(200);
  assert.equal(await caretScene(), 'sc-v2');
});

test('Find opens the scene that holds the match', async () => {
  await clickScene('sc-v1');
  await tick(100);
  await js(`(() => { openSearch(); document.getElementById('search-input').value = 'quokka'; runSearch(); gotoMatch(0); })()`);
  await tick(300);
  const v = await visible();
  assert.ok(v.includes('quokka') && !v.includes('lanterns'), v);
  await js(`closeSearch()`);
  await tick(100);
});

test('a new scene from the binder gets its own file and a title typed in place', async () => {
  await js(`document.querySelector('#nav-list .bn-scene[data-scene="sc-v1"] .bn-plus').click()`);
  await tick(200);
  keys('Interlude');
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
  wc.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
  await tick(300);
  const ids = await js(`book.chapters['ch-a'].scenes`);
  assert.equal(ids.length, 3);
  const fresh = ids[1];
  await clickScene(fresh);
  await tick(100);
  keys('New words.');
  await tick(1200);
  await saved();
  await tick(600);
  assert.equal(sceneMd(fresh), 'New words.\n');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'scenes', fresh + '.meta.json'), 'utf8')).title, 'Interlude');
  assert.deepEqual(meta().chapters['ch-a'].scenes, ids);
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
