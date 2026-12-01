'use strict';

// sync.js against real git: two made-up libraries ("mac" and "desktop")
// and a bare repository between them, all in a temp folder. No network:
// the remote is a path, as it is on the desktop itself.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, test } = require('node:test');

// this computer's own git settings stay out of it
process.env.GIT_CONFIG_GLOBAL = os.devNull;
process.env.GIT_CONFIG_NOSYSTEM = '1';
const sync = require('../sync.js');

function makeLibrary(dir) {
  fs.mkdirSync(path.join(dir, 'book-one', 'scenes'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'library.json'), JSON.stringify({ shelves: [{ id: 'shelf-1', name: 'Series', bookIds: ['book-one'] }] }, null, 2));
  fs.writeFileSync(path.join(dir, 'book-one', 'book.json'), JSON.stringify({
    id: 'book-one', title: 'Book One', storage: 'scenes-md', chapterOrder: ['ch-a', 'ch-b'],
    chapters: { 'ch-a': { title: 'A', scenes: ['sc-x', 'sc-y'] }, 'ch-b': { title: 'B', scenes: ['sc-z'] } }
  }, null, 2));
  for (const [id, text] of [['sc-x', 'Scene x.\n'], ['sc-y', 'Scene y.\n'], ['sc-z', 'Scene z.\n']]) {
    fs.writeFileSync(path.join(dir, 'book-one', 'scenes', id + '.md'), text);
    fs.writeFileSync(path.join(dir, 'book-one', 'scenes', id + '.meta.json'), JSON.stringify({ id, title: 'Title ' + id, type: 'scene' }, null, 2) + '\n');
  }
  fs.mkdirSync(path.join(dir, 'Backups'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Backups', 'neo-backup-2026-12-01.zip'), 'zip');
  fs.writeFileSync(path.join(dir, 'neo-errors.log'), 'a line\n');
}
const tracked = async (dir) => (await sync.git(dir, ['ls-files'])).stdout.trim().split('\n').filter(Boolean).sort();
const log = async (dir) => (await sync.git(dir, ['log', '--format=%an|%s'])).stdout.trim().split('\n');
const read = (dir, f) => fs.readFileSync(path.join(dir, f), 'utf8');
const book = (dir) => JSON.parse(read(dir, 'book-one/book.json'));
const scene = (dir, id) => 'book-one/scenes/' + id + '.md';

// the desktop's library with its bare repository, and the Mac's empty one
async function pair() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-sync-'));
  const bare = path.join(root, 'Writing', 'series.git');
  const desktop = path.join(root, 'desktop', 'NEO Library');
  const mac = path.join(root, 'mac', 'NEO Library');
  makeLibrary(desktop);
  await sync.createBare(bare);
  await sync.setup(desktop, { remote: bare, author: 'Author Name', device: 'desktop' });
  fs.mkdirSync(mac, { recursive: true });
  await sync.git(root, ['clone', '-q', bare, mac]);
  await sync.setup(mac, { remote: bare, author: 'Author Name', device: 'mac' });
  return { root, bare, desktop, mac };
}

describe('turning sync on', () => {
  test('a fresh library: one commit holding every book file, nothing the .gitignore keeps out', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-sync-'));
    makeLibrary(dir);
    const r = await sync.setup(dir, { author: 'Author Name', device: 'mac' });
    assert.equal(r.committed, true);
    assert.equal((await log(dir)).length, 1);
    const files = await tracked(dir);
    assert.ok(files.includes('book-one/scenes/sc-x.md') && files.includes('library.json') && files.includes('.gitignore'));
    assert.ok(!files.some((f) => f.startsWith('Backups/') || f === 'neo-errors.log'), files.join(' '));
    assert.equal((await sync.git(dir, ['status', '--porcelain'])).stdout, '');
  });

  test('commits are the machine\'s git user, else the library\'s author', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-sync-'));
    makeLibrary(dir);
    await sync.setup(dir, { author: 'Author Name' });
    assert.match((await log(dir))[0], /^Author Name\|/);
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-sync-'));
    makeLibrary(dir2);
    await sync.git(dir2, ['init', '-q', '-b', 'main']);
    await sync.git(dir2, ['config', 'user.name', 'Machine User']);
    await sync.setup(dir2, { author: 'Author Name' });
    assert.match((await log(dir2))[0], /^Machine User\|/);
  });

  test('with the remote out of reach, setup finishes here and the push waits', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-sync-'));
    const dir = path.join(root, 'lib');
    makeLibrary(dir);
    const bare = path.join(root, 'later.git');
    const r = await sync.setup(dir, { remote: bare, author: 'A' });
    assert.equal(r.committed, true);
    assert.equal(r.pushed, false);
    assert.equal(await sync.unpushed(dir), 1);
    await sync.createBare(bare);
    assert.equal(await sync.push(dir), true);
    assert.equal(await sync.unpushed(dir), 0);
  });

  test('a library inside a cloud-synced folder is named', () => {
    assert.equal(sync.cloudFolder('/Users/a/Library/Mobile Documents/com~apple~CloudDocs/NEO Library'), 'iCloud Drive');
    assert.equal(sync.cloudFolder('/Users/a/Library/CloudStorage/ProtonDrive-a@b/NEO Library'), 'Proton Drive');
    assert.equal(sync.cloudFolder('/home/a/Dropbox/NEO Library'), 'Dropbox');
    assert.equal(sync.cloudFolder('/home/a/Writing/NEO Library'), null);
  });
});

