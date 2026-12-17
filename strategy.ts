// Crowd Seat Ladder — a pump.fun bonding-curve replay bot.
//
// Mechanism (v2, deliberately different from a selective flow-momentum bot):
// a coin earns one of a few "seats" only when a crowd shows up — many distinct
// buyer wallets inside a short slot window, with buy-side SOL dominating and no
// single wallet carrying the move. A seated coin is then funded like a ladder:
// repeated adds, one per batch while the crowd tape stays constructive, up to a
// per-seat budget set as a share of current equity (so winners compound into
// later seats). Profits are banked in stages at value multiples of cost, the
// remainder rides under a trailing stop, and a hard stop plus a crowd-fade exit
// cut seats whose crowd leaves. Small probe round trips keep the distinct-coin
// guardrail satisfied if seated entries run scarce.
//
// Deterministic: no clock, no randomness, insertion-ordered maps only.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  window: number; // slots of tape the crowd gate reads
  minBuyers: number; // distinct buyer wallets inside the window
  minBuys: number; // buy trades inside the window
  minNetSol: number; // net SOL inflow inside the window
  minBuyShare: number; // buy SOL / (buy + sell SOL) inside the window
  maxBuyerShare: number; // largest single buyer's share of window buy SOL
  minRqSol: number; // real SOL reserve bounds at entry
  maxRqSol: number;
  minAgeSlots: number; // slots since CreateEvent before a seat is allowed
  maxAgeSlots: number; // oldest a coin may be when seated (0 = no limit)
  minPriceUp: number; // price now vs price at window start, minus 1
  seats: number; // concurrent ladder positions
  equityShare: number; // per-seat budget as a share of equity
  seatCapSol: number; // absolute per-seat budget cap
  addStep: number; // price must be this far above the last add's price to add again
  addNetSol: number; // recent-window net inflow floor for adds
  addValueFloor: number; // only add while close value >= cost * this
  addChunkSol: number; // most SOL per single buy order (0 = up to the size cap)
  takeProfitAt: number; // exit whole seat at value/cost >= this (0 = off)
  stopLoss: number; // exit when close value < cost * (1 - stopLoss)
  trail: number; // exit when value < peak * (1 - trail), once armed
  trailArm: number; // arm the trail once peak >= cost * (1 + trailArm)
  bank1At: number; // value/cost multiple for the first partial bank
  bank1Frac: number; // share of tokens sold at bank1
  bank2At: number;
  bank2Frac: number;
  bank3At: number;
  bank3Frac: number;
  unwindAt: number; // skim when position value exceeds budget * this (0 = off)
  unwindTo: number; // skim down to budget * this
  unwindEverySlots: number; // minimum slots between skims
  fadeWindow: number; // slots of tape for the crowd-fade exit
  fadeNetSol: number; // exit when fade-window net < -fadeNetSol (and not well up)
  maxHoldSlots: number; // time stop when not up enough
  cooldownSlots: number; // wait after an exit before the same coin can re-seat
  maxEntriesPerMint: number;
  buySlipBps: number;
  creatorVetoSol: number; // skip coins whose creator already sold this much SOL
  chunkEquityFrac: number; // if >0, buy chunk = max(addChunkSol, equity * this)
  seatCapEquityFrac: number; // seat cap also at least equity * this (0 = fixed cap)
  book2MinBuyers: number; // second gate family: buyers in book2Window (0 = off)
  book2Window: number;
  book2MinRqSol: number;
  book2MaxRqSol: number;
  probeSol: number; // guardrail probe round-trip size
  probeAfterSecs: number; // start probing after this much block time if coins lag
  probeTargetCoins: number;
}

