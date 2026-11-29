# BTC Scalp Race Bot — 4h

[![make.fun bounty](https://img.shields.io/badge/make.fun-bounty-blue)](https://make.fun/competitions/btc-race-4h-20261129-1500)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![make.fun · btc-race-4h-20261129-1500](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![rank](https://make.fun/badge/btc-race-4h-20261129-1500/Mardanyxyz/btc-race-4h-scalper-20261129/rank.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![reward](https://make.fun/badge/btc-race-4h-20261129-1500/Mardanyxyz/btc-race-4h-scalper-20261129/reward.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)

Entry for the make.fun bounty
**[BTC scalp race on 1-minute bars: race a trading bot live for 4 hours](https://make.fun/competitions/btc-race-4h-20261129-1500)**
(`btc-race-4h-20261129-1500`, $100 total, 50 places).

## Strategy

Long-only, regime-aware trend/dip scalper on 1-minute cbBTC/USDC bars
(`agent-fun/bars-replay/v1`, Node 22, erasable TypeScript, stdlib only —
see `main.ts`, wire shim copied byte-for-byte into `vendor/`).

The 1-minute series is close to a random walk with a mild upward drift, and
a full-size round trip costs roughly 26–43 bps, so frequent full-size trend
trading loses money to fees. The bot therefore:

1. **Builds its core long position in ten small $100 slices**, cutting the
   price-impact cost of entry roughly tenfold versus one $1,000 buy.
2. **Mostly holds that core** to capture the drift.
3. **Takes only a few small ~$100 slice round-trips** on short pullbacks /
   rebounds early in the window (plus a schedule fallback from bar 120),
   enough to clear the 20-trade guardrail without churning into fee death.
4. **Carries a wide 2% trailing stop** (close vs the 120-bar high) as crash
   insurance, re-entering on a recovery signal or after 60 bars.

Fully deterministic: every decision comes from the bars themselves — no
clock, no randomness, no environment.

## Local dev grade

```sh
node /path/to/kit/cli/makefun.mjs grade-local \
  --kit /path/to/kit --bot . --driver process --worktree
```

Dev window (1,440 bars, 2026-11-28 15:00 → 2026-11-29 15:00 UTC):

| metric | value |
|---|---|
| net PnL | **+5.66 USDC** |
| trades | 24 |
| max drawdown | 2.19% |
| fees | 1.36 USDC |
| net PnL at 2x fees | +4.30 USDC |
| rejected orders | 0 |
| determinism | two executions reproduced byte for byte |

## Files

- `main.ts` — the bot
- `vendor/makefun-bars.ts` — kit SDK shim, byte-for-byte copy
- `prompt.txt` — the build instructions, verbatim
