'use strict';

// A small made-up Scrivener project, written to a folder, for the importer's
// tests (scrivener-import.test.js, scrivener-app.e2e.js). No real manuscript
// lives in the repository.

const fs = require('node:fs');
const path = require('node:path');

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
  s4: '54000000-0000-0000-0000-000000000004',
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
  const sceneTitle = { [U.epi]: 'Epigraph', [U.s1]: 'Arrival', [U.s2]: 'The Room', [U.s3]: 'Night', [U.s4]: 'Dawn', [U.single]: 'All in one' };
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

module.exports = { rtf, paras, U, writeProject, baseTexts, baseChapters };
