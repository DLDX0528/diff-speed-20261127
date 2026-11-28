# diff-speed v8 (WASM)

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/DLDX0528/diff-speed-20261127/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/DLDX0528/diff-speed-20261127/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

The v4 Myers algorithm, ported to Rust and compiled to WebAssembly
(wasm32-unknown-unknown). Output is byte-identical to makefun-diff 1.0.0
(and to the v4 pure-JS entry) on every input.

- `solve.js`: ES module. The WASM module (~65 KB) is embedded as base64
  and instantiated synchronously once at load (Liftoff); `run(input)` stays
  synchronous. Texts cross the boundary as UTF-8 bytes.
- `main.ts`: the driver (same as v4): reads `/input/cases.json`, answers
  each case with `run`, writes `/output/answers.json`.

## Changes vs v7 (practice round: ~115 ms vs ~130 ms, ~1.12x)

- **Hash-table interning** replaces the radix-sort + sweep intern.
  One sequential pass over the middle spans: hash each span, probe an
  open-addressing table (load factor <= 1/2), byte-compare against the
  stored representative on a hash hit, assign the representative's id or
  a fresh one. No sort, no sweep, no random id writes beyond the probes.
  Id values differ from v7 (assigned in line order, not hash order) —
  only equality of ids matters to the search, so output is unchanged.
- **Radix sort** (kept in the module, used only by the profiling
  exports) and the old sort+sweep path are no longer on the hot path.
- **SIMD newline scan**: line spans are found with `i8x16` (16 bytes per
  step) instead of the 8-byte SWAR scan; line end still includes the
  `'\n'` (or the text length for the last line), exactly as before.
- **JS wrapper**: `TextEncoder.encodeInto` writes straight into WASM
  memory (no intermediate `Uint8Array`, no extra copy); allocation bound
  `(old.length + new.length) * 3 + 16` (UTF-8 is at most 3 bytes per
  UTF-16 unit, so this is safe).

## Algorithm notes (same as v4/v7)

- Lines are spans into the text; only the middle part (after prefix/suffix
  trim) is interned.
- The Myers search stores each depth's V at half density and reuses one
  flat snapshot buffer across calls.
- Void diagonals use the sentinel -2 (not 2^31-1), so the selection
  formulas need no void checks: `delX = vDel + 1` is -1 for a void vDel,
  and a void vIns survives as -2 or -1, both below any valid x, so `max()`
  filters it. This is what makes the SIMD selection branchless.
- The interior diagonals of each depth are vectorised 4 lanes at a time
  with SIMD128 (`i32x4`); snakes (almost always length 0) and the done
  check stay scalar per lane. A single bitmask per 4-lane group tells
  whether all four lanes are valid, skipping the per-lane void check.
- Snakes are sentinel-terminated: the id arrays carry one extra entry
  each (`u32::MAX` on the old side, `u32::MAX - 1` on the new side), so
  the equality compare itself stops the snake exactly where the bounded
  loop stopped — no per-iteration bounds check, no per-lane limit.
  The two sentinels differ, so the snake also stops at the done corner
  (n, m) instead of running off the end.
- Deletion wins ties, no edge pruning, snakes run fully. The done check
  runs only on the diagonal `k == n - m` (the only diagonal that can
  reach (n, m)).
