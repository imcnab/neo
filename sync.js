// NEO — the library kept in git, between this computer and the other one
//
// A library under sync is a git repository. Its remote ("origin") is a
// bare repository on the computer that stays home (made with createBare,
// e.g. ~/Writing/series.git), reached from the other one over SSH with the
// key already set up between them. NEO never stores a password or token:
// git runs with prompts off, so a missing key fails quietly and the work
// waits locally until it can go.
//
// What happens when (main.js decides when; this file does it):
//   commit   after saves settle, on blur and on quit: every change, one
//            commit, a message that says what the session touched
//   push     after a commit, when the remote can be reached
//   pull     at launch and on return: fetch, then merge. A scene both
//            computers changed keeps this computer's text, and the other's
//            arrives as a scene of its own right after it (the twin rule,
//            per scene); book.json's scene lists are merged; no conflict
//            marker ever reaches a file NEO reads
//   bundle   the whole history in one file (git bundle), written beside
//            the off-site folder and renamed in, the last few kept
//
// Plain Node, no Electron: tests run it against real git in a temp folder.

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const GITIGNORE = [
  '# NEO: what stays on this computer',
  'Backups/',
  'Exports/',
  'neo-errors.log',
  '*.tmp',
  '*.tmp-*',
  '.DS_Store',
  '*.icloud',
  '*.bak',
  '.index/',
  ''
].join('\n');

// git, never asking for anything: a prompt nobody can see would hang it
function git(dir, args, { timeout = 60000 } = {}) {
  return new Promise((resolve) => {
    execFile('git', args, {
      cwd: dir,
      timeout,
      maxBuffer: 64 * 1024 * 1024,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND || 'ssh -o BatchMode=yes -o ConnectTimeout=10',
        LC_ALL: 'C'
      }
    }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout: String(stdout || ''), stderr: String(stderr || ''), killed: !!(err && err.killed) });
    });
  });
}
async function gitOk(dir, args, opts) {
  const r = await git(dir, args, opts);
  if (!r.ok) throw new Error('git ' + args[0] + ': ' + (r.stderr.trim() || r.stdout.trim() || 'failed (' + r.code + ')'));
  return r.stdout;
}

async function gitAvailable() {
  return (await git(os.tmpdir(), ['--version'], { timeout: 10000 })).ok;
}

// A live .git inside a folder a sync client watches gets corrupted: name
// the client, so the dialog can say so in a sentence
function cloudFolder(dir) {
  const p = path.resolve(dir);
  const known = [
    [/\/Library\/Mobile Documents\//, 'iCloud Drive'],
    [/\/Library\/CloudStorage\/ProtonDrive/i, 'Proton Drive'],
    [/\/Library\/CloudStorage\/Dropbox/i, 'Dropbox'],
    [/\/Library\/CloudStorage\/OneDrive/i, 'OneDrive'],
    [/\/Library\/CloudStorage\/GoogleDrive/i, 'Google Drive'],
    [/\/Library\/CloudStorage\//, 'a cloud drive'],
    [/[\\/]iCloud ?Drive[\\/]/i, 'iCloud Drive'],
    [/[\\/]Proton ?Drive[\\/]/i, 'Proton Drive'],
    [/[\\/]Dropbox[\\/]/i, 'Dropbox'],
    [/[\\/]OneDrive[\\/]/i, 'OneDrive'],
    [/[\\/]Google ?Drive[\\/]/i, 'Google Drive']
  ];
  for (const [re, name] of known) if (re.test(p + path.sep)) return name;
  return null;
}

const isRepo = (dir) => fs.existsSync(path.join(dir, '.git'));
const readJson = (f, fallback) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fallback; } };
function writeAtomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, file);
}
const newSceneId = () => 'sc-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

// the bare repository the other computer pushes to
async function createBare(barePath) {
  if (fs.existsSync(path.join(barePath, 'HEAD'))) return false;
  fs.mkdirSync(barePath, { recursive: true });
  await gitOk(barePath, ['init', '-q', '--bare', '-b', 'main']);
  return true;
}

async function hasCommits(dir) { return (await git(dir, ['rev-parse', '--verify', '-q', 'HEAD'])).ok; }
async function head(dir) { const r = await git(dir, ['rev-parse', 'HEAD']); return r.ok ? r.stdout.trim() : null; }

