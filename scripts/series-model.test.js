'use strict';

// series-model.js on a made-up series: reading order across books, parts
// and chapters; horizons; visible() for scenes, chapters, bible entries and
// findings; and the leak check's names.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const sm = require('../series-model.js');
const { writeSeries } = require('./fixtures/series-fixture.js');

const lib = writeSeries(fs.mkdtempSync(path.join(os.tmpdir(), 'neo-series-')));
const series = sm.loadSeries(lib);
const at = (id) => series.scenes.find((s) => s.id === id);

test('reading order: book, then chapters (a part doesn\'t count), then each chapter\'s scenes', () => {
  assert.deepEqual(series.scenes.map((s) => sm.formatPos(s.pos)), ['b1/ch01/s1', 'b1/ch01/s2', 'b1/ch02/s1', 'b1/ch02/s2', 'b1/ch03/s1', 'b2/ch01/s1', 'b2/ch01/s2', 'b2/ch02/s1']);
  assert.deepEqual(series.books.map((b) => b.title), ['The First Book', 'The Second Book']);
  assert.equal(series.books[0].chapters[0].part, 'Part One');
});

test('series.json, when there is one, sets the books\' order', () => {
  const l2 = writeSeries(fs.mkdtempSync(path.join(os.tmpdir(), 'neo-series-')));
  fs.writeFileSync(path.join(l2, 'series.json'), JSON.stringify({ books: ['book-second', 'book-first'] }));
  assert.equal(sm.loadSeries(l2).scenes[0].id, 'sc-b2-1');
});

test('horizons parse, and anything else is refused', () => {
  assert.deepEqual(sm.parseHorizon('b1'), [1, Infinity, Infinity]);
  assert.deepEqual(sm.parseHorizon('b1/ch05'), [1, 5, Infinity]);
  assert.deepEqual(sm.parseHorizon('b2/ch05/s3'), [2, 5, 3]);
  assert.deepEqual(sm.parseHorizon(''), [Infinity, Infinity, Infinity]);
  assert.throws(() => sm.parseHorizon('book 1'), /Not a horizon/);
  assert.throws(() => sm.hatHorizon('blind', ''), /needs a horizon/);
  assert.throws(() => sm.hatHorizon('reviewer', 'b1'), /Unknown hat/);
  assert.deepEqual(sm.hatHorizon('editor', 'b1/ch02'), [1, Infinity, Infinity], 'the editor reads to the end of the book');
});

test('scenes: visible up to the horizon and not one past it', () => {
  assert.equal(sm.visible(at('sc-b1-3'), 'blind', 'b1/ch02'), true);
  assert.equal(sm.visible(at('sc-b1-4'), 'blind', 'b1/ch02'), false);
  assert.equal(sm.visible(at('sc-b1-2'), 'blind', 'b1/ch02/s1'), true);
  assert.equal(sm.visible(at('sc-b1-3'), 'blind', 'b1/ch02/s1'), false);
  assert.equal(sm.visible(at('sc-b2-1'), 'editor', 'b1/ch01'), false);
  assert.equal(sm.visible(at('sc-b1-4'), 'editor', 'b1/ch01'), true);
  assert.equal(sm.visible(at('sc-b2-3'), 'author'), true);
  assert.equal(sm.visible({ kind: 'finding', pos: [2, 1, 1] }, 'series', 'b1'), false);
  assert.equal(sm.visible({ kind: 'something new' }, 'author'), false, 'unknown things stay hidden');
});

test('bible: an entry revealed in book 2 is invisible at b1 and visible at b2/ch01; one with no revealed fails closed', () => {
  const z = series.bible.find((e) => e.name === 'Zephyrine');
  const h = series.bible.find((e) => e.name === 'Hollowgate');
  assert.equal(sm.visible(z, 'series', 'b1'), false);
  assert.equal(sm.visible(z, 'series', 'b2/ch01'), true);
  assert.equal(sm.visible(h, 'series', 'b2'), false);
  assert.equal(sm.visible(h, 'blind', 'b2'), false);
  assert.equal(sm.visible(h, 'series', ''), true, 'with no horizon at all, everything');
  assert.equal(sm.visible(h, 'author'), true);
});

test('the leak check: names met only past the horizon are caught, names met before it are not', () => {
  const names = sm.futureNames(series, 'b1');
  assert.ok(names.has('Zephyrine') && names.has('Hollowgate') && names.has('Zeph'));
  assert.ok(!names.has('Marrow') && !names.has('Tobias'));
  assert.deepEqual(sm.findLeaks('I think Zephyrine wrote it. Marrow seems tired.', names), ['Zephyrine']);
  assert.deepEqual(sm.findLeaks('Marrow and Tobias Wren.', names), []);
});