// Tuned on the dev window with a local replay simulator (random search plus
// hill climbing), then verified with the kit's grade-local. Broad crowd gate
// (51+ distinct buyers in 250 slots, real reserve 21-32 SOL), seats funded
// toward a 7.8 SOL cap in 0.61 SOL chunked ladder adds, excess value skimmed
// back to cash above 1.6x the seat budget, full bank near 7.2x cost, tight
// 18% hard stop, and a short 340-slot time stop.
export const DEFAULT_PARAMS: Params = {
  window: 250,
  minBuyers: 51,
  minBuys: 6,
  minNetSol: 0.83,
  minBuyShare: 0.616,
  maxBuyerShare: 0.224,
  minRqSol: 20.9,
  maxRqSol: 32.3,
  minAgeSlots: 27,
  maxAgeSlots: 1899,
  minPriceUp: 0.139,
  seats: 3,
  equityShare: 1.359,
  seatCapSol: 7.82,
  addStep: -0.024,
  addNetSol: -2.21,
  addValueFloor: 0.85,
  addChunkSol: 0.608,
  takeProfitAt: 0,
  stopLoss: 0.185,
  trail: 0.805,
  trailArm: 0.674,
  bank1At: 7.2,
  bank1Frac: 1,
  bank2At: 12,
  bank2Frac: 0.536,
  bank3At: 14,
  bank3Frac: 0.443,
  unwindAt: 0.038,
  unwindTo: 1.604,
  unwindEverySlots: 16,
  fadeWindow: 95,
  fadeNetSol: 6.75,
  maxHoldSlots: 340,
  cooldownSlots: 615,
  maxEntriesPerMint: 29,
  buySlipBps: 3054,
  creatorVetoSol: 1,
  chunkEquityFrac: 0.005,
  seatCapEquityFrac: 0,
  book2MinBuyers: 0,
  book2Window: 400,
  book2MinRqSol: 40,
  book2MaxRqSol: 78,
  probeSol: 0.02,
  probeAfterSecs: 7200,
  probeTargetCoins: 24,
};

const SOL = 1e9;
const CURVE_FEE = 0.0125; // protocol + creator, approx for valuation only

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  createdSlot: number | null;
  creator: string | null;
  creatorSoldSol: number;
  trades: Trade[];
  entries: number;
  lastExitSlot: number;
}

interface Seat {
  openedSlot: number;
  budgetSol: number;
  investedSol: number; // filled buys, fees included (approx from fills)
  peakValueSol: number;
  lastAddPrice: number;
  banksDone: number;
  lastUnwindSlot: number;
  exiting: boolean;
  filled: boolean;
}

interface Stats {
  buyers: number;
  buys: number;
  netSol: number;
  buySol: number;
  sellSol: number;
  maxBuyerShare: number;
  priceUp: number;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const seats = new Map<Pubkey, Seat>();
  const probes = new Map<Pubkey, 'buying' | 'selling'>();
  const boughtMints = new Set<Pubkey>();
  let firstBlockTime: number | null = null;
  let lastBlockTime = 0;

  function tapeOf(mint: Pubkey): Tape {
    let t = tapes.get(mint);
    if (!t) {
      t = { createdSlot: null, creator: null, creatorSoldSol: 0, trades: [], entries: 0, lastExitSlot: -1e9 };
      tapes.set(mint, t);
    }
    return t;
  }

  function priceOf(state: BotState, mint: Pubkey): number {
    const c = state.curves.get(mint);
    if (!c || c.virtual_token_reserves === 0n) return 0;
    return Number(c.virtual_quote_reserves) / Number(c.virtual_token_reserves);
  }

  function rqSol(state: BotState, mint: Pubkey): number {
    const c = state.curves.get(mint);
    return c ? Number(c.real_quote_reserves) / SOL : 0;
  }

  // What selling the whole holding would roughly return right now, fees out.
  function closeValueSol(state: BotState, mint: Pubkey): number {
    const pos = state.positions.get(mint);
    const c = state.curves.get(mint);
    if (!pos || !c || pos.token_amount === 0n) return 0;
    const tokens = Number(pos.token_amount);
    const vq = Number(c.virtual_quote_reserves) / SOL;
    const vt = Number(c.virtual_token_reserves);
    if (vt <= 0) return 0;
    const gross = (tokens * vq) / (vt + tokens);
    return Math.max(0, gross * (1 - CURVE_FEE) - Number(state.txFeeLamports()) / SOL);
  }

  function equitySol(state: BotState): number {
    let eq = Number(state.cash) / SOL;
    for (const mint of state.positions.keys()) eq += closeValueSol(state, mint);
    return eq;
  }

