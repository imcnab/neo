'use strict';

// The chapter handlers for a book of scene files (scene-store.js), on a
// made-up book in a folder of its own. No manuscript text lives here.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, test, beforeEach } = require('node:test');
const S = require('../scene-store.js');

let dir;
const md = (id) => fs.readFileSync(path.join(dir, 'scenes', id + '.md'), 'utf8');
const meta = () => JSON.parse(fs.readFileSync(path.join(dir, 'book.json'), 'utf8'));
const brk = (id) => `<p class="scene-break" data-scene="${id}">***</p>`;
const diverged = (cur, expected, html) => cur !== expected && cur !== html && cur.replace(/<[^>]*>/g, '').trim() !== '';

function makeBook() {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-scene-store-'));
  fs.mkdirSync(path.join(dir, 'scenes'));
  fs.writeFileSync(path.join(dir, 'book.json'), JSON.stringify({
    id: 'book-test', title: 'Test', storage: 'scenes-md',
    chapterOrder: ['ch-1', 'ch-2'],
    chapters: { 'ch-1': { title: 'One', scenes: ['sc-a', 'sc-b'] }, 'ch-2': { title: 'Two', scenes: ['sc-c'] } }
  }));
  fs.writeFileSync(path.join(dir, 'scenes', 'sc-a.md'), 'The first *scene*.\n');
  fs.writeFileSync(path.join(dir, 'scenes', 'sc-b.md'), 'The second.\n\nWith two paragraphs.\n');
  fs.writeFileSync(path.join(dir, 'scenes', 'sc-c.md'), 'Chapter two.\n');
  fs.writeFileSync(path.join(dir, 'scenes', 'sc-b.meta.json'), JSON.stringify({ id: 'sc-b', title: 'Second', type: 'scene', source: { scrivener: { uuid: 'U-1' } } }));
}
// set a file's time back, so a rewrite shows
const age = (id) => { const f = path.join(dir, 'scenes', id + '.md'); fs.utimesSync(f, new Date(2020, 0, 1), new Date(2020, 0, 1)); return fs.statSync(f).mtimeMs; };
const mtime = (id) => fs.statSync(path.join(dir, 'scenes', id + '.md')).mtimeMs;

describe('reading', () => {
  beforeEach(makeBook);
  test('a chapter is its scenes with a break carrying each scene\'s id', () => {
    assert.equal(S.readChapter(dir, 'ch-1'), '<p>The first <i>scene</i>.</p>' + brk('sc-b') + '<p>The second.</p><p>With two paragraphs.</p>');
    assert.equal(S.readChapter(dir, 'ch-2'), '<p>Chapter two.</p>');
  });
  test('a chapter the book.json doesn\'t list reads empty; a missing scene file is an empty scene', () => {
    assert.equal(S.readChapter(dir, 'ch-none'), '');
    fs.unlinkSync(path.join(dir, 'scenes', 'sc-c.md'));
    assert.equal(S.readChapter(dir, 'ch-2'), '');
  });
});

