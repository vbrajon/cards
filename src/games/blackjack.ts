import {
  ANSI,
  createDeck52,
  formatCardAnsi,
  formatHandAnsi,
  type StandardCard,
} from "../core/cards";
import {
  type BaseGameState,
  type GameEngine,
  type GameEvent,
  type GameScore,
  type TransitionResult,
  type WinnerInfo,
} from "../core/engine";
import { SeededRNG } from "../core/rng";

export function evaluateBlackjackHand(cards: readonly StandardCard[]): { total: number; soft: boolean; isBlackjack: boolean } {
  let total = 0;
  let aces = 0;
  for (const c of cards) {
    if (c.rank === "A") { total += 11; aces++; }
    else if (c.rank === "K" || c.rank === "Q" || c.rank === "J") total += 10;
    else total += parseInt(c.rank, 10);
  }
  while (total > 21 && aces > 0) {
    total -= 10;
    aces--;
  }
  return { total, soft: aces > 0, isBlackjack: cards.length === 2 && total === 21 };
}

export interface BlackjackConfig {
  readonly handsToPlay: number;
  readonly startingBankroll: number;
  readonly baseBet: number;
  readonly numDecks: number;
}

export type BlackjackAction =
  | { readonly type: "hit" }
  | { readonly type: "stand" }
  | { readonly type: "double" }
  | { readonly type: "split" };

export interface BlackjackHandSlot {
  readonly cards: readonly StandardCard[];
  readonly bet: number;
  readonly doubled: boolean;
  readonly done: boolean;
}

export interface BlackjackState extends BaseGameState {
  readonly gameId: "blackjack";
  readonly config: BlackjackConfig;
  readonly phase: "play" | "game_over";
  readonly shoe: readonly StandardCard[];
  readonly discardCount: number;
  readonly dealerHand: readonly StandardCard[];
  readonly playerHands: readonly BlackjackHandSlot[];
  readonly activeHandIndex: number;
  readonly bankroll: number;
  readonly handsWon: number;
  readonly handsLost: number;
  readonly handsPushed: number;
}

export interface BlackjackView {
  readonly phase: BlackjackState["phase"];
  readonly dealerUpcard: StandardCard;
  readonly activeHand: BlackjackHandSlot;
  readonly bankroll: number;
  readonly roundNumber: number;
  readonly handsToPlay: number;
}

function createShoe(rng: SeededRNG, numDecks: number): StandardCard[] {
  const all: StandardCard[] = [];
  for (let d = 0; d < numDecks; d++) all.push(...createDeck52(d));
  return rng.shuffle(all);
}

function dealBlackjackRound(
  shoe: StandardCard[],
  rng: SeededRNG,
  config: BlackjackConfig,
  bankroll: number,
  handsWon: number,
  handsLost: number,
  handsPushed: number,
  roundNumber: number,
  seed: number,
  history: readonly GameEvent[],
): BlackjackState {
  let s = [...shoe];
  let discardCount = config.numDecks * 52 - s.length;
  if (s.length < 20) {
    s = createShoe(rng, config.numDecks);
    discardCount = 0;
  }
  const bet = Math.min(config.baseBet, Math.max(10, bankroll));
  const pCards = [s.pop()!, s.pop()!];
  const dCards = [s.pop()!, s.pop()!];
  const playerSlot: BlackjackHandSlot = { cards: pCards, bet, doubled: false, done: false };
  const state: BlackjackState = {
    gameId: "blackjack",
    seed,
    rngState: rng.getState(),
    playerNames: ["Joueur"],
    roundNumber,
    phase: "play",
    config,
    shoe: s,
    discardCount,
    dealerHand: dCards,
    playerHands: [playerSlot],
    activeHandIndex: 0,
    bankroll: bankroll - bet,
    handsWon,
    handsLost,
    handsPushed,
    history,
  };

  // Auto-resolve natural Blackjack!
  if (evaluateBlackjackHand(pCards).isBlackjack || evaluateBlackjackHand(dCards).isBlackjack) {
    return settleBlackjackRound(state, []).state;
  }
  return state;
}