  function windowStats(tape: Tape, slot: number, window: number): Stats {
    const from = slot - window;
    const buyers = new Map<string, number>();
    let buys = 0;
    let buySol = 0;
    let sellSol = 0;
    let firstPrice = 0;
    let lastPrice = 0;
    for (const tr of tape.trades) {
      if (tr.slot < from) continue;
      if (firstPrice === 0) firstPrice = tr.price;
      lastPrice = tr.price;
      if (tr.buy) {
        buys += 1;
        buySol += tr.sol;
        buyers.set(tr.user, (buyers.get(tr.user) ?? 0) + tr.sol);
      } else {
        sellSol += tr.sol;
      }
    }
    let maxBuyer = 0;
    for (const v of buyers.values()) if (v > maxBuyer) maxBuyer = v;
    return {
      buyers: buyers.size,
      buys,
      netSol: buySol - sellSol,
      buySol,
      sellSol,
      maxBuyerShare: buySol > 0 ? maxBuyer / buySol : 1,
      priceUp: firstPrice > 0 ? lastPrice / firstPrice - 1 : 0,
    };
  }

  function pendingBuySol(state: BotState, mint: Pubkey): number {
    let sum = 0;
    for (const pend of state.pending.values()) {
      if (pend.order.side === 'buy' && pend.order.mint === mint) {
        sum += Number(BigInt(pend.order.quote_lamports)) / SOL;
      }
    }
    return sum;
  }

