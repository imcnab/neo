// End-to-end tests for sync (B1–B5) in the app: File → Sync… turns it on
// against a bare repository (a path here; SSH between the two computers),
// a pause in writing makes one commit and pushes it, the other computer's
// edits come in on return, a scene both changed keeps both texts, Back Up
// Now writes an off-site bundle, and quitting pushes what is left. The
// "other computer" is a plain git clone driven from here. The book is made
// up. Run with `npm run test:e2e -- sync`.

'use strict';

const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.GIT_CONFIG_GLOBAL = os.devNull;
process.env.GIT_CONFIG_NOSYSTEM = '1';
const sync = require('../sync.js');

for (const name of fs.readdirSync(os.tmpdir())) {
  const pid = /^neo-sync-e2e-(\d+)-/.exec(name);
  if (!pid || +pid[1] === process.pid) continue;
  try { process.kill(+pid[1], 0); continue; } catch (err) { if (err.code === 'EPERM') continue; }
  fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true });
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `neo-sync-e2e-${process.pid}-`));
app.setPath('userData', path.join(tmp, 'app'));
app.setPath('documents', tmp);
const lib = path.join(tmp, 'NEO Library');
const BOOK = 'book-sync-test';
const dir = path.join(lib, BOOK);
fs.mkdirSync(path.join(dir, 'scenes'), { recursive: true });
fs.writeFileSync(path.join(lib, 'library.json'), JSON.stringify({
  authorName: 'Test Author', penNames: [], firstRunDone: true, moreFeatures: true, pageTheme: 'night',
  shelves: [{ id: 'shelf-1', name: 'Works in Progress', bookIds: [BOOK] }]
}));
for (const [id, text] of [['sc-s1', 'The first scene, about herons.\n'], ['sc-s2', 'The second scene, about ferries.\n'], ['sc-s3', 'The third scene, about lamps.\n']]) {
  fs.writeFileSync(path.join(dir, 'scenes', id + '.md'), text);
}
fs.writeFileSync(path.join(dir, 'book.json'), JSON.stringify({
  id: BOOK, title: 'Sync Test', author: 'Test', storage: 'scenes-md', created: '2026-12-01T00:00:00Z',
  chapterOrder: ['ch-a', 'ch-b'],
  chapters: { 'ch-a': { title: 'Alpha', scenes: ['sc-s1', 'sc-s2'] }, 'ch-b': { title: 'Beta', scenes: ['sc-s3'] } },
  sceneTypes: { scene: { label: 'Scene' } },
  tabNames: { notes: 'Notes', outline: 'Outline' }
}, null, 2));
const bare = path.join(tmp, 'Writing', 'library.git');
const offsite = path.join(tmp, 'Proton Drive', 'NEO');
fs.mkdirSync(offsite, { recursive: true });
const other = path.join(tmp, 'other', 'NEO Library');

const loadFile = BrowserWindow.prototype.loadFile;
BrowserWindow.prototype.loadFile = function (file, opts) {
  return loadFile.call(this, path.resolve(__dirname, '..', file), opts);
};
require('../main.js');

