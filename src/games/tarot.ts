import {
  ANSI,
  createTarotDeck78,
  formatCardAnsi,
  formatHandAnsi,
  removeCardById,
  sortTarotCards,
  STANDARD_SUITS,
  suitFrenchName,
  suitSymbol,
  type Suit,
  type TarotCard,
  type TarotSuitRank,
} from "../core/cards";
import {
  defaultPlayerNames,
  type BaseGameState,
  type GameEngine,
  type GameEvent,
  type GameScore,
  type TransitionResult,
  type WinnerInfo,
} from "../core/engine";
import { SeededRNG } from "../core/rng";
import type { TrickPlay } from "../core/trick";

export type TarotBidType = "pass" | "prise" | "garde" | "garde_sans" | "garde_contre";

export const TAROT_BID_ORDER: readonly TarotBidType[] = [
  "pass",
  "prise",
  "garde",
  "garde_sans",
  "garde_contre",
];

export const TAROT_BID_MULTIPLIER: Record<Exclude<TarotBidType, "pass">, number> = {
  prise: 1,
  garde: 2,
  garde_sans: 4,
  garde_contre: 6,
};

export const TAROT_BID_LABEL: Record<TarotBidType, string> = {
  pass: "Passe",
  prise: "Petite (Prise ×1)",
  garde: "Garde (×2)",
  garde_sans: "Garde Sans (×4)",
  garde_contre: "Garde Contre (×6)",
};

export function isTarotOudler(card: TarotCard): boolean {
  return (
    card.kind === "tarot_excuse" ||
    (card.kind === "tarot_trump" && (card.number === 1 || card.number === 21))
  );
}

/** Exact FFT card value in half-points (so 4.5 -> 9, 0.5 -> 1; total deck = 182 half-points = 91.0 pts) */
export function tarotCardHalfPoints(card: TarotCard): number {
  if (isTarotOudler(card)) return 9; // 4.5
  if (card.kind === "tarot_suit") {
    if (card.rank === 14) return 9; // Roi 4.5
    if (card.rank === 13) return 7; // Dame 3.5
    if (card.rank === 12) return 5; // Cavalier 2.5
    if (card.rank === 11) return 3; // Valet 1.5
  }
  return 1; // 0.5
}

export function tarotContractThreshold(oudlers: number): number {
  switch (oudlers) {
    case 0: return 56;
    case 1: return 51;
    case 2: return 41;
    default: return 36;
  }
}

export interface TarotConfig {
  readonly numPlayers: 3 | 4 | 5;
  readonly targetScore: number;
  readonly maxRounds: number;
  readonly playerNames?: readonly string[];
}

export type TarotAction =
  | { readonly type: "bid"; readonly bid: TarotBidType; readonly declareChelem?: boolean }
  | { readonly type: "call_card"; readonly suit: Suit; readonly rank: TarotSuitRank }
  | { readonly type: "discard_card"; readonly cardId: string; readonly declareChelem?: boolean }
  | { readonly type: "play_card"; readonly cardId: string };

export interface TarotRoundResult {
  readonly roundNumber: number;
  readonly taker: number;
  readonly takerName: string;
  readonly bid: Exclude<TarotBidType, "pass">;
  readonly bidLabel: string;
  readonly multiplier: number;
  readonly attackPoints: number;
  readonly defensePoints: number;
  readonly oudlers: number;
  readonly threshold: number;
  readonly diff: number;
  readonly won: boolean;
  readonly unitScore: number;
  readonly petitAuBoutSide: "attack" | "defense" | null;
  readonly poigneeBonus: number;
  readonly chelemDeclared?: boolean;
  readonly chelemBonus: number;
  readonly deltas: readonly number[];
  readonly scores: readonly number[];
  readonly partner?: number | null;
  readonly calledCard?: { readonly suit: Suit; readonly rank: TarotSuitRank } | null;
}

export interface TarotState extends BaseGameState {
  readonly gameId: "tarot";
  readonly config: TarotConfig;
  readonly phase: "bidding" | "call_king" | "discard" | "play" | "game_over";
  readonly dealer: number;
  readonly currentPlayer: number;
  readonly hands: readonly (readonly TarotCard[])[];
  readonly chien: readonly TarotCard[];
  readonly chienSize: number;
  readonly ecart: readonly TarotCard[];
  readonly bidsDone: number;
  readonly passedPlayers: readonly boolean[];
  readonly highestBid: Exclude<TarotBidType, "pass"> | null;
  readonly taker: number | null;
  readonly calledCard: { readonly suit: Suit; readonly rank: TarotSuitRank } | null;
  readonly partner: number | null; // 5-player partner (hidden until revealed, tracked in engine)
  readonly partnerRevealed: boolean;
  readonly currentTrick: readonly TrickPlay<TarotCard>[];
  readonly lastTrick: readonly TrickPlay<TarotCard>[] | null;
  readonly completedTricks: readonly (readonly TrickPlay<TarotCard>[])[];
  readonly committedEcart: readonly TarotCard[];
  readonly tricksPlayed: number;
  readonly totalTricksPerRound: number;
  readonly attackCards: readonly TarotCard[];
  readonly defenseCards: readonly TarotCard[];
  readonly attackTricksWon: number;
  readonly defenseTricksWon: number;
  readonly excusePlayedByAttack: boolean | null;
  readonly excuseWonBySameSide: boolean | null;
  readonly petitAuBoutSide: "attack" | "defense" | null;
  readonly poigneeBonus: number;
  readonly chelemDeclared?: boolean;
  readonly scores: readonly number[];
  readonly lastRoundResult: TarotRoundResult | null;
}