describe('commits', () => {
  test('one commit per pause, saying what the session touched; none when nothing changed', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-sync-'));
    makeLibrary(dir);
    await sync.setup(dir, { author: 'A' });
    fs.writeFileSync(path.join(dir, scene(dir, 'sc-x')), 'Scene x, edited.\n');
    fs.writeFileSync(path.join(dir, scene(dir, 'sc-y')), 'Scene y, edited.\n');
    const id = await sync.commit(dir, { now: new Date(2026, 11, 1, 14, 32) });
    assert.ok(id);
    assert.equal((await log(dir))[0], 'A|Writing session, 14:32, Book One: 2 scenes');
    assert.equal(await sync.commit(dir), null);
    assert.equal((await log(dir)).length, 2);
  });
});

describe('two computers', () => {
  test('a scene edited on each: both arrive on both, no conflict', async () => {
    const { desktop, mac } = await pair();
    fs.writeFileSync(path.join(mac, scene(mac, 'sc-x')), 'Scene x, on the Mac.\n');
    fs.writeFileSync(path.join(desktop, scene(desktop, 'sc-z')), 'Scene z, on the desktop.\n');
    await sync.commit(mac);
    await sync.push(mac);
    await sync.commit(desktop);
    const r = await sync.pull(desktop, { device: 'desktop' });
    assert.equal(r.conflicts, null);
    assert.deepEqual(r.changed, ['book-one/scenes/sc-x.md']);
    await sync.push(desktop);
    await sync.pull(mac, { device: 'mac' });
    for (const d of [mac, desktop]) {
      assert.equal(read(d, scene(d, 'sc-x')), 'Scene x, on the Mac.\n');
      assert.equal(read(d, scene(d, 'sc-z')), 'Scene z, on the desktop.\n');
    }
  });

  test('the same scene edited on both: both texts kept, the other as the next scene, no markers', async () => {
    const { desktop, mac } = await pair();
    fs.writeFileSync(path.join(mac, scene(mac, 'sc-y')), 'Scene y, the Mac\'s version.\n');
    fs.writeFileSync(path.join(desktop, scene(desktop, 'sc-y')), 'Scene y, the desktop\'s version.\n');
    await sync.commit(desktop);
    await sync.push(desktop);
    const r = await sync.pull(mac, { device: 'mac', other: 'the Linux desktop' });
    assert.equal(r.conflicts.twins.length, 1);
    const twin = r.conflicts.twins[0];
    assert.equal(read(mac, scene(mac, 'sc-y')), 'Scene y, the Mac\'s version.\n');
    assert.equal(read(mac, scene(mac, twin)), 'Scene y, the desktop\'s version.\n');
    const meta = JSON.parse(read(mac, 'book-one/scenes/' + twin + '.meta.json'));
    assert.equal(meta.conflictOf, 'sc-y');
    assert.equal(meta.from, 'the Linux desktop');
    assert.equal(meta.title, 'Title sc-y (from the Linux desktop)');
    assert.deepEqual(book(mac).chapters['ch-a'].scenes, ['sc-x', 'sc-y', twin]);
    assert.equal((await sync.git(mac, ['status', '--porcelain'])).stdout, '', 'the merge is committed');
    assert.equal((await sync.git(mac, ['grep', '-l', '^<<<<<<<'])).stdout, '', 'no marker anywhere');
    // and it goes back cleanly
    assert.equal(await sync.push(mac), true);
    const back = await sync.pull(desktop, { device: 'desktop' });
    assert.equal(back.conflicts, null);
    assert.deepEqual(book(desktop).chapters['ch-a'].scenes, ['sc-x', 'sc-y', twin]);
  });

  test('scenes added on both sides of one chapter: book.json lists all of them', async () => {
    const { desktop, mac } = await pair();
    const add = (d, id, at) => {
      fs.writeFileSync(path.join(d, scene(d, id)), id + '\n');
      const b = book(d);
      b.chapters['ch-a'].scenes.splice(at, 0, id);
      fs.writeFileSync(path.join(d, 'book-one/book.json'), JSON.stringify(b, null, 2));
    };
    add(mac, 'sc-mac', 2);
    add(desktop, 'sc-desk', 2);
    await sync.commit(desktop);
    await sync.push(desktop);
    await sync.pull(mac, { device: 'mac' });
    assert.deepEqual(book(mac).chapters['ch-a'].scenes, ['sc-x', 'sc-y', 'sc-desk', 'sc-mac'], 'each side\'s scenes, each after the scene it followed');
    assert.ok(fs.existsSync(path.join(mac, scene(mac, 'sc-desk'))));
  });

  test('a library that already held books joins the remote\'s history', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-sync-'));
    const bare = path.join(root, 'series.git');
    const desktop = path.join(root, 'desktop');
    const mac = path.join(root, 'mac');
    makeLibrary(desktop);
    await sync.createBare(bare);
    await sync.setup(desktop, { remote: bare, author: 'A', device: 'desktop' });
    makeLibrary(mac);
    fs.mkdirSync(path.join(mac, 'book-two'), { recursive: true });
    fs.writeFileSync(path.join(mac, 'book-two', 'book.json'), '{"id":"book-two","title":"Two","chapterOrder":[]}');
    const lib = JSON.parse(read(mac, 'library.json'));
    lib.shelves[0].bookIds.push('book-two');
    fs.writeFileSync(path.join(mac, 'library.json'), JSON.stringify(lib, null, 2));
    const r = await sync.setup(mac, { remote: bare, author: 'A', device: 'mac' });
    assert.equal(r.pushed, true);
    assert.deepEqual(JSON.parse(read(mac, 'library.json')).shelves[0].bookIds, ['book-one', 'book-two']);
    assert.equal((await sync.git(mac, ['status', '--porcelain'])).stdout, '');
  });

  test('a computer that said it was open is named until it says it closed', async () => {
    const { desktop, mac } = await pair();
    sync.heartbeat(desktop, 'desktop', 'the Linux desktop', { open: true });
    await sync.commit(desktop);
    await sync.push(desktop);
    await sync.pull(mac, { device: 'mac' });
    assert.deepEqual(sync.otherDevices(mac, 'mac').map((d) => [d.label, d.open]), [['the Linux desktop', true]]);
  });
});

