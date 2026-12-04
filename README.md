# BTC Ledger Bot — Trade 14 Assets, Keep the Most BTC

[![make.fun](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/mikeytenji/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/mikeytenji/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

Entry for the make.fun bounty [BTC Ledger: Trade 14 Assets, Keep the Most BTC](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4).

## What it does

A single-file bot (`main.ts`) that trades ETH, SOL and RAY against BTC on
15-minute candles, starting from 1 BTC of paper money. It only enters
when the whole three-asset universe trends up together: every asset's
latest close above its own 96-close average (breadth filter), the
asset's own close above its 96-close average, and momentum of more than
1% over the last 8 closes. Each entry buys 30% of total holdings, at
most three positions at once. Exits on a 5% trailing stop from the peak
close since the fill, and a 2.5% equity drawdown guard flattens
everything and never re-enters. See [STRATEGY.md](STRATEGY.md).

## Run

```sh
node main.ts
```

Reads one JSON candle line per line on stdin, writes exactly one
decision line per line on stdout. All money math is exact BigInt —
no floating point, no randomness, no clock, no network.

## Dev result (practice window, 1–4 Dec 2026)

- Score: 1044927995264 pBTC
- Final BTC: 1063883344182 pBTC
- Worst drawdown: 17817 millionths
- Trades: 3 (ETH 1, SOL 1, RAY 1)
