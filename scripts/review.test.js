'use strict';

// The locked-down runner (engines/claude-code.js) and the pass record
// (review-pass.js), with a stand-in for the claude CLI
// (fixtures/fake-claude.js) that starts the real tool server, reports its
// session the way Claude Code does, and plays a reviewer.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, test } = require('node:test');
const { writeSeries, FUTURE } = require('./fixtures/series-fixture.js');
const engine = require('../engines/claude-code.js');
const { runPass } = require('../review-pass.js');

const FAKE = path.join(__dirname, 'fixtures', 'fake-claude.js');
const library = () => writeSeries(fs.mkdtempSync(path.join(os.tmpdir(), 'neo-review-lib-')));
const passOpts = (lib, extra = {}) => ({ library: lib, claude: FAKE, now: new Date(Date.UTC(2026, 11, 1, 9, 0, 0)), ...extra });

describe('the runner refuses a session it can\'t vouch for', () => {
  for (const [mode, why] of [['extra-tool', /tools were/], ['extra-server', /MCP servers were/], ['chatty', /before its init/]]) {
    test(mode + ': killed before any tool call', async () => {
      const lib = library();
      const runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-pass-'));
      await assert.rejects(engine.run({ library: lib, hat: 'blind', horizon: 'b1', runDir, prompt: 'Read.', claude: FAKE, env: { FAKE_MODE: mode } }), (err) => {
        assert.ok(err instanceof engine.RefusedError);
        assert.match(err.message, why);
        return true;
      });
      assert.ok(!fs.existsSync(path.join(runDir, 'served.jsonl')), 'no tool was called');
    });
  }

  test('a working folder inside the library is refused', async () => {
    const lib = library();
    const workDir = path.join(lib, 'book-first', 'work');
    fs.mkdirSync(workDir, { recursive: true });
    await assert.rejects(engine.run({ library: lib, hat: 'blind', horizon: 'b1', runDir: path.join(os.tmpdir(), 'x'), prompt: 'Read.', claude: FAKE, workDir }), /inside the library/);
  });

  test('Claude Code is started locked down', () => {
    const a = engine.args({ prompt: 'P', persona: 'S', model: 'M' }, '/tmp/mcp.json');
    for (const flag of ['--restricted', '--strict-mcp-config', '--no-session-persistence']) assert.ok(a.includes(flag), flag);
    assert.equal(a[a.indexOf('--tools') + 1], '');
    assert.equal(a[a.indexOf('--allowedTools') + 1], 'mcp__neo__*');
    assert.equal(a[a.indexOf('--output-format') + 1], 'stream-json');
  });
});

describe('a blind-reader pass', () => {
  test('to b1/ch02: a session per chapter, a Context file, a diary and report per chapter, and only scenes up to the horizon served', async () => {
    const lib = library();
    const { passDir, pass } = await runPass(passOpts(lib, { hat: 'blind', book: 1, until: 'b1/ch02' }));
    assert.ok(passDir.startsWith(path.join(lib, 'book-first', 'editorial', 'passes') + path.sep));
    assert.equal(pass.sessions.length, 2);
    assert.equal(pass.claudeCodeVersion, '0.0.0-fake');
    assert.equal(pass.init.subtype, 'init');
    assert.equal(pass.contaminated, false);
    const context = fs.readFileSync(path.join(passDir, 'context.md'), 'utf8');
    assert.match(context, /Arrivals: met/);
    assert.match(context, /The Inn: met/, 'the notes carried from one chapter to the next');
    assert.deepEqual(fs.readdirSync(path.join(passDir, 'reader-log')), ['01-arrivals.md', '02-the-inn.md']);
    const served = fs.readFileSync(path.join(passDir, 'served.jsonl'), 'utf8');
    assert.ok(served.includes('innkeeper') && !served.includes('ate alone'), 'chapter 3 was never served');
    for (const f of FUTURE) assert.ok(!served.includes(f), f);
    for (const f of ['pass.json', 'report.md', 'transcript-01.jsonl', 'transcript-02.jsonl']) assert.ok(fs.existsSync(path.join(passDir, f)), f);
    assert.match(fs.readFileSync(path.join(passDir, 'report.md'), 'utf8'), /Leak check: clean/);
  });

  test('a name the reader can\'t have met is caught, and the pass is marked contaminated', async () => {
    const lib = library();
    let caught;
    try {
      await runPass(passOpts(lib, { hat: 'blind', book: 1, until: 'b1/ch01', env: { FAKE_MODE: 'leak' } }));
    } catch (err) { caught = err; }
    assert.equal(caught, undefined);
    const passes = path.join(lib, 'book-first', 'editorial', 'passes');
    const dir = path.join(passes, fs.readdirSync(passes)[0]);
    const pass = JSON.parse(fs.readFileSync(path.join(dir, 'pass.json'), 'utf8'));
    assert.equal(pass.contaminated, true);
    assert.deepEqual([...new Set(pass.leaks.map((l) => l.name))], ['Zephyrine']);
    assert.ok(!pass.leaks.some((l) => l.name === 'Marrow'), 'a name met before the horizon is not flagged');
    assert.match(fs.readFileSync(path.join(dir, 'report.md'), 'utf8'), /Contaminated.*Zephyrine/);
  });

  test('a refused session leaves a record saying so', async () => {
    const lib = library();
    await assert.rejects(runPass(passOpts(lib, { hat: 'blind', book: 1, until: 'b1/ch01', env: { FAKE_MODE: 'extra-tool' } })), /Refused before any tool call/);
    const passes = path.join(lib, 'book-first', 'editorial', 'passes');
    const pass = JSON.parse(fs.readFileSync(path.join(passes, fs.readdirSync(passes)[0], 'pass.json'), 'utf8'));
    assert.match(pass.error, /Refused/);
    assert.equal(pass.sessions[0].init.tools.includes('Bash'), true, 'the init event is kept');
  });
});

describe('an editor pass', () => {
  test('one session, its findings kept, leak-checked against the end of the book', async () => {
    const lib = library();
    const { passDir, pass } = await runPass(passOpts(lib, { hat: 'editor', book: 1 }));
    assert.equal(pass.horizon, 'b1');
    const findings = fs.readFileSync(path.join(passDir, 'findings.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(findings[0].quote, 'smelled of tar');
    assert.equal(pass.contaminated, false);
  });
});