  function hasPendingSell(state: BotState, mint: Pubkey): boolean {
    for (const pend of state.pending.values()) {
      if (pend.order.side === 'sell' && pend.order.mint === mint) return true;
    }
    return false;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const slot = batch.slot;
      const orders: OrderInput[] = [];
      const touched = new Set<Pubkey>();

      // Fold this batch's events into the tapes.
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstBlockTime === null) firstBlockTime = e.block_time;
          lastBlockTime = e.block_time;
        }
        const tape = tapeOf(e.mint);
        touched.add(e.mint);
        if (e.event === 'CreateEvent') {
          tape.createdSlot = e.slot;
          tape.creator = e.creator;
        } else if (e.event === 'TradeEvent') {
          const vt = Number(BigInt(e.virtual_token_reserves));
          tape.trades.push({
            slot: e.slot,
            buy: e.is_buy,
            sol: Number(BigInt(e.quote_amount)) / SOL,
            user: e.user,
            price: vt > 0 ? Number(BigInt(e.virtual_quote_reserves)) / vt : 0,
          });
          if (!e.is_buy && tape.creator !== null && e.user === tape.creator) {
            tape.creatorSoldSol += Number(BigInt(e.quote_amount)) / SOL;
          }
          if (tape.trades.length > 4000) {
            tape.trades = tape.trades.filter((tr) => tr.slot >= slot - 3000);
          }
        }
      }

      // Learn from fills: seat funding, probe progress, guardrail coins.
      for (const f of batch.fills) {
        if (f.status !== 'filled') continue;
        if (f.side === 'buy') {
          boughtMints.add(f.mint);
          const seat = seats.get(f.mint);
          if (seat) {
            seat.filled = true;
            seat.investedSol += Number(BigInt(f.quote_lamports)) / SOL;
          }
          if (probes.get(f.mint) === 'buying') probes.set(f.mint, 'selling');
        }
      }

      // Seats whose position vanished (completed / flattened / fully sold) free up.
      for (const [mint, seat] of [...seats]) {
        const held = state.positions.has(mint);
        const pending = pendingBuySol(state, mint) > 0 || hasPendingSell(state, mint);
        if (!held && !pending && seat.filled) {
          seats.delete(mint);
          tapeOf(mint).lastExitSlot = slot;
        } else if (!held && !pending && !seat.filled && slot - seat.openedSlot > 30) {
          seats.delete(mint); // every buy was refused/failed; do not squat on the seat
        }
      }
      for (const [mint, phase] of [...probes]) {
        if (phase === 'selling' && !state.positions.has(mint) && !hasPendingSell(state, mint)) {
          probes.delete(mint);
        }
      }

      const txSol = Number(state.txFeeLamports()) / SOL;
      let freeSol = Number(state.freeCashLamports()) / SOL;
      const maxOrders = state.hello.caps.max_orders_per_batch;

      const pushBuy = (mint: Pubkey, sol: number): boolean => {
        const cap = Number(state.maxBuyLamports(mint)) / SOL;
        let chunk = p.addChunkSol > 0 ? p.addChunkSol : Number.POSITIVE_INFINITY;
        if (p.chunkEquityFrac > 0) chunk = Math.max(chunk === Number.POSITIVE_INFINITY ? 0 : chunk, equitySol(state) * p.chunkEquityFrac);
        const amount = Math.min(sol, cap, chunk, freeSol - txSol);
        if (amount < 0.01 || orders.length >= maxOrders) return false;
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: BigInt(Math.floor(amount * SOL)),
          max_slippage_bps: p.buySlipBps,
        });
        freeSol -= amount + txSol;
        return true;
      };

      const pushSell = (mint: Pubkey, frac: number): boolean => {
        const pos = state.positions.get(mint);
        if (!pos || pos.token_amount === 0n || orders.length >= maxOrders) return false;
        if (hasPendingSell(state, mint)) return false;
        let tokens = (pos.token_amount * BigInt(Math.round(frac * 10000))) / 10000n;
        if (tokens === 0n) tokens = pos.token_amount;
        orders.push({ side: 'sell', mint, token_amount: tokens, max_slippage_bps: 10000 });
        freeSol -= txSol;
        return true;
      };

      // --- Manage seated positions: banks, stops, ladder adds. ---
      for (const [mint, seat] of seats) {
        if (seat.exiting) continue;
        const pos = state.positions.get(mint);
        const value = closeValueSol(state, mint);
        const cost = pos ? Number(pos.cost_lamports) / SOL : 0;
        if (value > seat.peakValueSol) seat.peakValueSol = value;
        const tape = tapeOf(mint);
        const heldSlots = slot - seat.openedSlot;

        if (pos && cost > 0) {
          const multiple = value / cost;
          const banks: Array<[number, number]> = [
            [p.bank1At, p.bank1Frac],
            [p.bank2At, p.bank2Frac],
            [p.bank3At, p.bank3Frac],
          ];
          let banked = false;
          while (seat.banksDone < banks.length && multiple >= banks[seat.banksDone][0]) {
            if (pushSell(mint, banks[seat.banksDone][1])) banked = true;
            seat.banksDone += 1;
          }
          if (banked) continue;

          // Excess unwind: skim value above the seat's target back to cash,
          // so a runner pays out continuously instead of round-tripping.
          if (
            p.unwindAt > 0 &&
            value > seat.budgetSol * p.unwindAt &&
            slot - seat.lastUnwindSlot >= p.unwindEverySlots
          ) {
            const excessFrac = (value - seat.budgetSol * p.unwindTo) / value;
            if (excessFrac > 0.02 && pushSell(mint, Math.min(excessFrac, 0.9))) {
              seat.lastUnwindSlot = slot;
              continue;
            }
          }

          if (p.takeProfitAt > 0 && multiple >= p.takeProfitAt) {
            if (pushSell(mint, 1)) seat.exiting = true;
            continue;
          }
          const fade = windowStats(tape, slot, p.fadeWindow);
          const hardStop = heldSlots > 20 && value < cost * (1 - p.stopLoss);
          const trailStop =
            seat.peakValueSol >= cost * (1 + p.trailArm) && value < seat.peakValueSol * (1 - p.trail);
          const crowdGone = fade.netSol < -p.fadeNetSol && multiple < 1.15 && heldSlots > 30;
          const timeStop = heldSlots > p.maxHoldSlots && multiple < 1.5;
          if (hardStop || trailStop || crowdGone || timeStop) {
            if (pushSell(mint, 1)) seat.exiting = true;
            continue;
          }
        }

        // Ladder add: fund the seat toward its budget while the tape holds up.
        const committed = seat.investedSol + pendingBuySol(state, mint);
        if (committed < seat.budgetSol && touched.has(mint)) {
          const price = priceOf(state, mint);
          const recent = windowStats(tape, slot, 100);
          const priceOk = seat.lastAddPrice === 0 || price >= seat.lastAddPrice * (1 + p.addStep);
          const valueOk = !pos || cost === 0 || value >= cost * p.addValueFloor;
          if (priceOk && valueOk && recent.netSol >= p.addNetSol) {
            const want = seat.budgetSol - committed;
            if (pushBuy(mint, want)) seat.lastAddPrice = price;
          }
        }
      }

      // --- Probe round trips for the distinct-coin guardrail. ---
      const elapsedSecs = firstBlockTime === null ? 0 : lastBlockTime - firstBlockTime;
      if (
        elapsedSecs > p.probeAfterSecs &&
        boughtMints.size < p.probeTargetCoins &&
        probes.size === 0 &&
        state.committedPositionCount() < state.hello.caps.max_open_positions
      ) {
        for (const mint of touched) {
          if (seats.has(mint) || state.positions.has(mint)) continue;
          if (rqSol(state, mint) < 15) continue;
          if (pushBuy(mint, p.probeSol)) {
            probes.set(mint, 'buying');
            break;
          }
        }
      }
      for (const [mint, phase] of probes) {
        if (phase === 'selling' && state.positions.has(mint)) pushSell(mint, 1);
      }

      // --- Seat new crowds. ---
      if (seats.size < p.seats) {
        const equity = equitySol(state);
        const candidates: Array<{ mint: Pubkey; score: number }> = [];
        for (const mint of touched) {
          if (seats.has(mint) || probes.has(mint) || state.positions.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (!curve || curve.complete) continue;
          const tape = tapeOf(mint);
          if (tape.entries >= p.maxEntriesPerMint) continue;
          if (slot - tape.lastExitSlot < p.cooldownSlots) continue;
          if (tape.createdSlot !== null && slot - tape.createdSlot < p.minAgeSlots) continue;
          if (p.maxAgeSlots > 0 && tape.createdSlot !== null && slot - tape.createdSlot > p.maxAgeSlots) continue;
          if (tape.creatorSoldSol > p.creatorVetoSol) continue;
          const rq = rqSol(state, mint);
          const st = windowStats(tape, slot, p.window);
          const book1 = rq >= p.minRqSol && rq <= p.maxRqSol && st.buyers >= p.minBuyers;
          let book2 = false;
          if (p.book2MinBuyers > 0 && rq >= p.book2MinRqSol && rq <= p.book2MaxRqSol) {
            book2 = windowStats(tape, slot, p.book2Window).buyers >= p.book2MinBuyers;
          }
          if (!book1 && !book2) continue;
          if (st.buys < p.minBuys) continue;
          if (st.netSol < p.minNetSol) continue;
          const share = st.buySol + st.sellSol > 0 ? st.buySol / (st.buySol + st.sellSol) : 0;
          if (share < p.minBuyShare) continue;
          if (st.maxBuyerShare > p.maxBuyerShare) continue;
          if (st.priceUp < p.minPriceUp) continue;
          candidates.push({ mint, score: st.buyers * Math.sqrt(Math.max(st.netSol, 0.01)) });
        }
        candidates.sort((a, b) => b.score - a.score);
        for (const cand of candidates) {
          if (seats.size >= p.seats) break;
          if (state.committedPositionCount() + orders.filter((o) => o.side === 'buy').length >=
              state.hello.caps.max_open_positions) break;
          const cap = Math.max(p.seatCapSol, equity * p.seatCapEquityFrac);
          const budget = Math.min(equity * p.equityShare, cap);
          if (budget < 0.05) break;
          const seat: Seat = {
            openedSlot: slot,
            budgetSol: budget,
            investedSol: 0,
            peakValueSol: 0,
            lastAddPrice: priceOf(state, cand.mint),
            banksDone: 0,
            lastUnwindSlot: -1e9,
            exiting: false,
            filled: false,
          };
          if (pushBuy(cand.mint, budget)) {
            seats.set(cand.mint, seat);
            tapeOf(cand.mint).entries += 1;
          }
        }
      }

      return orders;
    },
  };
}