// Turn sync on for a library: a repository, its .gitignore, the first
// commit, the remote, and a first push (which may wait). Commits are the
// machine's git user, else the library's author.
async function setup(dir, { remote = '', author = '', device = '' } = {}) {
  if (!isRepo(dir)) await gitOk(dir, ['init', '-q', '-b', 'main']);
  const ignore = path.join(dir, '.gitignore');
  let current = '';
  try { current = fs.readFileSync(ignore, 'utf8'); } catch { /* none yet */ }
  if (!current.includes('# NEO:')) writeAtomic(ignore, current ? current.replace(/\n?$/, '\n') + GITIGNORE : GITIGNORE);
  if (!(await git(dir, ['config', 'user.name'])).stdout.trim()) await gitOk(dir, ['config', 'user.name', author || 'NEO']);
  if (!(await git(dir, ['config', 'user.email'])).stdout.trim()) await gitOk(dir, ['config', 'user.email', 'neo@' + (device || 'localhost').replace(/[^a-z0-9.-]/gi, '-')]);
  const remotes = (await git(dir, ['remote'])).stdout.split('\n').map((x) => x.trim());
  if (remote) await gitOk(dir, remotes.includes('origin') ? ['remote', 'set-url', 'origin', remote] : ['remote', 'add', 'origin', remote]);
  else if (remotes.includes('origin')) await gitOk(dir, ['remote', 'remove', 'origin']);
  const committed = await commit(dir, { message: 'Library under sync' + (device ? ', ' + device : '') });
  // a remote that already holds the other computer's library: its history
  // joins this one (the first time, histories share no commit)
  let pulled = null;
  let pushed = false;
  if (remote) {
    pulled = await pull(dir, { device, allowUnrelated: true });
    pushed = pulled.offline ? false : await push(dir);
  }
  return { committed: !!committed, pushed, pulled };
}

// what a commit's message says: when, and how many scenes in which books
function sessionMessage(dir, files, now = new Date()) {
  const hhmm = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
  const byBook = new Map();
  let other = 0;
  for (const f of files) {
    const m = /^(book-[^/]+)\/scenes\/([^/]+)\.(md|meta\.json)$/.exec(f);
    if (m) {
      if (!byBook.has(m[1])) byBook.set(m[1], new Set());
      byBook.get(m[1]).add(m[2]);
    } else other++;
  }
  const parts = [...byBook].map(([b, ids]) => {
    const title = (readJson(path.join(dir, b, 'book.json'), {}) || {}).title || b;
    return title + ': ' + ids.size + ' scene' + (ids.size === 1 ? '' : 's');
  });
  if (!parts.length) parts.push(other + ' file' + (other === 1 ? '' : 's'));
  return 'Writing session, ' + hhmm + ', ' + parts.join('; ');
}

// Every change, one commit. Resolves to the commit's id, or null when
// there was nothing to commit.
async function commit(dir, { message, now } = {}) {
  await gitOk(dir, ['add', '-A']);
  const staged = (await gitOk(dir, ['diff', '--cached', '--name-only', '-z'])).split('\0').filter(Boolean);
  if (!staged.length && (await hasCommits(dir))) return null;
  await gitOk(dir, ['commit', '-q', '--allow-empty', '-m', message || sessionMessage(dir, staged, now)]);
  return head(dir);
}

const remoteBranch = async (dir) => (await git(dir, ['rev-parse', '--verify', '-q', 'refs/remotes/origin/main'])).ok;

// commits here the remote hasn't had (as far as the last fetch knew)
async function unpushed(dir) {
  if (!(await hasCommits(dir))) return 0;
  if (!(await remoteBranch(dir))) return Number((await git(dir, ['rev-list', '--count', 'HEAD'])).stdout.trim()) || 0;
  return Number((await git(dir, ['rev-list', '--count', 'refs/remotes/origin/main..HEAD'])).stdout.trim()) || 0;
}

async function push(dir, { timeout = 60000 } = {}) {
  if (!(await hasCommits(dir))) return true;
  const remotes = (await git(dir, ['remote'])).stdout;
  if (!/\borigin\b/.test(remotes)) return false;
  const r = await git(dir, ['push', '-q', 'origin', 'HEAD:refs/heads/main'], { timeout });
  if (r.ok) await git(dir, ['fetch', '-q', 'origin', 'main'], { timeout: Math.min(timeout, 15000) });
  return r.ok;
}

/*  PULL, AND CONFLICTS KEPT BOTH WAYS  */

async function showStage(dir, stage, file) {
  const r = await git(dir, ['show', ':' + stage + ':' + file]);
  return r.ok ? r.stdout : null;
}

