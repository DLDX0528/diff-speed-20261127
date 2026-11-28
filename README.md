# diff-speed v7 (WASM)

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/DLDX0528/diff-speed-20261127/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/DLDX0528/diff-speed-20261127/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

The v4 Myers algorithm, ported to Rust and compiled to WebAssembly
(wasm32-unknown-unknown). Output is byte-identical to makefun-diff 1.0.0
(and to the v4 pure-JS entry) on every input.

- `solve.js`: ES module. The WASM module (~37 KB) is embedded as base64
  and instantiated synchronously once at load (Liftoff); `run(input)` stays
  synchronous. Texts cross the boundary as UTF-8 bytes.
- `main.ts`: the driver (same as v4): reads `/input/cases.json`, answers
  each case with `run`, writes `/output/answers.json`.

Algorithm notes (same as v4, plus the WASM changes):

- Lines are spans into the text; only the middle part (after prefix/suffix
  trim) is interned. Interning sorts all line spans once by hash, then
  sweeps equal-hash groups and compares bytes within a group.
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
- Deletion wins ties, no edge pruning, snakes run fully.
