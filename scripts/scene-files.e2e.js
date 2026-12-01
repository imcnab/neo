// End-to-end tests for a book of scene files (book.json "storage":
// "scenes-md"): NEO opens it from scenes/*.md, typing in one scene rewrites
// only that scene's file, a scene file changed by hand (or by git) shows up,
// both sides changed keeps both, a deleted scene's words land in Darlings,
// and the counts match the same book kept as chapter files. The book is
// made up here. Run with `npm run test:e2e -- scene-files`.

'use strict';

const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

for (const name of fs.readdirSync(os.tmpdir())) {
  const pid = /^neo-scenefiles-test-(\d+)-/.exec(name);
  if (!pid || +pid[1] === process.pid) continue;
  try { process.kill(+pid[1], 0); continue; } catch (err) { if (err.code === 'EPERM') continue; }
  fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true });
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `neo-scenefiles-test-${process.pid}-`));
app.setPath('userData', path.join(tmp, 'app'));
app.setPath('documents', tmp);
const lib = path.join(tmp, 'NEO Library');
const BOOK = 'book-scenes-test';
const dir = path.join(lib, BOOK);
fs.mkdirSync(path.join(dir, 'scenes'), { recursive: true });
fs.writeFileSync(path.join(lib, 'library.json'), JSON.stringify({
  authorName: '', penNames: [], firstRunDone: true, moreFeatures: true, pageTheme: 'night',
  shelves: [{ id: 'shelf-1', name: 'Works in Progress', bookIds: [BOOK] }]
}));
const SCENES = {
  'sc-p1': 'An opening line, *quietly*.\n',
  'sc-p2': 'The second scene starts here.\n\nIt has a **bold** second paragraph.\n',
  'sc-p3': 'Chapter two begins.\n',
  'sc-p4': 'A last scene to delete later, with its own unusual zebra words.\n'
};
for (const [id, text] of Object.entries(SCENES)) fs.writeFileSync(path.join(dir, 'scenes', id + '.md'), text);
fs.writeFileSync(path.join(dir, 'scenes', 'sc-p2.meta.json'), JSON.stringify({ id: 'sc-p2', title: 'The Second', type: 'scene' }));
fs.writeFileSync(path.join(dir, 'book.json'), JSON.stringify({
  id: BOOK, title: 'Scene Files', author: 'Test', storage: 'scenes-md', created: '2026-12-01T00:00:00Z',
  chapterOrder: ['ch-a', 'ch-b'],
  chapters: { 'ch-a': { title: 'Alpha', scenes: ['sc-p1', 'sc-p2'] }, 'ch-b': { title: 'Beta', scenes: ['sc-p3', 'sc-p4'] } },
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
const look = async () => { await js(`refreshFromDisk()`); await tick(500); };
const page = () => js(`document.getElementById('chapters').textContent`);
const sceneMd = (id) => fs.readFileSync(path.join(dir, 'scenes', id + '.md'), 'utf8');
const mtime = (id) => fs.statSync(path.join(dir, 'scenes', id + '.md')).mtimeMs;
const ageAll = () => { for (const f of fs.readdirSync(path.join(dir, 'scenes'))) fs.utimesSync(path.join(dir, 'scenes', f), new Date(2020, 0, 1), new Date(2020, 0, 1)); };
const meta = () => JSON.parse(fs.readFileSync(path.join(dir, 'book.json'), 'utf8'));
// type at the end of a paragraph that holds `text`
async function typeAfter(text, words) {
  await js(`(() => {
    const p = [...document.querySelectorAll('#chapters .chapter-body p')].find((x) => x.textContent.includes(${JSON.stringify(text)}));
    p.closest('.chapter-body').focus({ preventScroll: true });
    const r = document.createRange(); r.selectNodeContents(p); r.collapse(false);
    getSelection().removeAllRanges(); getSelection().addRange(r);
  })()`);
  for (const c of words) {
    wc.sendInputEvent({ type: 'keyDown', keyCode: c });
    wc.sendInputEvent({ type: 'char', keyCode: c });
    wc.sendInputEvent({ type: 'keyUp', keyCode: c });
  }
  await tick(300);
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('the book opens from its scene files, chapters titled, breaks carrying scene ids', async () => {
  const text = await page();
  assert.ok(text.includes('An opening line') && text.includes('Chapter two begins.'));
  assert.equal(await js(`book.chapterTitles['ch-a']`), 'Alpha');
  assert.deepEqual(await js(`[...document.querySelectorAll('#chapters p.scene-break')].map((b) => b.dataset.scene)`), ['sc-p2', 'sc-p4']);
  assert.equal(await js(`document.querySelector('#chapters .chapter-body i').textContent`), 'quietly');
  assert.equal(await js(`sceneMeta['sc-p2'].title`), 'The Second');
});

test('opening the book writes nothing', async () => {
  ageAll();
  const before = fs.readdirSync(path.join(dir, 'scenes')).map((f) => f + mtime(f.replace(/\.md$|\.meta\.json$/, '')));
  await saved();
  await tick(1200);
  await saved();
  assert.deepEqual(fs.readdirSync(path.join(dir, 'scenes')).map((f) => f + mtime(f.replace(/\.md$|\.meta\.json$/, ''))), before);
  assert.ok(!fs.existsSync(path.join(dir, 'chapters')) || !fs.readdirSync(path.join(dir, 'chapters')).length, 'no chapter files');
});

test('typing in one scene rewrites that scene\'s file only', async () => {
  ageAll();
  const t1 = mtime('sc-p1');
  const t3 = mtime('sc-p3');
  await typeAfter('bold', ' Typed');
  await tick(1200);
  await saved();
  assert.match(sceneMd('sc-p2'), /paragraph\. Typed\n$/);
  assert.equal(mtime('sc-p1'), t1, 'the first scene of the chapter is untouched');
  assert.equal(mtime('sc-p3'), t3, 'and another chapter\'s');
});

test('a scene file edited by hand shows up on the next look', async () => {
  fs.writeFileSync(path.join(dir, 'scenes', 'sc-p3.md'), 'Chapter two begins, edited in another editor.\n');
  await look();
  assert.ok((await page()).includes('edited in another editor'));
});

test('a new scene typed in the app gets its own file, listed in book.json', async () => {
  await js(`(() => {
    const body = document.querySelector('.chapter[data-id="ch-a"] .chapter-body');
    body.appendChild(newSceneBreak());
    const p = document.createElement('p'); p.textContent = 'A brand new scene.'; body.appendChild(p);
    syncChapter(body, 'ch-a');
  })()`);
  await tick(1200);
  await saved();
  const ids = meta().chapters['ch-a'].scenes;
  assert.equal(ids.length, 3);
  assert.equal(sceneMd(ids[2]), 'A brand new scene.\n');
});

test('both sides changed: both texts are kept, the other as a chapter with scenes of its own', async () => {
  await saved();
  fs.writeFileSync(path.join(dir, 'scenes', 'sc-p1.md'), 'An opening line, changed on the other machine.\n');
  await typeAfter('quietly', ' and here');
  await tick(1200);
  await saved();
  await look();
  await saved();
  const text = await page();
  assert.ok(/and here/i.test(text), 'this device\'s words');
  assert.ok(text.includes('changed on the other machine'), 'the other device\'s words');
  const m = meta();
  const all = m.chapterOrder.flatMap((c) => (m.chapters[c] || {}).scenes || []);
  assert.equal(new Set(all).size, all.length, 'no scene is in two chapters');
  assert.ok(m.chapterOrder.length >= 3);
});

test('a scene deleted with its break: its file is archived and its words are in Darlings', async () => {
  await js(`(() => {
    const body = document.querySelector('.chapter[data-id="ch-b"] .chapter-body');
    const brk = body.querySelector('p.scene-break[data-scene="sc-p4"]');
    while (brk.nextElementSibling) brk.nextElementSibling.remove();
    brk.remove();
    syncChapter(body, 'ch-b');
  })()`);
  await tick(1200);
  await saved();
  await tick(400);
  assert.ok(!fs.existsSync(path.join(dir, 'scenes', 'sc-p4.md')), 'the file left scenes/');
  const day = fs.readdirSync(path.join(dir, 'archive', 'removed'));
  assert.ok(fs.existsSync(path.join(dir, 'archive', 'removed', day[0], 'sc-p4.md')), 'into the archive');
  assert.ok(await js(`darlings.some((d) => d.text.includes('zebra'))`), 'and the words are in Darlings');
  const darl = JSON.parse(fs.readFileSync(path.join(dir, 'darlings.json'), 'utf8'));
  assert.ok(darl.some((d) => d.text.includes('zebra')));
});

test('a scene typed as an epigraph is set apart on the page, never in its file, and its card says so', async () => {
  assert.equal(await js(`window.neo.writeSceneMeta(book.id, 'sc-p3', { type: 'epigraph' })`), true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'scenes', 'sc-p3.meta.json'), 'utf8')).type, 'epigraph');
  assert.equal(await js(`window.neo.writeSceneMeta(book.id, 'sc-p3', { type: 'epigraph' })`), false, 'an unchanged write writes nothing');
  await js(`(async () => { sceneMeta = await window.neo.listSceneMeta(book.id); renderChapters(); })()`);
  await tick(300);
  assert.equal(await js(`document.querySelector('.chapter[data-id="ch-b"] .chapter-body p').dataset.stype`), 'epigraph');
  assert.ok(!(await js(`chapterHTML['ch-b']`)).includes('data-stype'), 'the mark is the screen\'s');
  const before = sceneMd('sc-p3');
  await typeAfter('another editor', ' Plus');
  await tick(1200);
  await saved();
  assert.equal(sceneMd('sc-p3'), before.replace('editor.\n', 'editor. Plus\n'));
  // (a chapter of one scene has no section cards: the type shows on a scene in a chapter of several)
  await js(`(async () => { await window.neo.writeSceneMeta(book.id, 'sc-p2', { type: 'epigraph' }); sceneMeta = await window.neo.listSceneMeta(book.id); })()`);
  await js(`switchTab('outline')`);
  await tick(400);
  assert.equal(await js(`(document.querySelector('.ob-cell[data-scene="sc-p2"] .ob-type') || {}).textContent`), 'Epigraph');
  await js(`switchTab('manuscript')`);
  await tick(200);
});

test('the counts match the same book kept as chapter files', async () => {
  const scenes = await js(`(() => ({ words: bookWordCount(), html: book.chapterOrder.map((c) => chapterHTML[c]) }))()`);
  await js(`(async () => {
    await backToShelf();
    await addImportedBooks([{ name: 'Same Book', chapters: [] }], library.shelves[0]);
    const ids = library.shelves[0].bookIds;
    await openBook(ids[ids.length - 1]);
  })()`);
  await tick(500);
  await js(`(async () => {
    const html = ${JSON.stringify(scenes.html)};
    book.chapterOrder = html.map((h, i) => 'ch-same-' + i);
    html.forEach((h, i) => { chapterHTML['ch-same-' + i] = h.replace(/ data-scene="[^"]*"/g, ''); });
    renderChapters();
  })()`);
  await tick(300);
  assert.equal(await js(`bookWordCount()`), scenes.words);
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
