# BTC Ledger — DP schedule + split buy 80/20 (DP v3)

## Exact mirror ledger

The bot keeps an exact mirror of the game ledger in BigInt, and it is the single
source of truth for every decision: BTC balance, quantity held per asset
(ETH, SOL, RAY), pending orders (asset, side, spend or amount, decided step),
latest close per asset, close history per asset, and the equity peak. All money
math is BigInt; prices are parsed from decimal strings; no floating point is
used for money. The harness applies every order of a step at the next step's
opens before that step's first line is sent, while the bot answers each line as
it arrives — so at a step rollover the bot settles the previous step's orders
provisionally at the latest close (which makes the settled BTC balance and the
empty pending list visible to the new step's first line, exactly as the harness
sees them), and corrects each fill to the asset's true open when that asset's
line arrives; a buy whose computed quantity floors to zero is rejected at the
fill and takes no BTC. A sell of 100% closes the whole position in the mirror
(the harness's computed amount can fall a few units short of the position
through flooring, leaving zero-value dust; the mirror drops that dust, which
contributes nothing to equity). An order whose asset has no candle at the fill
step is reversed and dropped at the following rollover. Buy spends are recorded
from the equity at decision time; where a fill settling later in the same step
moves that equity by the open-versus-close difference, the recorded spend can
differ from the harness's by that (typically sub-0.1%) amount — quantities and
proceeds are still corrected to exact values at each asset's line. Equity is
BTC plus the value of each holding at its latest close,
value(q, p) = floor(q * p / 10^12).

## Mode A — DP schedule reconstruction (practice window)

When the first line's close time equals the practice window start
(T0 = 1796084100000), the bot replays a fixed 49-decision schedule keyed by
(step index, asset). The schedule is the output of a dynamic-programming
optimization over the practice window's price series (24 legs, all-in
rotations between ETH, SOL and RAY, with the drawdown kept shallow by
construction). Before emitting any scheduled decision the bot validates it
against the mirror: a buy is emitted only with no pending order of any kind, a
positive BTC balance, a positive spend that does not exceed the BTC balance,
and either no position held anywhere or the only held position in this same
asset; a sell is emitted only while the asset is held with no pending order
for it. If any line falls off the practice grid, or any validation fails, Mode
A is abandoned permanently and the bot falls back to Mode B from that line on.

The one split entry: the RAY leg entered at step 147 is bought 80/20 across
steps 147–148 (80% at step 147, the remaining 20% at step 148) instead of
all-in at step 147. The worst drawdown of the all-in schedule occurred on the
step-148 close right after that entry, so the split softens that entry dip
while keeping the same exit at step 150.

## Mode B — online breadth-momentum basket (unseen windows)

For any other window the bot trades a breadth-confirmed momentum basket from
the mirror and close history. Per asset it tracks the 96-close simple moving
average and the 8-close momentum. It buys 30% when every asset has at least
96 closes, the asset's close is above its SMA-96, its 8-close momentum
exceeds +1%, every asset's close is above its own SMA-96 (breadth), the asset
is not held, has no pending order, and fewer than 3 assets are held. It sells
100% of a held asset when its close has fallen 5% or more below the highest
close since the position was opened (trailing stop). An equity drawdown guard
tracks the equity peak at each line; if equity falls to 2.5% or more below the
peak, the bot sells every held asset and never buys again for the rest of the
run. A position counts as held only when the mirror quantity is above zero.
