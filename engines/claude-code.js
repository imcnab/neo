// NEO — the Claude Code engine: one review job, run as a locked-down
// headless Claude Code session whose only reach is NEO's tool server.
//
//   run(job) → { outputs, transcript, meta }
//
// job: { library, hat, horizon, runDir, persona, prompt, model, outputs,
//        claude (the CLI, default "claude"), node (to start the server),
//        timeoutMs, workDir (tests only) }
//
// Each job gets a fresh, empty folder outside the library as its working
// folder (a session started inside the library would load its CLAUDE.md
// and project settings, so that is refused), and Claude Code starts with
// no built-in tools, no other MCP server, no memory, no CLAUDE.md and no
// skills. The first event of its stream (system/init) lists the session's
// tools and servers: unless that is exactly the hat's tools on one
// connected server named neo, the process is killed before any tool call
// and the job fails. The Claude Code version goes in the job's record.
//
// The one engine of Phase 1. Others (the Claude API, OpenRouter, a local
// model) plug in later with the same run(job), without touching the
// server or the hats.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { TOOLS } = require('../tools/neo-mcp/server.js');

const SERVER = path.join(__dirname, '..', 'tools', 'neo-mcp', 'server.js');

class RefusedError extends Error {}

const inside = (child, parent) => {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

// what the init event must say, exactly
function expectedTools(hat) { return TOOLS[hat].map((t) => 'mcp__neo__' + t).sort(); }
function checkInit(init, hat) {
  const tools = [...(init.tools || [])].sort();
  const want = expectedTools(hat);
  const servers = (init.mcp_servers || []).map((s) => s.name + ':' + s.status);
  const problems = [];
  if (JSON.stringify(tools) !== JSON.stringify(want)) problems.push('tools were ' + JSON.stringify(tools) + ', not ' + JSON.stringify(want));
  if (servers.length !== 1 || servers[0] !== 'neo:connected') problems.push('MCP servers were ' + JSON.stringify(servers) + ', not one connected server named neo');
  return problems;
}

function args(job, mcpConfig) {
  const a = [
    '--restricted',
    '-p', job.prompt,
    '--strict-mcp-config', '--mcp-config', mcpConfig,
    '--tools', '',
    '--allowedTools', 'mcp__neo__*',
    '--no-session-persistence',
    '--output-format', 'stream-json', '--verbose'
  ];
  if (job.persona) a.push('--system-prompt', job.persona);
  if (job.model) a.push('--model', job.model);
  return a;
}

async function run(job) {
  const { library, hat, horizon = '', runDir } = job;
  if (!TOOLS[hat]) throw new RefusedError('Unknown hat: ' + hat);
  if (!library || !runDir) throw new RefusedError('A job needs its library and its pass folder');
  const workDir = job.workDir || fs.mkdtempSync(path.join(os.tmpdir(), 'neo-review-'));
  if (inside(workDir, library)) {
    throw new RefusedError('Refused: a review never runs inside the library folder (it would load the library\'s CLAUDE.md and settings).');
  }
  fs.mkdirSync(runDir, { recursive: true });
  const mcpConfig = path.join(workDir, 'mcp.json');
  const serverArgs = [SERVER, '--library', path.resolve(library), '--hat', hat, '--run', path.resolve(runDir)];
  if (horizon) serverArgs.push('--horizon', horizon);
  fs.writeFileSync(mcpConfig, JSON.stringify({ mcpServers: { neo: { type: 'stdio', command: job.node || process.execPath, args: serverArgs } } }, null, 2));

  const transcriptFile = path.join(runDir, job.transcriptName || 'transcript.jsonl');
  const transcript = fs.createWriteStream(transcriptFile, { flags: 'a' });
  const meta = { engine: 'claude-code', hat, horizon, model: job.model || null, start: new Date().toISOString(), end: null, init: null, claudeCodeVersion: null, exitCode: null, result: null };

  const env = { ...process.env, ...(job.env || {}), CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1', CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: '1' };
  const child = spawn(job.claude || 'claude', args(job, mcpConfig), { cwd: workDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let refused = null;
  let buf = '';
  let stderr = '';
  const timeoutMs = job.timeoutMs || 30 * 60 * 1000;
  const initWait = setTimeout(() => { if (!meta.init) { refused = 'no init event from Claude Code within a minute'; child.kill('SIGKILL'); } }, Math.min(60000, timeoutMs));
  const overall = setTimeout(() => { refused = refused || 'the session ran past ' + Math.round(timeoutMs / 60000) + ' minutes'; child.kill('SIGKILL'); }, timeoutMs);
  const onLine = (line) => {
    if (!line.trim()) return;
    transcript.write(line + '\n');
    let ev;
    try { ev = JSON.parse(line); } catch { return; }
    if (!meta.init && ev.type === 'system' && ev.subtype === 'init') {
      meta.init = ev;
      meta.claudeCodeVersion = ev.claude_code_version || ev.version || null;
      if (ev.model) meta.model = ev.model;
      const problems = checkInit(ev, hat);
      if (problems.length) {
        refused = 'Refused before any tool call: ' + problems.join('; ');
        child.kill('SIGKILL');
      }
      return;
    }
    if (!meta.init && !refused && ['assistant', 'user', 'result', 'stream_event'].includes(ev.type)) {
      // (Claude Code reports some state first: active_goal, autocompact_state.
      // A turn of the conversation before the init event is a session we
      // can't vouch for.)
      refused = 'Refused: Claude Code said something before its init event';
      child.kill('SIGKILL');
    }
    if (ev.type === 'result') meta.result = { subtype: ev.subtype, isError: !!ev.is_error, text: ev.result || '', costUsd: ev.total_cost_usd, turns: ev.num_turns };
  };
  child.stdout.on('data', (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\n')) !== -1) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); }
  });
  child.stderr.on('data', (d) => { stderr += d.toString(); });
  meta.exitCode = await new Promise((resolve) => {
    child.on('error', (err) => { refused = refused || 'Claude Code didn\'t start: ' + err.message; resolve(-1); });
    child.on('close', (code) => resolve(code));
  });
  if (buf) onLine(buf);
  clearTimeout(initWait);
  clearTimeout(overall);
  await new Promise((resolve) => transcript.end(resolve));
  meta.end = new Date().toISOString();
  if (!job.workDir) fs.rmSync(workDir, { recursive: true, force: true });
  if (refused) throw Object.assign(new RefusedError(refused), { meta });
  if (meta.exitCode !== 0) throw Object.assign(new Error('Claude Code stopped (' + meta.exitCode + '): ' + stderr.trim().split('\n').slice(-3).join(' ')), { meta });
  // the job's outputs must be there before anything is saved as done
  const outputs = {};
  for (const name of job.outputs || []) {
    const f = path.join(runDir, name);
    if (!fs.existsSync(f) || !fs.statSync(f).size) throw Object.assign(new Error('The session ended without writing ' + name), { meta });
    outputs[name] = f;
  }
  return { outputs, transcript: transcriptFile, meta };
}

module.exports = { run, checkInit, expectedTools, RefusedError, args };
