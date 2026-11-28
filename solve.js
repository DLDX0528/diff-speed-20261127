// v2 candidate: optimized Myers, same algorithm and same output as the
// reference (and as v1), written from scratch. Speed comes from:
//  1. Lines are spans [start, end) into the original text; no line strings
//     are built for the search. Only the lines the patch prints are sliced.
//  2. Lines are interned with a Map over sliced strings (V8 hashes in C++),
//     only for the middle part (after prefix/suffix trim).
//  3. The search writes each depth's V straight into its snapshot array
//     (no separate V arrays, no copy), and backtracks from the snapshots.
//  4. Fast paths: identical texts, and an empty middle on either side.

export const FORMAT = 'makefun-diff/1';
export const CONTEXT = 3;
const KEEP = '=';
const DELETE = '-';
const INSERT = '+';

function countLines(text) {
  if (text === '') return 0;
  return text.split('\n').length - 1 + (text.endsWith('\n') ? 0 : 1);
}

// Line spans of a text: starts[i], ends[i]; line i is text[starts[i]..ends[i]).
// The end includes the '\n' when the line has one.
function lineSpans(text) {
  const starts = [];
  const ends = [];
  const len = text.length;
  let s = 0;
  while (s < len) {
    const nl = text.indexOf('\n', s);
    if (nl === -1) {
      starts.push(s);
      ends.push(len);
      break;
    }
    starts.push(s);
    ends.push(nl + 1);
    s = nl + 1;
  }
  return { starts, ends, n: starts.length };
}

// Intern the middle spans [lo, hi) of a text into integer ids sharing one
// table with the other text's middle spans, so equal lines share an id.
// Returns an Int32Array of ids.
function internMiddle(text, spans, lo, hi, table) {
  const out = new Int32Array(hi - lo);
  for (let idx = lo, o = 0; idx < hi; idx++, o++) {
    const s = text.slice(spans.starts[idx], spans.ends[idx]);
    let id = table.get(s);
    if (id === undefined) {
      id = table.size;
      table.set(s, id);
    }
    out[o] = id;
  }
  return out;
}

// The runs of the edit script of a into b (Int32Array line ids), in order.
// Same search as the reference: furthest-x per diagonal, deletion on ties,
// no edge pruning, snakes followed fully. The snapshots are written directly
// (snaps[d] holds V after d edits at index k + d).
function editRuns(a, b) {
  const n = a.length;
  const m = b.length;
  if (n === 0) return m === 0 ? [] : [{ kind: INSERT, count: m }];
  if (m === 0) return [{ kind: DELETE, count: n }];
  const maxD = n + m;
  const snaps = new Array(maxD + 1);
  // d = 0: the opening snake.
  let x = 0;
  while (x < n && x < m && a[x] === b[x]) x++;
  const s0 = new Int32Array(1);
  s0[0] = x;
  snaps[0] = s0;
  if (x >= n && x >= m) return [];
  let D = -1;
  let kFinal = 0;
  for (let d = 1; d <= maxD; d++) {
    const snapPrev = snaps[d - 1];
    const snapCur = new Int32Array(2 * d + 1);
    snaps[d] = snapCur;
    let done = false;
    for (let k = -d; k <= d; k += 2) {
      // Deletion from diagonal k - 1 (only when k > -d); void past the old end.
      let delX = -1;
      if (k > -d) {
        const vDel = snapPrev[k + d - 2];
        if (vDel >= 0 && vDel < n) delX = vDel + 1;
      }
      // Insertion from diagonal k + 1 (only when k < d); void past the new end.
      let insX = -1;
      if (k < d) {
        const vIns = snapPrev[k + d];
        if (vIns >= 0 && vIns - k <= m) insX = vIns;
      }
      if (delX < 0 && insX < 0) {
        snapCur[k + d] = -1;
        continue;
      }
      x = delX >= insX ? delX : insX;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      snapCur[k + d] = x;
      if (x >= n && y >= m) {
        D = d;
        kFinal = k;
        done = true;
        break;
      }
    }
    if (done) break;
  }
  if (D < 0) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Walk the snapshots back down.
  const rev = [];
  let d = D;
  let k = kFinal;
  x = n;
  let y = m;
  while (d > 0) {
    const sPrev = snaps[d - 1];
    const vDel = sPrev[k + d - 2] ?? -1;
    const delX = vDel >= 0 && vDel < n ? vDel + 1 : -1;
    const vIns = sPrev[k + d] ?? -1;
    const insX = vIns >= 0 && vIns - k <= m ? vIns : -1;
    let xe;
    let isDel;
    if (delX >= insX) {
      isDel = true;
      xe = delX;
    } else {
      isDel = false;
      xe = insX;
    }
    const ye = xe - k;
    const keep = x - xe;
    if (keep > 0) rev.push({ kind: KEEP, count: keep });
    rev.push({ kind: isDel ? DELETE : INSERT, count: 1 });
    if (isDel) {
      x = xe - 1;
      y = ye;
      k = k - 1;
    } else {
      x = xe;
      y = ye - 1;
      k = k + 1;
    }
    d--;
  }
  if (x > 0) rev.push({ kind: KEEP, count: x });
  rev.reverse();
  const runs = [];
  for (const r of rev) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return runs;
}

// A line as the patch writes it, sliced from its text on demand.
function written(op, text, start, end) {
  if (end > start && text.charCodeAt(end - 1) === 10) {
    return op + text.slice(start, end);
  }
  return op + text.slice(start, end) + '\n%\n';
}

export function diffPatch(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const oldText = input.old;
  const newText = input.new;
  // Identical texts: the first line alone.
  if (oldText === newText) {
    const n = countLines(oldText);
    return `${FORMAT} old=${n} new=${n} hunks=0 deleted=0 inserted=0\n`;
  }
  const aSpans = lineSpans(oldText);
  const bSpans = lineSpans(newText);
  const n = aSpans.n;
  const m = bSpans.n;
  const aStarts = aSpans.starts;
  const aEnds = aSpans.ends;
  const bStarts = bSpans.starts;
  const bEnds = bSpans.ends;
  // Common prefix, then common suffix of what is left (slice comparison).
  let prefix = 0;
  while (
    prefix < n &&
    prefix < m &&
    oldText.slice(aStarts[prefix], aEnds[prefix]) === newText.slice(bStarts[prefix], bEnds[prefix])
  )
    prefix++;
  let suffix = 0;
  while (
    suffix < n - prefix &&
    suffix < m - prefix &&
    oldText.slice(aStarts[n - 1 - suffix], aEnds[n - 1 - suffix]) ===
      newText.slice(bStarts[m - 1 - suffix], bEnds[m - 1 - suffix])
  )
    suffix++;
  const table = new Map();
  const ai = internMiddle(oldText, aSpans, prefix, n - suffix, table);
  const bi = internMiddle(newText, bSpans, prefix, m - suffix, table);
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...editRuns(ai, bi));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes.at(-1);
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  const hunks = [];
  for (const c of changes) {
    const h = hunks.at(-1);
    const prev = h?.at(-1);
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h.at(-1);
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written(KEEP, oldText, aStarts[at], aEnds[at]));
      for (let i = 0; i < c.dels; i++) out.push(written(DELETE, oldText, aStarts[c.o + i], aEnds[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written(INSERT, newText, bStarts[c.p + i], bEnds[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written(KEEP, oldText, aStarts[at], aEnds[at]));
  }
  return out.join('');
}

export function run(input) {
  return diffPatch(input);
}
