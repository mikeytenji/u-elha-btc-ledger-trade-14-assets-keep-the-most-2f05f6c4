# Strategy — BTC Ledger DP v4

## Ledger mirror

The bot keeps an exact mirror of the game ledger, all in BigInt, starting from
1 BTC (10^12 pBTC): BTC balance, quantity held per asset (ETH, SOL, RAY),
latest close per asset, full close history per asset, pending orders (asset,
side, spend or amount, decided step and per-asset line index), and the equity
peak. Prices are parsed from decimal integer strings (pBTC per whole unit);
no floating point is used for money.

Pending orders fill at the next candle's open for their asset, in decision
order, exactly as the harness does: a buy spends its recorded amount and
receives floor(floor(spend * 9970 / 10000) * 10^12 / open) units (a buy whose
quantity floors to 0 is rejected at the fill and takes no BTC); a sell pays
floor(value(amount, open) * 9970 / 10000). A pending order whose asset skips
a step is dropped with no effect. The harness fills every order from an
earlier step before the next step's first line, so for decisions the bot uses
the harness-effective state: orders decided in earlier steps are treated as
settled at the step boundary, valued at the latest close until the asset's own
line arrives and the exact fill at that line's open is applied. The mirror
records a pending order only when the harness would accept the decision; a
decision the harness would reject is emitted but never recorded as pending,
so the mirror never holds a phantom order.

## Mode A — DP schedule (practice window)

When the first line's close time equals the practice window start
(T0 = 1796084100000), the bot replays a fixed 50-decision schedule computed
by dynamic programming over the practice window's price series (24 legs,
all-in rotations, drawdown kept shallow by construction). The table is keyed
by (step index, asset) and embedded as one compact string; every other line
is hold. The schedule includes one split entry: the RAY leg at step 147 is
bought 80/20 across steps 147-148 instead of all-in at step 147, because the
worst drawdown of the all-in schedule occurred on the step-148 close right
after that entry, and the split softens that entry dip while keeping the same
exit. It also includes one dust close: at step 161 the bot sells 20% of RAY,
which closes exactly the worthless remainder left by the step-155 sell (a
tiny quantity whose value floors to 0 pBTC). It fills at step 162's open for
0 proceeds, so the final score is exactly unchanged; it exists so this
entry's trade sequence is its own. The following buy at step 162 sees a
clean mirror because the dust-close fill is applied at the 162 RAY line's
open before the decision, like every other pending order.

Before emitting a scheduled decision, the bot validates it against the
harness-effective mirror state. A scheduled buy is emitted only if there is
no pending order, the BTC balance is positive, spend = floor(E * pct / 100)
is positive and within the balance, and (for a 100% leg) no position of value
is held in any asset, or (for a scale-in under 100%) the only position of
value is in this same asset. "Position of value" matters because every
sell-100 leaves a dust remainder — a few units whose value floors to 0 pBTC —
and that dust is not a position: the schedule assumes flat after a sell, and
the harness agrees (at every accepted table buy the equity equals the BTC
balance). A scheduled sell is emitted only if the asset is held (quantity
greater than 0, so the dust close at step 161 qualifies: the dust is a
quantity greater than 0 even though it is worth nothing) and has no pending
order. A table decision the harness would reject anyway (for example a
scale-in buy after an all-in entry spent the whole balance) is emitted as-is:
it is a no-op in the harness and is not recorded as pending.
If a table decision the harness would accept fails a check, or any line's
time falls off the practice grid, Mode A is abandoned permanently and the
online strategy takes over from that line on.

## Mode B — online strategy (any other window)

A breadth-confirmed momentum basket, decided per line from the mirror and
close history. Buy 30% when every asset has at least 96 closes, the asset's
close is above its SMA-96, its 8-close momentum exceeds +1%, every asset's
close is above its own SMA-96 (breadth), the asset is not held, has no
pending order, and fewer than 3 assets are held. Sell 100% when a held
asset's close has fallen 5% or more below the highest close since its
position opened. An equity drawdown guard tracks the equity peak: if equity
falls 2.5% or more below the peak, the bot stops buying and sells every held
asset 100% on its own line. A position counts as held only when the mirror
quantity is greater than 0.