let wc;
let win;
const js = (code) => wc.executeJavaScript(code, true);
const tick = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
const g = (d, args) => sync.git(d, args);
const count = async (d) => Number((await g(d, ['rev-list', '--count', 'HEAD'])).stdout.trim());
const bareHead = async () => (await g(bare, ['rev-parse', 'main'])).stdout.trim();
const page = () => js(`document.getElementById('chapters').textContent`);
const sceneMd = (id) => fs.readFileSync(path.join(dir, 'scenes', id + '.md'), 'utf8');
async function typeAfter(text, words) {
  await js(`(() => {
    const p = [...document.querySelectorAll('#chapters .chapter-body p')].find((x) => x.textContent.includes(${JSON.stringify(text)}));
    showScene(p.closest('.chapter').dataset.id, sceneAt(p).id, { caret: false });
    p.closest('.chapter-body').focus({ preventScroll: true });
    const r = document.createRange(); r.selectNodeContents(p); r.collapse(false);
    getSelection().removeAllRanges(); getSelection().addRange(r);
  })()`);
  await tick(100);
  for (const c of words) {
    wc.sendInputEvent({ type: 'keyDown', keyCode: c });
    wc.sendInputEvent({ type: 'char', keyCode: c });
    wc.sendInputEvent({ type: 'keyUp', keyCode: c });
  }
  await tick(300);
}
// the window loses the focus: saves land, and a commit follows
async function blur() {
  await js(`flushAllSaves()`);
  await tick(500);
  win.emit('blur');
  await tick(4500);
}
async function otherComputer(fn) {
  await g(other, ['pull', '-q', 'origin', 'main']);
  fn();
  await g(other, ['add', '-A']);
  await g(other, ['commit', '-q', '-m', 'On the other computer']);
  const r = await g(other, ['push', '-q', 'origin', 'HEAD:main']);
  assert.ok(r.ok, r.stderr);
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('File → Sync… turns it on: the library is one commit, and it reaches the shared copy', async () => {
  await sync.createBare(bare);
  const r = await js(`window.neo.syncApply({ on: true, keepsHere: false, remote: ${JSON.stringify(bare)}, offsite: ${JSON.stringify(offsite)}, label: 'the Mac' })`);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.pushed, true);
  assert.equal(await count(lib), 1);
  assert.equal(await bareHead(), (await g(lib, ['rev-parse', 'HEAD'])).stdout.trim());
  const files = (await g(lib, ['ls-files'])).stdout;
  assert.ok(files.includes(BOOK + '/scenes/sc-s1.md') && files.includes('.sync/'));
  assert.ok(!/\.bak\n|neo-errors|Backups\//.test(files), files);
  const settings = JSON.parse(fs.readFileSync(path.join(tmp, 'app', 'settings.json'), 'utf8'));
  assert.equal(settings.sync.remote, bare, 'the address is this computer\'s setting');
  assert.ok(!fs.readFileSync(path.join(lib, 'library.json'), 'utf8').includes(bare), 'never the library\'s');
  fs.mkdirSync(path.dirname(other), { recursive: true });
  await g(path.dirname(other), ['clone', '-q', bare, other]);
  await g(other, ['config', 'user.name', 'Other']);
  await g(other, ['config', 'user.email', 'other@example.invalid']);
});

test('a pause after a one-word edit makes one commit, pushed', async () => {
  const before = await count(lib);
  await typeAfter('about herons', ' Grey');
  await blur();
  assert.equal(await count(lib), before + 1);
  assert.match((await g(lib, ['log', '-1', '--format=%s'])).stdout, /^Writing session, \d\d:\d\d, Sync Test: 1 scene/);
  assert.equal(await bareHead(), (await g(lib, ['rev-parse', 'HEAD'])).stdout.trim());
  await blur();
  assert.equal(await count(lib), before + 1, 'nothing new, no commit');
});

test('back at the window: the other computer\'s edit to another scene is on the page', async () => {
  await otherComputer(() => fs.writeFileSync(path.join(other, BOOK, 'scenes', 'sc-s3.md'), 'The third scene, about lamps, edited elsewhere.\n'));
  const r = await js(`syncPullNow('return')`);
  assert.deepEqual(r.changed, [BOOK + '/scenes/sc-s3.md']);
  await tick(500);
  assert.ok((await page()).includes('edited elsewhere'));
  assert.match(sceneMd('sc-s1'), /herons\. Grey/, 'this computer\'s edit is untouched');
});

test('a scene changed on both computers keeps both texts, the other right after, marked as from it', async () => {
  await otherComputer(() => fs.writeFileSync(path.join(other, BOOK, 'scenes', 'sc-s2.md'), 'The second scene, rewritten on the desktop.\n'));
  await typeAfter('about ferries', ' Mine');
  await js(`flushAllSaves()`);
  await tick(800);
  const r = await js(`syncPullNow('return')`);
  assert.equal(r.conflicts, 1);
  await tick(600);
  const text = await page();
  assert.ok(text.includes('ferries. Mine') && text.includes('rewritten on the desktop'), text);
  const list = await js(`book.chapters['ch-a'].scenes`);
  assert.equal(list[1], 'sc-s2');
  const twin = list[2];
  assert.equal(sceneMd(twin), 'The second scene, rewritten on the desktop.\n');
  assert.match(await js(`sceneMeta[${JSON.stringify(twin)}].title`), /from /);
  assert.equal((await g(lib, ['grep', '-l', '^<<<<<<<'])).stdout, '', 'no conflict marker in any file');
  assert.equal((await g(lib, ['status', '--porcelain'])).stdout, '');
});

test('Back Up Now writes one off-site bundle, and none again with nothing new', async () => {
  // (the first commit of the day already wrote the day's bundle)
  const had = fs.readdirSync(offsite);
  assert.equal(had.length, 1);
  const r = await js(`window.neo.syncBackupNow()`);
  assert.ok(r.name && sync.BUNDLE_RE.test(r.name), JSON.stringify(r));
  assert.deepEqual(fs.readdirSync(offsite).sort(), [...had, r.name].sort());
  const again = await js(`window.neo.syncBackupNow()`);
  assert.equal(again.name, null);
  assert.equal(fs.readdirSync(offsite).length, 2);
  assert.ok(fs.readdirSync(offsite).every((f) => sync.BUNDLE_RE.test(f)), 'no partial file');
});

test('the dot says synced', async () => {
  const st = await js(`window.neo.syncStatus()`);
  assert.equal(st.state, 'synced', JSON.stringify(st));
  assert.equal(await js(`document.getElementById('sync-dot').dataset.state`), 'synced');
});

// last: quitting pushes what is left (checked as NEO quits)
let quitCheck = null;
test('quitting commits and pushes what is left', async () => {
  await typeAfter('about herons', ' Last');
  await js(`flushAllSaves()`);
  await tick(800);
  quitCheck = new Promise((resolve) => {
    app.once('will-quit', async (e) => {
      e.preventDefault();
      const local = (await g(lib, ['rev-parse', 'HEAD'])).stdout.trim();
      resolve({ local, remote: await bareHead(), last: sceneMd('sc-s1') });
    });
  });
});

async function main() {
  await app.whenReady();
  let failed = 0;
  try {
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
    if (quitCheck) {
      app.quit();
      const q = await Promise.race([quitCheck, tick(30000).then(() => null)]);
      try {
        assert.ok(q, 'NEO quit');
        assert.match(q.last, /herons\. Grey Last\n$/);
        assert.equal(q.remote, q.local, 'the shared copy has the last commit');
        console.log('ok   …and the shared copy had it when NEO quit');
      } catch (err) {
        failed++;
        console.log('FAIL …and the shared copy had it when NEO quit\n     ' + String(err.message).replace(/\n/g, '\n     '));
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
