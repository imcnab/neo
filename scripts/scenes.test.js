'use strict';

// Scene files (scenes.js): a scene's paragraphs as Markdown and back. The
// fixtures are made up here; no manuscript text lives in the repository.

const assert = require('node:assert/strict');
const { describe, test } = require('node:test');
const { sceneToMd, mdToSceneHtml, normalizeSceneHtml, sceneProblems } = require('../scenes.js');
const { rtfToMarkdown } = require('../scrivener.js');

const round = (html) => mdToSceneHtml(sceneToMd(html));

// paragraphs the window can hold, as captureBody saves them
const CORPUS = [
  '<p>She opened the door.</p>',
  '<p>It was <i>raining</i>, again.</p>',
  '<p><b>STOP.</b> The sign said nothing else.</p>',
  '<p><b><i>Both at once</i></b> and then plain.</p>',
  '<p><i>Italic with <b>bold inside</b> it</i> and out.</p>',
  '<p><b>Bold with <i>italic inside</i> it</b> and out.</p>',
  '<p><b>bold</b><i>italic</i> touching.</p>',
  '<p><i>italic</i><b>bold</b> touching the other way.</p>',
  '<p>un<i>believ</i>able, in<b>side</b>words</p>',
  '<p>5 * 3 = 15, and *this* was typed with asterisks.</p>',
  '<p>A lone * star, a ** pair, and *** three.</p>',
  '<p>Back\\slash and under_score and `tick`.</p>',
  '<p>“Smart quotes,” she said. ‘Single,’ too.</p>',
  '<p>An em dash—here. An en dash–1990s. Ellipsis…</p>',
  '<p>Mr.&nbsp;Smith kept his no-break space.</p>',
  '<p>Ampersands &amp; angles &lt;like this&gt; and &amp;nbsp; typed out.</p>',
  '<p># Not a heading</p>',
  '<p>- Not a list</p>',
  '<p>1. Not numbered either</p>',
  '<p>&gt; Not a quote</p>',
  '<p>--- not a rule</p>',
  '<p><br></p>',
  '<p>A line<br>broken inside</p>',
  '<p>Trailing spaces   </p>',
  '<p>   Leading spaces</p>',
  '<p><i>Spaced </i>edges<b> moved</b></p>',
  '<p>&nbsp;</p>',
  '<p>Ünïcödé, кириллица, 漢字, emoji \u{1F600}.</p>'
];

describe('scene Markdown round trip', () => {
  for (const html of CORPUS) {
    test(JSON.stringify(html).slice(0, 60), () => {
      assert.equal(round(html), normalizeSceneHtml(html));
      // and the Markdown is stable: written again, it doesn't change
      const md = sceneToMd(html);
      assert.equal(sceneToMd(mdToSceneHtml(md)), md);
    });
  }

  test('the whole corpus as one scene', () => {
    const html = CORPUS.join('');
    assert.equal(round(html), normalizeSceneHtml(html));
  });

  test('normalising changes only what the file cannot hold', () => {
    assert.equal(normalizeSceneHtml('<p>She opened the door.</p>'), '<p>She opened the door.</p>');
    assert.equal(normalizeSceneHtml('<p><b><i>x</i></b></p>'), '<p><b><i>x</i></b></p>');
    assert.equal(normalizeSceneHtml('<p><i><b>x</b></i></p>'), '<p><b><i>x</i></b></p>');
    assert.equal(normalizeSceneHtml('<p><em>x</em> <strong>y</strong></p>'), '<p><i>x</i> <b>y</b></p>');
    assert.equal(normalizeSceneHtml('<p>word <i>it </i>next</p>'), '<p>word <i>it</i> next</p>');
    assert.equal(normalizeSceneHtml('<p>text<br></p>'), '<p>text</p>');
    assert.equal(normalizeSceneHtml('<p><span style="font-size: 18px">engine span</span></p>'), '<p>engine span</p>');
  });

  test('random paragraphs of letters, spaces, stars and emphasis', () => {
    // a fixed seed, so a failure can be repeated
    let seed = 7;
    const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    const bits = ['a', 'b', ' ', '*', '\\', '_', ' ', 'xy', '**', '#', '1.'];
    for (let k = 0; k < 400; k++) {
      let html = '<p>';
      const parts = 1 + rnd(6);
      for (let j = 0; j < parts; j++) {
        let s = '';
        for (let c = 0, n = 1 + rnd(5); c < n; c++) s += bits[rnd(bits.length)];
        s = s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/ /g, '&nbsp;');
        const kind = rnd(4);
        html += kind === 1 ? `<i>${s}</i>` : kind === 2 ? `<b>${s}</b>` : kind === 3 ? `<b><i>${s}</i></b>` : s;
      }
      html += '</p>';
      assert.equal(round(html), normalizeSceneHtml(html), html + ' -> ' + JSON.stringify(sceneToMd(html)));
    }
  });
});

