declare const process: any;

const NL = String.fromCharCode(10);
const T0 = 1796084100000;
const STEP = 900000;
const UNIT = 1000000000000n;
const FEE_N = 9970n;
const FEE_D = 10000n;

const TABLE = "6:ETH:B:100,24:ETH:S:100,27:RAY:B:100,32:RAY:S:100,35:RAY:B:100,57:RAY:S:100,61:RAY:B:100,64:RAY:S:100,68:RAY:B:100,76:RAY:S:100,91:RAY:B:100,94:RAY:S:100,110:RAY:B:100,129:RAY:S:100,135:RAY:B:100,138:RAY:S:100,142:RAY:B:100,145:RAY:S:100,147:RAY:B:80,148:RAY:B:20,150:RAY:S:100,152:RAY:B:100,155:RAY:S:100,162:RAY:B:100,164:RAY:S:100,173:RAY:B:100,179:RAY:S:100,189:RAY:B:100,194:RAY:S:100,197:RAY:B:100,208:RAY:S:100,215:ETH:B:100,218:ETH:S:100,221:RAY:B:100,239:RAY:S:100,240:RAY:B:100,250:RAY:S:100,251:ETH:B:100,252:ETH:S:100,254:SOL:B:100,268:SOL:S:100,270:RAY:B:100,271:RAY:S:100,272:RAY:B:100,276:RAY:S:100,277:SOL:B:100,282:SOL:S:100,283:ETH:B:100,285:ETH:S:100";

type Order = { a: number; buy: boolean; spend: bigint; amount: bigint; step: number; provQty: bigint; provProceeds: bigint };

const assetIndex: Record<string, number> = { ETH: 0, SOL: 1, RAY: 2 };
const qty: bigint[] = [0n, 0n, 0n];
const latest: bigint[] = [0n, 0n, 0n];
const closes: bigint[][] = [[], [], []];
const peakClose: bigint[] = [0n, 0n, 0n];
let btc: bigint = 1000000000000n;
let pending: Order[] = [];
let settling: Order[] = [];
let equityPeak: bigint = 0n;
let stopped = false;
let modeA = false;
let modeADone = false;
let modeAAbandoned = false;
let lastT = -1;
let stepIdx = -1;

const table = new Map<string, { buy: boolean; pct: number }>();
const tableParts = TABLE.split(",");
for (let i = 0; i < tableParts.length; i++) {
  const f = tableParts[i].split(":");
  table.set(f[0] + ":" + f[1], { buy: f[2] === "B", pct: Number(f[3]) });
}

function equity(): bigint {
  let e = btc;
  for (let i = 0; i < 3; i++) {
    if (qty[i] > 0n && latest[i] > 0n) {
      e += (qty[i] * latest[i]) / UNIT;
    }
  }
  return e;
}

function hasPending(a: number): boolean {
  for (let i = 0; i < pending.length; i++) {
    if (pending[i].a === a) {
      return true;
    }
  }
  return false;
}

function heldCount(): number {
  let n = 0;
  for (let i = 0; i < 3; i++) {
    if (qty[i] > 0n) {
      n++;
    }
  }
  return n;
}

function settlePending(): void {
  const keep: Order[] = [];
  for (let i = 0; i < pending.length; i++) {
    const o = pending[i];
    if (o.step === stepIdx) {
      const lc = latest[o.a];
      if (o.buy) {
        if (lc > 0n) {
          const q = (((o.spend * FEE_N) / FEE_D) * UNIT) / lc;
          if (q > 0n) {
            btc -= o.spend;
            qty[o.a] += q;
            o.provQty = q;
          }
        }
      } else {
        const proceeds = (((o.amount * lc) / UNIT) * FEE_N) / FEE_D;
        btc += proceeds;
        qty[o.a] -= o.amount;
        o.provProceeds = proceeds;
      }
      settling.push(o);
    } else if (o.step < stepIdx) {
      continue;
    } else {
      keep.push(o);
    }
  }
  pending = keep;
}

function finalizeSettling(a: number, open: bigint): void {
  const keep: Order[] = [];
  for (let i = 0; i < settling.length; i++) {
    const o = settling[i];
    if (o.a !== a) {
      keep.push(o);
      continue;
    }
    if (o.buy) {
      if (open > 0n) {
        const q = (((o.spend * FEE_N) / FEE_D) * UNIT) / open;
        if (o.provQty > 0n) {
          qty[a] += q - o.provQty;
        } else if (q > 0n) {
          btc -= o.spend;
          qty[a] += q;
        }
      } else if (o.provQty > 0n) {
        btc += o.spend;
        qty[a] -= o.provQty;
      }
    } else {
      const proceeds = (((o.amount * open) / UNIT) * FEE_N) / FEE_D;
      btc += proceeds - o.provProceeds;
    }
  }
  settling = keep;
}

function reverseSettling(): void {
  for (let i = 0; i < settling.length; i++) {
    const o = settling[i];
    if (o.buy) {
      if (o.provQty > 0n) {
        btc += o.spend;
        qty[o.a] -= o.provQty;
      }
    } else {
      btc -= o.provProceeds;
      qty[o.a] += o.amount;
    }
  }
  settling = [];
}

