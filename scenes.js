'use strict';

// SCENE FILES: one scene's text as Markdown, the way a book stored as
// scene files ("storage": "scenes-md" in book.json) keeps it on disk, and
// back again as the paragraphs the window edits.
//
//   sceneToMd(html)    a scene's paragraphs (no scene breaks) -> Markdown
//   mdToSceneHtml(md)  Markdown -> the paragraphs, as captureBody saves them
//   sceneProblems(html) what a scene holds that a scene file can't, in
//                      plain sentences (empty when it all fits)
//   normalizeSceneHtml(html)  the paragraphs as mdToSceneHtml would give
//                      them back; the round trip is exact against this
//
// The vocabulary is paragraphs, *italic*, **bold** and nothing else. A file
// holds one paragraph per line with a blank line between, ends with one
// newline and has no front matter; a scene break is never inside it (the
// break is the line between two scene files). An empty line on the page is
// written as &nbsp; on a line of its own, as NEO's Markdown export does. A
// line break inside a paragraph is a backslash at the end of the line. A
// literal asterisk, backslash or Markdown-looking line start is escaped with
// a backslash, so other Markdown tools (Obsidian, iA Writer) show the same
// words. Spaces at the edges of a paragraph are not kept; a no-break space
// is, as the character itself.
//
// Plain JavaScript with no DOM, so it runs in Node (tests, the main
// process, the importer) and in the window (window.NeoScenes).