describe('the file', () => {
  test('one paragraph per line, a blank line between, one newline at the end', () => {
    const md = sceneToMd('<p>One.</p><p>Two <i>it</i>.</p><p><br></p><p>Four.</p>');
    assert.equal(md, 'One.\n\nTwo *it*.\n\n&nbsp;\n\nFour.\n');
    assert.ok(!md.startsWith('---'), 'no front matter');
  });

  test('a literal asterisk is escaped', () => {
    assert.equal(sceneToMd('<p>5 * 3 and *not italic*</p>'), '5 \\* 3 and \\*not italic\\*\n');
    assert.equal(mdToSceneHtml('5 \\* 3 and \\*not italic\\*\n'), '<p>5 * 3 and *not italic*</p>');
  });

  test('emphasis is plain Markdown', () => {
    assert.equal(sceneToMd('<p><i>a</i> <b>b</b> <b><i>c</i></b></p>'), '*a* **b** ***c***\n');
  });

  test('an empty scene is an empty file', () => {
    assert.equal(sceneToMd(''), '');
    assert.equal(sceneToMd('<p><br></p>'), '&nbsp;\n');
    assert.equal(mdToSceneHtml(''), '');
  });

  test('an unwritten outline section (a ghost) is not text', () => {
    assert.equal(sceneToMd('<p class="ghost" data-sec-id="s1">Plan: they argue</p><p>Real words.</p>'), 'Real words.\n');
  });

  test('marks for the screen and NEO\'s own pointers are not written', () => {
    assert.equal(sceneToMd('<p data-first="" data-speech="">—Hello.</p>'), '—Hello.\n');
    assert.equal(sceneToMd('<p>Kept<span class="darling-anchor" data-did="d1"></span> here.</p>'), 'Kept here.\n');
  });
});

describe('Markdown from elsewhere', () => {
  test('the Scrivener importer\'s Markdown reads in', () => {
    const rtf = (body) => '{\\rtf1\\ansi{\\fonttbl\\f0 Palatino;}\\pard\\f0 ' + body + '}';
    const md = rtfToMarkdown(rtf('Plain {\\i italic} and {\\b bold} and {\\b\\i both}.\\\n\\\n1. Numbered-looking\\\n\\\n# hash'));
    assert.equal(mdToSceneHtml(md), '<p>Plain <i>italic</i> and <b>bold</b> and <b><i>both</i></b>.</p><p>1. Numbered-looking</p><p># hash</p>');
  });

  test('Obsidian-style asterisk italics typed as text are italics', () => {
    assert.equal(mdToSceneHtml('She *meant* it.\n'), '<p>She <i>meant</i> it.</p>');
    assert.equal(mdToSceneHtml('Use __under__ and _one_ as typed.\n'), '<p>Use __under__ and _one_ as typed.</p>');
  });

  test('a paragraph wrapped over lines by another editor is one paragraph', () => {
    assert.equal(mdToSceneHtml('one\ntwo\n\nthree\n'), '<p>one two</p><p>three</p>');
  });

  test('a backslash at a line\'s end is a line break', () => {
    assert.equal(mdToSceneHtml('one\\\ntwo\n'), '<p>one<br>two</p>');
  });

  test('windows line ends, a byte-order mark and extra blank lines', () => {
    assert.equal(mdToSceneHtml('﻿one\r\n\r\n\r\n\r\ntwo\r\n'), '<p>one</p><p>two</p>');
  });

  test('an unpaired asterisk stays an asterisk', () => {
    assert.equal(mdToSceneHtml('An *unclosed thought.\n'), '<p>An *unclosed thought.</p>');
    assert.equal(mdToSceneHtml('Spaced * out *\n'), '<p>Spaced * out *</p>');
  });
});

describe('what a scene file cannot hold', () => {
  test('is named, not dropped', () => {
    assert.deepEqual(sceneProblems('<p>Plain <i>and</i> <b>fine</b>.</p>'), []);
    assert.equal(sceneProblems('<p class="poetry">verse</p>').length, 1);
    assert.match(sceneProblems('<p class="poetry">verse</p>')[0], /poetry/);
    assert.match(sceneProblems('<p>a<span class="fn" data-note="n" contenteditable="false">​</span></p>')[0], /footnote/);
    assert.match(sceneProblems('<p class="litrpg">[HP 10]</p>')[0], /LitRPG/);
    assert.match(sceneProblems('<p style="text-align:center">x</p>')[0], /alignment/);
    assert.match(sceneProblems('<p><u>under</u></p>')[0], /underlined/);
    assert.match(sceneProblems('<p class="scene-break">***</p>')[0], /scene break/);
    assert.match(sceneProblems('<p><span class="ph-mark" data-sid="s1">⚑</span></p>')[0], /placeholder/);
  });
});