describe('writing', () => {
  beforeEach(makeBook);
  test('typing in one scene rewrites that scene\'s file only', () => {
    const a = age('sc-a');
    age('sc-b');
    const html = S.readChapter(dir, 'ch-1').replace('With two paragraphs.', 'With two paragraphs, and more.');
    const r = S.writeChapter(dir, 'ch-1', html, S.readChapter(dir, 'ch-1'), { diverged });
    assert.deepEqual(r.written, ['sc-b']);
    assert.equal(mtime('sc-a'), a, 'the other scene is untouched');
    assert.equal(md('sc-b'), 'The second.\n\nWith two paragraphs, and more.\n');
  });

  test('an unchanged chapter writes nothing at all', () => {
    const before = fs.readFileSync(path.join(dir, 'book.json'), 'utf8');
    const r = S.writeChapter(dir, 'ch-1', S.readChapter(dir, 'ch-1'), undefined, {});
    assert.deepEqual(r.written, []);
    assert.equal(fs.readFileSync(path.join(dir, 'book.json'), 'utf8'), before);
  });

  test('the window\'s own markup is not a change', () => {
    const html = S.readChapter(dir, 'ch-1').replace('<p>The first', '<p data-first="">The first').replace('</i>.', '</i><span style="x">.</span>');
    assert.deepEqual(S.writeChapter(dir, 'ch-1', html, undefined, {}).written, []);
  });

  test('a new break makes a new scene file and lists it', () => {
    const html = S.readChapter(dir, 'ch-2') + brk('sc-new') + '<p>A new scene.</p>';
    S.writeChapter(dir, 'ch-2', html, undefined, {});
    assert.equal(md('sc-new'), 'A new scene.\n');
    assert.deepEqual(meta().chapters['ch-2'].scenes, ['sc-c', 'sc-new']);
    assert.equal(meta().chapters['ch-2'].title, 'Two');
  });

  test('a break without an id (it shouldn\'t happen) still gets a file of its own', () => {
    S.writeChapter(dir, 'ch-2', '<p>Chapter two.</p><p class="scene-break">***</p><p>No id.</p>', undefined, {});
    const ids = meta().chapters['ch-2'].scenes;
    assert.equal(ids.length, 2);
    assert.match(ids[1], /^sc-/);
    assert.equal(md(ids[1]), 'No id.\n');
  });

  test('a chapter Neo just made gets its first scene from the window, or one of its own', () => {
    const m = meta();
    m.chapterOrder.push('ch-3');
    fs.writeFileSync(path.join(dir, 'book.json'), JSON.stringify(m));
    S.writeChapter(dir, 'ch-3', '<p>Fresh.</p>', undefined, { firstScene: 'sc-fresh' });
    assert.deepEqual(meta().chapters['ch-3'].scenes, ['sc-fresh']);
    assert.equal(md('sc-fresh'), 'Fresh.\n');
  });

  test('a scene moved to another chapter keeps its file; nothing is archived', () => {
    // the chapter it lands in is saved first, as NEO does
    S.writeChapter(dir, 'ch-2', S.readChapter(dir, 'ch-2') + brk('sc-b') + '<p>The second.</p><p>With two paragraphs.</p>', undefined, {});
    const r = S.writeChapter(dir, 'ch-1', '<p>The first <i>scene</i>.</p>', undefined, {});
    assert.ok(!r.removed);
    assert.deepEqual(meta().chapters['ch-1'].scenes, ['sc-a']);
    assert.deepEqual(meta().chapters['ch-2'].scenes, ['sc-c', 'sc-b']);
    assert.ok(fs.existsSync(path.join(dir, 'scenes', 'sc-b.md')));
    assert.ok(fs.existsSync(path.join(dir, 'scenes', 'sc-b.meta.json')), 'its metadata stays with it');
  });

  test('a scene deleted with its break goes to the archive, its words handed back', () => {
    const r = S.writeChapter(dir, 'ch-1', '<p>The first <i>scene</i>.</p>', undefined, { now: new Date('2026-12-01T10:00:00Z') });
    assert.equal(r.removed.length, 1);
    assert.equal(r.removed[0].id, 'sc-b');
    assert.equal(r.removed[0].html, '<p>The second.</p><p>With two paragraphs.</p>');
    assert.ok(!fs.existsSync(path.join(dir, 'scenes', 'sc-b.md')));
    const arch = path.join(dir, 'archive', 'removed', '2026-12-01');
    assert.equal(fs.readFileSync(path.join(arch, 'sc-b.md'), 'utf8'), 'The second.\n\nWith two paragraphs.\n');
    assert.ok(fs.existsSync(path.join(arch, 'sc-b.meta.json')));
  });

  test('both sides changed: nothing is written and the files\' text comes back', () => {
    const mine = S.readChapter(dir, 'ch-1');
    fs.writeFileSync(path.join(dir, 'scenes', 'sc-a.md'), 'Changed by hand.\n');
    const r = S.writeChapter(dir, 'ch-1', mine.replace('first', 'very first'), mine, { diverged });
    assert.ok(typeof r.conflict === 'string');
    assert.ok(r.conflict.includes('Changed by hand.'));
    assert.equal(md('sc-a'), 'Changed by hand.\n', 'their words are still there');
  });

  test('what the window last wrote, in its own markup, is not taken for the other device\'s', () => {
    const written = S.readChapter(dir, 'ch-1').replace('<p>The first', '<p data-first="">The first') + '';
    S.writeChapter(dir, 'ch-1', written, undefined, {});
    const r = S.writeChapter(dir, 'ch-1', written.replace('first', 'very first'), written, { diverged });
    assert.ok(!r.conflict);
  });

  test('what a scene file can\'t hold is named; its words are kept', () => {
    const r = S.writeChapter(dir, 'ch-2', '<p class="poetry">A line of verse.</p>', undefined, {});
    assert.ok(r.problems && /poetry/.test(r.problems[0]));
    assert.equal(md('sc-c'), 'A line of verse.\n');
  });

  test('a scene id that would leave scenes/ is never used as a file name', () => {
    S.writeChapter(dir, 'ch-2', '<p>x</p><p class="scene-break" data-scene="../../evil">***</p><p>y</p>', undefined, {});
    assert.ok(!fs.existsSync(path.join(dir, '..', 'evil.md')));
    assert.ok(meta().chapters['ch-2'].scenes.every((id) => /^sc-/.test(id)));
  });
});

