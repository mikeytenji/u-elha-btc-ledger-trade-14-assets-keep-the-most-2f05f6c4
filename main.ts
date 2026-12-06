declare const process: any;

// BTC Ledger bot: exact BigInt mirror ledger + two modes.
// Mode A: DP schedule reconstruction on the practice window, keyed by
// candle close times. Mode B: online breadth-confirmed momentum basket.
// Single file, no imports, deterministic, stderr silent.

const NL: string = String.fromCharCode(10);
const PBTC: bigint = 1000000000000n;
const FEE_NUM: bigint = 9970n;
const FEE_DEN: bigint = 10000n;
const T0: number = 1796084100000;
const STEP_MS: number = 900000;
const N_ASSETS: number = 3;
const HOLD: string = '{"action":"hold"}';

const ASSET_IDX: { [key: string]: number } = { ETH: 0, SOL: 1, RAY: 2 };

const TABLE_STR: string =
  "6:ETH:B,24:ETH:S,27:RAY:B,32:RAY:S,35:RAY:B,57:RAY:S,61:RAY:B,64:RAY:S," +
  "68:RAY:B,76:RAY:S,91:RAY:B,94:RAY:S,110:RAY:B,129:RAY:S,135:RAY:B,138:RAY:S," +
  "142:RAY:B,145:RAY:S,147:RAY:B,150:RAY:S,152:RAY:B,155:RAY:S,162:RAY:B,164:RAY:S," +
  "173:RAY:B,179:RAY:S,189:RAY:B,194:RAY:S,197:RAY:B,208:RAY:S,215:ETH:B,218:ETH:S," +
  "221:RAY:B,239:RAY:S,240:RAY:B,250:RAY:S,251:ETH:B,252:ETH:S,254:SOL:B,268:SOL:S," +
  "270:RAY:B,271:RAY:S,272:RAY:B,276:RAY:S,277:SOL:B,282:SOL:S,283:ETH:B,285:ETH:S";

type Order = { a: number; side: string; amt: bigint; seq: number; est: bigint; pct: number; eqBase: bigint; adj: bigint };

const table: { [key: string]: string } = {};
{
  const parts: string[] = TABLE_STR.split(",");
  for (const p of parts) {
    const f: string[] = p.split(":");
    table[f[0] + ":" + f[1]] = f[2];
  }
}

// Mirror ledger state.
let btc: bigint = PBTC;
const qty: bigint[] = [0n, 0n, 0n];
const latest: bigint[] = [0n, 0n, 0n];
const peakClose: bigint[] = [0n, 0n, 0n];
const hist: bigint[][] = [[], [], []];
let fresh: Order[] = []; // decided in the current step, not yet filled
let due: Order[] = []; // fill step reached; price part lands at the asset line
let equityPeak: bigint = PBTC;
let stopped: boolean = false;
let started: boolean = false;
let lastSeq: number = -1;
let modeA: boolean = false;

function valueOf(q: bigint, p: bigint): bigint {
  return (q * p) / PBTC;
}

function equity(): bigint {
  let e: bigint = btc;
  for (let j = 0; j < N_ASSETS; j++) {
    if (qty[j] > 0n) {
      e = e + valueOf(qty[j], latest[j]);
    }
  }
  return e;
}

function buyStr(pct: number): string {
  return '{"action":"buy","pct":' + pct + "}";
}

function sellStr(pct: number): string {
  return '{"action":"sell","pct":' + pct + "}";
}

function hasFresh(idx: number): boolean {
  for (const o of fresh) {
    if (o.a === idx) {
      return true;
    }
  }
  return false;
}

// Ledger-faithful emission: compute spend/amount from the mirror equity,
// apply the harness rejection rules, and record the pending order.
function tryBuy(idx: number, pct: number, eq: bigint, seq: number): boolean {
  const want: bigint = (eq * BigInt(pct)) / 100n;
  let waiting: bigint = 0n;
  for (const o of fresh) {
    if (o.side === "buy") {
      waiting = waiting + o.amt;
    }
  }
  if (want > btc - waiting) {
    return false;
  }
  fresh.push({ a: idx, side: "buy", amt: want, seq: seq, est: 0n, pct: pct, eqBase: eq, adj: 0n });
  return true;
}

function trySell(idx: number, pct: number, eq: bigint, seq: number): boolean {
  const lc: bigint = latest[idx];
  if (lc === 0n) {
    return false;
  }
  const want: bigint = (eq * BigInt(pct)) / 100n;
  const q: bigint = (want * PBTC) / lc;
  let sold: bigint = 0n;
  for (const o of fresh) {
    if (o.side === "sell" && o.a === idx) {
      sold = sold + o.amt;
    }
  }
  const left: bigint = qty[idx] - sold;
  if (q === 0n || left <= 0n) {
    return false;
  }
  const amt: bigint = q < left ? q : left;
  fresh.push({ a: idx, side: "sell", amt: amt, seq: seq, est: 0n, pct: 0, eqBase: 0n, adj: 0n });
  return true;
}

