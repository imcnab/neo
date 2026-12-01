'use strict';

// The Scrivener importer (scrivener.js) against a small made-up project
// built here, so no real manuscript lives in the repository.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, test } = require('node:test');
const { importScrivener, decideTypes, rtfToMarkdown } = require('../scrivener.js');

const rtf = (body) => '{\\rtf1\\ansi\\ansicpg1252\\cocoartf2908\n{\\fonttbl\\f0\\froman\\fcharset0 Palatino-Roman;}\n{\\colortbl;\\red255\\green255\\blue255;}\n{\\*\\expandedcolortbl;;}\n\\pard\\tx360\\fi360\\sl264\\slmult1\\pardirnatural\\partightenfactor0\n\n\\f0\\fs26 \\cf0 ' + body + '}';
const paras = (...ps) => rtf(ps.join('\\\n\\\n'));

const U = {
  act1: 'A0000000-0000-0000-0000-000000000001',
  ch1: 'C1000000-0000-0000-0000-000000000001',
  ch2: 'C2000000-0000-0000-0000-000000000002',
  ch3: 'C3000000-0000-0000-0000-000000000003',
  epi: 'E0000000-0000-0000-0000-000000000001',
  s1: '51000000-0000-0000-0000-000000000001',
  s2: '52000000-0000-0000-0000-000000000002',
  s3: '53000000-0000-0000-0000-000000000003',
  single: '5A000000-0000-0000-0000-00000000000A',
  todo: 'D0000000-0000-0000-0000-000000000001',
  trash: 'F0000000-0000-0000-0000-000000000001',
  old: 'F1000000-0000-0000-0000-000000000001',
  tmpl: 'B0000000-0000-0000-0000-000000000001',
  sketch: 'B1000000-0000-0000-0000-000000000001'
};

const item = (uuid, type, title, extra = '', children = '') =>
  `<BinderItem UUID="${uuid}" Type="${type}" Created="2026-11-27 11:41:19 +1100" Modified="2026-11-27 11:41:19 +1100"><Title>${title}</Title><MetaData>${extra}</MetaData>${children ? '<Children>' + children + '</Children>' : ''}</BinderItem>`;

// chapters: { [chapterUuid]: [sceneUuid...] } in binder order
function writeProject(dir, { chapters, texts, statusOf = {} }) {
  const title = { [U.ch1]: 'Chapter 01', [U.ch2]: 'Chapter 02', [U.ch3]: 'Chapter 03' };
  const sceneTitle = { [U.epi]: 'Epigraph', [U.s1]: 'Arrival', [U.s2]: 'The Room', [U.s3]: 'Night', [U.single]: 'All in one' };
  const chapterXml = Object.entries(chapters).map(([ch, scenes]) =>
    ch === U.single ? item(ch, 'Text', 'Chapter 03 draft') : item(ch, 'Folder', title[ch], '', scenes.map((s) => item(s, 'Text', sceneTitle[s], statusOf[s] ? `<StatusID>${statusOf[s]}</StatusID><SectionType>S1</SectionType>` : '')).join(''))).join('');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ScrivenerProject Identifier="PROJECT-1" Version="2.0" Creator="SCRMAC-3.5.2-17487">
<Binder>
${item(U.todo, 'Text', 'ToDo List')}
${item('DRAFT-0000', 'DraftFolder', 'Manuscript', '', item(U.act1, 'Folder', 'Act 1', '', chapterXml))}
${item('NOTES-0000', 'Folder', 'Notes')}
${item(U.tmpl, 'Folder', 'Template Sheets', '', item(U.sketch, 'Text', 'Character Sketch'))}
${item(U.trash, 'TrashFolder', 'Trash', '', item(U.old, 'Text', 'Old draft &amp; notes'))}
</Binder>
<SectionTypes><TypeDefinitions><Type ID="S1">Scene</Type></TypeDefinitions></SectionTypes>
<StatusSettings><StatusItems><Status ID="-1">No Status</Status><Status ID="2">First Draft</Status></StatusItems></StatusSettings>
<TemplateFolderUUID>${U.tmpl}</TemplateFolderUUID>
</ScrivenerProject>`;
  fs.mkdirSync(path.join(dir, 'Files', 'Data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Test.scrivx'), xml);
  for (const [uuid, body] of Object.entries(texts)) {
    const d = path.join(dir, 'Files', 'Data', uuid);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'content.rtf'), body);
  }
  fs.writeFileSync(path.join(dir, 'Files', 'Data', U.s1, 'synopsis.txt'), 'They arrive.');
  const snaps = path.join(dir, 'Snapshots', U.s1 + '.snapshots');
  fs.mkdirSync(snaps, { recursive: true });
  fs.writeFileSync(path.join(snaps, 'index.xml'), '<?xml version="1.0"?><Snapshots Version="1.0"><Snapshot><Title>Before edits</Title><Date>2026-11-27 17:15:21 +1100</Date></Snapshot></Snapshots>');
  fs.writeFileSync(path.join(snaps, '2026-11-27-17-15-21+1100.rtf'), paras('An earlier arrival.'));
}

const baseTexts = () => ({
  [U.epi]: paras('*From the log:* nothing moved.'),
  [U.s1]: paras('We came in at dusk.', 'She checked the window.'),
  [U.s2]: paras('The room was cold.'),
  [U.s3]: paras('Night fell \\i slowly\\i0 , and then \\b all at once\\b0 .'),
  [U.single]: paras('First part.', '#', 'Second part.'),
  [U.todo]: paras('Fix chapter 2'),
  [U.old]: paras('An old version.'),
  [U.sketch]: paras('Name:', 'Age:')
});
const baseChapters = () => ({ [U.ch1]: [U.epi, U.s1, U.s2], [U.ch2]: [U.s3], [U.single]: [] });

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
    assert.equal(rtfToMarkdown(paras('1. first', '# not a heading', '- not a list', '*not a list either*')), '\\1. first\n\n\\# not a heading\n\n\\- not a list\n\n*not a list either*\n');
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

  test('a second import with nothing changed writes nothing but its report', () => {
    const { proj, book } = setup();
    importScrivener(proj, book);
    const before = new Map();
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : before.set(path.join(d, e.name), fs.readFileSync(path.join(d, e.name), 'utf8'))));
    walk(book);
    const r = importScrivener(proj, book);
    assert.equal(r.unchanged, 6);
    for (const [f, content] of before) if (!f.endsWith('last-report.md')) assert.equal(fs.readFileSync(f, 'utf8'), content, f);
  });

  test('re-import: Scrivener edits update, app edits survive, both is a snapshotted conflict', () => {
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
    assert.deepEqual(r.conflicts, ['Night']);
    assert.equal(text(book, s1), 'We came in at night.\n');
    assert.equal(text(book, s2), 'Edited in the app.\n');
    assert.equal(text(book, s3), 'Changed in Scrivener.\n');
    assert.match(fs.readFileSync(path.join(book, 'history', s1, '2026-12-02-10-00-00.md'), 'utf8'), /We came in at dusk/);
    assert.match(fs.readFileSync(path.join(book, 'history', s3, '2026-12-02-10-00-00.md'), 'utf8'), /Also edited here/);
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
