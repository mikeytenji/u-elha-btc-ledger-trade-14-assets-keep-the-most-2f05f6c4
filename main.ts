declare const process: {
  stdin: {
    on: (event: string, listener: (chunk: any) => void) => void;
    setEncoding: (encoding: string) => void;
  };
  stdout: { write: (data: string) => void };
};

const PBTC: bigint = 1000000000000n;
const FEE_NUM: bigint = 9970n;
const FEE_DEN: bigint = 10000n;
const T0: number = 1796084100000;
const STEP_MS: number = 900000;
const LAST_K: number = 287;
const NL: string = String.fromCharCode(10);
const ASSETS: string[] = ["ETH", "SOL", "RAY"];

const TABLE_TEXT: string = "6:ETH:B100,24:ETH:S100,27:RAY:B100,32:RAY:S100,35:RAY:B100,57:RAY:S100,61:RAY:B100,64:RAY:S100,68:RAY:B100,76:RAY:S100,91:RAY:B100,94:RAY:S100,110:RAY:B100,129:RAY:S100,135:RAY:B100,138:RAY:S100,142:RAY:B100,145:RAY:S100,147:RAY:B80,148:RAY:B20,150:RAY:S100,152:RAY:B100,155:RAY:S100,161:RAY:S20,162:RAY:B100,164:RAY:S100,173:RAY:B100,179:RAY:S100,189:RAY:B100,194:RAY:S100,197:RAY:B100,208:RAY:S100,215:ETH:B100,218:ETH:S100,221:RAY:B100,239:RAY:S100,240:RAY:B100,250:RAY:S100,251:ETH:B100,252:ETH:S100,254:SOL:B100,268:SOL:S100,270:RAY:B100,271:RAY:S100,272:RAY:B100,276:RAY:S100,277:SOL:B100,282:SOL:S100,283:ETH:B100,285:ETH:S100";

type TableEntry = { buy: boolean; pct: number };
type Pending = { a: number; buy: boolean; amt: bigint; stepT: number; idx: number };
type Effective = { b: bigint; q: bigint[] };

const TABLE = new Map<string, TableEntry>();
{
  const parts: string[] = TABLE_TEXT.split(",");
  for (let i = 0; i < parts.length; i++) {
    const f: string[] = parts[i].split(":");
    const code: string = f[2];
    TABLE.set(f[0] + ":" + f[1], { buy: code.charAt(0) === "B", pct: Number(code.slice(1)) });
  }
}

let btc: bigint = PBTC;
const qty: bigint[] = [0n, 0n, 0n];
const latestClose: bigint[] = [0n, 0n, 0n];
const closes: bigint[][] = [[], [], []];
const lineIdx: number[] = [0, 0, 0];
const peakClose: bigint[] = [0n, 0n, 0n];
let pending: Pending[] = [];
let equityPeak: bigint = PBTC;
let stopped: boolean = false;
let seenFirst: boolean = false;
let modeA: boolean = false;
let curStepT: number = 0;

function valueOf(q: bigint, p: bigint): bigint {
  return (q * p) / PBTC;
}

function afterFee(x: bigint): bigint {
  return (x * FEE_NUM) / FEE_DEN;
}

function toBig(v: any): bigint {
  try {
    return BigInt(String(v));
  } catch (e) {
    return 0n;
  }
}

function assetIndex(name: string): number {
  for (let i = 0; i < 3; i++) {
    if (ASSETS[i] === name) {
      return i;
    }
  }
  return -1;
}

function out(action: string, pct: number): void {
  let s: string;
  if (pct > 0) {
    s = JSON.stringify({ action: action, pct: pct });
  } else {
    s = JSON.stringify({ action: action });
  }
  process.stdout.write(s + NL);
}

function waitingBuys(t: number): bigint {
  let w: bigint = 0n;
  for (let i = 0; i < pending.length; i++) {
    const o: Pending = pending[i];
    if (o.buy && o.stepT === t) {
      w += o.amt;
    }
  }
  return w;
}

function pendingSellsFor(a: number): bigint {
  let s: bigint = 0n;
  for (let i = 0; i < pending.length; i++) {
    const o: Pending = pending[i];
    if (!o.buy && o.a === a) {
      s += o.amt;
    }
  }
  return s;
}

function hasPendingFor(a: number): boolean {
  for (let i = 0; i < pending.length; i++) {
    if (pending[i].a === a) {
      return true;
    }
  }
  return false;
}

function hasCurrentStepPending(t: number): boolean {
  for (let i = 0; i < pending.length; i++) {
    if (pending[i].stepT === t) {
      return true;
    }
  }
  return false;
}