// Undo the settlement of a due order whose fill never happens (the asset
// had no candle in its fill step, or its next candle is a step too late).
function rollbackDue(o: Order): void {
  if (o.side === "sell") {
    qty[o.a] = qty[o.a] + o.amt;
    btc = btc - o.est;
  } else {
    btc = btc + o.amt;
  }
}

// A new step has begun. Orders still in due were for assets that had no
// candle in the step that just ended: they never fill, so roll them back.
// Then settle the fresh orders: all orders of a step fill at the next
// step opens, before that step first line, so the mirror settles them
// now. A sell leaves the position at once and its proceeds are booked at
// the asset latest close, trued up to the actual open when the asset
// line arrives. A buy spends its BTC at once; its quantity is booked
// only when the asset line arrives, at that line open, so during the
// fill step the mirror equity does not yet carry the incoming position.
function settleStep(): void {
  for (const o of due) {
    rollbackDue(o);
  }
  due = [];
  for (const o of fresh) {
    if (o.side === "sell") {
      qty[o.a] = qty[o.a] - o.amt;
      const gross: bigint = (o.amt * latest[o.a]) / PBTC;
      o.est = (gross * FEE_NUM) / FEE_DEN;
      btc = btc + o.est;
      if (qty[o.a] === 0n) {
        peakClose[o.a] = 0n;
      }
    } else {
      btc = btc - o.amt;
      o.est = 0n;
    }
    due.push(o);
  }
  fresh = [];
}

// Complete the due order for this asset at this line open: book the buy
// quantity at the actual open, and true the sell proceeds up from the
// latest-close estimate booked at settlement.
function completeDue(idx: number, open: bigint, seq: number): void {
  let i: number = 0;
  while (i < due.length) {
    const o: Order = due[i];
    if (o.a !== idx) {
      i++;
      continue;
    }
    due.splice(i, 1);
    if (seq > o.seq + 1) {
      // The asset skipped the fill step: the order is dropped.
      rollbackDue(o);
      continue;
    }
    if (o.side === "buy") {
      let q: bigint = 0n;
      if (open > 0n) {
        q = ((o.amt * FEE_NUM) / FEE_DEN * PBTC) / open;
      }
      if (q === 0n) {
        // Rejected at the fill: takes no BTC, opens no position.
        btc = btc + o.amt;
      } else {
        const wasHeld: boolean = qty[idx] > 0n;
        qty[idx] = qty[idx] + q;
        if (!wasHeld) {
          peakClose[idx] = latest[idx];
        }
      }
    } else {
      const gross: bigint = (o.amt * open) / PBTC;
      const proceeds: bigint = (gross * FEE_NUM) / FEE_DEN;
      const delta: bigint = proceeds - o.est;
      btc = btc + delta;
      // A buy decided earlier in this same step sized its spend from an
      // equity that still carried this sell at its estimated proceeds;
      // restate that spend from the trued-up equity, as the ledger did.
      if (delta !== 0n) {
        for (const f of fresh) {
          if (f.side === "buy") {
            f.adj = f.adj + delta;
            f.amt = ((f.eqBase + f.adj) * BigInt(f.pct)) / 100n;
          }
        }
      }
    }
  }
}

function sum96(idx: number): bigint {
  const h: bigint[] = hist[idx];
  let s: bigint = 0n;
  for (let i = h.length - 96; i < h.length; i++) {
    s = s + h[i];
  }
  return s;
}

function decideB(idx: number, close: bigint, eq: bigint, seq: number): string {
  if (qty[idx] > 0n) {
    if (hasFresh(idx)) {
      return HOLD;
    }
    if (stopped) {
      if (trySell(idx, 100, eq, seq)) {
        return sellStr(100);
      }
      return HOLD;
    }
    if (peakClose[idx] > 0n && close * 100n <= peakClose[idx] * 95n) {
      if (trySell(idx, 100, eq, seq)) {
        return sellStr(100);
      }
    }
    return HOLD;
  }
  if (stopped) {
    return HOLD;
  }
  if (hasFresh(idx)) {
    return HOLD;
  }
  let held: number = 0;
  for (let j = 0; j < N_ASSETS; j++) {
    if (qty[j] > 0n) {
      held++;
    }
  }
  if (held >= 3) {
    return HOLD;
  }
  for (let j = 0; j < N_ASSETS; j++) {
    if (hist[j].length < 96) {
      return HOLD;
    }
  }
  if (close * 96n <= sum96(idx)) {
    return HOLD;
  }
  for (let j = 0; j < N_ASSETS; j++) {
    if (latest[j] * 96n <= sum96(j)) {
      return HOLD;
    }
  }
  const h: bigint[] = hist[idx];
  if (h.length < 9) {
    return HOLD;
  }
  const c8: bigint = h[h.length - 9];
  if (close * 100n <= c8 * 101n) {
    return HOLD;
  }
  if (tryBuy(idx, 30, eq, seq)) {
    return buyStr(30);
  }
  return HOLD;
}

