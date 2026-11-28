// A faster drop-in for makefun-diff 1.0.0: the same patch, byte for byte, computed
// with a flat V-array Myers search instead of jsdiff's per-step path objects.
//
// The rule, as the house baseline's index.js states it:
//  - Lines: a text is cut after every "\n" (the only separator; "\r" is part of
//    its line); a last line with no "\n" is a line too. Two lines are equal only
//    when they are the same code units, newline or its absence included.
//  - Edit script: longest common prefix kept, then longest common suffix of what
//    is left; between them Myers's greedy search from the first lines, keeping on
//    each diagonal the path reaching furthest into the old text, deletion winning
//    when deletion and insertion reach the same point; no move past either text's
//    end; no pruning of edge diagonals; every run of equal lines followed as far
//    as it goes; the first path to reach both ends is the script.
//  - Patch: "makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I", then each
//    hunk "@ os ol ns nl" and one line per line it covers ("=" kept, "-" deleted,
//    "+" inserted); each change run lists deletions before insertions, up to 3
//    kept lines before and after it; two runs at most 6 kept lines apart share a
//    hunk. A line with no trailing newline is written with one, followed by "%".
//    Identical texts are the first line alone.
//
// Speed comes from three plain choices, not from any change of semantics:
//  1. Lines are interned to small integers once, so every comparison in the
//     search is an integer comparison.
//  2. The search keeps one Int32Array V per edit depth (furthest old lines
//     consumed per diagonal), no object per step, no linked-list history.
//  3. The path is rebuilt by walking the stored V arrays back down, using the
//     same deletion-on-tie rule the forward search used.

/** The patch's first word. */
export const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
export const CONTEXT = 3;

const KEEP = '=';
const DELETE = '-';
const INSERT = '+';

/** A text's lines, each with its "\n" (the last one without, when the text does not end in one). */
export function tokenize(text) {
  const parts = text.split('\n');
  const lines = [];
  const last = parts.length - 1;
  for (let i = 0; i < last; i++) lines.push(`${parts[i]}\n`);
  if (parts[last] !== '') lines.push(parts[last]);
  return lines;
}

/** Intern two line arrays into integer ids sharing one table, so equal lines share an id. */
function intern(aLines, bLines) {
  const table = new Map();
  const ids = (lines) => {
    const out = new Int32Array(lines.length);
    for (let i = 0; i < lines.length; i++) {
      const s = lines[i];
      let id = table.get(s);
      if (id === undefined) {
        id = table.size;
        table.set(s, id);
      }
      out[i] = id;
    }
    return out;
  };
  return [ids(aLines), ids(bLines)];
}

// ---------------------------------------------------------------- Myers's search (V arrays)

/**
 * The runs of the edit script of a into b: [{ kind, count }], in order.
 * a, b are Int32Array line ids. The search is the baseline's, restated on
 * furthest-x values: x is old lines consumed, y = x - k. A diagonal holds -1
 * while no path reaches it. Deletion is taken when its x reaches at least the
 * insertion's x (the tie-break); a candidate is void when it would step past
 * either text's end.
 */
function editRuns(a, b) {
  const n = a.length;
  const m = b.length;
  const maxD = n + m;
  const off = maxD; // V index of diagonal 0
  const W = 2 * maxD + 1;
  // snaps[d] holds V after d edits for k in [-d, d], at index k + d.
  const snaps = new Array(maxD + 1);
  // Two V arrays reused across depths: only the diagonals in range are ever
  // written or read, so no per-depth fill is needed.
  let Vprev = new Int32Array(W).fill(-1);
  let Vcur = new Int32Array(W).fill(-1);
  // d = 0: the opening snake.
  let x = 0;
  while (x < n && x < m && a[x] === b[x]) x++;
  Vprev[off] = x;
  snaps[0] = new Int32Array(1);
  snaps[0][0] = x;
  if (x >= n && x >= m) return [];
  let D = -1;
  let kFinal = 0;
  for (let d = 1; d <= maxD; d++) {
    let done = false;
    for (let k = -d; k <= d; k += 2) {
      const km = k + off;
      // Deletion from diagonal k - 1: x would be V[k-1] + 1, void past the old
      // end. Only k > -d has a k - 1 in the previous depth's range.
      let delX = -1;
      if (k > -d) {
        const vDel = Vprev[km - 1];
        if (vDel >= 0 && vDel < n) delX = vDel + 1;
      }
      // Insertion from diagonal k + 1: x stays V[k+1], void past the new end.
      // Only k < d has a k + 1 in the previous depth's range.
      let insX = -1;
      if (k < d) {
        const vIns = Vprev[km + 1];
        if (vIns >= 0 && vIns - k <= m) insX = vIns;
      }
      if (delX < 0 && insX < 0) {
        Vcur[km] = -1;
        continue;
      }
      x = delX >= insX ? delX : insX;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      Vcur[km] = x;
      if (x >= n && y >= m) {
        D = d;
        kFinal = k;
        done = true;
        break;
      }
    }
    const snap = new Int32Array(2 * d + 1);
    snap.set(Vcur.subarray(off - d, off + d + 1));
    snaps[d] = snap;
    if (done) break;
    const tmp = Vprev;
    Vprev = Vcur;
    Vcur = tmp;
  }
  if (D < 0) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Walk the stored V arrays back down. At depth d on diagonal k, the point
  // after the d-th edit's snake is (x, y); the edit itself landed at (xe, ye),
  // where xe is delX or insX by the same rule the forward search used.
  const rev = [];
  let d = D;
  let k = kFinal;
  x = n;
  let y = m;
  while (d > 0) {
    const sPrev = snaps[d - 1];
    const vDel = sPrev[k + d - 2] ?? -1; // V[k-1] at index (k-1) + (d-1)
    const delX = vDel >= 0 && vDel < n ? vDel + 1 : -1;
    const vIns = sPrev[k + d] ?? -1; // V[k+1] at index (k+1) + (d-1)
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

// ---------------------------------------------------------------- the patch

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? `${op}${line}` : `${op}${line}\n%\n`;
}

/** make.fun's own patch of input.old into input.new (the baseline's rule). */
export function diffPatch(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const a = tokenize(input.old);
  const b = tokenize(input.new);
  const n = a.length;
  const m = b.length;
  const [ai, bi] = intern(a, b);
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && ai[prefix] === bi[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && ai[n - 1 - suffix] === bi[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...editRuns(ai.subarray(prefix, n - suffix), bi.subarray(prefix, m - suffix)));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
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

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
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
      for (; at < c.o; at++) out.push(written(KEEP, a[at]));
      for (let i = 0; i < c.dels; i++) out.push(written(DELETE, a[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written(INSERT, b[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written(KEEP, a[at]));
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  return diffPatch(input);
}