export interface TarotView {
  readonly playerId: number;
  readonly numPlayers: 3 | 4 | 5;
  readonly phase: TarotState["phase"];
  readonly hand: readonly TarotCard[];
  readonly handSizes: readonly number[];
  readonly dealer: number;
  readonly currentPlayer: number;
  readonly highestBid: Exclude<TarotBidType, "pass"> | null;
  readonly taker: number | null;
  readonly calledCard: { readonly suit: Suit; readonly rank: TarotSuitRank } | null;
  readonly knownPartner: number | null;
  readonly chienSize: number;
  readonly ecartRemaining: number;
  readonly currentTrick: readonly TrickPlay<TarotCard>[];
  readonly playedTricks: readonly (readonly TrickPlay<TarotCard>[])[];
  readonly myEcart: readonly TarotCard[];
  readonly passedPlayers: readonly boolean[];
  readonly attackTricksWon: number;
  readonly defenseTricksWon: number;
  readonly tricksPlayed: number;
  readonly totalTricksPerRound: number;
  readonly scores: readonly number[];
  readonly targetScore: number;
  readonly roundNumber: number;
}

function dealTarotRound(
  rng: SeededRNG,
  dealer: number,
  config: TarotConfig,
  scores: readonly number[],
  roundNumber: number,
  seed: number,
  playerNames: readonly string[],
  history: readonly GameEvent[],
  lastRoundResult: TarotRoundResult | null = null,
): TarotState {
  const n = config.numPlayers;
  const chienSize = n === 5 ? 3 : 6;
  const cardsPerPlayer = (78 - chienSize) / n;
  const deck = rng.shuffle(createTarotDeck78());

  const hands: TarotCard[][] = Array.from({ length: n }, () => []);
  const chien: TarotCard[] = [];

  // Deal 3 by 3, placing chien cards in between
  let idx = 0;
  for (let p = 0; p < n; p++) {
    for (let k = 0; k < cardsPerPlayer; k++) {
      hands[p]!.push(deck[idx++]!);
    }
  }
  while (idx < 78) chien.push(deck[idx++]!);

  return {
    gameId: "tarot",
    seed,
    rngState: rng.getState(),
    playerNames,
    roundNumber,
    phase: "bidding",
    config,
    dealer,
    currentPlayer: (dealer + 1) % n,
    hands: hands.map((h) => sortTarotCards(h)),
    chien,
    chienSize,
    ecart: [],
    bidsDone: 0,
    passedPlayers: Array(n).fill(false),
    highestBid: null,
    taker: null,
    calledCard: null,
    partner: null,
    partnerRevealed: false,
    currentTrick: [],
    lastTrick: null,
    completedTricks: [],
    committedEcart: [],
    tricksPlayed: 0,
    totalTricksPerRound: cardsPerPlayer,
    attackCards: [],
    defenseCards: [],
    attackTricksWon: 0,
    defenseTricksWon: 0,
    excusePlayedByAttack: null,
    excuseWonBySameSide: null,
    petitAuBoutSide: null,
    poigneeBonus: 0,
    chelemDeclared: false,
    scores,
    lastRoundResult,
    history,
  };
}

export function getTarotLegalDiscardCards(hand: readonly TarotCard[]): TarotCard[] {
  // Cannot discard Oudlers (1, 21, Excuse) or Kings (rank 14).
  // Cannot discard trumps unless no non-King suit cards exist.
  const suitNonKings = hand.filter((c) => c.kind === "tarot_suit" && c.rank !== 14);
  if (suitNonKings.length > 0) return suitNonKings;
  const nonOudlerTrumps = hand.filter((c) => c.kind === "tarot_trump" && !isTarotOudler(c));
  if (nonOudlerTrumps.length > 0) return nonOudlerTrumps;
  return hand.filter((c) => !isTarotOudler(c));
}

