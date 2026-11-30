// Apex-Ultra V8 V94 — BTC race bot (btc-race-4h-20261129-1500).
// 5-layer: L1 anti-chop (range30/ER30), L2 trend + pure-LP, L3 $200/bar scale-in, L4 stop -76/trailing 114 dari peak, L5 quota engine (probe $278.50, trim $284/re-buy $281, stale-exit bentuk b42).
// Deterministic: no clock, env, random. Semua uang BigInt; gain dilacak bps sebagai BigInt (peak 0n, reset 0n) supaya tidak mix BigInt/number.
// Probe: buy $278.50 di bar k, sell di bar k+1; state probe kembali idle setelah cooldown 12 bar; sell di-retry kalau reject.
import { runBars } from "./vendor/makefun-bars.ts";
let SYM = "CBBTC";
const MIC = 1000000n, TRANCHE = 200000000n, PROBE = 278500000n, TRIM = 284000000n, REBUY = 281000000n, FULL = 1000000000n, DUST = 1000000n;
const STOP = -76n, TRAIL_ARM = 30n, TRAIL_BACK = 114n, WIN_GAIN = 300000000n, STALE_GAIN = 100000000n;
let closes: number[] = [], highs: number[] = [], lows: number[] = [], pure: number[] = [];
let emaF = 0, emaS = 0, trades = 0, entryBar = -1, peak = 0n, probe = "idle", coolUntil = -1, trimPend = false, trimDone = false, exitCool = -1;
function sma(a: number[], n: number): number { const s = a.slice(-n); return s.reduce((x, y) => x + y, 0) / s.length; }
function ema(prev: number, c: number, n: number): number { const k = 2 / (n + 1); return prev === 0 ? c : c * k + prev * (1 - k); }
function roc(back: number): number { const n = closes.length; return n <= back ? 0 : (closes[n - 1] / closes[n - 1 - back] - 1) * 10000; }
function range30(): number { const h = highs.slice(-30), l = lows.slice(-30), c = closes[closes.length - 1]; return h.length < 30 ? 9999 : (Math.max(...h) - Math.min(...l)) / c * 10000; }
function er30(): number { const n = closes.length; if (n < 31) return 1; let s = 0; for (let k = n - 30; k < n; k++) s += Math.abs(closes[k] - closes[k - 1]); return s === 0 ? 1 : Math.abs(closes[n - 1] - closes[n - 31]) / s; }
function pureRise(): number { const n = pure.length; return n < 24 || pure[n - 24] === 0 ? 0 : (pure[n - 1] / pure[n - 24] - 1) * 10000; }
function entryOk(): boolean { return closes.length >= 36 && range30() >= 58 && er30() >= 0.34 && emaF > emaS && roc(35) >= 50 && pureRise() >= 9 && roc(10) < 77; }
function buyAmt(a: bigint, id: string) { return [{ side: "buy", symbol: SYM, notional_quote_units: a, max_slippage_bps: 12, client_id: id }]; }
function sellQty(q: bigint, id: string) { return [{ side: "sell", symbol: SYM, qty: q, max_slippage_bps: 100, client_id: id }]; }
await runBars({
  onHello(s) { SYM = s.hello.symbols.find((x) => x.symbol.includes("BTC"))?.symbol ?? s.hello.symbols[0].symbol; },
  onBatch(s, b) {
    const bar = b.bars.find((x) => x.symbol === SYM); if (!bar) return [];
    const i = s.seq - s.warmupBars;
    for (const f of b.fills) { if (f.status === "filled") { trades++; if (f.client_id.startsWith("pb")) probe = "open"; if (f.client_id.startsWith("ps")) { probe = "cool"; coolUntil = i + 12; } } else if (f.status === "rejected") { if (f.client_id.startsWith("pb")) probe = "idle"; if (f.client_id.startsWith("ps")) probe = "open"; } }
    const c = Number(bar.c) / 100000; closes.push(c); highs.push(Number(bar.h) / 100000); lows.push(Number(bar.l) / 100000);
    if (probe === "cool" && i > coolUntil) probe = "idle";
    const dep = s.depthAt(SYM); pure.push(dep && dep.length ? Number(dep[0]) / Math.sqrt(Number(bar.c)) : (pure.length ? pure[pure.length - 1] : 0));
    if (s.warmingUp || i < 0) return [];
    emaF = ema(emaF, c, 17); emaS = ema(emaS, c, 42);
    const held = s.positions.get(SYM); const qty = held ? held.qty : 0n; const val = held ? s.value(SYM, qty) : 0n; const cost = held ? held.cost : 0n;
    const holding = val >= DUST; const gainBps = holding && cost > 0n ? (val - cost) * 10000n / cost : 0n; const dGain = holding ? val - cost : 0n;
    if (holding && gainBps > peak) peak = gainBps;
    if (!holding) { peak = 0n; entryBar = -1; trimDone = false; }
    if (probe === "open") { if (!holding) { probe = "idle"; return []; } return sellQty(qty, "ps" + i); }
    if (holding) {
      if (val < DUST) return sellQty(qty, "dx" + i);
      if (gainBps <= STOP || (peak >= TRAIL_ARM && gainBps <= peak - TRAIL_BACK) || (entryBar >= 0 && entryBar < 220 && i - entryBar >= 60 && dGain < STALE_GAIN)) { exitCool = i + 5; return sellQty(qty, "ex" + i); }
      if (trimPend) { trimPend = false; if (s.cash >= REBUY) return buyAmt(REBUY, "rb" + i); }
      if (!trimDone && dGain >= WIN_GAIN) { let q = TRIM * 10000000n / BigInt(bar.c); if (q > qty) q = qty; if (q > 0n) { trimPend = true; trimDone = true; return sellQty(q, "tr" + i); } }
      if (val < FULL && s.cash >= TRANCHE && entryOk()) return buyAmt(TRANCHE, "tb" + i);
      return [];
    }
    if (entryOk() && i > exitCool && s.cash >= TRANCHE) { entryBar = i; return buyAmt(TRANCHE, "tb" + i); }
    if (i >= 200 && trades < 20 && probe === "idle" && i > coolUntil && s.cash >= PROBE) { probe = "sent"; return buyAmt(PROBE, "pb" + i); }
    return [];
  },
});