function settleBlackjackRound(state: BlackjackState, events: GameEvent[]): TransitionResult<BlackjackState> {
  const shoe = [...state.shoe];
  const dealerHand = [...state.dealerHand];
  const anyLive = state.playerHands.some((h) => evaluateBlackjackHand(h.cards).total <= 21);
  // Dealer draws to 17 (stands on all 17s)
  if (anyLive) {
    while (evaluateBlackjackHand(dealerHand).total < 17 && shoe.length > 0) {
      dealerHand.push(shoe.pop()!);
    }
  }

  const dEval = evaluateBlackjackHand(dealerHand);
  let bankroll = state.bankroll;
  let handsWon = state.handsWon;
  let handsLost = state.handsLost;
  let handsPushed = state.handsPushed;

  for (const slot of state.playerHands) {
    const pEval = evaluateBlackjackHand(slot.cards);
    const isSplit = state.playerHands.length > 1;
    if (pEval.total > 21) {
      handsLost++;
      events.push({ type: "hand_end", message: `Main #${state.roundNumber}: BUST (${pEval.total}) -> -${slot.bet}` });
    } else if (pEval.isBlackjack && !isSplit && !dEval.isBlackjack) {
      const payout = Math.round(slot.bet * 2.5); // 3:2!
      bankroll += payout;
      handsWon++;
      events.push({ type: "hand_end", message: `Main #${state.roundNumber}: BLACKJACK 3:2 ! (+${payout - slot.bet})` });
    } else if (dEval.isBlackjack && !(pEval.isBlackjack && !isSplit)) {
      handsLost++;
      events.push({ type: "hand_end", message: `Main #${state.roundNumber}: Blackjack Croupier -> -${slot.bet}` });
    } else if (dEval.total > 21 || pEval.total > dEval.total) {
      bankroll += slot.bet * 2;
      handsWon++;
      events.push({ type: "hand_end", message: `Main #${state.roundNumber}: Gagné (${pEval.total} vs ${dEval.total}) -> +${slot.bet}` });
    } else if (pEval.total === dEval.total) {
      bankroll += slot.bet;
      handsPushed++;
      events.push({ type: "hand_end", message: `Main #${state.roundNumber}: Égalité (${pEval.total})` });
    } else {
      handsLost++;
      events.push({ type: "hand_end", message: `Main #${state.roundNumber}: Perdu (${pEval.total} vs ${dEval.total}) -> -${slot.bet}` });
    }
  }

  if (state.roundNumber >= state.config.handsToPlay || bankroll <= 0) {
    events.push({ type: "game_over", message: `FIN BLACKJACK : Bankroll ${bankroll} (${handsWon}G / ${handsPushed}N / ${handsLost}P)` });
    return {
      state: {
        ...state,
        phase: "game_over",
        shoe,
        dealerHand,
        bankroll,
        handsWon,
        handsLost,
        handsPushed,
        history: [...state.history, ...events],
      },
      events,
    };
  }

  const rng = SeededRNG.fromState(state.rngState);
  const next = dealBlackjackRound(
    shoe,
    rng,
    state.config,
    bankroll,
    handsWon,
    handsLost,
    handsPushed,
    state.roundNumber + 1,
    state.seed,
    [...state.history, ...events],
  );
  return { state: next, events };
}

