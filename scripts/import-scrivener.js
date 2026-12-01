#!/usr/bin/env node
'use strict';

// Bring a Scrivener 3 project into a scene-format book folder, as often as
// you like (see scrivener.js for what goes where).
//
//   npm run import:scrivener -- <Project.scriv | backup.zip> <book folder> [options]
//     --title "Name"          the book's title on a first import (default: the project's name)
//     --propose-type epigraph  the scene type offered for a short first scene in a chapter
//     --propose-words 120      how short "short" is
//     --no-proposals           offer no scene types
//     --dry-run                say what would change, write nothing
//     --force                  import into a book that came from another Scrivener project
//
//   npm run import:scrivener -- accept <book folder> [scene ids...]   take the offered scene types
//   npm run import:scrivener -- reject <book folder> [scene ids...]   decline them (not offered again)

const fs = require('fs');
const os = require('os');
const path = require('path');
const { importScrivener, decideTypes, unpackBackup } = require('../scrivener.js');

function usage(msg) {
  if (msg) console.error(msg + '\n');
  console.error(fs.readFileSync(__filename, 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
  process.exit(msg ? 1 : 0);
}

async function main(argv) {
  const flags = {};
  const pos = [];
  for (let k = 0; k < argv.length; k++) {
    const a = argv[k];
    if (a === '--help' || a === '-h') usage();
    else if (a.startsWith('--')) {
      const name = a.slice(2);
      if (['dry-run', 'force', 'no-proposals'].includes(name)) flags[name] = true;
      else if (k + 1 < argv.length) flags[name] = argv[++k];
      else usage('Missing a value for ' + a);
    } else pos.push(a);
  }

  if (pos[0] === 'accept' || pos[0] === 'reject') {
    if (!pos[1]) usage('Which book folder?');
    const done = decideTypes(pos[1], pos[0] === 'accept' ? 'accepted' : 'rejected', pos.slice(2));
    console.log((pos[0] === 'accept' ? 'Accepted' : 'Rejected') + ' ' + done.length + ' scene type' + (done.length === 1 ? '' : 's') + (done.length ? ':\n  ' + done.join('\n  ') : '.'));
    return;
  }

  const [source, bookDir] = pos;
  if (!source || !bookDir) usage('Give the Scrivener project (or its backup .zip) and the book folder.');
  if (!fs.existsSync(source)) usage('Not found: ' + source);

  let project = source;
  let tmp = null;
  const isZip = fs.statSync(source).isFile() && fs.readFileSync(source).subarray(0, 2).toString() === 'PK';
  if (isZip) {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-scrivener-'));
    project = await unpackBackup(path.resolve(source), tmp);
  }
  try {
    const opts = { dryRun: !!flags['dry-run'], force: !!flags.force, title: flags.title, sourceLabel: path.resolve(source) };
    if (flags['no-proposals']) opts.proposeShortFirst = false;
    else if (flags['propose-type'] || flags['propose-words']) {
      opts.proposeShortFirst = {};
      if (flags['propose-type']) opts.proposeShortFirst.type = flags['propose-type'];
      if (flags['propose-words']) opts.proposeShortFirst.maxWords = Number(flags['propose-words']);
    }
    const report = importScrivener(project, bookDir, opts);
    console.log(report.text);
  } finally {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main(process.argv.slice(2)).catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