// two lists in one: this side's order, the other side's extras after the
// item they followed there
function unionList(ours, theirs) {
  const out = [...ours];
  let after = null;
  for (const x of theirs) {
    if (out.includes(x)) { after = x; continue; }
    out.splice(after === null ? 0 : out.indexOf(after) + 1, 0, x);
    after = x;
  }
  return out;
}

function mergeBookJson(ours, theirs) {
  const out = { ...theirs, ...ours };
  out.chapterOrder = unionList(ours.chapterOrder || [], theirs.chapterOrder || []);
  const oc = ours.chapters || {};
  const tc = theirs.chapters || {};
  if (ours.chapters || theirs.chapters) {
    out.chapters = {};
    for (const c of new Set([...Object.keys(tc), ...Object.keys(oc)])) {
      const o = oc[c];
      const th = tc[c];
      out.chapters[c] = o && th ? { ...th, ...o, scenes: unionList(o.scenes || [], th.scenes || []) } : { ...(o || th) };
    }
    // a scene in two chapters stays where this side has it
    const seen = new Set();
    for (const c of out.chapterOrder) {
      const ch = out.chapters[c];
      if (!ch || !ch.scenes) continue;
      const mine = new Set((oc[c] && oc[c].scenes) || []);
      ch.scenes = ch.scenes.filter((id) => {
        const elsewhereMine = !mine.has(id) && Object.entries(oc).some(([cc, x]) => cc !== c && (x.scenes || []).includes(id));
        if (seen.has(id) || elsewhereMine) return false;
        seen.add(id);
        return true;
      });
    }
  }
  for (const k of ['chapterTitles', 'chapterKinds', 'chapterNotes', 'sceneTypes']) {
    if (ours[k] || theirs[k]) out[k] = { ...(theirs[k] || {}), ...(ours[k] || {}) };
  }
  return out;
}

function mergeLibraryJson(ours, theirs) {
  const out = { ...theirs, ...ours };
  const shelves = [...(ours.shelves || [])].map((s) => ({ ...s, bookIds: [...(s.bookIds || [])] }));
  for (const s of theirs.shelves || []) {
    const mine = shelves.find((x) => x.id === s.id);
    if (mine) mine.bookIds = unionList(mine.bookIds, s.bookIds || []);
    else shelves.push(s);
  }
  out.shelves = shelves;
  return out;
}

// book.json, library.json and a scene's meta, from both sides: this side's
// values, the other's additions (scene lists and shelves merged)
function mergeJsonText(f, ours, theirs) {
  let o; let th;
  try { o = JSON.parse(ours); th = JSON.parse(theirs); } catch { return ours; }
  if (f === 'library.json') return JSON.stringify(mergeLibraryJson(o, th), null, 2);
  if (/(^|\/)book\.json$/.test(f)) return JSON.stringify(mergeBookJson(o, th), null, 2);
  return JSON.stringify({ ...th, ...o }, null, 2) + '\n';
}