export const BlackjackEngine: GameEngine<BlackjackState, BlackjackAction, BlackjackConfig, BlackjackView> = {
  id: "blackjack",
  name: "Blackjack",
  category: "casino",
  description: "Blackjack casino (sabot 6 jeux, Hit/Stand/Double/Split, Blackjack 3:2, croupier tire à 16 / reste à 17)",
  minPlayers: 1,
  maxPlayers: 1,
  defaultConfig: { handsToPlay: 12, startingBankroll: 1000, baseBet: 50, numDecks: 6 },

  createInitialState(config?: Partial<BlackjackConfig>, seed = 42): BlackjackState {
    const full: BlackjackConfig = { ...this.defaultConfig, ...config };
    const rng = new SeededRNG(seed);
    const shoe = createShoe(rng, full.numDecks);
    return dealBlackjackRound(shoe, rng, full, full.startingBankroll, 0, 0, 0, 1, seed, [
      { type: "match_start", message: `Session Blackjack (${full.handsToPlay} mains, bankroll ${full.startingBankroll}) !` },
    ]);
  },

  getCurrentPlayer(): number {
    return 0;
  },

  getLegalActions(state: BlackjackState): BlackjackAction[] {
    if (state.phase === "game_over") return [];
    const slot = state.playerHands[state.activeHandIndex]!;
    const actions: BlackjackAction[] = [{ type: "hit" }, { type: "stand" }];
    if (slot.cards.length === 2 && state.bankroll >= slot.bet) {
      actions.push({ type: "double" });
      if (state.playerHands.length === 1 && slot.cards[0]!.rank === slot.cards[1]!.rank) {
        actions.push({ type: "split" });
      }
    }
    return actions;
  },

  applyAction(state: BlackjackState, action: BlackjackAction): TransitionResult<BlackjackState> {
    const events: GameEvent[] = [];
    const shoe = [...state.shoe];
    const hands = state.playerHands.map((h) => ({ ...h, cards: [...h.cards] }));
    const idx = state.activeHandIndex;
    const slot = hands[idx]!;
    let bankroll = state.bankroll;

    const advanceOrSettle = (updated: BlackjackState): TransitionResult<BlackjackState> => {
      const nextIdx = updated.playerHands.findIndex((h, i) => i > idx && !h.done);
      if (nextIdx >= 0) {
        return { state: { ...updated, activeHandIndex: nextIdx, history: [...updated.history, ...events] }, events };
      }
      return settleBlackjackRound(updated, events);
    };

    if (action.type === "stand") {
      slot.done = true;
      return advanceOrSettle({ ...state, playerHands: hands });
    }

    if (action.type === "hit") {
      const drawn = shoe.pop()!;
      slot.cards.push(drawn);
      const ev = evaluateBlackjackHand(slot.cards);
      events.push({ type: "hit", message: `Tirer -> ${formatCardAnsi(drawn)} (total: ${ev.total})` });
      if (ev.total >= 21) {
        slot.done = true;
        return advanceOrSettle({ ...state, shoe, playerHands: hands });
      }
      return { state: { ...state, shoe, playerHands: hands, history: [...state.history, ...events] }, events };
    }

    if (action.type === "double") {
      bankroll -= slot.bet;
      slot.bet *= 2;
      slot.doubled = true;
      const drawn = shoe.pop()!;
      slot.cards.push(drawn);
      slot.done = true;
      events.push({ type: "double", message: `Doubler (${slot.bet}) -> ${formatCardAnsi(drawn)}` });
      return advanceOrSettle({ ...state, shoe, playerHands: hands, bankroll });
    }

    // Split
    bankroll -= slot.bet;
    const c1 = slot.cards[0]!;
    const c2 = slot.cards[1]!;
    const splitHands: BlackjackHandSlot[] = [
      { cards: [c1, shoe.pop()!], bet: slot.bet, doubled: false, done: false },
      { cards: [c2, shoe.pop()!], bet: slot.bet, doubled: false, done: false },
    ];
    events.push({ type: "split", message: `Split (${formatCardAnsi(c1)} / ${formatCardAnsi(c2)}) !` });
    return {
      state: { ...state, shoe, playerHands: splitHands, activeHandIndex: 0, bankroll, history: [...state.history, ...events] },
      events,
    };
  },

  getPlayerView(state: BlackjackState): BlackjackView {
    return {
      phase: state.phase,
      dealerUpcard: state.dealerHand[0]!,
      activeHand: state.playerHands[state.activeHandIndex]!,
      bankroll: state.bankroll,
      roundNumber: state.roundNumber,
      handsToPlay: state.config.handsToPlay,
    };
  },

  isGameOver(state: BlackjackState): boolean {
    return state.phase === "game_over";
  },

  getScores(state: BlackjackState): GameScore[] {
    return [{ playerId: 0, name: "Joueur", score: state.bankroll }];
  },

  getWinner(state: BlackjackState): WinnerInfo | null {
    if (state.phase !== "game_over") return null;
    const profit = state.bankroll - state.config.startingBankroll;
    return {
      winners: profit >= 0 ? [0] : [],
      reason: `Bankroll finale: ${state.bankroll} (${profit >= 0 ? "+" : ""}${profit}, ${state.handsWon}G/${state.handsPushed}N/${state.handsLost}P)`,
    };
  },

  formatAction(action: BlackjackAction): string {
    switch (action.type) {
      case "hit": return "Tirer (Hit)";
      case "stand": return "Rester (Stand)";
      case "double": return "Doubler (Double)";
      case "split": return "Séparer (Split)";
    }
  },

  renderState(state: BlackjackState): string {
    const slot = state.playerHands[state.activeHandIndex]!;
    const pEval = evaluateBlackjackHand(slot.cards);
    const lines = [
      `${ANSI.bold}${ANSI.brightGreen}═══ BLACKJACK — Main #${state.roundNumber}/${state.config.handsToPlay} | Bankroll: ${state.bankroll} ═══${ANSI.reset}`,
      `Croupier : ${state.phase === "game_over" ? formatHandAnsi(state.dealerHand) : `${formatCardAnsi(state.dealerHand[0]!)} 🂠`}`,
      `Joueur   : ${formatHandAnsi(slot.cards)} (Total: ${pEval.total}${pEval.soft ? " souple" : ""}, Mise: ${slot.bet})`,
    ];
    return lines.join("\n");
  },

  checkInvariants(state: BlackjackState): string[] {
    const errs: string[] = [];
    const expectedTotal = state.config.numDecks * 52;
    const active = state.dealerHand.length + state.playerHands.reduce((s, h) => s + h.cards.length, 0);
    if (state.shoe.length + active + state.discardCount !== expectedTotal) {
      errs.push(`Shoe conservation mismatch: ${state.shoe.length}+${active}+${state.discardCount} != ${expectedTotal}`);
    }
    return errs;
  },
};
