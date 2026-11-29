// BTC scalp race bot: long-only, regime-aware trend/dip scalper on 1-minute
// cbBTC/USDC bars (agent-fun/bars-replay/v1).
//
// Idea, in one paragraph: the 1-minute series is close to a random walk with a
// mild upward drift, and a full-size round trip costs roughly 26-43 bps, so
// frequent full-size trend trading loses money to fees. The bot therefore
// (1) builds its core long position in ten small $100 slices, which cuts the
// price-impact cost of entry roughly tenfold versus one $1,000 buy;
// (2) then mostly holds that core to capture the drift; (3) takes only a few
// small $100 slice round-trips on short pullbacks/rebounds early in the
// window, enough to clear the 20-trade guardrail without churning into fee
// death; and (4) carries a wide 2% trailing stop (price vs the 120-bar high)
// as crash insurance, re-entering on a recovery signal. Everything is
// deterministic: all decisions come from the bars themselves, no clock, no
// randomness, no environment.
//
// Amounts are integer quote units (micro-USDC). Prices are raw integers from
// the bars; returns are computed with BigInt so two runs agree exactly.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const HUNDRED_USDC = 100_000_000n; // 100 USDC in quote units (min buy)
const SLICE_SELL_USDC = 110_000_000n; // slice sold is ~$110 at the close.
// The buy-back that follows spends $100, so the slice must clear $100 of
// proceeds even if the fill open drops several percent; at $102 a 2% dip
// would already strand the cash below the $100 minimum buy and stall the
// trade count, while $110 survives even a ~9% dip.
const DCA_SLICES = 10;
const STOP_BPS = 200; // sell everything if close falls 2% below 120-bar high
const LOOKBACK = 120;
const SCALP_WINDOW = 230; // only scalp/schedule inside the first 230 bars
const SCALP_MAX_LEGS = 12;
const SCHEDULE_FROM = 120; // from here, top trades up to 20 on a schedule
const SCHEDULE_EVERY = 6;
const SLIPPAGE_BPS = 300; // generous cap vs the latest close; 1-min moves
// on the dev window are far smaller, so this almost never binds.

interface Ctx {
  closes: bigint[];
  dcaFilled: number;
  tradesFilled: number;
  scalpLegs: number;
  sliceOut: boolean;
  exited: boolean;
  exitBar: number;
  lastActBar: number;
  lastSchedBar: number;
  pendingKind: Map<string, string>;
  nextId: number;
}

const ctx: Ctx = {
  closes: [],
  dcaFilled: 0,
  tradesFilled: 0,
  scalpLegs: 0,
  sliceOut: false,
  exited: false,
  exitBar: -1,
  lastActBar: -1000,
  lastSchedBar: -1000,
  pendingKind: new Map<string, string>(),
  nextId: 1,
};

function idFor(kind: string): string {
  const id = `${kind}${ctx.nextId}`;
  ctx.nextId += 1;
  ctx.pendingKind.set(id, kind);
  return id;
}

// Basis points of (now - then) / then, truncated toward zero, BigInt-exact.
function retBps(now: bigint, then: bigint): bigint {
  if (then === 0n) return 0n;
  return ((now - then) * 10000n) / then;
}

// Quantity of the symbol worth `notional` quote units at `price` (raw).
function qtyFor(state: BarsState, notional: bigint, price: bigint): bigint {
  const sym = state.symbols.get(SYMBOL);
  if (sym === undefined || price === 0n) return 0n;
  const num = notional * 10n ** BigInt(sym.qty_scale + sym.price_scale);
  const den = price * 10n ** BigInt(state.hello.capital.quote_scale);
  return num / den;
}

