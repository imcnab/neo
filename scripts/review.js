#!/usr/bin/env node
// A review pass from the command line (the Editorial phase brings a menu
// and a panel):
//
//   npm run review -- --library "<library folder>" --hat blind --book 1 --until b1/ch05 [--persona gemma] [--model <model>]
//   npm run review -- --library "<library folder>" --hat editor --book 1
//
// The library may also come from NEO_LIBRARY. Runs headless Claude Code on
// your own subscription, locked down to NEO's tool server (see
// engines/claude-code.js), and writes the pass into the book's
// editorial/passes/ folder. Prints where, and whether it is contaminated.

'use strict';

const path = require('path');
const { runPass } = require('../review-pass.js');

const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf('--' + name); return i === -1 ? undefined : argv[i + 1]; };

(async () => {
  const library = opt('library') || process.env.NEO_LIBRARY;
  if (!library || !opt('hat')) {
    console.error('Usage: npm run review -- --library <folder> --hat blind|editor|series --book 1 [--until b1/ch05] [--persona name] [--model model]');
    process.exit(2);
  }
  if (opt('hat') === 'author') {
    console.error('The author hat sees everything, so it is never used for reviews.');
    process.exit(2);
  }
  try {
    const { passDir, pass } = await runPass({
      library: path.resolve(library), hat: opt('hat'), book: opt('book') || 1, until: opt('until'),
      persona: opt('persona'), model: opt('model'), prompt: opt('prompt'), claude: opt('claude')
    });
    console.log('Pass written to ' + passDir);
    console.log(pass.contaminated ? 'CONTAMINATED: ' + [...new Set(pass.leaks.map((l) => l.name))].join(', ') : 'Leak check: clean');
  } catch (err) {
    console.error(String(err.message || err));
    if (err.passDir) console.error('(the record is in ' + err.passDir + ')');
    process.exit(1);
  }
})();