export function getTarotLegalPlayCards(
  hand: readonly TarotCard[],
  trick: readonly TrickPlay<TarotCard>[],
  isFirstTrick: boolean,
  calledCard: { suit: Suit; rank: TarotSuitRank } | null,
  playerId: number,
  taker: number | null,
): TarotCard[] {
  const excuse = hand.filter((c) => c.kind === "tarot_excuse");

  if (trick.length === 0) {
    // On trick 1 in 5-player game, cannot lead the suit of the called King unless leading the called card itself (standard rule: relaxed if only suit left)
    if (isFirstTrick && calledCard && playerId !== taker) {
      const nonCalledSuit = hand.filter(
        (c) => !(c.kind === "tarot_suit" && c.suit === calledCard.suit && c.rank !== calledCard.rank),
      );
      if (nonCalledSuit.length > 0) return nonCalledSuit;
    }
    return [...hand];
  }

  // Find the first non-excuse card to determine demanded suit/trump
  const firstReal = trick.find((tp) => tp.card.kind !== "tarot_excuse");
  if (!firstReal) {
    // Only Excuse has been played so far: next player sets the suit freely
    return [...hand];
  }

  const highestTrump = trick.reduce((max, tp) => {
    if (tp.card.kind === "tarot_trump" && tp.card.number > max) return tp.card.number;
    return max;
  }, 0);

  if (firstReal.card.kind === "tarot_suit") {
    const ledSuit = firstReal.card.suit;
    const sameSuit = hand.filter((c) => c.kind === "tarot_suit" && c.suit === ledSuit);
    if (sameSuit.length > 0) {
      return [...sameSuit, ...excuse];
    }
    // Void in led suit: must trump (and overtrump if possible)
    const trumps = hand.filter((c) => c.kind === "tarot_trump");
    if (trumps.length > 0) {
      const higher = trumps.filter((c) => c.kind === "tarot_trump" && c.number > highestTrump);
      return [...(higher.length > 0 ? higher : trumps), ...excuse];
    }
    return [...hand];
  }

  // Trump was led: must play higher trump if possible, else any trump, else any card
  const trumps = hand.filter((c) => c.kind === "tarot_trump");
  if (trumps.length > 0) {
    const higher = trumps.filter((c) => c.kind === "tarot_trump" && c.number > highestTrump);
    return [...(higher.length > 0 ? higher : trumps), ...excuse];
  }
  return [...hand];
}

export function evaluateTarotTrickWinner(trick: readonly TrickPlay<TarotCard>[]): TrickPlay<TarotCard> {
  const firstReal = trick.find((tp) => tp.card.kind !== "tarot_excuse");
  if (!firstReal) return trick[0]!;

  let winner = firstReal;
  for (const tp of trick) {
    if (tp.card.kind === "tarot_excuse") continue;
    if (tp.card.kind === "tarot_trump") {
      if (winner.card.kind !== "tarot_trump" || tp.card.number > winner.card.number) {
        winner = tp;
      }
    } else if (tp.card.kind === "tarot_suit") {
      if (
        winner.card.kind === "tarot_suit" &&
        firstReal.card.kind === "tarot_suit" &&
        tp.card.suit === firstReal.card.suit &&
        tp.card.rank > winner.card.rank
      ) {
        winner = tp;
      }
    }
  }
  return winner;
}

function detectPoigneeBonus(hands: readonly (readonly TarotCard[])[], numPlayers: 3 | 4 | 5): { bonus: number; events: GameEvent[] } {
  const thresholds =
    numPlayers === 3 ? [13, 15, 18] : numPlayers === 4 ? [10, 13, 15] : [8, 10, 13];
  let total = 0;
  const events: GameEvent[] = [];
  for (let p = 0; p < numPlayers; p++) {
    const trumpCount = hands[p]!.filter((c) => c.kind === "tarot_trump" || c.kind === "tarot_excuse").length;
    if (trumpCount >= thresholds[2]!) {
      total += 40;
      events.push({ type: "poignee", playerId: p, message: `Triple Poignée (${trumpCount} atouts, +40 pts) !` });
    } else if (trumpCount >= thresholds[1]!) {
      total += 30;
      events.push({ type: "poignee", playerId: p, message: `Double Poignée (${trumpCount} atouts, +30 pts) !` });
    } else if (trumpCount >= thresholds[0]!) {
      total += 20;
      events.push({ type: "poignee", playerId: p, message: `Simple Poignée (${trumpCount} atouts, +20 pts) !` });
    }
  }
  return { bonus: total, events };
}

function transitionToPlayOrDiscard(state: TarotState): { state: TarotState; events: GameEvent[] } {
  const taker = state.taker!;
  const bid = state.highestBid!;
  const events: GameEvent[] = [];

  if (bid === "garde_sans") {
    events.push({ type: "chien", message: `Garde Sans : le chien (${state.chien.length} cartes) va directement à l'attaque.` });
    const poignee = detectPoigneeBonus(state.hands, state.config.numPlayers);
    return {
      state: {
        ...state,
        phase: "play",
        attackCards: [...state.chien],
        chien: [],
        poigneeBonus: poignee.bonus,
        currentPlayer: state.chelemDeclared ? taker : (state.dealer + 1) % state.config.numPlayers,
      },
      events: [...events, ...poignee.events],
    };
  }
  if (bid === "garde_contre") {
    events.push({ type: "chien", message: `Garde Contre : le chien (${state.chien.length} cartes) va directement à la défense.` });
    const poignee = detectPoigneeBonus(state.hands, state.config.numPlayers);
    return {
      state: {
        ...state,
        phase: "play",
        defenseCards: [...state.chien],
        chien: [],
        poigneeBonus: poignee.bonus,
        currentPlayer: state.chelemDeclared ? taker : (state.dealer + 1) % state.config.numPlayers,
      },
      events: [...events, ...poignee.events],
    };
  }

  // Prise or Garde: taker absorbs chien and discards chienSize cards
  const newHands = state.hands.map((h, i) =>
    i === taker ? sortTarotCards([...h, ...state.chien]) : h,
  );
  events.push({
    type: "chien",
    playerId: taker,
    message: `${state.playerNames[taker]} prend le chien (${formatHandAnsi(state.chien)}) et fait son écart.`,
  });

  return {
    state: {
      ...state,
      phase: "discard",
      hands: newHands,
      chien: [],
      currentPlayer: taker,
    },
    events,
  };
}

