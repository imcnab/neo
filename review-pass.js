// NEO — one review pass: a hat, a horizon, and a record of everything.
//
// runPass() runs the job (or, for the blind reader, one job per chapter,
// her running notes and her place carried from one to the next by the tool
// server), then writes the pass's folder in the book:
//
//   book-…/editorial/passes/<passId>/
//     pass.json        hat, horizon, engine, model, Claude Code version, the
//                      init event, each session's start and end, and the leak check
//     served.jsonl     everything the tool server handed over
//     transcript*.jsonl  each session's stream
//     context.md, reader-log/, findings.jsonl, proposed/   the outputs
//     report.md        what the pass came to, and whether it is contaminated
//
// The leak check scans the outputs for names the reviewer can't have met:
// capitalised words found only in scenes past the horizon, and bible names
// revealed past it (series-model.js futureNames). A hit marks the pass
// contaminated in pass.json and in the report. Pass folders sit in the
// library, so sync commits them like any other file.

'use strict';

const fs = require('fs');
const path = require('path');
const sm = require('./series-model.js');

const DEFAULT_PERSONA = {
  blind: 'You are a reader meeting this novel for the first time. You read it the way a reader does, one chapter at a time, with no knowledge of anything beyond what you have read. Be honest about your experience: what held you, what lost you, what you expected and what surprised you.',
  editor: 'You are an experienced fiction editor reviewing this book. Record each problem you find with add_finding, quoting the words exactly.',
  series: 'You are a series editor checking this book against the series so far: continuity, characters, timeline and world. Record each problem with add_finding, quoting the words exactly, and propose bible entries for what the series bible lacks.',
  author: 'You are the author\'s assistant.'
};

const BLIND_PROMPT = (n, title) => [
  'You are reading the next chapter of the novel' + (title ? ' ("' + title + '")' : '') + '. This is chapter session ' + n + '.',
  '1. Call read_notes to recall what you have read so far.',
  '2. Call next_scene, read the scene, and call it again, until a scene ends with "[End of chapter.]". Do not read beyond it.',
  '3. Call write_notes with your updated running notes: everything you want to remember for the next chapter (people, places, questions, predictions, how you feel about it).',
  '4. Call write_reader_log with the chapter\'s title as you met it, your diary (your experience while reading, as it happened) and your report (what worked, what did not, where you were confused, bored or moved).',
  'Then stop.'
].join('\n');

const EDITOR_PROMPT = (book) => 'Review "' + book + '". Use outline, read_scene and search to read it, and record each problem you find with add_finding. When you have finished, say in a few sentences what the book most needs.';

const stampId = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z').replace('T', '-');
const safe = (s) => String(s).replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');

function readOutputs(passDir) {
  const texts = [];
  const walk = (d, rel) => {
    let names = [];
    try { names = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of names) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), r);
      else if (/^(context\.md|findings\.jsonl)$/.test(r) || /^(reader-log|proposed)\//.test(r)) texts.push({ file: r, text: fs.readFileSync(path.join(d, e.name), 'utf8') });
    }
  };
  walk(passDir, '');
  return texts;
}

// the leak check on a pass folder: { contaminated, leaks: [{ name, file }] }
function leakCheck(series, hat, horizon, passDir, extraTexts = []) {
  if (hat === 'author') return { contaminated: false, leaks: [], checked: 0 };
  const H = sm.hatHorizon(hat, horizon);
  const names = sm.futureNames(series, H);
  const leaks = [];
  for (const { file, text } of [...readOutputs(passDir), ...extraTexts]) {
    for (const name of sm.findLeaks(text, names)) leaks.push({ name, file });
  }
  return { contaminated: leaks.length > 0, leaks, checked: names.size };
}

