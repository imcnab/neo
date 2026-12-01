'use strict';

// The Scrivener importer (scrivener.js) against a small made-up project
// built here, so no real manuscript lives in the repository.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, test } = require('node:test');
const { importScrivener, decideTypes, rtfToMarkdown } = require('../scrivener.js');

const { rtf, paras, U, writeProject, baseTexts, baseChapters } = require('./fixtures/scrivener-fixture.js');

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-scriv-'));
  const proj = path.join(root, 'Test.scriv');
  const book = path.join(root, 'book-test');
  writeProject(proj, { chapters: baseChapters(), texts: baseTexts(), statusOf: { [U.s1]: '2' } });
  return { root, proj, book };
}
const meta = (book, id) => JSON.parse(fs.readFileSync(path.join(book, 'scenes', id + '.meta.json'), 'utf8'));
const text = (book, id) => fs.readFileSync(path.join(book, 'scenes', id + '.md'), 'utf8');
const map = (book) => JSON.parse(fs.readFileSync(path.join(book, '.import', 'scrivener-map.json'), 'utf8'));
const bookJson = (book) => JSON.parse(fs.readFileSync(path.join(book, 'book.json'), 'utf8'));
const idOf = (book, uuid) => map(book).scenes[uuid].id;

describe('RTF to Markdown', () => {
  test('keeps paragraphs, italics, bold and the writer\'s literal asterisks', () => {
    assert.equal(rtfToMarkdown(paras('One *two* three.', 'A \\i quiet\\i0  word and \\b loud \\b0 one.')), 'One *two* three.\n\nA *quiet* word and **loud** one.\n');
  });
  test('decodes code page and unicode escapes', () => {
    assert.equal(rtfToMarkdown(rtf("caf\\'e9 \\'93hi\\'94 \\uc0\\u8212  end")), 'café “hi” — end\n');
  });
  test('escapes what would read as structure, never the italics', () => {
    assert.equal(rtfToMarkdown(paras('1. first', '# not a heading', '- not a list', '*not a list either*')), '1\\. first\n\n\\# not a heading\n\n\\- not a list\n\n*not a list either*\n');
  });
  test('a Cocoa list item stays a paragraph with an escaped dash', () => {
    const body = '{\\listtext\t\\uc0\\u8259 \t}one\\\n{\\listtext\t\\uc0\\u8259 \t}two';
    assert.equal(rtfToMarkdown(rtf(body)), '\\- one\n\n\\- two\n');
  });
});