export const TarotEngine: GameEngine<TarotState, TarotAction, TarotConfig, TarotView> = {
  id: "tarot",
  name: "Le Tarot",
  category: "trick",
  description: "Tarot français officiel FFT (3, 4 ou 5 joueurs, Appel au Roi, Chien/Écart, Poignées, Petit au bout, Excuse, 1000 pts)",
  minPlayers: 3,
  maxPlayers: 5,
  defaultConfig: {
    numPlayers: 4,
    targetScore: 1000,
    maxRounds: 40,
  },

  createInitialState(config?: Partial<TarotConfig>, seed = 42): TarotState {
    const fullConfig: TarotConfig = { ...this.defaultConfig, ...config };
    const n = fullConfig.numPlayers;
    const names = fullConfig.playerNames ?? defaultPlayerNames(n);
    const rng = new SeededRNG(seed);
    return dealTarotRound(
      rng,
      rng.int(n),
      fullConfig,
      Array(n).fill(0),
      1,
      seed,
      names,
      [{
        type: "match_start",
        message: fullConfig.targetScore > 0
          ? `Nouvelle partie de Tarot à ${n} joueurs (objectif ${fullConfig.targetScore} pts) !`
          : `Nouvelle partie de Tarot à ${n} joueurs (${fullConfig.maxRounds} donnes) !`,
      }],
    );
  },

  getCurrentPlayer(state: TarotState): number {
    return state.currentPlayer;
  },

  getLegalActions(state: TarotState, playerId = state.currentPlayer): TarotAction[] {
    if (state.phase === "game_over" || playerId !== state.currentPlayer) return [];

    if (state.phase === "bidding") {
      const actions: TarotAction[] = [{ type: "bid", bid: "pass" }];
      const minIdx = state.highestBid ? TAROT_BID_ORDER.indexOf(state.highestBid) + 1 : 1;
      for (let i = minIdx; i < TAROT_BID_ORDER.length; i++) {
        actions.push({ type: "bid", bid: TAROT_BID_ORDER[i]! });
      }
      return actions;
    }

    if (state.phase === "call_king") {
      const hand = state.hands[playerId]!;
      // Normally call any King; if holding all 4 Kings, can call Queen, etc.
      let callRank: TarotSuitRank = 14;
      for (const r of [14, 13, 12, 11] as TarotSuitRank[]) {
        const count = hand.filter((c) => c.kind === "tarot_suit" && c.rank === r).length;
        if (count < 4) {
          callRank = r;
          break;
        }
      }
      return STANDARD_SUITS.map((suit) => ({ type: "call_card", suit, rank: callRank }));
    }

    if (state.phase === "discard") {
      const legal = getTarotLegalDiscardCards(state.hands[playerId]!);
      return legal.map((c) => ({ type: "discard_card", cardId: c.id }));
    }

    const legal = getTarotLegalPlayCards(
      state.hands[playerId]!,
      state.currentTrick,
      state.tricksPlayed === 0,
      state.calledCard,
      playerId,
      state.taker,
    );
    return legal.map((c) => ({ type: "play_card", cardId: c.id }));
  },

  applyAction(state: TarotState, action: TarotAction): TransitionResult<TarotState> {
    const n = state.config.numPlayers;
    const p = state.currentPlayer;
    const pName = state.playerNames[p]!;
    const events: GameEvent[] = [];

    if (state.phase === "bidding") {
      if (action.type !== "bid") throw new Error("Expected bid action");
      let highestBid = state.highestBid;
      let taker = state.taker;
      let chelemDeclared = Boolean(state.chelemDeclared);
      const passedPlayers = [...state.passedPlayers];
      if (action.bid === "pass") {
        passedPlayers[p] = true;
      } else {
        highestBid = action.bid;
        taker = p;
        chelemDeclared = Boolean(action.declareChelem);
      }
      events.push({
        type: "bid",
        playerId: p,
        message: `${pName} : ${TAROT_BID_LABEL[action.bid]}${action.declareChelem && action.bid !== "pass" ? " + Chelem" : ""}`,
      });
      const bidsDone = state.bidsDone + 1;

      // Find next player clockwise who has not passed and is not already the current highest bidder.
      // This allows players who previously bid (e.g., Petite) to overbid when outbid (e.g., Garde),
      // while skipping players who already passed. Garde Contre is the maximum bid and closes immediately.
      let nextBidder: number | null = null;
      if (highestBid !== "garde_contre") {
        for (let offset = 1; offset < n; offset++) {
          const candidate = (p + offset) % n;
          if (!passedPlayers[candidate] && candidate !== taker) {
            nextBidder = candidate;
            break;
          }
        }
      }

      if (nextBidder !== null) {
        return {
          state: {
            ...state,
            highestBid,
            taker,
            chelemDeclared,
            bidsDone,
            passedPlayers,
            currentPlayer: nextBidder,
            history: [...state.history, ...events],
          },
          events,
        };
      }

      // Bidding is finished (either everyone passed, or everyone except taker passed, or Garde Contre was bid)
      if (taker === null || highestBid === null) {
        events.push({ type: "redeal", message: "Tout le monde passe — nouvelle donne !" });
        const rng = SeededRNG.fromState(state.rngState);
        const next = dealTarotRound(
          rng,
          (state.dealer + 1) % n,
          state.config,
          state.scores,
          state.roundNumber,
          state.seed,
          state.playerNames,
          [...state.history, ...events],
          state.lastRoundResult,
        );
        return { state: next, events };
      }

      const afterBidState: TarotState = {
        ...state,
        highestBid,
        taker,
        chelemDeclared,
        bidsDone,
        passedPlayers,
      };

      if (n === 5) {
        return {
          state: {
            ...afterBidState,
            phase: "call_king",
            currentPlayer: taker,
            history: [...state.history, ...events],
          },
          events,
        };
      }

      const trans = transitionToPlayOrDiscard(afterBidState);
      const all = [...events, ...trans.events];
      return { state: { ...trans.state, history: [...state.history, ...all] }, events: all };
    }

    if (state.phase === "call_king") {
      if (action.type !== "call_card") throw new Error("Expected call_card");
      const calledCard = { suit: action.suit, rank: action.rank };
      // Locate partner (if in another player's hand)
      let partner: number | null = null;
      for (let i = 0; i < n; i++) {
        if (
          i !== state.taker &&
          state.hands[i]!.some(
            (c) => c.kind === "tarot_suit" && c.suit === action.suit && c.rank === action.rank,
          )
        ) {
          partner = i;
          break;
        }
      }
      const rankLabel = action.rank === 14 ? "Roi" : action.rank === 13 ? "Dame" : action.rank === 12 ? "Cavalier" : "Valet";
      events.push({
        type: "call",
        playerId: p,
        message: `${pName} appelle le ${rankLabel} de ${suitFrenchName(action.suit)} ${suitSymbol(action.suit)}`,
      });
      const trans = transitionToPlayOrDiscard({
        ...state,
        calledCard,
        partner,
      });
      const all = [...events, ...trans.events];
      return { state: { ...trans.state, history: [...state.history, ...all] }, events: all };
    }

    if (state.phase === "discard") {
      if (action.type !== "discard_card") throw new Error("Expected discard_card");
      const hand = state.hands[p]!;
      const card = hand.find((c) => c.id === action.cardId);
      if (!card) throw new Error(`Discard card ${action.cardId} not in hand`);
      const newHands = state.hands.map((h, i) => (i === p ? removeCardById(h, card.id) : h));
      const newEcart = [...state.ecart, card];
      const chelemDeclared = Boolean(state.chelemDeclared || action.declareChelem);

      if (newEcart.length < state.chienSize) {
        return {
          state: {
            ...state,
            hands: newHands,
            ecart: newEcart,
            chelemDeclared,
          },
          events,
        };
      }

      // Ecart complete! Goes to attack cards.
      events.push({
        type: "ecart",
        playerId: p,
        message: `${pName} termine son écart (${newEcart.length} cartes).`,
      });
      if (chelemDeclared) {
        events.push({
          type: "chelem",
          playerId: p,
          message: `${pName} annonce un CHELEM !`,
        });
      }
      const poignee = detectPoigneeBonus(newHands, n);
      const all = [...events, ...poignee.events];
      return {
        state: {
          ...state,
          phase: "play",
          hands: newHands,
          ecart: [],
          committedEcart: newEcart,
          attackCards: [...state.attackCards, ...newEcart],
          poigneeBonus: poignee.bonus,
          chelemDeclared,
          currentPlayer: chelemDeclared ? p : (state.dealer + 1) % n,
          history: [...state.history, ...all],
        },
        events: all,
      };
    }

    // Phase: play
    if (action.type !== "play_card") throw new Error("Expected play_card");
    const hand = state.hands[p]!;
    const card = hand.find((c) => c.id === action.cardId);
    if (!card) throw new Error(`Card ${action.cardId} not in hand`);

    const isAttackPlayer = (pid: number) => pid === state.taker || pid === state.partner;
    let partnerRevealed = state.partnerRevealed;
    if (
      state.calledCard &&
      card.kind === "tarot_suit" &&
      card.suit === state.calledCard.suit &&
      card.rank === state.calledCard.rank &&
      p === state.partner
    ) {
      partnerRevealed = true;
      events.push({
        type: "partner_revealed",
        playerId: p,
        message: `${pName} joue la carte appelée et révèle être le partenaire du preneur !`,
      });
    }

    const newHands = state.hands.map((h, i) => (i === p ? removeCardById(h, card.id) : h));
    const newTrick: TrickPlay<TarotCard>[] = [...state.currentTrick, { playerId: p, card }];
    events.push({ type: "play", playerId: p, message: `${pName} joue ${formatCardAnsi(card)}` });

    if (newTrick.length < n) {
      return {
        state: {
          ...state,
          hands: newHands,
          currentTrick: newTrick,
          currentPlayer: (p + 1) % n,
          partnerRevealed,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    // Complete trick
    const winnerPlay = evaluateTarotTrickWinner(newTrick);
    const winnerIsAttack = isAttackPlayer(winnerPlay.playerId);
    const tricksPlayed = state.tricksPlayed + 1;
    const isLastTrick = tricksPlayed === state.totalTricksPerRound;

    // Handle Excuse retention rule (FFT):
    // - On tricks 1..N-1: Excuse returns to the side that played it (with a 0.5-pt card owed if that side lost the trick).
    // - On the LAST trick (trick N): Excuse is LOST to the trick winner (unless the Excuse player's side won all previous tricks = Chelem)!
    let excusePlayedByAttack = state.excusePlayedByAttack;
    let excuseWonBySameSide = state.excuseWonBySameSide;
    const newAttackCards = [...state.attackCards];
    const newDefenseCards = [...state.defenseCards];

    for (const tp of newTrick) {
      if (tp.card.kind === "tarot_excuse") {
        const playedByAttack = isAttackPlayer(tp.playerId);
        const isChelemLastTrick =
          isLastTrick &&
          ((playedByAttack && state.attackTricksWon === state.totalTricksPerRound - 1) ||
            (!playedByAttack && state.defenseTricksWon === state.totalTricksPerRound - 1));
        if (isLastTrick && !isChelemLastTrick) {
          // Last trick (non-Chelem): Excuse goes to the trick winner, no card owed!
          if (winnerIsAttack) newAttackCards.push(tp.card);
          else newDefenseCards.push(tp.card);
        } else {
          excusePlayedByAttack = playedByAttack;
          excuseWonBySameSide = isChelemLastTrick ? true : playedByAttack === winnerIsAttack;
          if (playedByAttack) newAttackCards.push(tp.card);
          else newDefenseCards.push(tp.card);
        }
      } else {
        if (winnerIsAttack) newAttackCards.push(tp.card);
        else newDefenseCards.push(tp.card);
      }
    }

    // Petit au bout?
    let petitAuBoutSide = state.petitAuBoutSide;
    if (isLastTrick && newTrick.some((tp) => tp.card.kind === "tarot_trump" && tp.card.number === 1)) {
      petitAuBoutSide = winnerIsAttack ? "attack" : "defense";
      events.push({
        type: "petit_au_bout",
        message: `PETIT AU BOUT remporté par ${winnerIsAttack ? "l'Attaque" : "la Défense"} !`,
      });
    }

    const attackTricksWon = state.attackTricksWon + (winnerIsAttack ? 1 : 0);
    const defenseTricksWon = state.defenseTricksWon + (winnerIsAttack ? 0 : 1);

    events.push({
      type: "trick_won",
      playerId: winnerPlay.playerId,
      message: `${state.playerNames[winnerPlay.playerId]} remporte le pli #${tricksPlayed}`,
    });

    if (!isLastTrick) {
      return {
        state: {
          ...state,
          hands: newHands,
          currentTrick: [],
          lastTrick: newTrick,
          completedTricks: [...state.completedTricks, newTrick],
          currentPlayer: winnerPlay.playerId,
          tricksPlayed,
          attackCards: newAttackCards,
          defenseCards: newDefenseCards,
          attackTricksWon,
          defenseTricksWon,
          excusePlayedByAttack,
          excuseWonBySameSide,
          petitAuBoutSide,
          partnerRevealed,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    // Round end scoring (Official FFT)
    let attackHalfPts = newAttackCards.reduce((s, c) => s + tarotCardHalfPoints(c), 0);
    // Transfer 0.5pt (1 half-point) owed for Excuse if played by losing side of trick
    if (excusePlayedByAttack !== null && excuseWonBySameSide === false) {
      if (excusePlayedByAttack) {
        attackHalfPts -= 1; // Attack gives 0.5pt card to Defense
      } else {
        attackHalfPts += 1; // Defense gives 0.5pt card to Attack
      }
    }
    const attackPts = attackHalfPts / 2;
    const oudlers = newAttackCards.filter(isTarotOudler).length;
    const threshold = tarotContractThreshold(oudlers);
    const diff = attackPts - threshold;
    const won = diff >= 0;
    const mult = TAROT_BID_MULTIPLIER[state.highestBid!];

    // Base score = (25 + |diff|) * mult + petitAuBout + poignee + chelem
    // Official FFT rounding: half-points round up in magnitude in favor of the winning side
    const base = Math.ceil((25 + Math.abs(diff)) * mult - 1e-9);
    const petitPts =
      petitAuBoutSide === "attack" ? 10 * mult : petitAuBoutSide === "defense" ? -10 * mult : 0;
    const signedPoignee = won ? state.poigneeBonus : -state.poigneeBonus;
    const attackExcuseLastTrick =
      attackTricksWon === state.totalTricksPerRound - 1 &&
      excusePlayedByAttack === true &&
      excuseWonBySameSide === true &&
      newTrick.some((tp) => tp.card.kind === "tarot_excuse" && isAttackPlayer(tp.playerId));
    const attackWonChelem = attackTricksWon === state.totalTricksPerRound || attackExcuseLastTrick;
    const chelemBonus = state.chelemDeclared
      ? (attackWonChelem ? 400 : -200)
      : (attackWonChelem ? 200 : 0);

    // Signed score for attack side per defender unit
    const unitScore = Math.round((won ? base : -base) + petitPts + signedPoignee + chelemBonus);

    const newScores = [...state.scores];
    const taker = state.taker!;
    if (n === 5 && state.partner !== null) {
      for (let i = 0; i < n; i++) {
        if (i === taker) newScores[i]! += 2 * unitScore;
        else if (i === state.partner) newScores[i]! += unitScore;
        else newScores[i]! -= unitScore;
      }
    } else {
      for (let i = 0; i < n; i++) {
        if (i === taker) newScores[i]! += (n - 1) * unitScore;
        else newScores[i]! -= unitScore;
      }
    }

    const deltas = newScores.map((sc, i) => sc - (state.scores[i] ?? 0));
    const roundResult: TarotRoundResult = {
      roundNumber: state.roundNumber,
      taker,
      takerName: state.playerNames[taker]!,
      bid: state.highestBid!,
      bidLabel: TAROT_BID_LABEL[state.highestBid!],
      multiplier: mult,
      attackPoints: attackPts,
      defensePoints: 91 - attackPts,
      oudlers,
      threshold,
      diff,
      won,
      unitScore,
      petitAuBoutSide,
      poigneeBonus: state.poigneeBonus,
      chelemDeclared: Boolean(state.chelemDeclared),
      chelemBonus,
      deltas,
      scores: newScores,
      partner: state.partner,
      calledCard: state.calledCard,
    };

    events.push({
      type: "round_end",
      message: `Donne #${state.roundNumber} : ${state.playerNames[taker]} (${TAROT_BID_LABEL[state.highestBid!]}) fait ${attackPts.toFixed(1)}/${threshold} pts (${oudlers} bouts) -> ${won ? "GAGNÉ" : "CHUTÉ"} (${unitScore >= 0 ? "+" : ""}${unitScore} × ${n === 5 && state.partner !== null ? 2 : n - 1})`,
    });

    const maxScore = Math.max(...newScores);
    const topCount = newScores.filter((s) => s === maxScore).length;
    const isOver =
      (state.config.targetScore > 0 && maxScore >= state.config.targetScore && topCount === 1) ||
      state.roundNumber >= state.config.maxRounds;

    if (isOver) {
      const winnerIdx = newScores.indexOf(maxScore);
      events.push({
        type: "game_over",
        message: `FIN DE PARTIE TAROT ! ${state.playerNames[winnerIdx]} gagne avec ${maxScore} points !`,
      });
      return {
        state: {
          ...state,
          phase: "game_over",
          hands: newHands,
          currentTrick: [],
          lastTrick: newTrick,
          completedTricks: [...state.completedTricks, newTrick],
          tricksPlayed,
          attackCards: newAttackCards,
          defenseCards: newDefenseCards,
          attackTricksWon,
          defenseTricksWon,
          excusePlayedByAttack,
          excuseWonBySameSide,
          petitAuBoutSide,
          partnerRevealed,
          scores: newScores,
          lastRoundResult: roundResult,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    const rng = SeededRNG.fromState(state.rngState);
    const next = dealTarotRound(
      rng,
      (state.dealer + 1) % n,
      state.config,
      newScores,
      state.roundNumber + 1,
      state.seed,
      state.playerNames,
      [...state.history, ...events],
      roundResult,
    );
    return { state: next, events };
  },

  getPlayerView(state: TarotState, playerId: number): TarotView {
    const knownPartner =
      state.partnerRevealed || playerId === state.partner ? state.partner : null;
    return {
      playerId,
      numPlayers: state.config.numPlayers,
      phase: state.phase,
      hand: state.hands[playerId]!,
      handSizes: state.hands.map((h) => h.length),
      dealer: state.dealer,
      currentPlayer: state.currentPlayer,
      highestBid: state.highestBid,
      taker: state.taker,
      calledCard: state.calledCard,
      knownPartner,
      chienSize: state.chienSize,
      ecartRemaining: state.phase === "discard" ? state.chienSize - state.ecart.length : 0,
      currentTrick: state.currentTrick,
      playedTricks: state.completedTricks,
      myEcart: playerId === state.taker ? state.committedEcart : [],
      passedPlayers: state.passedPlayers,
      attackTricksWon: state.attackTricksWon,
      defenseTricksWon: state.defenseTricksWon,
      tricksPlayed: state.tricksPlayed,
      totalTricksPerRound: state.totalTricksPerRound,
      scores: state.scores,
      targetScore: state.config.targetScore,
      roundNumber: state.roundNumber,
    };
  },

  isGameOver(state: TarotState): boolean {
    return state.phase === "game_over";
  },

  getScores(state: TarotState): GameScore[] {
    return state.playerNames.map((name, i) => ({
      playerId: i,
      name,
      score: state.scores[i]!,
    }));
  },

  getWinner(state: TarotState): WinnerInfo | null {
    if (state.phase !== "game_over") return null;
    const maxScore = Math.max(...state.scores);
    const winners = state.scores
      .map((s, i) => ({ s, i }))
      .filter((x) => x.s === maxScore)
      .map((x) => x.i);
    return {
      winners,
      reason: `${winners.map((i) => state.playerNames[i]).join(" & ")} gagne avec ${maxScore} points`,
    };
  },

  formatAction(action: TarotAction, state?: TarotState): string {
    switch (action.type) {
      case "bid": return TAROT_BID_LABEL[action.bid];
      case "call_card": {
        const r = action.rank === 14 ? "Roi" : action.rank === 13 ? "Dame" : action.rank === 12 ? "Cavalier" : "Valet";
        return `Appeler ${r} de ${suitFrenchName(action.suit)} ${suitSymbol(action.suit)}`;
      }
      case "discard_card": {
        const c = state?.hands.flat().find((x) => x.id === action.cardId);
        return c ? `Écarter ${formatCardAnsi(c)}` : `Écarter ${action.cardId}`;
      }
      case "play_card": {
        const c = state?.hands.flat().find((x) => x.id === action.cardId);
        return c ? `Jouer ${formatCardAnsi(c)}` : `Jouer ${action.cardId}`;
      }
    }
  },

  renderState(state: TarotState, viewerId: number | "spectator"): string {
    const lines: string[] = [];
    lines.push(
      `${ANSI.bold}${ANSI.brightYellow}═══ LE TAROT (${state.config.numPlayers}j) — Donne #${state.roundNumber} | Objectif ${state.config.targetScore} pts ═══${ANSI.reset}`,
    );
    const scoreStr = state.playerNames
      .map((name, i) => `${name}: ${state.scores[i]! >= 0 ? ANSI.brightGreen : ANSI.brightRed}${state.scores[i]}${ANSI.reset}`)
      .join("  |  ");
    lines.push(`Scores  : ${scoreStr}`);
    const contract = state.highestBid && state.taker !== null
      ? `${TAROT_BID_LABEL[state.highestBid]} par ${state.playerNames[state.taker]}`
      : "Enchères";
    lines.push(`Contrat : ${contract} | Pli ${state.tricksPlayed}/${state.totalTricksPerRound}`);
    if (state.currentTrick.length > 0) {
      lines.push(`Table   : ${state.currentTrick.map((tp) => `${state.playerNames[tp.playerId]}:${formatCardAnsi(tp.card)}`).join("  ")}`);
    }
    if (viewerId === "spectator") {
      for (let i = 0; i < state.config.numPlayers; i++) {
        const m = i === state.currentPlayer && state.phase !== "game_over" ? `${ANSI.brightYellow}▶${ANSI.reset}` : " ";
        lines.push(`${m} ${state.playerNames[i]!.padEnd(6)} (${String(state.hands[i]!.length).padStart(2)}): ${formatHandAnsi(state.hands[i]!)}`);
      }
    } else {
      lines.push(`Votre main (${state.playerNames[viewerId]}): ${formatHandAnsi(state.hands[viewerId]!)}`);
    }
    return lines.join("\n");
  },

  checkInvariants(state: TarotState): string[] {
    const errs: string[] = [];
    const seen = new Set<string>();
    const add = (c: TarotCard) => {
      if (seen.has(c.id)) errs.push(`Duplicate tarot card ${c.id}`);
      seen.add(c.id);
    };
    state.hands.forEach((h) => h.forEach(add));
    state.chien.forEach(add);
    state.ecart.forEach(add);
    state.currentTrick.forEach((tp) => add(tp.card));
    state.attackCards.forEach(add);
    state.defenseCards.forEach(add);
    if (seen.size !== 78) errs.push(`Expected 78 tarot cards, found ${seen.size}`);

    const sumScores = state.scores.reduce((a, b) => a + b, 0);
    if (sumScores !== 0) errs.push(`Tarot scores not zero-sum: sum=${sumScores}`);
    return errs;
  },
};