// After a merge stopped on conflicts: each conflicted file is settled so
// both texts survive, then added. Returns what was done, for the log.
async function resolveConflicts(dir, { other = 'the other computer' } = {}) {
  // (the JSON first: a twin's title comes from its scene's settled meta)
  const files = (await gitOk(dir, ['diff', '--name-only', '--diff-filter=U', '-z'])).split('\0').filter(Boolean)
    .sort((a, b) => Number(!a.endsWith('.json')) - Number(!b.endsWith('.json')));
  const twins = []; // [book, afterId, twinId]
  const kept = [];
  for (const f of files) {
    const ours = await showStage(dir, 2, f);
    const theirs = await showStage(dir, 3, f);
    const full = path.join(dir, f);
    const scene = /^(book-[^/]+)\/scenes\/([^/]+)\.md$/.exec(f);
    const meta = /^book-[^/]+\/scenes\/[^/]+\.meta\.json$/.test(f);
    if (ours === null || theirs === null) {
      // one side deleted it, the other changed it: the words stay
      const keep = ours !== null ? ours : theirs;
      writeAtomic(full, keep);
      kept.push(f);
    } else if (scene) {
      writeAtomic(full, ours);
      const twin = newSceneId();
      const sdir = path.dirname(full);
      writeAtomic(path.join(sdir, twin + '.md'), theirs);
      const m = readJson(path.join(sdir, scene[2] + '.meta.json'), {}) || {};
      writeAtomic(path.join(sdir, twin + '.meta.json'), JSON.stringify({ id: twin, title: (m.title ? m.title + ' ' : '') + '(from ' + other + ')', type: m.type || 'scene', conflictOf: scene[2], from: other }, null, 2) + '\n');
      twins.push([scene[1], scene[2], twin]);
      kept.push(f + ' (and ' + twin + ')');
    } else if (meta || /(^|\/)book\.json$/.test(f) || f === 'library.json') {
      writeAtomic(full, mergeJsonText(f, ours, theirs));
      kept.push(f);
    } else if (/\.json$/.test(f)) {
      // any other list or setting: this side's, the other kept beside it
      writeAtomic(full, ours);
      writeAtomic(full.replace(/\.json$/, '') + '.from-' + other.replace(/[^a-z0-9]+/gi, '-').toLowerCase() + '.json', theirs);
      kept.push(f);
    } else {
      writeAtomic(full, ours);
      writeAtomic(full + '.from-' + other.replace(/[^a-z0-9]+/gi, '-').toLowerCase(), theirs);
      kept.push(f);
    }
  }
  // each twin goes right after its scene
  for (const [b, after, twin] of twins) {
    const bf = path.join(dir, b, 'book.json');
    const book = readJson(bf, null);
    if (!book || !book.chapters) continue;
    const ch = Object.values(book.chapters).find((c) => (c.scenes || []).includes(after));
    if (!ch) continue;
    if (!ch.scenes.includes(twin)) ch.scenes.splice(ch.scenes.indexOf(after) + 1, 0, twin);
    writeAtomic(bf, JSON.stringify(book, null, 2));
  }
  await gitOk(dir, ['add', '-A']);
  // a marker left behind anywhere would reach the page: none may
  const left = (await git(dir, ['diff', '--cached', '--name-only', '-G', '^<<<<<<< ', '-z'])).stdout.split('\0').filter(Boolean);
  if (left.length) throw new Error('conflict markers left in ' + left.join(', '));
  return { files, kept, twins: twins.map((x) => x[2]) };
}

// Fetch, then merge. Never runs with uncommitted work: it commits first.
// Resolves to { offline } when the remote can't be reached, else
// { changed: [files], conflicts }.
async function pull(dir, { device = '', other = '', allowUnrelated = false, timeout = 30000 } = {}) {
  const remotes = (await git(dir, ['remote'])).stdout;
  if (!/\borigin\b/.test(remotes)) return { offline: true, reason: 'no remote' };
  await commit(dir, { message: 'Before sync' + (device ? ', ' + device : '') });
  const f = await git(dir, ['fetch', '-q', 'origin'], { timeout });
  if (!f.ok) return { offline: true, reason: f.stderr.trim() };
  if (!(await remoteBranch(dir))) return { changed: [], conflicts: null };
  const before = await head(dir);
  // the merge is looked over before it is committed
  const args = ['merge', '-q', '--no-commit', '--no-ff'];
  if (allowUnrelated) args.push('--allow-unrelated-histories');
  args.push('refs/remotes/origin/main');
  const m = await git(dir, args);
  let conflicts = null;
  if (!m.ok) {
    const unmerged = (await git(dir, ['diff', '--name-only', '--diff-filter=U'])).stdout.trim();
    if (!unmerged) {
      await git(dir, ['merge', '--abort']);
      throw new Error('git merge: ' + (m.stderr.trim() || m.stdout.trim()));
    }
    conflicts = await resolveConflicts(dir, { other: other || 'the other computer' });
  }
  if (fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD'))) {
    // a JSON file git merged line by line can come out as text that isn't
    // JSON: it is merged again as data
    const merged = (await git(dir, ['diff', '--cached', '--name-only', '-z', 'HEAD'])).stdout.split('\0').filter((x) => x.endsWith('.json'));
    for (const f of merged) {
      const full = path.join(dir, f);
      if (!fs.existsSync(full) || readJson(full, undefined) !== undefined) continue;
      const ours = (await git(dir, ['show', 'HEAD:' + f])).stdout;
      const theirs = (await git(dir, ['show', 'MERGE_HEAD:' + f])).stdout;
      writeAtomic(full, mergeJsonText(f, ours, theirs));
      await gitOk(dir, ['add', '--', f]);
    }
    await gitOk(dir, ['commit', '-q', '-m', 'Sync' + (device ? ' on ' + device : '') + (conflicts ? ', both versions kept' : '')]);
  }
  const after = await head(dir);
  const changed = before && after !== before ? (await git(dir, ['diff', '--name-only', '-z', before, after])).stdout.split('\0').filter(Boolean) : [];
  return { changed, conflicts };
}