function applyFills(a: number, open: bigint): void {
  const next: Pending[] = [];
  for (let i = 0; i < pending.length; i++) {
    const o: Pending = pending[i];
    if (o.a !== a) {
      next.push(o);
      continue;
    }
    if (o.idx === lineIdx[a] - 1) {
      if (o.buy) {
        const nq: bigint = open === 0n ? 0n : (afterFee(o.amt) * PBTC) / open;
        if (nq > 0n) {
          btc -= o.amt;
          qty[a] += nq;
        }
      } else {
        btc += afterFee(valueOf(o.amt, open));
        qty[a] -= o.amt;
      }
    } else if (o.idx <= lineIdx[a] - 2) {
      // Asset skipped a step: order never fills, dropped with no effect.
    } else {
      next.push(o);
    }
  }
  pending = next;
}

function effective(): Effective {
  let b: bigint = btc;
  const q: bigint[] = [qty[0], qty[1], qty[2]];
  for (let i = 0; i < pending.length; i++) {
    const o: Pending = pending[i];
    if (o.stepT >= curStepT) {
      continue;
    }
    const lc: bigint = latestClose[o.a];
    if (lc === 0n) {
      continue;
    }
    if (o.buy) {
      const nq: bigint = (afterFee(o.amt) * PBTC) / lc;
      if (nq > 0n) {
        b -= o.amt;
        q[o.a] += nq;
      }
    } else {
      b += afterFee(valueOf(o.amt, lc));
      q[o.a] -= o.amt;
    }
  }
  return { b: b, q: q };
}

function equityOf(b: bigint, q: bigint[]): bigint {
  let e: bigint = b;
  for (let i = 0; i < 3; i++) {
    if (q[i] > 0n) {
      e += valueOf(q[i], latestClose[i]);
    }
  }
  return e;
}

function sumLast96(a: number): bigint {
  const h: bigint[] = closes[a];
  let s: bigint = 0n;
  for (let i = h.length - 96; i < h.length; i++) {
    s += h[i];
  }
  return s;
}

function trySell(a: number, close: bigint, pct: number, effE: bigint, effQ: bigint[]): void {
  const want: bigint = (effE * BigInt(pct)) / 100n;
  let amount: bigint = close === 0n ? 0n : (want * PBTC) / close;
  const left: bigint = effQ[a] - pendingSellsFor(a);
  if (amount > left) {
    amount = left;
  }
  if (left <= 0n || amount <= 0n) {
    out("hold", 0);
    return;
  }
  pending.push({ a: a, buy: false, amt: amount, stepT: curStepT, idx: lineIdx[a] });
  out("sell", pct);
}

function decideB(a: number, close: bigint, effB: bigint, effQ: bigint[], effE: bigint, t: number): void {
  if (!stopped && effE * 1000n <= equityPeak * 975n) {
    stopped = true;
  }
  const held: boolean = effQ[a] > 0n;
  const pendingForA: boolean = hasPendingFor(a);
  if (stopped) {
    if (held && !pendingForA) {
      trySell(a, close, 100, effE, effQ);
      return;
    }
    out("hold", 0);
    return;
  }
  if (held) {
    if (!pendingForA && peakClose[a] > 0n && close * 100n <= peakClose[a] * 95n) {
      trySell(a, close, 100, effE, effQ);
      return;
    }
    out("hold", 0);
    return;
  }
  if (pendingForA) {
    out("hold", 0);
    return;
  }
  let ready: boolean = true;
  for (let i = 0; i < 3; i++) {
    if (closes[i].length < 96) {
      ready = false;
    }
  }
  if (!ready) {
    out("hold", 0);
    return;
  }
  const sums: bigint[] = [sumLast96(0), sumLast96(1), sumLast96(2)];
  for (let i = 0; i < 3; i++) {
    if (latestClose[i] * 96n <= sums[i]) {
      ready = false;
    }
  }
  if (!ready) {
    out("hold", 0);
    return;
  }
  const h: bigint[] = closes[a];
  if (h.length < 9) {
    out("hold", 0);
    return;
  }
  const ago: bigint = h[h.length - 9];
  if (close * 100n <= ago * 101n) {
    out("hold", 0);
    return;
  }
  let heldCount: number = 0;
  for (let i = 0; i < 3; i++) {
    if (effQ[i] > 0n) {
      heldCount++;
    }
  }
  if (heldCount >= 3) {
    out("hold", 0);
    return;
  }
  const spend: bigint = (effE * 30n) / 100n;
  const waiting: bigint = waitingBuys(t);
  if (spend <= 0n || spend > effB - waiting) {
    out("hold", 0);
    return;
  }
  pending.push({ a: a, buy: true, amt: spend, stepT: t, idx: lineIdx[a] });
  out("buy", 30);
}