async function runPass(opts) {
  const { library, hat, model = null, engine = require('./engines/claude-code.js'), now = new Date() } = opts;
  const series = sm.loadSeries(library);
  const book = series.books[(Number(opts.book) || 1) - 1];
  if (!book) throw new Error('No book ' + opts.book + ' in this library\'s series');
  const horizon = opts.until || (hat === 'editor' ? 'b' + book.n : hat === 'blind' ? '' : '');
  const H = sm.hatHorizon(hat, horizon); // (refuses a blind pass with no horizon)
  const passId = stampId(now) + '-' + hat + (horizon ? '-' + safe(horizon) : '');
  const passDir = path.join(book.dir, 'editorial', 'passes', passId);
  fs.mkdirSync(passDir, { recursive: true });
  let persona = DEFAULT_PERSONA[hat];
  if (opts.persona) {
    const f = path.join(library, 'personas', safe(opts.persona).toLowerCase() + '.md');
    if (!fs.existsSync(f)) throw new Error('No persona file ' + path.relative(library, f));
    persona = fs.readFileSync(f, 'utf8');
  }
  const pass = { passId, hat, horizon: horizon || 'all', book: book.id, persona: opts.persona || null, engine: 'claude-code', model, claudeCodeVersion: null, init: null, start: now.toISOString(), end: null, sessions: [], contaminated: false, leaks: [], error: null };
  const save = () => fs.writeFileSync(path.join(passDir, 'pass.json'), JSON.stringify(pass, null, 2) + '\n');
  save();
  const base = { library, hat, horizon, runDir: passDir, persona, model, claude: opts.claude, node: opts.node, timeoutMs: opts.timeoutMs, env: opts.env };
  const results = [];
  try {
    if (hat === 'blind') {
      // one session per chapter, up to the horizon
      const chapters = series.books.flatMap((b) => b.chapters).filter((c) => sm.visible(c, hat, H) && c.scenes.some((s) => sm.visible(s, hat, H)));
      for (let i = 0; i < chapters.length; i++) {
        const before = fs.existsSync(path.join(passDir, 'reader-log')) ? fs.readdirSync(path.join(passDir, 'reader-log')).length : 0;
        const r = await engine.run({ ...base, prompt: BLIND_PROMPT(i + 1, ''), outputs: ['context.md'], transcriptName: 'transcript-' + String(i + 1).padStart(2, '0') + '.jsonl' });
        const after = fs.readdirSync(path.join(passDir, 'reader-log')).length;
        if (after <= before) throw new Error('Session ' + (i + 1) + ' ended without writing its reader log');
        results.push(r);
        pass.sessions.push(r.meta);
        pass.init = pass.init || r.meta.init;
        pass.claudeCodeVersion = r.meta.claudeCodeVersion;
        pass.model = r.meta.model || pass.model;
        save();
      }
    } else {
      const r = await engine.run({ ...base, prompt: opts.prompt || EDITOR_PROMPT(book.title), outputs: [] });
      results.push(r);
      pass.sessions.push(r.meta);
      pass.init = r.meta.init;
      pass.claudeCodeVersion = r.meta.claudeCodeVersion;
      pass.model = r.meta.model || pass.model;
    }
  } catch (err) {
    pass.error = String(err.message || err);
    if (err.meta) pass.sessions.push(err.meta);
  }
  const finals = results.map((r, i) => ({ file: 'session ' + (i + 1) + ' result', text: (r.meta.result && r.meta.result.text) || '' }));
  const lc = leakCheck(series, hat, horizon, passDir, finals);
  pass.contaminated = lc.contaminated;
  pass.leaks = lc.leaks;
  pass.end = new Date().toISOString();
  save();
  const served = fs.existsSync(path.join(passDir, 'served.jsonl')) ? fs.readFileSync(path.join(passDir, 'served.jsonl'), 'utf8').trim().split('\n').filter(Boolean).length : 0;
  const L = ['# Review pass ' + passId, '',
    '- Hat: ' + hat + ', horizon: ' + (horizon || 'all') + ', book: ' + book.title,
    '- Engine: Claude Code ' + (pass.claudeCodeVersion || '?') + ', model ' + (pass.model || 'default'),
    '- Sessions: ' + pass.sessions.length + ', tool responses served: ' + served,
    pass.error ? '- **Stopped:** ' + pass.error : '- Finished.',
    pass.contaminated ? '- **Contaminated:** the outputs name what the reviewer could not have met: ' + [...new Set(lc.leaks.map((l) => l.name))].join(', ') : '- Leak check: clean (' + lc.checked + ' names from past the horizon looked for).',
    ''];
  for (const r of results) if (r.meta.result && r.meta.result.text) L.push('> ' + r.meta.result.text.replace(/\n/g, '\n> '), '');
  fs.writeFileSync(path.join(passDir, 'report.md'), L.join('\n'));
  if (pass.error) throw Object.assign(new Error(pass.error), { passDir, pass });
  return { passDir, pass };
}

module.exports = { runPass, leakCheck, DEFAULT_PERSONA, BLIND_PROMPT };
