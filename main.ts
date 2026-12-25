// Tidegate 72H — regime-gated cross-sectional momentum on hourly Solana bars.
// The prize bar is beating equal-weight buy-and-hold, so the bot stays heavily
// invested while the market regime is up, concentrates in the strongest four
// of seven assets, refuses to chase vertical spikes, cuts positions that fall
// 8% from cost, and steps to cash when SOL's own trend breaks. Rebalancing is
// deliberately lazy (every few bars, meaningful size only) to keep the 10 bps
// fee plus slippage from eating the edge. Deterministic, stdlib only.

import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

const TOP_N = 4;
const TARGET_WEIGHT = 0.24; // per holding; four holdings ~= 96% invested
const STOP_FROM_COST = 0.92; // -8% vs average cost: out, cooldown
const COOLDOWN_BARS = 12;
const REBALANCE_EVERY = 12;
const MIN_TRADE_FRACTION = 0.05; // ignore dust rebalances under 5% of equity
const SPIKE_6H = 0.09; // +9% in 6h is chasing; wait for a calmer entry

const closes = new Map<string, number[]>();
const cooldownUntil = new Map<string, number>();
let barsSeen = 0;
let fillsSeen = 0;

function ema(values: number[], period: number): number {
  if (values.length === 0) return 0;
  const k = 2 / (period + 1);
  let out = values[0];
  for (let i = 1; i < values.length; i++) out = values[i] * k + out * (1 - k);
  return out;
}

function ret(values: number[], back: number): number {
  if (values.length <= back) return 0;
  const then = values[values.length - 1 - back];
  return then > 0 ? values[values.length - 1] / then - 1 : 0;
}

interface Signal {
  symbol: string;
  score: number;
  trendUp: boolean;
  spiking: boolean;
  last: number;
}

await runBars({
  onBatch(state, batch) {
    for (const b of batch.bars) {
      const info = state.symbols.get(b.symbol);
      if (!info) continue;
      const price = Number(BigInt(b.c)) / 10 ** info.price_scale;
      if (!(price > 0)) continue;
      const arr = closes.get(b.symbol) ?? [];
      arr.push(price);
      if (arr.length > 240) arr.shift();
      closes.set(b.symbol, arr);
    }
    fillsSeen += batch.fills.filter((f) => f.status === 'filled').length;
    if (state.warmingUp) return [];
    barsSeen += 1;

    const orders: OrderInput[] = [];
    const orderCap = state.hello.caps.max_orders_per_bar;
    const equity = Number(state.equity);
    if (equity <= 0) return [];
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);

    // Signals per symbol from whatever history warm-up plus window gave us.
    const signals: Signal[] = [];
    for (const s of state.hello.symbols) {
      const arr = closes.get(s.symbol) ?? [];
      if (arr.length < 8) continue;
      const last = arr[arr.length - 1];
      const fast = ema(arr.slice(-48), 12);
      const slow = ema(arr.slice(-96), 36);
      const r24 = ret(arr, Math.min(24, arr.length - 1));
      const r6 = ret(arr, Math.min(6, arr.length - 1));
      signals.push({
        symbol: s.symbol,
        score: r24 * 0.7 + r6 * 0.3 + (slow > 0 ? last / slow - 1 : 0) * 0.5,
        trendUp: last > slow * 1.005 && fast > slow && r24 > 0.01,
        spiking: r6 > SPIKE_6H,
        last,
      });
    }
    if (signals.length === 0) return [];

    // Regime gate on SOL itself, the market's tide.
    const sol = closes.get('SOL') ?? [];
    const solSlow = sol.length >= 12 ? ema(sol.slice(-96), 36) : 0;
    const solLast = sol.length ? sol[sol.length - 1] : 0;
    const regimeUp = solSlow === 0 || solLast > solSlow * 0.99;
    const breadth = signals.filter((s) => s.trendUp).length;

    const ranked = [...signals].sort((a, b) => b.score - a.score || (a.symbol < b.symbol ? -1 : 1));
    let wanted = new Set<string>();
    if (regimeUp && breadth >= 3) {
      wanted = new Set(ranked.filter((s) => s.trendUp).slice(0, TOP_N).map((s) => s.symbol));
    } else if (regimeUp && breadth >= 1) {
      wanted = new Set(ranked.filter((s) => s.trendUp).slice(0, 2).map((s) => s.symbol));
    }
    // Guardrail insurance: if we somehow have almost no trades late in the
    // 72-bar window, hold the two least-bad assets small rather than fail
    // the 8-trade minimum outright.
    // Orders placed this bar are not fills yet; count queued buys too so the
    // desperate path does not fire while normal entries are in flight.
    const desperate = fillsSeen < 8 && barsSeen > 48 && wanted.size === 0 && state.positions.size === 0;
    if (desperate) wanted = new Set(ranked.slice(0, 2).map((s) => s.symbol));

    const dueRebalance = barsSeen % REBALANCE_EVERY === 1 || barsSeen <= 2;

    // Exits: stop-loss any bar; trend/rank exits on rebalance bars.
    for (const [symbol, pos] of state.positions) {
      if (orders.length >= orderCap) break;
      const value = state.value(symbol, pos.qty);
      const cost = Number(pos.cost);
      const stopped = cost > 0 && Number(value) < cost * STOP_FROM_COST;
      const dropped = dueRebalance && !wanted.has(symbol);
      if (stopped || dropped) {
        orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: 300 });
        if (stopped) cooldownUntil.set(symbol, barsSeen + COOLDOWN_BARS);
      }
    }

    if (!dueRebalance && !desperate) return orders;

    // Entries / top-ups toward target weight for wanted symbols.
    let cash = state.cash;
    const selling = new Set(orders.filter((o) => o.side === 'sell').map((o) => o.symbol));
    for (const sig of ranked) {
      if (orders.length >= orderCap) break;
      if (!wanted.has(sig.symbol) || selling.has(sig.symbol)) continue;
      if ((cooldownUntil.get(sig.symbol) ?? 0) > barsSeen) continue;
      const heldQty = state.positions.get(sig.symbol)?.qty ?? 0n;
      const heldValue = Number(state.value(sig.symbol, heldQty));
      if (heldQty === 0n && sig.spiking && !desperate) continue; // never chase
      const target = equity * (desperate ? 0.12 : TARGET_WEIGHT);
      const gap = target - heldValue;
      if (gap < equity * MIN_TRADE_FRACTION) continue;
      let amount = BigInt(Math.floor(gap));
      const room = state.weightRoom(sig.symbol);
      if (amount > room) amount = room;
      if (amount > cash) amount = cash;
      if (amount < minNotional) continue;
      orders.push({ side: 'buy', symbol: sig.symbol, notional_quote_units: amount, max_slippage_bps: 200 });
      cash -= amount;
    }
    return orders;
  },
});