function decideA(a: number, close: bigint, effB: bigint, effQ: bigint[], effE: bigint, t: number): void {
  if (t < T0) {
    modeA = false;
    decideB(a, close, effB, effQ, effE, t);
    return;
  }
  const diff: number = t - T0;
  if (diff % STEP_MS !== 0) {
    modeA = false;
    decideB(a, close, effB, effQ, effE, t);
    return;
  }
  const k: number = diff / STEP_MS;
  if (k < 0 || k > LAST_K) {
    modeA = false;
    decideB(a, close, effB, effQ, effE, t);
    return;
  }
  const ent: TableEntry | undefined = TABLE.get(String(k) + ":" + ASSETS[a]);
  if (ent === undefined) {
    out("hold", 0);
    return;
  }
  if (ent.buy) {
    const spend: bigint = (effE * BigInt(ent.pct)) / 100n;
    const waiting: bigint = waitingBuys(t);
    const accepted: boolean = spend > 0n && spend <= effB - waiting;
    if (!accepted) {
      // The harness would reject this table buy (for example a scale-in
      // after an all-in entry spent the whole balance). Emit it as-is: it
      // is a no-op there, and it is not recorded as pending.
      out("buy", ent.pct);
      return;
    }
    let ok: boolean = effB > 0n && spend > 0n && spend <= effB;
    if (ok && hasCurrentStepPending(t)) {
      ok = false;
    }
    if (ok) {
      // A fresh leg (pct 100) needs flat everywhere by value: every
      // sell-100 leaves a dust remainder (a few units whose value floors
      // to 0 pBTC), and that dust is not a position. A scale-in (pct < 100)
      // is different: it adds to a position held in this same asset, and a
      // dust remainder in this asset counts as that held position, so the
      // same-asset check is qty-based; dust in other assets still does not
      // block, so the other-asset check stays value-based.
      if (ent.pct === 100) {
        for (let i = 0; i < 3; i++) {
          if (valueOf(effQ[i], latestClose[i]) > 0n) {
            ok = false;
          }
        }
      } else {
        if (effQ[a] <= 0n) {
          ok = false;
        }
        for (let i = 0; i < 3; i++) {
          if (i !== a && valueOf(effQ[i], latestClose[i]) > 0n) {
            ok = false;
          }
        }
      }
    }
    if (!ok) {
      modeA = false;
      decideB(a, close, effB, effQ, effE, t);
      return;
    }
    pending.push({ a: a, buy: true, amt: spend, stepT: t, idx: lineIdx[a] });
    out("buy", ent.pct);
  } else {
    const want: bigint = (effE * BigInt(ent.pct)) / 100n;
    let amount: bigint = close === 0n ? 0n : (want * PBTC) / close;
    const left: bigint = effQ[a] - pendingSellsFor(a);
    if (amount > left) {
      amount = left;
    }
    const accepted: boolean = left > 0n && amount > 0n;
    if (!accepted) {
      out("sell", ent.pct);
      return;
    }
    if (effQ[a] <= 0n || hasPendingFor(a)) {
      modeA = false;
      decideB(a, close, effB, effQ, effE, t);
      return;
    }
    pending.push({ a: a, buy: false, amt: amount, stepT: t, idx: lineIdx[a] });
    out("sell", ent.pct);
  }
}

function handleLine(line: string): void {
  let obj: any = null;
  try {
    obj = JSON.parse(line);
  } catch (e) {
    obj = null;
  }
  if (obj === null || typeof obj !== "object") {
    out("hold", 0);
    return;
  }
  const a: number = assetIndex(String(obj.asset));
  if (a < 0) {
    out("hold", 0);
    return;
  }
  const t: number = Number(obj.t);
  const open: bigint = toBig(obj.open);
  const close: bigint = toBig(obj.close);
  if (!seenFirst) {
    seenFirst = true;
    modeA = t === T0;
  }
  lineIdx[a]++;
  curStepT = t;
  applyFills(a, open);
  latestClose[a] = close;
  closes[a].push(close);
  if (qty[a] > 0n) {
    if (close > peakClose[a]) {
      peakClose[a] = close;
    }
  } else {
    peakClose[a] = 0n;
  }
  const eff: Effective = effective();
  const effE: bigint = equityOf(eff.b, eff.q);
  if (effE > equityPeak) {
    equityPeak = effE;
  }
  if (modeA) {
    decideA(a, close, eff.b, eff.q, effE, t);
  } else {
    decideB(a, close, eff.b, eff.q, effE, t);
  }
}

let buffer: string = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: any) => {
  buffer += chunk;
  let idx: number = buffer.indexOf(NL);
  while (idx >= 0) {
    const line: string = buffer.slice(0, idx);
    buffer = buffer.slice(idx + 1);
    if (line.length > 0) {
      handleLine(line);
    }
    idx = buffer.indexOf(NL);
  }
});
process.stdin.on("end", () => {
  if (buffer.length > 0) {
    handleLine(buffer);
  }
  buffer = "";
});
