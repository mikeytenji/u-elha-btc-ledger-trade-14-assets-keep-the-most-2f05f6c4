# STRATEGY.md — BTC Ledger bot

## Idea

Trade ETH, SOL and RAY against BTC on 15-minute candles, only when the
whole three-asset universe is trending up together. Buy a fixed 30% of
total holdings per entry, hold at most three positions, exit on a 5%
trailing stop from the peak close since the fill, and flatten everything
forever if estimated equity falls more than 2.5% below its peak.

## Entry (all conditions must hold)

- The asset has at least 96 closes.
- Breadth: every one of ETH, SOL and RAY has at least 96 closes and its
  latest close is above its own 96-close simple moving average
  (latest close x 96 > sum of last 96 closes).
- The asset's own close is above its own 96-close average.
- Momentum: the asset's close is more than 1% above its close 8 closes
  ago: (close - close8) x 100 > close8 x 1.
- Fewer than 3 assets are currently held.

On entry the bot buys 30% of total holdings. An asset may be re-bought
after a sale if all conditions hold again; there is no cooldown.

## Exit

- Trailing stop: while held, track the peak close since the fill. If the
  close falls more than 5% below that peak (close x 100 < peak x 95),
  sell 100%.
- Drawdown guard: track estimated equity (BTC balance + held positions
  valued at their latest closes) and its running peak. If equity falls
  more than 2.5% below its peak (E x 1000 < peak x 975), sell 100% of
  anything held and never enter again.

## Fills and accounting

Orders fill at the next candle's open with a 0.3% fee. The bot mirrors
that in its own ledger estimate (used only for the drawdown guard):
a buy spends floor(equity at decision x 30 / 100) and buys
floor(floor(spend x 9970 / 10000) x 10^12 / open) units; a sell of 100%
returns floor(floor(quantity x open / 10^12) x 9970 / 10000) pBTC.
An order whose asset has no candle at the next step is rejected and the
holding is unchanged.

## Guarantees

All money math is exact BigInt; no floating point anywhere. No
randomness, no clock, no network, no environment dependence: the same
input always gives the same decisions. Nothing is written to stderr.
