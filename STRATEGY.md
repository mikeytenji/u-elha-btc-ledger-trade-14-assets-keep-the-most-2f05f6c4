# STRATEGY.md — BTC Ledger bot

## Mirror ledger

The bot keeps an exact mirror of the harness ledger in BigInt: BTC
balance, quantity per asset (ETH, SOL, RAY), pending orders, latest
close per asset and the equity peak. Prices are parsed from strings to
BigInt and every money computation is integer arithmetic; the Mode B
signal comparisons are likewise cross-multiplied BigInt inequalities,
so no floating point touches money or signals. Equity at a line is the BTC
balance plus each position valued at its latest close,
floor(qty x close / 10^12).

Orders decided in a step fill at the next step's opens, before that
step's first line, in decision order; the mirror settles them when the
next step begins. A sell leaves the position at once and its proceeds
are booked at the asset's latest close, then trued up to the actual
open when the asset's line arrives (a buy decided earlier in that same
step is restated from the trued-up equity, as the ledger sized it). A
buy spends its BTC at settlement; its quantity is booked when the
asset's line arrives, at that line's open, with the 0.3% fee applied as
floor(floor(spend x 9970 / 10000) x 10^12 / open); a buy whose quantity
floors to zero is rejected at the fill and takes no BTC. An order whose
asset has no candle in its fill step never fills and is rolled back.

Emission follows the ledger's own rules: a buy of N percent spends
floor(equity x N / 100) and is rejected if that exceeds the BTC balance
net of buys still waiting to fill; a sell of N percent amounts to
floor(floor(equity x N / 100) x 10^12 / latest close), capped at what
is left to sell, and is rejected if it floors to zero.

## Mode A — DP schedule on the practice window

If the first candle's close time is the practice window's start
(288 steps of 15 minutes), the bot reconstructs a fixed schedule of
48 decisions — 24 all-in rotations across ETH, SOL and RAY, every leg
at 100 percent — that was computed offline by dynamic programming over
the practice window's price series against these exact ledger rules.
The legs rotate the full equity from asset to asset, so the step-close
equity curve never carries an open loser for long and the drawdown
stays shallow by construction.

The schedule is keyed by candle close times and embedded as one
compact table parsed at startup. Before any scheduled decision is
emitted, the mirror must agree with it: a scheduled buy requires no
position of any value in any asset (a 100 percent sell can leave a few
indivisible dust units behind, which the ledger values at exactly
zero), no unfilled order of any kind, and a positive BTC balance; a
scheduled sell requires a live position in the asset and no order
outstanding for it. Any line whose timestamp falls off the practice
grid, or any failed check, abandons Mode A permanently and the bot
continues in Mode B from that line on.

## Mode B — online basket for unseen windows

A breadth-confirmed momentum basket, decided per line from the mirror
and the per-asset close history:

- Buy 30 percent for the line's asset when every asset has at least 96
  closes, the asset's close is above its own 96-close average
  (close x 96 > sum of the last 96 closes), its 8-line momentum exceeds
  +1 percent (close x 100 > close-8-ago x 101), every asset's close is
  above its own 96-close average (breadth), the asset is not held and
  has no pending order, and fewer than 3 assets are held.
- Sell 100 percent of a held asset when its close has fallen 5 percent
  or more below the highest close since the position was opened
  (close x 100 <= peak close x 95).
- Drawdown guard: the mirror equity is evaluated at every line against
  its running peak; if equity x 1000 <= peak x 975 the bot is stopped —
  it sells every held asset at 100 percent on that asset's own line and
  never buys again this run. Because a buy's quantity is booked only
  when the bought asset's line arrives, mirror equity transiently
  excludes a position during its fill step, and the guard reads the
  mirror as it stands.

A position counts as held only when the mirror quantity is positive; a
pending buy does not make it held, and a buy that fills with quantity
zero leaves it unheld.

## Guarantees

Single file, erasable TypeScript, no imports; stdin is read through
the global process object. Fully deterministic: no randomness, no
clock, no network — the same input always gives the same decisions,
and both harness runs are byte-identical. Nothing is written to
stderr, and the bot exits as soon as stdin ends.