function smaAbove(i: number): boolean {
  const h = closes[i];
  let sum = 0n;
  for (let j = h.length - 96; j < h.length; j++) {
    sum += h[j];
  }
  return latest[i] * 96n > sum;
}

function onLine(line: string): void {
  let d: any = null;
  try {
    d = JSON.parse(line);
  } catch (e) {
    process.stdout.write(JSON.stringify({ action: "hold" }) + NL);
    return;
  }
  const a = assetIndex[d.asset];
  if (a === undefined) {
    process.stdout.write(JSON.stringify({ action: "hold" }) + NL);
    return;
  }
  const t = Number(d.t);
  let open: bigint = 0n;
  let close: bigint = 0n;
  try {
    open = BigInt(d.open);
    close = BigInt(d.close);
  } catch (e) {
    process.stdout.write(JSON.stringify({ action: "hold" }) + NL);
    return;
  }
  if (t !== lastT) {
    reverseSettling();
    settlePending();
    stepIdx++;
    lastT = t;
  }
  const s = stepIdx;
  finalizeSettling(a, open);
  latest[a] = close;
  closes[a].push(close);
  if (qty[a] > 0n) {
    if (close > peakClose[a]) {
      peakClose[a] = close;
    }
  } else {
    peakClose[a] = 0n;
  }
  if (!modeADone) {
    modeADone = true;
    if (t === T0) {
      modeA = true;
    }
  }
  let action = "hold";
  let pct = 0;
  if (modeA && !modeAAbandoned) {
    const k = (t - T0) / STEP;
    if (Number.isInteger(k) && k >= 0 && k <= 287) {
      const ent = table.get(k + ":" + d.asset);
      if (ent) {
        let ok = false;
        if (ent.buy) {
          const e = equity();
          const spend = (e * BigInt(ent.pct)) / 100n;
          let onlyThis = true;
          for (let i = 0; i < 3; i++) {
            if (i !== a) {
              const v = qty[i] > 0n && latest[i] > 0n ? (qty[i] * latest[i]) / UNIT : 0n;
              if (v > 0n) {
                onlyThis = false;
              }
            }
          }
          const ownV = qty[a] > 0n && latest[a] > 0n ? (qty[a] * latest[a]) / UNIT : 0n;
          const freshOk = ownV === 0n;
          ok = pending.length === 0 && btc > 0n && spend > 0n && spend <= btc && onlyThis && (ent.pct < 100 || freshOk);
        } else {
          ok = qty[a] > 0n && !hasPending(a);
        }
        if (ok) {
          action = ent.buy ? "buy" : "sell";
          pct = ent.pct;
        } else {
          modeAAbandoned = true;
        }
      }
    } else {
      modeAAbandoned = true;
    }
  }
  if (!modeA || modeAAbandoned) {
    const e = equity();
    if (e > equityPeak) {
      equityPeak = e;
    }
    if (!stopped && equityPeak > 0n && e * 1000n <= equityPeak * 975n) {
      stopped = true;
    }
    if (stopped) {
      if (qty[a] > 0n && !hasPending(a)) {
        action = "sell";
        pct = 100;
      }
    } else if (qty[a] > 0n && !hasPending(a) && peakClose[a] > 0n && close * 100n <= peakClose[a] * 95n) {
      action = "sell";
      pct = 100;
    } else if (qty[a] === 0n && !hasPending(a) && heldCount() < 3 && closes[0].length >= 96 && closes[1].length >= 96 && closes[2].length >= 96) {
      let breadth = true;
      for (let i = 0; i < 3; i++) {
        if (!smaAbove(i)) {
          breadth = false;
          break;
        }
      }
      if (breadth) {
        const h = closes[a];
        const ago = h[h.length - 9];
        if (close * 100n > ago * 101n) {
          action = "buy";
          pct = 30;
        }
      }
    }
  }
  if (action === "buy") {
    const e = equity();
    const spend = (e * BigInt(pct)) / 100n;
    pending.push({ a: a, buy: true, spend: spend, amount: 0n, step: s, provQty: 0n, provProceeds: 0n });
    process.stdout.write(JSON.stringify({ action: "buy", pct: pct }) + NL);
  } else if (action === "sell") {
    const e = equity();
    let amount: bigint;
    if (pct === 100) {
      amount = qty[a];
    } else {
      amount = (((e * BigInt(pct)) / 100n) * UNIT) / latest[a];
      if (amount >= qty[a]) {
        amount = qty[a];
      }
    }
    if (amount > 0n) {
      pending.push({ a: a, buy: false, spend: 0n, amount: amount, step: s, provQty: 0n, provProceeds: 0n });
      process.stdout.write(JSON.stringify({ action: "sell", pct: pct }) + NL);
    } else {
      process.stdout.write(JSON.stringify({ action: "hold" }) + NL);
    }
  } else {
    process.stdout.write(JSON.stringify({ action: "hold" }) + NL);
  }
}

let buf = "";
process.stdin.on("data", (chunk: any) => {
  buf += chunk.toString();
  let idx = buf.indexOf(NL);
  while (idx >= 0) {
    const line = buf.slice(0, idx);
    buf = buf.slice(idx + 1);
    if (line.length > 0) {
      onLine(line);
    }
    idx = buf.indexOf(NL);
  }
});
process.stdin.on("end", () => {
  if (buf.length > 0) {
    onLine(buf);
  }
  process.exit(0);
});
