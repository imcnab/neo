'use strict';

// A small made-up series of two books of scene files, written to a folder,
// for the series model, the tool server and the review runner's tests. Some
// things are planted past a horizon on purpose: a name used only in book 2
// (Zephyrine), a book 2 scene with a word of its own (quillfeather), a
// bible entry revealed in book 2, and one with no `revealed` at all (it
// must stay hidden from every hat with a horizon). No real manuscript.

const fs = require('node:fs');
const path = require('node:path');

const FUTURE = ['Zephyrine', 'quillfeather', 'Hollowgate', 'sc-b2-1'];

function writeSeries(lib) {
  const book = (id, title, chapters) => {
    const dir = path.join(lib, id);
    fs.mkdirSync(path.join(dir, 'scenes'), { recursive: true });
    const meta = { id, title, author: 'Test', storage: 'scenes-md', chapterOrder: [], chapters: {}, chapterKinds: {}, sceneTypes: { scene: { label: 'Scene' }, epigraph: { label: 'Epigraph' } } };
    for (const ch of chapters) {
      meta.chapterOrder.push(ch.id);
      meta.chapters[ch.id] = { title: ch.title, scenes: (ch.scenes || []).map((s) => s.id) };
      if (ch.part) meta.chapterKinds[ch.id] = 'part';
      for (const s of ch.scenes || []) {
        fs.writeFileSync(path.join(dir, 'scenes', s.id + '.md'), s.text);
        fs.writeFileSync(path.join(dir, 'scenes', s.id + '.meta.json'), JSON.stringify({ id: s.id, title: s.title, type: s.type || 'scene', synopsis: 'Synopsis of ' + s.title, status: 'First Draft' }, null, 2) + '\n');
      }
    }
    fs.writeFileSync(path.join(dir, 'book.json'), JSON.stringify(meta, null, 2));
  };
  book('book-first', 'The First Book', [
    { id: 'ch-p1', title: 'Part One', part: true },
    { id: 'ch-1', title: 'Arrivals', scenes: [
      { id: 'sc-b1-e', title: 'Epigraph', type: 'epigraph', text: '*Every harbour remembers its ships.*\n' },
      { id: 'sc-b1-1', title: 'Dock', text: 'Marrow stepped off the ferry at dusk.\n\nThe harbour smelled of tar.\n' }
    ] },
    { id: 'ch-2', title: 'The Inn', scenes: [
      { id: 'sc-b1-2', title: 'Room', text: 'The innkeeper, Tobias Wren, gave Marrow the corner room.\n' },
      { id: 'sc-b1-3', title: 'Night', text: 'Rain on the shutters all night.\n' }
    ] },
    { id: 'ch-3', title: 'Morning', scenes: [
      { id: 'sc-b1-4', title: 'Breakfast', text: 'Marrow ate alone and watched the tide.\n' }
    ] }
  ]);
  book('book-second', 'The Second Book', [
    { id: 'ch-b2-1', title: 'Return', scenes: [
      { id: 'sc-b2-1', title: 'Letter', text: 'A letter from Zephyrine waited, sealed with a quillfeather.\n' },
      { id: 'sc-b2-2', title: 'Road', text: 'Marrow took the north road toward Hollowgate.\n' }
    ] },
    { id: 'ch-b2-2', title: 'The Gate', scenes: [
      { id: 'sc-b2-3', title: 'Gate', text: 'The gate stood open.\n' }
    ] }
  ]);
  fs.writeFileSync(path.join(lib, 'library.json'), JSON.stringify({ shelves: [{ id: 'shelf-1', name: 'Series', bookIds: ['book-first', 'book-second'] }] }, null, 2));
  const entry = (type, name, front, body) => {
    fs.mkdirSync(path.join(lib, 'bible', type), { recursive: true });
    fs.writeFileSync(path.join(lib, 'bible', type, name + '.md'), '---\n' + Object.entries(front).map(([k, v]) => k + ': ' + JSON.stringify(v)).join('\n') + '\n---\n' + body + '\n');
  };
  entry('character', 'marrow', { name: 'Marrow', aliases: ['the traveller'], revealed: 'b1/ch01' }, 'Arrives by ferry.');
  entry('character', 'zephyrine', { name: 'Zephyrine', aliases: ['Zeph'], revealed: 'b2' }, 'Writes the letter.');
  entry('place', 'hollowgate', { name: 'Hollowgate' }, 'Where the north road ends.');
  return lib;
}

module.exports = { writeSeries, FUTURE };
