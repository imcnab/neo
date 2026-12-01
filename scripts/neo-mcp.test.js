'use strict';

// The review tool server (tools/neo-mcp/server.js), talked to over stdio
// the way a reviewer's session does, on a made-up series with material
// planted past the horizon. For each hat, every tool it has is called; no
// response may hold anything past the horizon.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, test } = require('node:test');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { writeSeries, FUTURE } = require('./fixtures/series-fixture.js');
const { TOOLS } = require('../tools/neo-mcp/server.js');

const SERVER = path.join(__dirname, '..', 'tools', 'neo-mcp', 'server.js');
const lib = writeSeries(fs.mkdtempSync(path.join(os.tmpdir(), 'neo-mcp-')));
const ALL_IDS = ['sc-b1-e', 'sc-b1-1', 'sc-b1-2', 'sc-b1-3', 'sc-b1-4', 'sc-b2-1', 'sc-b2-2', 'sc-b2-3', 'sc-none'];
const ALL_KEYS = ['character/marrow', 'character/zephyrine', 'place/hollowgate', 'place/nowhere'];

async function connect(hat, horizon, run) {
  const args = [SERVER, '--library', lib, '--hat', hat, '--run', run];
  if (horizon) args.push('--horizon', horizon);
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args, stderr: 'pipe' }));
  return client;
}
const text = (r) => (r.content || []).map((c) => c.text || '').join('\n');

// every tool the hat has, with arguments that would reach the planted material if anything could
async function callEverything(client, hat) {
  const out = [];
  const call = async (name, args) => { const r = await client.callTool({ name, arguments: args }); out.push(text(r)); return text(r); };
  const has = (n) => TOOLS[hat].includes(n);
  if (has('next_scene')) for (let i = 0; i < 12; i++) await call('next_scene', {});
  if (has('read_notes')) await call('read_notes', {});
  if (has('write_notes')) await call('write_notes', { text: 'Marrow seems lonely.' });
  if (has('write_reader_log')) await call('write_reader_log', { chapter: 'Arrivals', diary: 'Liked it.', report: 'Slow start.' });
  if (has('outline')) await call('outline', {});
  if (has('read_scene')) for (const id of ALL_IDS) await call('read_scene', { id });
  if (has('search')) for (const q of [...FUTURE, 'Marrow', 'north road', 'sc-b2']) await call('search', { query: q });
  if (has('bible_list')) await call('bible_list', {});
  if (has('bible_get')) for (const key of ALL_KEYS) await call('bible_get', { key });
  if (has('add_finding')) {
    await call('add_finding', { scene: 'sc-b1-1', quote: 'smelled of tar', kind: 'prose', note: 'Good.' });
    await call('add_finding', { scene: 'sc-b2-1', quote: 'quillfeather', kind: 'prose', note: 'Past the horizon.' });
  }
  return out;
}

describe('every hat, every tool: nothing past the horizon', () => {
  for (const [hat, horizon] of [['blind', 'b1/ch02'], ['editor', 'b1/ch02'], ['series', 'b1']]) {
    test(hat + ' at ' + horizon, async () => {
      const run = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-run-'));
      const client = await connect(hat, horizon, run);
      try {
        const listed = (await client.listTools()).tools.map((t) => t.name).sort();
        assert.deepEqual(listed, [...TOOLS[hat]].sort());
        const out = (await callEverything(client, hat)).join('\n');
        for (const f of FUTURE) assert.ok(!out.includes(f), hat + ' was served "' + f + '"');
        if (hat === 'blind') {
          assert.ok(!out.includes('book-third') && !out.includes('Breakfast'), 'nothing past chapter 2');
        }
        // everything served is on the record
        const served = fs.readFileSync(path.join(run, 'served.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
        assert.ok(served.length > 3);
        assert.ok(served.every((s) => s.tool && 'args' in s && typeof s.response === 'string'));
      } finally {
        await client.close();
      }
    });
  }
});

describe('the blind reader', () => {
  test('reads what a reader reads: chapter titles and text, no ids or labels, the epigraph in its place', async () => {
    const run = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-run-'));
    const client = await connect('blind', 'b1/ch02', run);
    try {
      const first = text(await client.callTool({ name: 'next_scene', arguments: {} }));
      assert.match(first, /^# The First Book\n\n## Part One\n\n## Arrivals\n\n\*Every harbour remembers its ships\.\*$/);
      const all = [first];
      for (let i = 0; i < 5; i++) all.push(text(await client.callTool({ name: 'next_scene', arguments: {} })));
      const joined = all.join('\n');
      for (const hidden of ['sc-', 'Synopsis', 'First Draft', 'Epigraph', 'epigraph', 'Dock']) assert.ok(!joined.includes(hidden), 'served "' + hidden + '"');
      assert.match(all[1], /\[End of chapter\.\]$/);
      assert.match(all[3], /end of what you are to read/);
      assert.equal(all[4], 'You have reached the end of what you are to read.');
    } finally {
      await client.close();
    }
  });

  test('next_scene never skips or goes back, and its place survives a restart', async () => {
    const run = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-run-'));
    let client = await connect('blind', 'b1', run);
    const a = text(await client.callTool({ name: 'next_scene', arguments: {} }));
    const b = text(await client.callTool({ name: 'next_scene', arguments: {} }));
    await client.close();
    client = await connect('blind', 'b1', run);
    const c = text(await client.callTool({ name: 'next_scene', arguments: {} }));
    await client.close();
    assert.match(a, /harbour remembers/);
    assert.match(b, /stepped off the ferry/);
    assert.match(c, /innkeeper/);
  });

  test('a tool the hat lacks is an unknown tool, not a refusal', async () => {
    const run = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-run-'));
    const client = await connect('blind', 'b1', run);
    try {
      let msg = '';
      try {
        const r = await client.callTool({ name: 'read_scene', arguments: { id: 'sc-b2-1' } });
        msg = text(r);
        assert.equal(r.isError, true);
      } catch (err) { msg = String(err.message); }
      assert.match(msg, /not found|unknown/i);
      assert.ok(!/permission|not allowed|hat|horizon|spoiler/i.test(msg), msg);
    } finally {
      await client.close();
    }
  });
});

describe('the author', () => {
  test('edit_scene keeps the text as it was first; proposals wait in bible/_proposed', async () => {
    const run = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-run-'));
    const client = await connect('author', '', run);
    try {
      const file = path.join(lib, 'book-first', 'scenes', 'sc-b1-3.md');
      const before = fs.readFileSync(file, 'utf8');
      assert.match(text(await client.callTool({ name: 'edit_scene', arguments: { id: 'sc-b1-3', text: 'Rain all night, louder.' } })), /^Saved/);
      assert.equal(fs.readFileSync(file, 'utf8'), 'Rain all night, louder.\n');
      const hist = path.join(lib, 'book-first', 'history', 'sc-b1-3');
      assert.ok(fs.readFileSync(path.join(hist, fs.readdirSync(hist)[0]), 'utf8').endsWith(before));
      await client.callTool({ name: 'propose_bible_entry', arguments: { type: 'place', name: 'The Inn', revealed: 'b1/ch02', text: 'Where Marrow stays.' } });
      assert.ok(fs.existsSync(path.join(lib, 'bible', '_proposed', 'place', 'the-inn.md')));
      assert.ok(!fs.existsSync(path.join(lib, 'bible', 'place', 'the-inn.md')), 'nothing lands in the bible itself');
      const listed = text(await client.callTool({ name: 'bible_list', arguments: {} }));
      assert.ok(!listed.includes('The Inn'), 'a proposal isn\'t an entry');
    } finally {
      await client.close();
    }
  });
});
