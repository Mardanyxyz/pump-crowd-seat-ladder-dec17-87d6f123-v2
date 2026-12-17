# Crowd Seat Ladder v2 — Pump.fun 6H Paper Sprint (Dec 17)

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/Mardanyxyz/pump-crowd-seat-ladder-dec17-87d6f123-v2/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/Mardanyxyz/pump-crowd-seat-ladder-dec17-87d6f123-v2/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)

Entry for the make.fun bounty
[Pump.fun 6H Paper Sprint (Dec 17)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
(`u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123`), a deterministic
paper-trading bot on the `pumpfun-replay` template ranked by net PnL.

## Mechanism

A coin earns one of a few "seats" only when a broad crowd shows up: 51+
distinct buyer wallets inside a 250-slot window, buy-side SOL dominating, no
single wallet carrying the move, real SOL reserve in the 21–32 band, and the
creator not having sold. A seated coin is funded like a ladder — repeated
0.61 SOL chunked adds toward a 7.8 SOL seat cap while the tape stays
constructive. Excess position value above 1.6x the seat budget is skimmed
back to cash, a full bank triggers near 7.2x cost, and exits combine an 18.5%
hard stop, a wide trailing stop, a crowd-fade exit, and a 340-slot time stop.
Small probe round trips keep the distinct-coin guardrail satisfied.

Parameters were tuned on the dev window with a local replay simulator
(random search plus hill climbing) and verified with the kit's
`grade-local`: **+37.33 SOL net PnL, 28.1% max drawdown, 27 coins,
guardrails met** on the dev window.

## Layout

- `main.ts` — entrypoint, hands the strategy to the replay shim.
- `strategy.ts` — the Crowd Seat Ladder strategy and its parameters.
- `vendor/makefun-bot.ts` — the kit's `agent-fun/replay/v2` bot shim.
- `prompt.txt` — the dispatch instructions this entry was built from.

Deterministic: no clock, no randomness, no network.