function positionQty(state: BarsState): bigint {
  return state.positions.get(SYMBOL)?.qty ?? 0n;
}

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  // 1. Fold in the fills of the orders decided on the previous batch.
  for (const f of batch.fills) {
    if (f.status !== 'filled') continue;
    ctx.tradesFilled += 1;
    const kind = ctx.pendingKind.get(f.client_id);
    if (kind === 'dca') ctx.dcaFilled += 1;
    if (kind === 'sig-out' || kind === 'sig-in') ctx.scalpLegs += 1;
    if (kind === 'sig-out' || kind === 'sch-out') ctx.sliceOut = true;
    if (kind === 'sig-in' || kind === 'sch-in') ctx.sliceOut = false;
  }

  const bar = state.latest.get(SYMBOL);
  if (bar === undefined || state.warmingUp) return [];
  const close = BigInt(bar.c);
  ctx.closes.push(close);
  const seq = state.seq;
  const cash = state.cash;
  const qty = positionQty(state);

  // 2. After a stop-out: re-enter on a recovery, or after 60 bars so the
  // trade count can still reach 20 and the bot is not left in cash.
  if (ctx.exited && qty === 0n) {
    const closes = ctx.closes;
    const n = closes.length;
    const r30 = n >= 31 ? retBps(close, closes[n - 31]) : 0n;
    if (r30 > 25n || seq - ctx.exitBar >= 60) {
      ctx.exited = false;
      ctx.dcaFilled = 0;
      if (cash >= HUNDRED_USDC) {
        return [
          {
            side: 'buy',
            symbol: SYMBOL,
            notional_quote_units: HUNDRED_USDC,
            max_slippage_bps: SLIPPAGE_BPS,
            client_id: idFor('dca'),
          },
        ];
      }
    }
    return [];
  }

  // 3. Build the core position in $100 slices.
  if (ctx.dcaFilled < DCA_SLICES && cash >= HUNDRED_USDC) {
    return [
      {
        side: 'buy',
        symbol: SYMBOL,
        notional_quote_units: HUNDRED_USDC,
        max_slippage_bps: SLIPPAGE_BPS,
        client_id: idFor('dca'),
      },
    ];
  }

  if (qty === 0n) return [];

  // 4. Wide trailing stop: 2% below the highest close of the last 120 bars.
  const closes = ctx.closes;
  let hi = 0n;
  const from = Math.max(0, closes.length - LOOKBACK);
  for (let i = from; i < closes.length; i += 1) {
    if (closes[i] > hi) hi = closes[i];
  }
  if (hi > 0n && close * 10000n < hi * BigInt(10000 - STOP_BPS)) {
    ctx.exited = true;
    ctx.exitBar = seq;
    return [
      {
        side: 'sell',
        symbol: SYMBOL,
        qty,
        max_slippage_bps: SLIPPAGE_BPS,
        client_id: idFor('stop'),
      },
    ];
  }

  // 5. Small slice round-trips early in the window, to clear the 20-trade
  // guardrail cheaply. A slice is ~$100, so one leg costs ~8 cents.
  if (seq < SCALP_WINDOW) {
    const sliceQty = qtyFor(state, SLICE_SELL_USDC, close);
    // Never sell more than half the position in one slice.
    if (sliceQty > 0n && sliceQty * 2n < qty) {
      const n = closes.length;
      const r5 = n >= 6 ? retBps(close, closes[n - 6]) : 0n;
      if (ctx.scalpLegs < SCALP_MAX_LEGS && seq - ctx.lastActBar >= 2) {
        if (!ctx.sliceOut && r5 < -12n) {
          ctx.lastActBar = seq;
          return [
            {
              side: 'sell',
              symbol: SYMBOL,
              qty: sliceQty,
              max_slippage_bps: SLIPPAGE_BPS,
              client_id: idFor('sig-out'),
            },
          ];
        }
        if (ctx.sliceOut && r5 > 8n && cash >= HUNDRED_USDC) {
          ctx.lastActBar = seq;
          return [
            {
              side: 'buy',
              symbol: SYMBOL,
              notional_quote_units: HUNDRED_USDC,
              max_slippage_bps: SLIPPAGE_BPS,
              client_id: idFor('sig-in'),
            },
          ];
        }
      }
      // Schedule fallback: if the signals did not produce enough trades by
      // bar 120, alternate one slice leg every 6 bars until 20 fills.
      if (
        ctx.tradesFilled < 20 &&
        seq >= SCHEDULE_FROM &&
        seq - ctx.lastSchedBar >= SCHEDULE_EVERY
      ) {
        ctx.lastSchedBar = seq;
        if (!ctx.sliceOut) {
          return [
            {
              side: 'sell',
              symbol: SYMBOL,
              qty: sliceQty,
              max_slippage_bps: SLIPPAGE_BPS,
              client_id: idFor('sch-out'),
            },
          ];
        }
        if (cash >= HUNDRED_USDC) {
          return [
            {
              side: 'buy',
              symbol: SYMBOL,
              notional_quote_units: HUNDRED_USDC,
              max_slippage_bps: SLIPPAGE_BPS,
              client_id: idFor('sch-in'),
            },
          ];
        }
      }
    }
  }

  return [];
}

await runBars({ onBatch });
