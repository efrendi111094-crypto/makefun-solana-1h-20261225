# Tidegate 72H: regime-gated top-4 momentum, 24% cap, 8% stop — 7 Solana assets, hourly bars, 3 days

![make.fun](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-e74995a9.svg)
![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-e74995a9/efrendi111094-crypto/makefun-solana-1h-20261225/rank.svg)
![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-e74995a9/efrendi111094-crypto/makefun-solana-1h-20261225/reward.svg)

A deterministic paper-trading bot for the make.fun Solana 1-hour bars
replay (10,000 USDC paper capital, 7 assets — FARTCOIN, JITOSOL, POPCAT,
RAY, SOL, WETH, WIF — over 3 UTC days, ranked by net PnL against the
buy-and-hold baseline). Paper money only; no real funds are traded.

## Strategy

- **Regime gate:** SOL's own trend (price vs slow EMA) plus market breadth
  decide exposure — top 4 assets at 24% each (~96% invested) in a healthy
  uptrend, top 2 when breadth thins, cash when the tide breaks.
- **Selection:** cross-sectional momentum score (24h and 6h returns plus
  distance above slow EMA); only trend-up assets qualify, and a fresh
  entry is refused after a +9% 6-hour spike — no chasing vertical moves.
- **Risk:** -8% stop from average cost with a 12-bar cooldown, lazy
  rebalancing every 12 bars with a 5%-of-equity minimum trade so fees and
  slippage do not eat the edge, and a late-window guardrail path that
  still reaches the 8-trade minimum.

Run by the grader as `node main.ts` (Node 22, zero dependencies; the
make.fun bars SDK shim is vendored in `vendor/`).

Built for [make.fun](https://make.fun) — join via
https://make.fun/r/tzrh51cg