/*  WHERE THE OTHER COMPUTER IS  */

// .sync/<device>.json: when each computer last had NEO open, pushed with
// its commits. One that says it is open, and isn't this one, may hold work
// that hasn't arrived (it quit without reaching the remote, or is open now).
function heartbeat(dir, device, label, { open, now = new Date() }) {
  const f = path.join(dir, '.sync', device.replace(/[^a-z0-9-]+/gi, '-').toLowerCase() + '.json');
  const next = { device, label: label || device, open: !!open, at: now.toISOString() };
  writeAtomic(f, JSON.stringify(next, null, 2) + '\n');
}
function otherDevices(dir, device) {
  const d = path.join(dir, '.sync');
  let names = [];
  try { names = fs.readdirSync(d).filter((x) => x.endsWith('.json')); } catch { return []; }
  return names.map((n) => readJson(path.join(d, n), null)).filter((x) => x && x.device && x.device !== device);
}

/*  OFF-SITE BUNDLES  */

const BUNDLE_RE = /^neo-library-\d{4}-\d{2}-\d{2}-\d{6}\.bundle$/;
function bundleName(now) {
  const p = (x) => String(x).padStart(2, '0');
  return 'neo-library-' + now.getFullYear() + '-' + p(now.getMonth() + 1) + '-' + p(now.getDate()) + '-' + p(now.getHours()) + p(now.getMinutes()) + p(now.getSeconds()) + '.bundle';
}
const lastBundleFile = (dir) => path.join(dir, '.git', 'neo-last-bundle.json');
function lastBundle(dir) { return readJson(lastBundleFile(dir), null); }

// The whole history in one file, in the off-site folder (Proton Drive
// uploads it from there). Written in the repository's own folder first and
// renamed in, so the folder never holds half a bundle. None is written when
// nothing was committed since the last one. Keeps the newest `keep`.
async function bundle(dir, offsite, { keep = 7, now = new Date(), timeout = 10000 } = {}) {
  if (!offsite) throw new Error('no off-site folder chosen');
  if (!fs.existsSync(offsite)) throw new Error('the off-site folder is missing: ' + offsite);
  const h = await head(dir);
  if (!h) return null;
  const last = lastBundle(dir);
  if (last && last.head === h && fs.existsSync(path.join(offsite, last.name))) return null;
  const name = bundleName(now);
  const local = path.join(dir, '.git', 'neo-bundle.tmp');
  await gitOk(dir, ['bundle', 'create', '-q', local, '--all'], { timeout });
  const partial = path.join(offsite, '.' + name + '.partial');
  try {
    fs.copyFileSync(local, partial);
    fs.renameSync(partial, path.join(offsite, name));
  } finally {
    try { fs.unlinkSync(partial); } catch { /* renamed */ }
    try { fs.unlinkSync(local); } catch { /* gone */ }
  }
  fs.writeFileSync(lastBundleFile(dir), JSON.stringify({ head: h, name, at: now.toISOString() }));
  const all = fs.readdirSync(offsite).filter((x) => BUNDLE_RE.test(x)).sort();
  for (const old of all.slice(0, Math.max(0, all.length - keep))) {
    try { fs.unlinkSync(path.join(offsite, old)); } catch { /* someone else's to keep */ }
  }
  return name;
}

// commits not yet in a bundle, and the oldest such commit's time
async function unbundled(dir) {
  const last = lastBundle(dir);
  const h = await head(dir);
  if (!h) return { count: 0, oldest: null };
  const range = last && last.head && (await git(dir, ['cat-file', '-e', last.head + '^{commit}'])).ok ? [last.head + '..HEAD'] : ['HEAD'];
  const r = await git(dir, ['log', '--format=%ct', ...range]);
  const times = r.stdout.split('\n').map(Number).filter(Boolean);
  return { count: times.length, oldest: times.length ? new Date(Math.min(...times) * 1000) : null };
}

module.exports = {
  GITIGNORE, git, gitAvailable, cloudFolder, isRepo, createBare, setup, commit, sessionMessage,
  unpushed, push, pull, resolveConflicts, mergeBookJson, mergeLibraryJson, unionList,
  heartbeat, otherDevices, bundle, bundleName, lastBundle, unbundled, BUNDLE_RE
};