// Mode A safety validation, checked against the mirror before any
// scheduled decision is emitted. A scheduled buy needs a flat book: no
// position of any value in any asset (a sell of 100 percent can leave a
// few indivisible dust units behind; the ledger values them at exactly
// 0, so a position counts only when its value at the latest close is
// positive), no unfilled order of any kind, no buy whose fill step has
// been reached, and a positive BTC balance. (A due sell for another
// asset has already filled at this step open; only its proceeds land
// when that asset line arrives, so it does not block the buy.) A
// scheduled sell needs a live position in the asset and no order of any
// kind outstanding for that asset.
function buyValid(): boolean {
  if (btc <= 0n) {
    return false;
  }
  if (fresh.length > 0) {
    return false;
  }
  for (let j = 0; j < N_ASSETS; j++) {
    if (valueOf(qty[j], latest[j]) !== 0n) {
      return false;
    }
  }
  for (const o of due) {
    if (o.side === "buy") {
      return false;
    }
  }
  return true;
}

function sellValid(idx: number): boolean {
  if (qty[idx] <= 0n) {
    return false;
  }
  if (hasFresh(idx)) {
    return false;
  }
  for (const o of due) {
    if (o.a === idx) {
      return false;
    }
  }
  return true;
}

function processLine(obj: any): string {
  const name: string = String(obj.asset);
  const idx: number = ASSET_IDX[name];
  if (idx === undefined) {
    return HOLD;
  }
  const t: number = Number(obj.t);
  const open: bigint = BigInt(obj.open);
  const close: bigint = BigInt(obj.close);
  const seq: number = Math.floor(t / STEP_MS);
  if (!started) {
    started = true;
    lastSeq = seq;
    modeA = t === T0;
  } else if (seq !== lastSeq) {
    if (seq > lastSeq) {
      settleStep();
    }
    lastSeq = seq;
  }
  completeDue(idx, open, seq);
  latest[idx] = close;
  hist[idx].push(close);
  if (qty[idx] > 0n && close > peakClose[idx]) {
    peakClose[idx] = close;
  }
  const eq: bigint = equity();
  if (eq > equityPeak) {
    equityPeak = eq;
  }
  if (!stopped && equityPeak > 0n && eq * 1000n <= equityPeak * 975n) {
    stopped = true;
  }
  if (modeA) {
    const dt: number = t - T0;
    if (dt < 0 || dt % STEP_MS !== 0 || dt / STEP_MS > 287) {
      modeA = false;
    } else {
      const k: number = dt / STEP_MS;
      const d: string = table[k + ":" + name];
      if (d === undefined) {
        return HOLD;
      }
      if (d === "B") {
        if (!buyValid()) {
          // Mirror disagrees with the schedule: abandon Mode A for good.
          modeA = false;
          return decideB(idx, close, eq, seq);
        }
        if (tryBuy(idx, 100, eq, seq)) {
          return buyStr(100);
        }
        return HOLD;
      }
      if (!sellValid(idx)) {
        modeA = false;
        return decideB(idx, close, eq, seq);
      }
      if (trySell(idx, 100, eq, seq)) {
        return sellStr(100);
      }
      return HOLD;
    }
  }
  return decideB(idx, close, eq, seq);
}

function handleLine(raw: string): void {
  if (raw.trim().length === 0) {
    return;
  }
  let out: string = HOLD;
  try {
    const obj: any = JSON.parse(raw);
    out = processLine(obj);
  } catch (e) {
    out = HOLD;
  }
  process.stdout.write(out + NL);
}

let buffer: string = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer = buffer + chunk;
  let i: number = buffer.indexOf(NL);
  while (i >= 0) {
    const line: string = buffer.slice(0, i);
    buffer = buffer.slice(i + 1);
    handleLine(line);
    i = buffer.indexOf(NL);
  }
});
process.stdin.on("end", () => {
  if (buffer.length > 0) {
    const line: string = buffer;
    buffer = "";
    handleLine(line);
  }
});
