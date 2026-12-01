#!/usr/bin/env node
'use strict';

// A stand-in for the claude CLI in the review runner's tests: it starts the
// MCP servers in --mcp-config the way Claude Code does, reports them in a
// system/init event, then plays a reviewer through the tools. FAKE_MODE:
//   ok            reads and writes as asked
//   extra-tool    reports a built-in tool (Bash) as well
//   extra-server  reports a second MCP server
//   leak          writes a name it can't have met into its report
//   chatty        prints something before its init event

const fs = require('node:fs');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');

const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf(name); return i === -1 ? null : argv[i + 1]; };
const mode = process.env.FAKE_MODE || 'ok';
const emit = (ev) => process.stdout.write(JSON.stringify(ev) + '\n');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

(async () => {
  const config = JSON.parse(fs.readFileSync(opt('--mcp-config'), 'utf8'));
  const neo = config.mcpServers.neo;
  const client = new Client({ name: 'fake-claude', version: '0.0.0' });
  await client.connect(new StdioClientTransport({ command: neo.command, args: neo.args, stderr: 'pipe' }));
  const tools = (await client.listTools()).tools.map((t) => 'mcp__neo__' + t.name);
  // (as Claude Code 2.1.333 does: some state first, then the init event)
  emit({ type: 'active_goal', value: null });
  emit({ type: 'autocompact_state', value: { enabled: true } });
  if (mode === 'chatty') emit({ type: 'assistant', message: 'hello' });
  if (mode === 'extra-tool') tools.push('Bash');
  const servers = [{ name: 'neo', status: 'connected' }];
  if (mode === 'extra-server') servers.push({ name: 'other', status: 'connected' });
  emit({ type: 'system', subtype: 'init', cwd: process.cwd(), tools, mcp_servers: servers.map((s) => ({ ...s, source: 'dynamic' })), model: 'fake-model', version: '0.0.0-fake', permissionMode: 'default' });
  await sleep(400); // a refused session is killed in this pause, before any tool call
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const text = (r.content || []).map((c) => c.text).join('\n');
    emit({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: text }] } });
    return text;
  };
  let summary = 'done';
  if (tools.includes('mcp__neo__next_scene')) {
    const notes = await call('read_notes');
    let read = '';
    for (let i = 0; i < 20; i++) {
      const t = await call('next_scene');
      read += t + '\n';
      if (/\[End of chapter|end of what you are to read/.test(t)) break;
    }
    const title = (/^## (?!Part)(.+)$/m.exec(read) || [])[1] || 'Chapter';
    const met = [...new Set(read.match(/\b[A-Z][a-z]{2,}\b/g) || [])].join(', ');
    await call('write_notes', { text: (notes.startsWith('(No notes') ? '' : notes + '\n') + title + ': met ' + met });
    await call('write_reader_log', { chapter: title, diary: 'I read ' + title + '.', report: 'Names so far: ' + met + (mode === 'leak' ? '. I bet Zephyrine is behind it.' : '.') });
    summary = 'Read ' + title;
  } else if (tools.includes('mcp__neo__outline')) {
    await call('outline');
    await call('add_finding', { scene: 'sc-b1-1', quote: 'smelled of tar', kind: 'prose', note: 'Vivid.' + (mode === 'leak' ? ' Zephyrine would agree.' : '') });
  }
  await client.close();
  emit({ type: 'result', subtype: 'success', is_error: false, result: summary, num_turns: 3, total_cost_usd: 0 });
  process.exit(0);
})().catch((err) => { process.stderr.write(String(err.stack || err)); process.exit(2); });