describe('stamps and deleting', () => {
  beforeEach(makeBook);
  test('a chapter\'s stamp changes when one of its scene files does, or its list', () => {
    const one = S.chapterStamps(dir);
    fs.writeFileSync(path.join(dir, 'scenes', 'sc-b.md'), 'Edited elsewhere, longer than before.\n');
    const two = S.chapterStamps(dir);
    assert.notEqual(two['ch-1'], one['ch-1']);
    assert.equal(two['ch-2'], one['ch-2']);
    S.writeChapter(dir, 'ch-2', S.readChapter(dir, 'ch-2') + brk('sc-d') + '<p>d</p>', undefined, {});
    assert.notEqual(S.chapterStamps(dir)['ch-2'], two['ch-2']);
  });

  test('deleting a chapter archives the scenes no other chapter holds', () => {
    const r = S.deleteChapter(dir, 'ch-2', { now: new Date('2026-12-01T10:00:00Z') });
    assert.deepEqual(r.removed.map((x) => x.id), ['sc-c']);
    assert.ok(!meta().chapters['ch-2']);
    assert.ok(fs.existsSync(path.join(dir, 'archive', 'removed', '2026-12-01', 'sc-c.md')));
  });
});

describe('titles', () => {
  test('the window gets chapter titles from chapters[], and gives them back', () => {
    const m = S.metaForWindow({ storage: 'scenes-md', chapters: { a: { title: 'One', scenes: [] } } });
    assert.equal(m.chapterTitles.a, 'One');
    m.chapterTitles.a = 'Renamed';
    assert.equal(S.metaFromWindow(m).chapters.a.title, 'Renamed');
    const legacy = { chapterOrder: ['a'] };
    assert.equal(S.metaForWindow(legacy), legacy);
  });
});

describe('scene metadata', () => {
  beforeEach(makeBook);
  test('reads with defaults; unknown keys survive a write; an unchanged write writes nothing', () => {
    assert.deepEqual(S.readSceneMeta(dir, 'sc-a'), { title: '', type: 'scene', status: '', synopsis: '', notes: '', id: 'sc-a' });
    const b = S.readSceneMeta(dir, 'sc-b');
    assert.equal(b.title, 'Second');
    assert.equal(S.writeSceneMeta(dir, 'sc-b', { type: 'epigraph' }), true);
    const disk = JSON.parse(fs.readFileSync(path.join(dir, 'scenes', 'sc-b.meta.json'), 'utf8'));
    assert.equal(disk.type, 'epigraph');
    assert.deepEqual(disk.source, { scrivener: { uuid: 'U-1' } }, 'the importer\'s keys are kept');
    assert.equal(S.writeSceneMeta(dir, 'sc-b', { type: 'epigraph' }), false);
  });
  test('the whole book\'s metadata at once', () => {
    const all = S.listSceneMeta(dir);
    assert.deepEqual(Object.keys(all), ['sc-b']);
    assert.equal(all['sc-b'].title, 'Second');
  });
  test('a scene id that would leave scenes/ is refused', () => {
    assert.throws(() => S.readSceneMeta(dir, '../book'));
    assert.throws(() => S.writeSceneMeta(dir, '../x', { title: 'x' }));
  });
});