describe('Scrivener import', () => {
  test('builds the book: parts, chapters, scenes, metadata, history, archive', () => {
    const { proj, book } = setup();
    const r = importScrivener(proj, book, { now: new Date(2026, 11, 1, 9, 0, 0) });
    const b = bookJson(book);
    assert.equal(b.storage, 'scenes-md');
    assert.equal(b.id, 'book-test');
    assert.equal(b.chapterOrder.length, 4); // the act, then three chapters
    assert.equal(b.chapterKinds[b.chapterOrder[0]], 'part');
    const [, c1, c2, c3] = b.chapterOrder;
    assert.deepEqual(b.chapters[c1].scenes, [idOf(book, U.epi), idOf(book, U.s1), idOf(book, U.s2)]);
    assert.equal(b.chapters[c2].title, 'Chapter 02');
    assert.equal(b.chapters[c3].scenes.length, 2, 'a single-document chapter splits at its scene break');
    assert.equal(text(book, b.chapters[c3].scenes[1]), 'Second part.\n');
    assert.ok(map(book).scenes[U.single + '#2']);
    for (const id of b.chapterOrder) assert.match(id, /^ch-/);
    for (const id of b.chapters[c1].scenes) assert.match(id, /^sc-/);

    const s1 = idOf(book, U.s1);
    assert.equal(text(book, s1), 'We came in at dusk.\n\nShe checked the window.\n');
    const m = meta(book, s1);
    assert.equal(m.status, 'First Draft');
    assert.equal(m.synopsis, 'They arrive.');
    assert.equal(m.type, 'scene');
    assert.equal(m.source.scrivener.uuid, U.s1);
    assert.equal(m.source.scrivener.binderPath, 'Manuscript/Act 1/Chapter 01/Arrival');
    const hist = fs.readFileSync(path.join(book, 'history', s1, '2026-11-27-17-15-21+1100.md'), 'utf8');
    assert.match(hist, /title: "Before edits"/);
    assert.match(hist, /An earlier arrival\./);
    assert.ok(!fs.existsSync(path.join(book, 'snapshots')), 'snapshots/ is left to Neo');

    // the short first scene is offered as a type, not set
    const epi = meta(book, idOf(book, U.epi));
    assert.equal(epi.type, 'scene');
    assert.deepEqual([epi.typeProposal.type, epi.typeProposal.decision], ['epigraph', null]);
    assert.equal(r.proposed.length, 1, 'a chapter with one scene gets no proposal');

    const archive = path.join(book, 'archive', 'scrivener');
    assert.ok(fs.existsSync(path.join(archive, 'ToDo List (D0000000).md')));
    assert.ok(fs.existsSync(path.join(archive, 'Trash (F0000000)', 'Old draft & notes (F1000000).md')));
    assert.ok(!fs.readdirSync(archive).some((f) => /Template|Notes/.test(f)), 'templates and empty folders are skipped');
  });

  test('a second import with nothing changed writes nothing and says so', () => {
    const { proj, book } = setup();
    importScrivener(proj, book);
    const before = new Map();
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : before.set(path.join(d, e.name), fs.readFileSync(path.join(d, e.name), 'utf8'))));
    walk(book);
    const mtimes = new Map([...before.keys()].map((f) => [f, fs.statSync(f).mtimeMs]));
    const r = importScrivener(proj, book);
    assert.equal(r.unchanged, 6);
    assert.equal(r.nothingChanged, true);
    assert.match(r.text, /Nothing changed/);
    for (const [f, content] of before) {
      assert.equal(fs.readFileSync(f, 'utf8'), content, f);
      assert.equal(fs.statSync(f).mtimeMs, mtimes.get(f), 'not even rewritten: ' + f);
    }
  });

  test('re-import: Scrivener edits update, app edits survive, both keeps both texts', () => {
    const { proj, book } = setup();
    importScrivener(proj, book);
    const [s1, s2, s3] = [idOf(book, U.s1), idOf(book, U.s2), idOf(book, U.s3)];
    fs.writeFileSync(path.join(book, 'scenes', s2 + '.md'), 'Edited in the app.\n');
    fs.writeFileSync(path.join(book, 'scenes', s3 + '.md'), 'Also edited here.\n');
    const texts = baseTexts();
    texts[U.s1] = paras('We came in at night.');
    texts[U.s3] = paras('Changed in Scrivener.');
    writeProject(proj, { chapters: baseChapters(), texts });
    const r = importScrivener(proj, book, { now: new Date(2026, 11, 2, 10, 0, 0) });
    assert.deepEqual(r.updated, ['Arrival']);
    assert.deepEqual(r.conflicts, ['Night (Chapter 02)']);
    assert.equal(text(book, s1), 'We came in at night.\n');
    assert.equal(text(book, s2), 'Edited in the app.\n');
    assert.equal(text(book, s3), 'Also edited here.\n', 'the app\'s text is never overwritten');
    assert.match(fs.readFileSync(path.join(book, 'history', s1, '2026-12-02-10-00-00.md'), 'utf8'), /We came in at dusk/);
    // Scrivener's text is the scene right after, a twin of its own
    const b = bookJson(book);
    const ch2 = b.chapters[b.chapterOrder[2]].scenes;
    assert.equal(ch2.length, 2);
    assert.equal(ch2[0], s3);
    assert.equal(text(book, ch2[1]), 'Changed in Scrivener.\n');
    assert.equal(meta(book, ch2[1]).twinOf, s3);
    assert.equal(meta(book, ch2[1]).title, 'Night (from Scrivener)');
    assert.match(r.text, /both kept/);
    // and the next import leaves both alone
    const again = importScrivener(proj, book, { now: new Date(2026, 11, 2, 11, 0, 0) });
    assert.equal(again.conflicts.length, 0);
    const b2 = bookJson(book);
    assert.deepEqual(b2.chapters[b2.chapterOrder[2]].scenes, ch2);
    assert.equal(text(book, s3), 'Also edited here.\n');
  });

  test('one re-import with a scene changed, added, moved and deleted reports each', () => {
    const { proj, book } = setup();
    importScrivener(proj, book);
    const [s1, s2] = [idOf(book, U.s1), idOf(book, U.s3)];
    const texts = baseTexts();
    texts[U.s1] = paras('Changed in Scrivener.');
    texts[U.s4] = paras('A new scene at dawn.');
    // The Room is deleted, Night moves to chapter 1, Dawn is added to chapter 2
    writeProject(proj, { chapters: { [U.ch1]: [U.epi, U.s1, U.s3], [U.ch2]: [U.s4], [U.single]: [] }, texts });
    const r = importScrivener(proj, book, { now: new Date(2026, 11, 4, 9, 0, 0) });
    assert.deepEqual(r.updated, ['Arrival']);
    assert.deepEqual(r.added, ['Dawn']);
    assert.deepEqual(r.moved, ['Night (now in Chapter 01)']);
    assert.equal(r.removed.length, 1);
    assert.equal(r.nothingChanged, false);
    const b = bookJson(book);
    assert.deepEqual(b.chapters[b.chapterOrder[1]].scenes.slice(1), [s1, s2]);
    assert.equal(text(book, idOf(book, U.s4)), 'A new scene at dawn.\n');
    for (const line of ['Updated from Scrivener', 'Moved to another chapter', 'Gone from the manuscript', 'New scenes: 1']) assert.ok(r.text.includes(line), line);
  });

  test('scenes and chapters made in the app stay in the book across a re-import', () => {
    const { proj, book } = setup();
    importScrivener(proj, book);
    const [s1, s2] = [idOf(book, U.s1), idOf(book, U.s2)];
    const b = bookJson(book);
    const ch1 = b.chapterOrder[1];
    // a scene written in the app after Arrival, and a chapter of the app's own at the end
    fs.writeFileSync(path.join(book, 'scenes', 'sc-app1.md'), 'Written in the app.\n');
    fs.writeFileSync(path.join(book, 'scenes', 'sc-app2.md'), 'A chapter of its own.\n');
    b.chapters[ch1].scenes.splice(b.chapters[ch1].scenes.indexOf(s1) + 1, 0, 'sc-app1');
    b.chapterOrder.push('ch-app');
    b.chapters['ch-app'] = { title: 'Coda', scenes: ['sc-app2'] };
    fs.writeFileSync(path.join(book, 'book.json'), JSON.stringify(b, null, 2) + '\n');
    // Scrivener moves The Room to chapter 2
    writeProject(proj, { chapters: { [U.ch1]: [U.epi, U.s1], [U.ch2]: [U.s2, U.s3], [U.single]: [] }, texts: baseTexts() });
    importScrivener(proj, book);
    const after = bookJson(book);
    const at = after.chapters[ch1].scenes;
    assert.equal(at[at.indexOf(s1) + 1], 'sc-app1');
    assert.equal(after.chapterOrder[after.chapterOrder.length - 1], 'ch-app');
    assert.deepEqual(after.chapters['ch-app'], { title: 'Coda', scenes: ['sc-app2'] });
    assert.deepEqual(after.chapters[after.chapterOrder[2]].scenes[0], s2);
    const all = after.chapterOrder.flatMap((c) => after.chapters[c].scenes);
    assert.equal(new Set(all).size, all.length, 'every scene once');
  });

  test('a zip of the project imports the same as the folder', async () => {
    const JSZip = require('jszip');
    const { root, proj, book } = setup();
    importScrivener(proj, book, { now: new Date(2026, 11, 1, 9, 0, 0), sourceLabel: 'Test' });
    const zip = new JSZip();
    const add = (d, rel) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) add(path.join(d, e.name), rel + e.name + '/');
        else zip.file(rel + e.name, fs.readFileSync(path.join(d, e.name)));
      }
    };
    add(proj, 'Test.scriv/');
    const zipFile = path.join(root, 'Test.scriv.zip');
    fs.writeFileSync(zipFile, await zip.generateAsync({ type: 'nodebuffer' }));
    const { run } = require('../scrivener-worker.js');
    const book2 = path.join(root, 'book-test2');
    const r = await run({ source: zipFile, bookDir: book2, opts: { now: new Date(2026, 11, 1, 9, 0, 0).toISOString(), sourceLabel: 'Test' } });
    assert.equal(r.added, 6);
    // the same files, the same text (ids are the book's own, so compare in order)
    const shape = (b) => {
      const j = bookJson(b);
      return j.chapterOrder.map((c) => ({ title: j.chapters[c].title, scenes: j.chapters[c].scenes.map((id) => text(b, id)) }));
    };
    assert.deepEqual(shape(book2), shape(book));
    assert.ok(!fs.readdirSync(os.tmpdir()).some((f) => f.startsWith('neo-scrivener-') && fs.existsSync(path.join(os.tmpdir(), f, 'Test.scriv'))), 'the unzipped copy is gone');
  });

  test('moves keep ids; scenes gone from the manuscript are archived, not deleted', () => {
    const { proj, book } = setup();
    importScrivener(proj, book);
    const [s2, s3] = [idOf(book, U.s2), idOf(book, U.s3)];
    const texts = baseTexts();
    writeProject(proj, { chapters: { [U.ch1]: [U.epi, U.s1], [U.ch2]: [U.s2], [U.single]: [] }, texts });
    const r = importScrivener(proj, book, { now: new Date(2026, 11, 3, 8, 0, 0) });
    const b = bookJson(book);
    assert.deepEqual(b.chapters[b.chapterOrder[2]].scenes, [s2]);
    assert.deepEqual(r.moved, ['The Room (now in Chapter 02)']);
    assert.equal(r.removed.length, 1);
    assert.ok(!fs.existsSync(path.join(book, 'scenes', s3 + '.md')));
    assert.equal(fs.readFileSync(path.join(book, 'archive', 'removed', '2026-12-03-08-00-00', s3 + '.md'), 'utf8'), 'Night fell *slowly*, and then **all at once**.\n');
  });

  test('accepted and rejected types stick; app-owned fields survive re-imports', () => {
    const { proj, book } = setup();
    importScrivener(proj, book);
    const epi = idOf(book, U.epi);
    const s1 = idOf(book, U.s1);
    const m1 = meta(book, s1);
    m1.tags = ['harbour'];
    fs.writeFileSync(path.join(book, 'scenes', s1 + '.meta.json'), JSON.stringify(m1));
    const b = bookJson(book);
    b.wordGoal = 90000;
    fs.writeFileSync(path.join(book, 'book.json'), JSON.stringify(b));

    assert.equal(decideTypes(book, 'accepted', []).length, 1);
    assert.equal(meta(book, epi).type, 'epigraph');
    assert.ok(bookJson(book).sceneTypes.epigraph);

    const r = importScrivener(proj, book);
    assert.equal(r.proposed.length, 0);
    assert.equal(meta(book, epi).type, 'epigraph');
    assert.deepEqual(meta(book, s1).tags, ['harbour']);
    assert.equal(bookJson(book).wordGoal, 90000);
  });

  test('a rejected proposal is not offered again', () => {
    const { proj, book } = setup();
    importScrivener(proj, book);
    decideTypes(book, 'rejected', [idOf(book, U.epi)]);
    const r = importScrivener(proj, book);
    assert.equal(r.proposed.length, 0);
    assert.equal(meta(book, idOf(book, U.epi)).type, 'scene');
  });

  test('the proposal is a setting: any type name and length, or none', () => {
    const { proj, book } = setup();
    const r = importScrivener(proj, book, { proposeShortFirst: { type: 'interlude', maxWords: 3 } });
    assert.equal(r.proposed.length, 0, 'the epigraph is longer than 3 words');
    const r2 = importScrivener(proj, book, { proposeShortFirst: { type: 'interlude', maxWords: 50 } });
    assert.equal(r2.proposed[0].type, 'interlude');
  });

  test('refuses to import a different project into the same book', () => {
    const { proj, book } = setup();
    importScrivener(proj, book);
    const m = map(book);
    m.project = 'SOMETHING-ELSE';
    fs.writeFileSync(path.join(book, '.import', 'scrivener-map.json'), JSON.stringify(m));
    assert.throws(() => importScrivener(proj, book), /different Scrivener project/);
  });
});
