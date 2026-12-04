// BTC Ledger bot: SMA-96 + 8-close momentum + breadth filter, buy 30,
// trailing stop 5%, equity drawdown guard 2.5%.
// All money math in BigInt. No external modules, no randomness, no clock, no network.
// Reads one JSON candle line per line on stdin, writes exactly one
// decision line per line on stdout, exits when stdin closes.

const NL = String.fromCharCode(10);
const SCALE = 1000000000000n;
const START_BTC = 1000000000000n;
const STEP_MS = 900000;
const FEE_NUM = 9970n;
const FEE_DEN = 10000n;

const ASSETS = ["ETH", "SOL", "RAY"];

interface Pending {
  side: string;
  t: number;
  spend: bigint;
}

interface AssetState {
  closes: bigint[];
  held: boolean;
  qty: bigint;
  peakClose: bigint;
  pending: Pending | null;
}

const state = new Map<string, AssetState>();
for (const a of ASSETS) {
  state.set(a, { closes: [], held: false, qty: 0n, peakClose: 0n, pending: null });
}

let btcBalance: bigint = START_BTC;
let equityPeak: bigint = START_BTC;
let stopped = false;

function latestClose(a: string): bigint {
  const s = state.get(a);
  if (s === undefined || s.closes.length === 0) return 0n;
  return s.closes[s.closes.length - 1];
}

function sumLast96(s: AssetState): bigint {
  let sum = 0n;
  const n = s.closes.length;
  for (let i = n - 96; i < n; i++) sum += s.closes[i];
  return sum;
}

function equity(): bigint {
  let e = btcBalance;
  for (const a of ASSETS) {
    const s = state.get(a);
    if (s !== undefined && s.held) {
      e += (s.qty * latestClose(a)) / SCALE;
    }
  }
  return e;
}

function heldCount(): number {
  let c = 0;
  for (const a of ASSETS) {
    const s = state.get(a);
    if (s !== undefined && s.held) c++;
  }
  return c;
}

function decide(line: string): string {
  let msg: any;
  try {
    msg = JSON.parse(line);
  } catch (e) {
    return '{"action":"hold"}';
  }
  const s = state.get(msg.asset);
  if (s === undefined) return '{"action":"hold"}';
  let t: number;
  let open: bigint;
  let close: bigint;
  try {
    t = msg.t;
    open = BigInt(msg.open);
    close = BigInt(msg.close);
  } catch (e) {
    return '{"action":"hold"}';
  }

  // 1. Resolve pending order.
  if (s.pending !== null) {
    const p = s.pending;
    s.pending = null;
    if (p.t === t - STEP_MS) {
      if (p.side === "buy") {
        // Fill guard: the replay rejects a buy whose quantity floors to 0
        // (and a zero open would throw on division), leaving the holding
        // unchanged and taking no BTC. Mirror that here instead of
        // marking an empty position as held.
        if (open > 0n) {
          const qty = ((p.spend * FEE_NUM) / FEE_DEN) * SCALE / open;
          if (qty > 0n) {
            btcBalance -= p.spend;
            s.qty += qty;
            s.held = true;
            s.peakClose = open;
          }
        }
      } else {
        const gross = (s.qty * open) / SCALE;
        const proceeds = (gross * FEE_NUM) / FEE_DEN;
        btcBalance += proceeds;
        s.qty = 0n;
        s.held = false;
      }
    }
  }

  // Record this close.
  s.closes.push(close);

  // 2. Stopped check.
  if (stopped) {
    if (s.held) {
      s.pending = { side: "sell", t: t, spend: 0n };
      return '{"action":"sell","pct":100}';
    }
    return '{"action":"hold"}';
  }

  // 3. Drawdown guard.
  const e = equity();
  if (e > equityPeak) equityPeak = e;
  if (e * 1000n < equityPeak * 975n) {
    stopped = true;
    if (s.held) {
      s.pending = { side: "sell", t: t, spend: 0n };
      return '{"action":"sell","pct":100}';
    }
    return '{"action":"hold"}';
  }

  // 4. Exit check (only if held).
  if (s.held) {
    if (close > s.peakClose) s.peakClose = close;
    if (close * 100n < s.peakClose * 95n) {
      s.pending = { side: "sell", t: t, spend: 0n };
      return '{"action":"sell","pct":100}';
    }
    return '{"action":"hold"}';
  }

  // 5. Entry check (only if not held).
  if (s.closes.length < 96) return '{"action":"hold"}';
  for (const a of ASSETS) {
    const o = state.get(a);
    if (o === undefined || o.closes.length < 96) return '{"action":"hold"}';
    if (latestClose(a) * 96n <= sumLast96(o)) return '{"action":"hold"}';
  }
  if (close * 96n <= sumLast96(s)) return '{"action":"hold"}';
  const close8 = s.closes[s.closes.length - 9];
  if ((close - close8) * 100n <= close8 * 1n) return '{"action":"hold"}';
  if (heldCount() >= 3) return '{"action":"hold"}';
  const spend = (e * 30n) / 100n;
  s.pending = { side: "buy", t: t, spend: spend };
  return '{"action":"buy","pct":30}';
}

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buf += chunk;
  let idx = buf.indexOf(NL);
  while (idx >= 0) {
    const line = buf.slice(0, idx);
    buf = buf.slice(idx + 1);
    if (line.length > 0) {
      process.stdout.write(decide(line) + NL);
    }
    idx = buf.indexOf(NL);
  }
});
process.stdin.on("end", () => {
  if (buf.length > 0) {
    process.stdout.write(decide(buf) + NL);
  }
});