(function (root) {
  /*  HTML -> RUNS  */

  const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    const v = ENTITIES[e.toLowerCase()];
    return v === undefined ? m : v;
  });
  const attr = (tag, name) => {
    const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(tag);
    return m ? decode(m[2] !== undefined ? m[2] : m[3]) : null;
  };
  const hasClass = (tag, cls) => (` ${attr(tag, 'class') || ''} `).includes(` ${cls} `);

  // A paragraph's text as runs { text, b, i } (and { br: true }), plus what
  // it holds that a scene file can't keep. Spans the engine leaves behind
  // and NEO's darling anchors carry no words and are passed over.
  function parseParagraphs(html) {
    const paras = [];
    const problems = [];
    let cur = null;
    const stack = []; // open inline tags: { name, b, i, skip }
    const flags = () => {
      let b = false;
      let i = false;
      for (const s of stack) { b = b || s.b; i = i || s.i; }
      return { b, i };
    };
    const skipping = () => stack.some((s) => s.skip);
    const open = () => { cur = { runs: [] }; paras.push(cur); };
    const text = (s) => {
      if (!s || skipping()) return;
      if (!cur) {
        if (!s.trim()) return; // whitespace between paragraphs
        open();
      }
      const f = flags();
      cur.runs.push({ text: decode(s), b: f.b, i: f.i });
    };
    const re = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>|([^<]+)|</g;
    let m;
    while ((m = re.exec(html))) {
      if (m[5] !== undefined || m[0] === '<') { text(m[5] !== undefined ? m[5] : '<'); continue; }
      if (!m[2]) continue; // a comment
      const name = m[2].toLowerCase();
      const tag = m[0];
      const closing = m[1] === '/';
      if (name === 'p' || name === 'div') {
        if (closing) { cur = null; stack.length = 0; continue; }
        open();
        stack.length = 0;
        if (hasClass(tag, 'scene-break')) problems.push('a scene break inside a scene');
        else if (hasClass(tag, 'poetry')) problems.push('a poetry line');
        else if (hasClass(tag, 'litrpg')) problems.push('a LitRPG box');
        else if (hasClass(tag, 'ghost')) cur.ghost = true;
        else if (hasClass(tag, 'flush')) problems.push('a paragraph set flush');
        else if (/^sp-/.test((attr(tag, 'class') || '').trim())) problems.push('a script line');
        const style = attr(tag, 'style') || '';
        if (/text-align\s*:\s*(center|right|justify)/i.test(style)) problems.push('a paragraph with its own alignment');
        continue;
      }
      if (name === 'br') {
        if (!skipping()) {
          if (!cur) open();
          cur.runs.push({ br: true });
        }
        continue;
      }
      if (closing) {
        for (let k = stack.length - 1; k >= 0; k--) if (stack[k].name === name) { stack.length = k; break; }
        continue;
      }
      if (m[4] === '/' || name === 'img' || name === 'hr' || name === 'wbr') {
        if (name === 'img') problems.push('a picture');
        continue;
      }
      const s = { name, b: false, i: false, skip: false };
      if (name === 'b' || name === 'strong') s.b = true;
      else if (name === 'i' || name === 'em') s.i = true;
      else if (name === 'span') {
        if (hasClass(tag, 'fn')) { problems.push('a footnote'); s.skip = true; }
        else if (hasClass(tag, 'ph-mark')) { problems.push('a placeholder flag'); s.skip = true; }
        else if (hasClass(tag, 'darling-anchor')) s.skip = true; // a pointer for Darlings, not words
        const style = attr(tag, 'style') || '';
        if (/font-style\s*:\s*italic/i.test(style)) s.i = true;
        if (/font-weight\s*:\s*(bold|[6-9]00)/i.test(style)) s.b = true;
      } else if (name === 'u' || name === 'ins') problems.push('underlined words');
      else if (name === 's' || name === 'strike' || name === 'del') problems.push('struck-through words');
      else if (name === 'sub' || name === 'sup') problems.push('raised or lowered letters');
      else if (name === 'a') { /* a link's words stay; the link itself is not kept */ }
      else if (name !== 'font') problems.push(`<${name}>`);
      stack.push(s);
    }
    return { paras, problems };
  }

  // the runs of one paragraph, tidied: neighbours with the same marks
  // joined, a <br> at the very end dropped (the empty line's own), spaces
  // at the paragraph's edges gone, and the spaces at an emphasis's edges
  // moved outside it (*word* , not *word *) as Markdown needs
  function tidy(runs) {
    const rs = runs.map((r) => (r.br ? { br: true } : { text: r.text.replace(/[\t\n\r]+/g, ' '), b: !!r.b, i: !!r.i }));
    while (rs.length && rs[rs.length - 1].br) rs.pop();
    // edges of each line (between <br>s)
    const lines = [[]];
    for (const r of rs) (r.br ? lines.push([]) : lines[lines.length - 1].push(r));
    const out = [];
    lines.forEach((line, li) => {
      if (li) out.push({ br: true });
      // trim the line's ends (ASCII spaces only; a no-break space is the writer's)
      while (line.length && !line[0].text.replace(/^ +/, '')) line.shift();
      while (line.length && !line[line.length - 1].text.replace(/ +$/, '')) line.pop();
      if (line.length) {
        line[0] = { ...line[0], text: line[0].text.replace(/^ +/, '') };
        const last = line.length - 1;
        line[last] = { ...line[last], text: line[last].text.replace(/ +$/, '') };
      }
      // move edge spaces out of emphasis
      const split = [];
      for (const r of line) {
        if (!r.b && !r.i) { split.push(r); continue; }
        const lead = r.text.match(/^\s*/)[0];
        const core = r.text.slice(lead.length).replace(/\s+$/, '');
        const trail = r.text.slice(lead.length + core.length);
        if (lead) split.push({ text: lead, b: false, i: false });
        if (core) split.push({ text: core, b: r.b, i: r.i });
        if (trail) split.push({ text: trail, b: false, i: false });
      }
      // join neighbours that look alike
      for (const r of split) {
        const prev = out[out.length - 1];
        if (prev && !prev.br && prev.b === r.b && prev.i === r.i) prev.text += r.text;
        else if (r.text) out.push({ ...r });
      }
    });
    return out;
  }

  /*  RUNS -> HTML  */

  const escHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/ /g, '&nbsp;');

  function runsHtml(runs) {
    let html = '';
    for (const r of runs) {
      if (r.br) { html += '<br>'; continue; }
      let h = escHtml(r.text);
      if (r.i) h = `<i>${h}</i>`;
      if (r.b) h = `<b>${h}</b>`;
      html += h;
    }
    return `<p>${html || '<br>'}</p>`;
  }

  /*  RUNS -> MARKDOWN  */

  // a character Markdown would read as markup, as text
  function escText(s) {
    return s
      .replace(/[\\*`]/g, '\\$&')
      // an underscore inside a word (snake_case) is never emphasis
      .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\_')
      .replace(/&(?=#?[a-zA-Z0-9]+;)/g, '\\&')
      .replace(/<(?=[a-zA-Z/!?])/g, '\\<');
  }
  // a line that would start a heading, quote, list or rule elsewhere
  function escLineStart(s) {
    return s.replace(/^(#{1,6}(?=\s|$)|>|[-+=](?=[\s=-]|$)|(\d+)([.)])(?=\s|$))/, (m, all, num, mark) => (num ? num + '\\' + mark : '\\' + all));
  }

  // one line's runs as Markdown: each change of emphasis closes what ends
  // (innermost first) and opens what starts, bold outside italic
  function lineMd(runs, canonical) {
    let out = '';
    const stack = [];
    const markOf = (k) => (k === 'b' ? '**' : '*');
    for (const r of runs.concat([{ text: '', b: false, i: false, end: true }])) {
      const want = [];
      if (r.b) want.push('b');
      if (r.i) want.push('i');
      // keep the open marks that are still wanted, from the outside in
      let keep = 0;
      const stays = (k) => want.includes(stack[k]) && (!canonical || stack[k] === want[k]);
      while (keep < stack.length && stays(keep)) keep++;
      while (stack.length > keep) out += markOf(stack.pop());
      for (const k of want) if (!stack.includes(k)) { stack.push(k); out += markOf(k); }
      out += escText(r.text);
    }
    return out;
  }

  function paraMd(runs) {
    if (!runs.length) return '&nbsp;';
    const lines = [[]];
    for (const r of runs) (r.br ? lines.push([]) : lines[lines.length - 1].push(r));
    const write = (canonical) => lines.map((l) => escLineStart(lineMd(l, canonical))).join('\\\n');
    let md = write(false);
    // the short form can read back wrong where two marks meet inside a
    // word; then every change is written in full, bold outside italic
    if (!sameRuns(mdParaRuns(md), runs)) md = write(true);
    return md;
  }

  const sameRuns = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  /*  MARKDOWN -> RUNS  */

  // One paragraph's Markdown (lines joined by \n) as runs. Asterisk runs
  // open and close emphasis by Markdown's flanking rules: a run followed by
  // a space can't open, one after a space can't close. One that pairs with
  // nothing stays as written.
  function mdParaRuns(md) {
    if (md === '&nbsp;') return [];
    const tokens = []; // { text } | { br } | { delim, n, open, close }
    let buf = '';
    const flush = () => { if (buf) { tokens.push({ text: buf }); buf = ''; } };
    const lines = md.split('\n');
    lines.forEach((line, li) => {
      if (li) {
        flush();
        // a backslash at the end of the line before is a line break; a plain
        // line end (a file wrapped by another editor) is a space
        const prev = tokens[tokens.length - 1];
        if (prev && prev.hard) { prev.hard = false; tokens.push({ br: true }); } else buf += ' ';
      }
      // (an older import wrote "\1. " for a numbered-looking line start)
      if (/^\\\d+[.)](\s|$)/.test(line)) line = line.slice(1);
      for (let k = 0; k < line.length; k++) {
        const c = line[k];
        if (c === '\\') {
          const nx = line[k + 1];
          if (nx === undefined && li < lines.length - 1) { flush(); tokens.push({ text: '', hard: true }); continue; }
          if (nx !== undefined && /[!-/:-@[-`{-~]/.test(nx)) { buf += nx; k++; continue; }
          buf += c;
          continue;
        }
        if (c === '&' && line.slice(k, k + 6) === '&nbsp;') { buf += ' '; k += 5; continue; }
        if (c === '*') {
          let n = 1;
          while (line[k + n] === '*') n++;
          const before = k ? line[k - 1] : (li ? ' ' : undefined);
          const after = line[k + n];
          const ws = (ch) => ch === undefined || /\s/.test(ch);
          flush();
          tokens.push({ delim: true, n, open: !ws(after), close: !ws(before) });
          k += n - 1;
          continue;
        }
        buf += c;
      }
    });
    flush();
    // pair them: a run closes what is open on top first, then opens
    const stack = []; // { kind: 'b'|'i', tok, at }
    const events = []; // { text } | { br } | { on: kind, id } | { off: kind, id } | { lit }
    for (const tk of tokens) {
      if (tk.text !== undefined) { if (tk.text) events.push({ text: tk.text }); continue; }
      if (tk.br) { events.push({ br: true }); continue; }
      let n = tk.n;
      const out = [];
      while (n > 0) {
        const top = stack[stack.length - 1];
        if (tk.close && top && top.kind === 'b' && n >= 2) { stack.pop(); out.push({ off: 'b', id: top.id }); n -= 2; continue; }
        if (tk.close && top && top.kind === 'i') { stack.pop(); out.push({ off: 'i', id: top.id }); n -= 1; continue; }
        if (tk.open) {
          const has = (k) => stack.some((s) => s.kind === k);
          let kind = null;
          if (n >= 2 && !has('b')) kind = 'b';
          else if (!has('i')) kind = 'i';
          if (kind) {
            const id = events.length + ':' + out.length;
            const ev = { on: kind, id, lit: kind === 'b' ? '**' : '*' };
            out.push(ev);
            stack.push({ kind, id, ev });
            n -= kind === 'b' ? 2 : 1;
            continue;
          }
        }
        out.push({ text: '*'.repeat(n) });
        n = 0;
      }
      events.push(...out);
    }
    // marks that never closed are only asterisks
    for (const s of stack) { s.ev.on = null; s.ev.text = s.ev.lit; }
    const runs = [];
    const on = { b: 0, i: 0 };
    for (const ev of events) {
      if (ev.br) { runs.push({ br: true }); continue; }
      if (ev.on) { on[ev.on]++; continue; }
      if (ev.off) { on[ev.off]--; continue; }
      if (ev.text) runs.push({ text: ev.text, b: on.b > 0, i: on.i > 0 });
    }
    return tidy(runs);
  }

  /*  THE API  */

  function sceneToMd(html) {
    const { paras } = parseParagraphs(html || '');
    const kept = paras.filter((p) => !p.ghost);
    if (!kept.length) return '';
    return kept.map((p) => paraMd(tidy(p.runs))).join('\n\n') + '\n';
  }

  function mdToSceneHtml(md) {
    const text = String(md || '').replace(/\r\n?/g, '\n').replace(/^﻿/, '');
    const blocks = text.split(/\n[ \t]*\n/).map((b) => b.replace(/^\n+|\n+$/g, '')).filter((b) => /[^ \t\n]/.test(b));
    return blocks.map((b) => runsHtml(mdParaRuns(b.split('\n').map((l) => l.replace(/^[ \t]+/, '')).join('\n')))).join('');
  }

  function normalizeSceneHtml(html) {
    return parseParagraphs(html || '').paras.filter((p) => !p.ghost).map((p) => runsHtml(tidy(p.runs))).join('');
  }

  // Plain sentences for what a scene holds that its file can't keep, so the
  // window can say so instead of losing it. Empty when it all fits.
  function sceneProblems(html) {
    const seen = [...new Set(parseParagraphs(html || '').problems)];
    return seen.map((what) => `A scene file can't hold ${what} yet.`);
  }

  /*  CHAPTERS  */

  // A chapter as the window holds it, cut at its scene breaks: [{ id, html }],
  // the first with id null (the chapter's first scene, which has no break).
  const BREAK = /<p\b[^>]*\bclass="[^"]*\bscene-break\b[^"]*"[^>]*>[\s\S]*?<\/p>/g;
  function splitChapter(html) {
    const src = String(html || '');
    const segs = [];
    let at = 0;
    let id = null;
    for (const m of src.matchAll(BREAK)) {
      segs.push({ id, html: src.slice(at, m.index) });
      const d = / data-scene="([^"]*)"/.exec(m[0]);
      id = d ? d[1] : '';
      at = m.index + m[0].length;
    }
    segs.push({ id, html: src.slice(at) });
    return segs;
  }
  const breakHtml = (id) => `<p class="scene-break" data-scene="${id}">***</p>`;
  // The chapter as it would read back from its scene files: what two
  // versions of a chapter are compared by, so the window's own markup (a
  // span the engine left, a mark for the screen) is never taken for news.
  function canonicalChapter(html) {
    return splitChapter(html).map((s, k) => (k ? breakHtml(s.id) : '') + mdToSceneHtml(sceneToMd(s.html))).join('');
  }

  const api = { sceneToMd, mdToSceneHtml, normalizeSceneHtml, sceneProblems, splitChapter, canonicalChapter, breakHtml };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.NeoScenes = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