describe('converting a book of chapter files', () => {
  function legacyBook(chapters) {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-convert-'));
    fs.mkdirSync(path.join(d, 'chapters'));
    fs.writeFileSync(path.join(d, 'book.json'), JSON.stringify({
      id: 'book-old', title: 'Old', chapterOrder: Object.keys(chapters),
      chapterTitles: { 'ch-1': 'One' }
    }));
    for (const [id, html] of Object.entries(chapters)) fs.writeFileSync(path.join(d, 'chapters', id + '.html'), html);
    return d;
  }

  test('each chapter becomes its scenes; the chapter files move aside, never deleted', () => {
    const d = legacyBook({
      'ch-1': '<p>First <i>scene</i>.</p><p class="scene-break" data-scene="sc-kept">***</p><p>Second.</p>',
      'ch-2': '<p>Another chapter.</p>'
    });
    const before = { 'ch-1': S.canonicalChapter(fs.readFileSync(path.join(d, 'chapters', 'ch-1.html'), 'utf8')) };
    assert.deepEqual(S.convertBook(d), { scenes: 3, chapters: 2 });
    const m = JSON.parse(fs.readFileSync(path.join(d, 'book.json'), 'utf8'));
    assert.equal(m.storage, 'scenes-md');
    assert.deepEqual(m.chapterOrder, ['ch-1', 'ch-2']);
    assert.equal(m.chapters['ch-1'].title, 'One');
    assert.equal(m.chapters['ch-1'].scenes.length, 2);
    assert.equal(m.chapters['ch-1'].scenes[1], 'sc-kept', 'a break\'s id is kept');
    assert.ok(!fs.existsSync(path.join(d, 'chapters')));
    assert.ok(fs.existsSync(path.join(d, 'chapters.converted', 'ch-1.html')));
    // the chapter reads back as it was
    assert.equal(S.canonicalChapter(S.readChapter(d, 'ch-1')).replace(/data-scene="[^"]*"/g, ''), before['ch-1'].replace(/data-scene="[^"]*"/g, ''));
    assert.equal(S.readChapter(d, 'ch-2'), '<p>Another chapter.</p>');
  });

  test('converting twice is refused with a plain sentence', () => {
    const d = legacyBook({ 'ch-1': '<p>Words.</p>' });
    S.convertBook(d);
    assert.deepEqual(S.convertBook(d), { error: 'This book is already kept as scene files.' });
  });

  test('a book holding what a scene file can\'t is left exactly as it is', () => {
    const d = legacyBook({ 'ch-1': '<p>Words<span class="fn">a note</span>.</p>' });
    const json = fs.readFileSync(path.join(d, 'book.json'), 'utf8');
    const r = S.convertBook(d);
    assert.match(r.error, /footnote.*The book stays as it is\.$/);
    assert.equal(fs.readFileSync(path.join(d, 'book.json'), 'utf8'), json);
    assert.ok(fs.existsSync(path.join(d, 'chapters', 'ch-1.html')));
    assert.ok(!fs.existsSync(path.join(d, 'scenes')));
  });

  test('an empty chapter, or one with no file yet, is one empty scene', () => {
    const d = legacyBook({ 'ch-1': '' });
    fs.unlinkSync(path.join(d, 'chapters', 'ch-1.html'));
    assert.deepEqual(S.convertBook(d), { scenes: 1, chapters: 1 });
  });
});