describe('off-site bundles', () => {
  test('written only after new commits, renamed in whole, the last 7 kept, and a clone restores the library', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-sync-'));
    const off = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-offsite-'));
    makeLibrary(dir);
    await sync.setup(dir, { author: 'A' });
    let clock = new Date(2026, 11, 1, 9, 0, 0);
    const first = await sync.bundle(dir, off, { now: clock });
    assert.ok(sync.BUNDLE_RE.test(first));
    assert.equal(await sync.bundle(dir, off, { now: new Date(2026, 11, 1, 10, 0, 0) }), null, 'nothing new, no bundle');
    for (let i = 0; i < 8; i++) {
      fs.writeFileSync(path.join(dir, scene(dir, 'sc-x')), 'Edit ' + i + '\n');
      await sync.commit(dir);
      clock = new Date(2026, 11, 2 + i, 9, 0, 0);
      assert.ok(await sync.bundle(dir, off, { now: clock }));
    }
    const left = fs.readdirSync(off);
    assert.equal(left.length, 7);
    assert.ok(left.every((f) => sync.BUNDLE_RE.test(f)), 'no partial file: ' + left.join(' '));
    const restored = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'neo-restore-')), 'lib');
    const c = await sync.git(os.tmpdir(), ['clone', '-q', '-b', 'main', path.join(off, left.sort().pop()), restored]);
    assert.ok(c.ok, c.stderr);
    assert.equal(read(restored, scene(restored, 'sc-x')), 'Edit 7\n');
    assert.equal((await log(restored)).length, 9, 'with its history');
  });

  test('a missing off-site folder is an error the caller shows, not a half-written file', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-sync-'));
    makeLibrary(dir);
    await sync.setup(dir, { author: 'A' });
    await assert.rejects(sync.bundle(dir, path.join(dir, 'no-such-folder')), /missing/);
    const u = await sync.unbundled(dir);
    assert.equal(u.count, 1);
  });
});
