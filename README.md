# diff-speed v9 (WASM)

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/DLDX0528/diff-speed-20261127/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/DLDX0528/diff-speed-20261127/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

The v4 Myers algorithm, ported to Rust and compiled to WebAssembly
(wasm32-unknown-unknown). Output is byte-identical to makefun-diff 1.0.0
(and to the v4 pure-JS entry) on every input.

- `solve.js`: ES module. The WASM module (~64 KB) is embedded as base64
  and instantiated synchronously once at load (Liftoff); `run(input)` stays
  synchronous. Texts cross the boundary as UTF-8 bytes.
- `main.ts`: the driver (same as v4): reads `/input/cases.json`, answers
  each case with `run`, writes `/output/answers.json`.

## Build

```sh
RUSTFLAGS="-C target-feature=+simd128" cargo build --release --target wasm32-unknown-unknown
```

The `+simd128` flag is load-bearing: without it the `core::arch::wasm32`
SIMD intrinsics are emitted as real function calls instead of being
inlined to raw instructions, and the entry runs ~2x slower. (Found the
hard way: a rebuild without the flag measured 2.01x slower than v8
although the source was identical.)

## Changes vs v8 (practice round: ~109 ms vs v8 ~116 ms, ~1.07x)

All ratios are alternating A/B, same window, min of 6 rounds per case,
practice set (4 cases, ~21–32K middle lines each, D ≈ 3500–4000),
SIMD builds throughout.

- **Two-pass depth loop (1.02x)**: each depth level is now processed in
  two passes. Pass 1 does the pure SIMD selection for all diagonals
  (one `v128_store` per 4-lane group, no scalar interleaving, no
  per-lane extracts, no done check). Pass 2 runs the snakes and the done
  check over the whole level. Splitting the vector selection from the
  scalar snake work lets the SIMD pipeline run uninterrupted.
- **Cheap intern hash (1.03x)**: the intern table hash is now
  first-8-bytes ^ last-8-bytes ^ length instead of the serial FxHash
  chain. The hash is only a filter — every hit is still confirmed by a
  byte compare — so this cannot change output, only speed.
- **Packed intern table (1.03x)**: the hash table stores one packed u64
  per slot, `(hash32 << 32) | span idx` (`u64::MAX` = empty), instead of
  two parallel arrays (hash + idx). Each probe touches one cache line
  instead of two; the 32-bit hash is folded from the 64-bit one and a
  hit is still confirmed by a byte compare.

## Algorithm notes (same as v4/v7/v8)

- Lines are spans into the text; only the middle part (after prefix/suffix
  trim) is interned.
- The Myers search stores each depth's V at half density and reuses one
  flat snapshot buffer across calls.
- Void diagonals use the sentinel -2 (not 2^31-1), so the selection
  formulas need no void checks: `delX = vDel + 1` is -1 for a void vDel,
  and a void vIns survives as -2 or -1, both below any valid x, so `max()`
  filters it. This is what makes the SIMD selection branchless.
- The interior diagonals of each depth are vectorised 4 lanes at a time
  with SIMD128 (`i32x4`); snakes (almost always length 0 — the practice
  cases average ~0.004 steps per snake) and the done check stay scalar.
- Snakes are sentinel-terminated: the id arrays carry one extra entry
  each (`u32::MAX` on the old side, `u32::MAX - 1` on the new side), so
  the equality compare itself stops the snake exactly where the bounded
  loop stopped — no per-iteration bounds check, no per-lane limit.
  The two sentinels differ, so the snake also stops at the done corner
  (n, m) instead of running off the end.
- Deletion wins ties, no edge pruning, snakes run fully. The done check
  runs only on the diagonal `k == n - m` (the only diagonal that can
  reach (n, m)).
