import {
  createTarotDeck78,
  STANDARD_SUITS,
  type Suit,
  type TarotCard,
} from "../core/cards";
import type { AIPlayer } from "../core/engine";
import { SeededRNG } from "../core/rng";
import type { TrickPlay } from "../core/trick";
import {
  evaluateTarotTrickWinner,
  getTarotLegalDiscardCards,
  getTarotLegalPlayCards,
  isTarotOudler,
  TAROT_BID_MULTIPLIER,
  tarotCardHalfPoints,
  tarotContractThreshold,
  type TarotAction,
  type TarotBidType,
  type TarotView,
} from "../games/tarot";

export type TarotDifficulty = "novice" | "normal" | "expert" | "master";

export const TAROT_DIFFICULTY_LABELS: Record<TarotDifficulty, string> = {
  novice: "Débutant",
  normal: "Club",
  expert: "Expert",
  master: "Maître",
};

const FULL_TAROT_DECK = createTarotDeck78();

// ============================================================================
// PUBLIC CARD-COUNTING & VOID INFERENCE (100% honest public info from TarotView)
// ============================================================================

interface PublicCardIntel {
  readonly seenIds: Set<string>;
  readonly remainingTrumps: number[]; // descending unseen trump numbers (excluding our hand)
  readonly masterTrump: number; // highest trump still in play (including our hand)
  readonly petitPlayed: boolean;
  readonly twentyOnePlayed: boolean;
  readonly excusePlayed: boolean;
  readonly highestUnseenSuitRank: Record<Suit, number>;
  readonly voidSuits: readonly Set<Suit>[];
  readonly voidTrumps: readonly boolean[];
}

function analyzePublicInfo(view: TarotView): PublicCardIntel {
  const n = view.numPlayers;
  const seenIds = new Set<string>();
  const voidSuits: Set<Suit>[] = Array.from({ length: n }, () => new Set<Suit>());
  const voidTrumps: boolean[] = Array(n).fill(false);

  let petitPlayed = false;
  let twentyOnePlayed = false;
  let excusePlayed = false;

  const inspectTrick = (trick: readonly TrickPlay<TarotCard>[]) => {
    const firstReal = trick.find((tp) => tp.card.kind !== "tarot_excuse");
    for (const tp of trick) {
      seenIds.add(tp.card.id);
      if (tp.card.kind === "tarot_excuse") excusePlayed = true;
      else if (tp.card.kind === "tarot_trump") {
        if (tp.card.number === 1) petitPlayed = true;
        if (tp.card.number === 21) twentyOnePlayed = true;
      }

      if (!firstReal || tp.card.kind === "tarot_excuse") continue;
      if (firstReal.card.kind === "tarot_suit") {
        const ledSuit = firstReal.card.suit;
        if (tp.card.kind !== "tarot_suit" || tp.card.suit !== ledSuit) {
          voidSuits[tp.playerId]!.add(ledSuit);
          if (tp.card.kind !== "tarot_trump") {
            voidTrumps[tp.playerId] = true;
          }
        }
      } else if (firstReal.card.kind === "tarot_trump") {
        if (tp.card.kind !== "tarot_trump") {
          voidTrumps[tp.playerId] = true;
        }
      }
    }
  };

  for (const t of view.playedTricks) inspectTrick(t);
  inspectTrick(view.currentTrick);
  for (const c of view.myEcart) seenIds.add(c.id);

  const myIds = new Set(view.hand.map((c) => c.id));
  const remainingTrumps: number[] = [];
  const highestUnseenSuitRank: Record<Suit, number> = {
    spades: 0,
    hearts: 0,
    diamonds: 0,
    clubs: 0,
  };
  let masterTrump = 0;

  for (const c of FULL_TAROT_DECK) {
    if (seenIds.has(c.id)) continue;
    if (c.kind === "tarot_trump") {
      if (c.number > masterTrump) masterTrump = c.number;
      if (!myIds.has(c.id)) remainingTrumps.push(c.number);
    } else if (c.kind === "tarot_suit" && !myIds.has(c.id)) {
      if (c.rank > highestUnseenSuitRank[c.suit]) {
        highestUnseenSuitRank[c.suit] = c.rank;
      }
    }
  }
  remainingTrumps.sort((a, b) => b - a);

  return {
    seenIds,
    remainingTrumps,
    masterTrump,
    petitPlayed,
    twentyOnePlayed,
    excusePlayed,
    highestUnseenSuitRank,
    voidSuits,
    voidTrumps,
  };
}

// ============================================================================
// HAND EVALUATION (Normal vs Expert calibrated FFT formula)
// ============================================================================

function evaluateNormalHand(hand: readonly TarotCard[], numPlayers: 3 | 4 | 5): number {
  let score = 0;
  const trumps = hand.filter((c) => c.kind === "tarot_trump");
  const hasExcuse = hand.some((c) => c.kind === "tarot_excuse");
  const has21 = trumps.some((c) => c.number === 21);
  const hasPetit = trumps.some((c) => c.number === 1);

  if (has21) score += 12;
  if (hasExcuse) score += 9;
  if (hasPetit) score += trumps.length >= 5 ? 9 : 2;

  score += trumps.length * 2.5;
  for (const t of trumps) {
    if (t.number >= 16) score += 2.5;
    else if (t.number >= 12) score += 1;
  }

  for (const suit of STANDARD_SUITS) {
    const suited = hand.filter((c) => c.kind === "tarot_suit" && c.suit === suit);
    if (suited.length === 0) score += 6;
    else if (suited.length === 1) score += 3;
    else if (suited.length >= 5) score += 3;

    for (const c of suited) {
      if (c.kind === "tarot_suit") {
        if (c.rank === 14) score += 6;
        else if (c.rank === 13) score += 3;
        else if (c.rank === 12) score += 1.5;
      }
    }
  }

  if (numPlayers === 3) score -= 8;
  if (numPlayers === 5) score += 6;
  return score;
}

/** Calibrated FFT bidding evaluation (closer to classic competition Tarot point-count) */
function evaluateExpertHand(hand: readonly TarotCard[], numPlayers: 3 | 4 | 5): number {
  let score = 0;
  const trumps = hand
    .filter((c): c is Extract<TarotCard, { kind: "tarot_trump" }> => c.kind === "tarot_trump")
    .sort((a, b) => b.number - a.number);
  const hasExcuse = hand.some((c) => c.kind === "tarot_excuse");
  const has21 = trumps.some((c) => c.number === 21);
  const hasPetit = trumps.some((c) => c.number === 1);

  if (has21) score += 10;
  if (hasExcuse) score += 8;
  if (hasPetit) {
    if (trumps.length >= 7) score += 9;
    else if (trumps.length >= 5) score += 7;
    else if (trumps.length === 4) score += 3;
    else score -= 2; // Petit sec or weakly protected is dangerous!
  }

  // Trump length & high trumps
  score += trumps.length * 2.2;
  if (trumps.length >= 6) score += (trumps.length - 5) * 2.5;
  for (const t of trumps) {
    if (t.number >= 16) score += 2.2;
    else if (t.number >= 13) score += 1.0;
  }
  // Consecutive high trumps bonus
  for (let i = 0; i < trumps.length - 1; i++) {
    if (trumps[i]!.number >= 15 && trumps[i]!.number - trumps[i + 1]!.number === 1) {
      score += 1.2;
    }
  }

  // Suits: Kings, Mariages, Voids, Singletons, Long suits
  for (const suit of STANDARD_SUITS) {
    const suited = hand.filter(
      (c): c is Extract<TarotCard, { kind: "tarot_suit" }> => c.kind === "tarot_suit" && c.suit === suit,
    );
    const hasKing = suited.some((c) => c.rank === 14);
    const hasQueen = suited.some((c) => c.rank === 13);
    const hasKnight = suited.some((c) => c.rank === 12);

    if (suited.length === 0) score += 6;
    else if (suited.length === 1) score += hasKing ? 1 : 3.5; // Singleton non-King is great for écart coupe
    else if (suited.length >= 5) score += 4 + (suited.length - 5) * 2.5;

    if (hasKing && hasQueen) score += 10; // Mariage
    else if (hasKing) score += 6;
    else if (hasQueen && suited.length >= 2) score += 3;
    if (hasKnight && suited.length >= 2) score += 1.5;
  }

  if (numPlayers === 3) score -= 8;
  if (numPlayers === 5) score += 6;
  return score;
}

// ============================================================================
// NOVICE POLICY (Tier 1: Friendly beginner with noise & myopic choices)
// ============================================================================

function chooseNoviceAction(
  view: TarotView,
  legalActions: readonly TarotAction[],
  rng: SeededRNG,
): TarotAction {
  if (view.phase === "bidding") {
    const strength = evaluateNormalHand(view.hand, view.numPlayers) + (rng.next() * 24 - 12);
    let desired: TarotBidType = "pass";
    if (strength >= 76) desired = "garde_contre";
    else if (strength >= 64) desired = "garde_sans";
    else if (strength >= 51) desired = "garde";
    else if (strength >= 39) desired = "prise";
    const order: TarotBidType[] = ["pass", "prise", "garde", "garde_sans", "garde_contre"];
    for (let i = order.indexOf(desired); i >= 1; i--) {
      const found = legalActions.find((a) => a.type === "bid" && a.bid === order[i]);
      if (found) return found;
    }
    return { type: "bid", bid: "pass" };
  }

  if (view.phase === "call_king") {
    return rng.pick(legalActions);
  }

  if (view.phase === "discard") {
    // Naive discard: just drops low-point suit cards without creating voids
    const legalCards = legalActions
      .filter((a): a is Extract<TarotAction, { type: "discard_card" }> => a.type === "discard_card")
      .map((a) => view.hand.find((c) => c.id === a.cardId)!);
    if (rng.next() < 0.35) return { type: "discard_card", cardId: rng.pick(legalCards).id };
    const sorted = [...legalCards].sort((a, b) => tarotCardHalfPoints(a) - tarotCardHalfPoints(b));
    return { type: "discard_card", cardId: sorted[0]!.id };
  }

  // Play: 30% random legal move, otherwise simple greedy win/low dump
  const legalCards = legalActions
    .filter((a): a is Extract<TarotAction, { type: "play_card" }> => a.type === "play_card")
    .map((a) => view.hand.find((c) => c.id === a.cardId)!);
  if (legalCards.length === 1) return { type: "play_card", cardId: legalCards[0]!.id };
  if (rng.next() < 0.3) return { type: "play_card", cardId: rng.pick(legalCards).id };

  if (view.currentTrick.length === 0) {
    return { type: "play_card", cardId: rng.pick(legalCards).id };
  }
  const winners = legalCards.filter((c) => {
    if (c.kind === "tarot_excuse") return false;
    return evaluateTarotTrickWinner([...view.currentTrick, { playerId: view.playerId, card: c }]).playerId === view.playerId;
  });
  if (winners.length > 0 && rng.next() < 0.65) {
    return { type: "play_card", cardId: rng.pick(winners).id };
  }
  const lowest = [...legalCards].sort((a, b) => tarotCardHalfPoints(a) - tarotCardHalfPoints(b))[0]!;
  return { type: "play_card", cardId: lowest.id };
}

// ============================================================================
// NORMAL POLICY (Tier 2: Solid Club Tactical AI — original baseline)
// ============================================================================

function chooseNormalAction(
  view: TarotView,
  legalActions: readonly TarotAction[],
): TarotAction {
  if (view.phase === "bidding") {
    const strength = evaluateNormalHand(view.hand, view.numPlayers);
    let desired: TarotBidType = "pass";
    if (strength >= 74) desired = "garde_contre";
    else if (strength >= 64) desired = "garde_sans";
    else if (strength >= 50) desired = "garde";
    else if (strength >= 39) desired = "prise";

    const order: TarotBidType[] = ["pass", "prise", "garde", "garde_sans", "garde_contre"];
    const desiredIdx = order.indexOf(desired);
    for (let i = desiredIdx; i >= 1; i--) {
      const found = legalActions.find((a) => a.type === "bid" && a.bid === order[i]);
      if (found) return found;
    }
    return { type: "bid", bid: "pass" };
  }

  if (view.phase === "call_king") {
    const callActions = legalActions.filter(
      (a): a is Extract<TarotAction, { type: "call_card" }> => a.type === "call_card",
    );
    const notOwned = callActions.filter(
      (a) => !view.hand.some((c) => c.kind === "tarot_suit" && c.suit === a.suit && c.rank === a.rank),
    );
    const pool = notOwned.length > 0 ? notOwned : callActions;
    return [...pool].sort((a, b) => {
      const countA = view.hand.filter((c) => c.kind === "tarot_suit" && c.suit === a.suit).length;
      const countB = view.hand.filter((c) => c.kind === "tarot_suit" && c.suit === b.suit).length;
      return countA - countB;
    })[0]!;
  }

  if (view.phase === "discard") {
    const legalCards = legalActions
      .filter((a): a is Extract<TarotAction, { type: "discard_card" }> => a.type === "discard_card")
      .map((a) => view.hand.find((c) => c.id === a.cardId)!);

    const suitCounts = new Map<Suit, number>();
    for (const s of STANDARD_SUITS) {
      suitCounts.set(s, view.hand.filter((c) => c.kind === "tarot_suit" && c.suit === s).length);
    }

    const ranked = [...legalCards].sort((a, b) => {
      const aTrump = a.kind === "tarot_trump" ? 1 : 0;
      const bTrump = b.kind === "tarot_trump" ? 1 : 0;
      if (aTrump !== bTrump) return aTrump - bTrump;

      if (a.kind === "tarot_suit" && b.kind === "tarot_suit") {
        const aHasKing = view.hand.some((c) => c.kind === "tarot_suit" && c.suit === a.suit && c.rank === 14);
        const bHasKing = view.hand.some((c) => c.kind === "tarot_suit" && c.suit === b.suit && c.rank === 14);
        const aScore =
          (suitCounts.get(a.suit)! <= view.ecartRemaining && !aHasKing ? -20 : 0) +
          suitCounts.get(a.suit)! * 2 -
          tarotCardHalfPoints(a) * 0.5;
        const bScore =
          (suitCounts.get(b.suit)! <= view.ecartRemaining && !bHasKing ? -20 : 0) +
          suitCounts.get(b.suit)! * 2 -
          tarotCardHalfPoints(b) * 0.5;
        return aScore - bScore;
      }
      return tarotCardHalfPoints(a) - tarotCardHalfPoints(b);
    });

    return { type: "discard_card", cardId: ranked[0]!.id };
  }

  // Play phase
  const legalCards = legalActions
    .filter((a): a is Extract<TarotAction, { type: "play_card" }> => a.type === "play_card")
    .map((a) => view.hand.find((c) => c.id === a.cardId)!);
  if (legalCards.length === 1) return { type: "play_card", cardId: legalCards[0]!.id };

  const isAttack = view.playerId === view.taker || view.playerId === view.knownPartner;
  const isLastTrick = view.tricksPlayed === view.totalTricksPerRound - 1;
  const isPenultimate = view.tricksPlayed === view.totalTricksPerRound - 2;

  const excuse = legalCards.find((c) => c.kind === "tarot_excuse");
  if (excuse && isPenultimate) return { type: "play_card", cardId: excuse.id };

  if (view.currentTrick.length === 0) {
    const nonPetit = legalCards.filter((c) => !(c.kind === "tarot_trump" && c.number === 1));
    const pool = nonPetit.length > 0 ? nonPetit : legalCards;

    if (isAttack) {
      const king = pool.find((c) => c.kind === "tarot_suit" && c.rank === 14);
      if (king) return { type: "play_card", cardId: king.id };
      const trumps = pool.filter((c) => c.kind === "tarot_trump");
      if (trumps.length >= 6) {
        const highT = [...trumps].sort(
          (a, b) => (b.kind === "tarot_trump" ? b.number : 0) - (a.kind === "tarot_trump" ? a.number : 0),
        )[0]!;
        return { type: "play_card", cardId: highT.id };
      }
    }

    const suits = pool.filter((c) => c.kind === "tarot_suit");
    if (suits.length > 0) {
      return {
        type: "play_card",
        cardId: [...suits].sort((a, b) => tarotCardHalfPoints(a) - tarotCardHalfPoints(b))[0]!.id,
      };
    }
    return {
      type: "play_card",
      cardId: [...pool].sort((a, b) => {
        const va = a.kind === "tarot_trump" ? a.number : 0;
        const vb = b.kind === "tarot_trump" ? b.number : 0;
        return va - vb;
      })[0]!.id,
    };
  }

  const curWin = evaluateTarotTrickWinner(view.currentTrick);
  const curWinIsAttack = curWin.playerId === view.taker || curWin.playerId === view.knownPartner;
  const sameSideWinning = curWinIsAttack === isAttack;
  const isLastToPlay = view.currentTrick.length === view.numPlayers - 1;
  const trickHasPetit = view.currentTrick.some((tp) => tp.card.kind === "tarot_trump" && tp.card.number === 1);
  const trickPoints = view.currentTrick.reduce((s, tp) => s + tarotCardHalfPoints(tp.card), 0);

  const winningCards = legalCards.filter((c) => {
    if (c.kind === "tarot_excuse") return false;
    return evaluateTarotTrickWinner([...view.currentTrick, { playerId: view.playerId, card: c }]).playerId === view.playerId;
  });

  const petit = legalCards.find((c) => c.kind === "tarot_trump" && c.number === 1);
  if (petit && isLastTrick && sameSideWinning) return { type: "play_card", cardId: petit.id };

  const safePool = legalCards.filter((c) => !(c.kind === "tarot_trump" && c.number === 1));
  const pool = safePool.length > 0 ? safePool : legalCards;

  if (sameSideWinning) {
    if (isLastToPlay) {
      const nonOudler = pool.filter((c) => !isTarotOudler(c) && c.kind === "tarot_suit");
      if (nonOudler.length > 0) {
        return {
          type: "play_card",
          cardId: [...nonOudler].sort((a, b) => tarotCardHalfPoints(b) - tarotCardHalfPoints(a))[0]!.id,
        };
      }
    }
    return {
      type: "play_card",
      cardId: [...pool].sort((a, b) => tarotCardHalfPoints(a) - tarotCardHalfPoints(b))[0]!.id,
    };
  }

  if (winningCards.length > 0 && (trickHasPetit || trickPoints >= 8 || isLastToPlay)) {
    const nonPetitWin = winningCards.filter((c) => !(c.kind === "tarot_trump" && c.number === 1));
    const wPool = nonPetitWin.length > 0 ? nonPetitWin : winningCards;
    if (trickHasPetit) {
      return {
        type: "play_card",
        cardId: [...wPool].sort((a, b) => {
          const va = a.kind === "tarot_trump" ? a.number : 0;
          const vb = b.kind === "tarot_trump" ? b.number : 0;
          return vb - va;
        })[0]!.id,
      };
    }
    return {
      type: "play_card",
      cardId: [...wPool].sort((a, b) => {
        const va = a.kind === "tarot_trump" ? 50 + a.number : a.kind === "tarot_suit" ? a.rank : 0;
        const vb = b.kind === "tarot_trump" ? 50 + b.number : b.kind === "tarot_suit" ? b.rank : 0;
        return va - vb;
      })[0]!.id,
    };
  }

  if (excuse && pool.every((c) => tarotCardHalfPoints(c) >= 7 || isTarotOudler(c))) {
    return { type: "play_card", cardId: excuse.id };
  }

  const dumpPool = pool.filter((c) => !isTarotOudler(c));
  const finalPool = dumpPool.length > 0 ? dumpPool : pool;
  return {
    type: "play_card",
    cardId: [...finalPool].sort((a, b) => tarotCardHalfPoints(a) - tarotCardHalfPoints(b))[0]!.id,
  };
}

// ============================================================================
// EXPERT POLICY (Tier 3: Public card counting, void inference, defense sync)
// ============================================================================

function chooseExpertAction(
  view: TarotView,
  legalActions: readonly TarotAction[],
): TarotAction {
  if (view.phase === "bidding") {
    let strength = evaluateExpertHand(view.hand, view.numPlayers);
    // Slight positional boost when speaking after others passed
    const passedCount = view.passedPlayers.filter(Boolean).length;
    if (view.highestBid === null && passedCount === view.numPlayers - 1) strength += 1.5;

    let desired: TarotBidType = "pass";
    if (strength >= 90) desired = "garde_contre";
    else if (strength >= 76) desired = "garde_sans";
    else if (strength >= 61) desired = "garde";
    else if (strength >= 49) desired = "prise";

    const order: TarotBidType[] = ["pass", "prise", "garde", "garde_sans", "garde_contre"];
    for (let i = order.indexOf(desired); i >= 1; i--) {
      const found = legalActions.find((a) => a.type === "bid" && a.bid === order[i]);
      if (found) return found;
    }
    return { type: "bid", bid: "pass" };
  }

  if (view.phase === "call_king") {
    return chooseNormalAction(view, legalActions);
  }

  if (view.phase === "discard") {
    const legalCards = legalActions
      .filter((a): a is Extract<TarotAction, { type: "discard_card" }> => a.type === "discard_card")
      .map((a) => view.hand.find((c) => c.id === a.cardId)!);

    const suitCards = new Map<Suit, Extract<TarotCard, { kind: "tarot_suit" }>[]>();
    for (const s of STANDARD_SUITS) {
      suitCards.set(
        s,
        view.hand.filter(
          (c): c is Extract<TarotCard, { kind: "tarot_suit" }> => c.kind === "tarot_suit" && c.suit === s,
        ),
      );
    }

    // Score each candidate card (lower score = discard first!)
    const ranked = [...legalCards].sort((a, b) => {
      const scoreDiscard = (c: TarotCard): number => {
        if (c.kind === "tarot_trump") return 1000 + c.number;
        if (c.kind !== "tarot_suit") return 2000;
        const sc = suitCards.get(c.suit)!;
        const hasKing = sc.some((x) => x.rank === 14);
        const count = sc.length;
        const pts = tarotCardHalfPoints(c);

        // Best case: we can completely empty this non-King suit -> HUGE priority & tuck honors inside!
        if (!hasKing && count <= view.ecartRemaining) {
          return -100 + count * 10 - pts * 4;
        }
        // Second best: reduce a non-King suit to singleton (especially tucking vulnerable Dame/Cavalier/Valet!)
        if (!hasKing && count - 1 <= view.ecartRemaining) {
          return -35 + count * 4 - pts * 3;
        }
        // Protect long suits (5+) and King-backed suits; prefer tucking loose points from medium non-King suits
        if (hasKing) {
          return 40 + count * 2 + (c.rank === 13 ? 30 : -pts * 1.5);
        }
        return count * 5 - pts * 2.5;
      };
      return scoreDiscard(a) - scoreDiscard(b);
    });
    return { type: "discard_card", cardId: ranked[0]!.id };
  }

  // Play phase with full public card counting & void awareness
  const legalCards = legalActions
    .filter((a): a is Extract<TarotAction, { type: "play_card" }> => a.type === "play_card")
    .map((a) => view.hand.find((c) => c.id === a.cardId)!);
  if (legalCards.length === 1) return { type: "play_card", cardId: legalCards[0]!.id };

  const intel = analyzePublicInfo(view);
  const isAttack = view.playerId === view.taker || view.playerId === view.knownPartner;
  const isLastTrick = view.tricksPlayed === view.totalTricksPerRound - 1;
  const isPenultimate = view.tricksPlayed === view.totalTricksPerRound - 2;
  const tricksLeft = view.totalTricksPerRound - view.tricksPlayed;

  const isPlayerAttack = (pid: number) => pid === view.taker || pid === view.knownPartner;
  const oppIds: number[] = [];
  const partnerIds: number[] = [];
  for (let p = 0; p < view.numPlayers; p++) {
    if (p === view.playerId) continue;
    if (isPlayerAttack(p) === isAttack) partnerIds.push(p);
    else oppIds.push(p);
  }

  const excuse = legalCards.find((c) => c.kind === "tarot_excuse");
  const petit = legalCards.find((c) => c.kind === "tarot_trump" && c.number === 1);
  const myTrumps = legalCards
    .filter((c): c is Extract<TarotCard, { kind: "tarot_trump" }> => c.kind === "tarot_trump")
    .sort((a, b) => b.number - a.number);

  // Never keep Excuse for the very last trick (it's lost unless Chelem)
  if (excuse && isPenultimate) {
    const canChelem = isAttack
      ? view.attackTricksWon === view.tricksPlayed
      : view.defenseTricksWon === view.tricksPlayed;
    if (!canChelem) return { type: "play_card", cardId: excuse.id };
  }

  // ---- LEADING ----
  if (view.currentTrick.length === 0) {
    // Save Petit for last trick if we hold Petit + master trumps for Petit au Bout!
    if (petit && isLastTrick) return { type: "play_card", cardId: petit.id };

    const nonPetit = legalCards.filter((c) => !(c.kind === "tarot_trump" && c.number === 1));
    const pool = nonPetit.length > 0 ? nonPetit : legalCards;

    // 1. Cash master suit cards (King, or Queen/Knight if higher cards in that suit already fell!)
    //    ONLY when no opponent with trumps is known void in that suit!
    const masterSuitLeads = pool.filter((c): c is Extract<TarotCard, { kind: "tarot_suit" }> => {
      if (c.kind !== "tarot_suit") return false;
      if (c.rank <= intel.highestUnseenSuitRank[c.suit]) return false;
      const oppCanCut = oppIds.some((oid) => intel.voidSuits[oid]!.has(c.suit) && !intel.voidTrumps[oid]);
      return !oppCanCut;
    });
    if (masterSuitLeads.length > 0) {
      // Cash highest-point master first
      masterSuitLeads.sort((a, b) => tarotCardHalfPoints(b) - tarotCardHalfPoints(a));
      return { type: "play_card", cardId: masterSuitLeads[0]!.id };
    }

    if (isAttack) {
      // 2. Attack: pull trumps if holding master trump + strong trump count, OR hunting unseen Petit!
      const oppHasTrumps = oppIds.some((oid) => !intel.voidTrumps[oid]);
      const holdPetit = Boolean(petit);
      if (oppHasTrumps && myTrumps.length > 0) {
        const topTrump = myTrumps[0]!;
        const isMaster = topTrump.number >= intel.masterTrump;
        const huntPetit = !intel.petitPlayed && !holdPetit && myTrumps.length >= 4 && topTrump.number >= 17;
        const clearTrumps = myTrumps.length >= 5 && (isMaster || intel.remainingTrumps.length <= myTrumps.length);
        if (huntPetit || clearTrumps) {
          // Don't burn 21 early if we also have 20/19 unless hunting Petit aggressively
          return { type: "play_card", cardId: topTrump.id };
        }
      }
      // 3. Attack: lead from longest suit where opponents aren't void (or lowest non-honor card)
      const suits = pool.filter((c): c is Extract<TarotCard, { kind: "tarot_suit" }> => c.kind === "tarot_suit");
      if (suits.length > 0) {
        const suitLen = new Map<Suit, number>();
        for (const s of STANDARD_SUITS) suitLen.set(s, suits.filter((x) => x.suit === s).length);
        suits.sort((a, b) => {
          const aVoidOpp = oppIds.some((o) => intel.voidSuits[o]!.has(a.suit) && !intel.voidTrumps[o]) ? 1 : 0;
          const bVoidOpp = oppIds.some((o) => intel.voidSuits[o]!.has(b.suit) && !intel.voidTrumps[o]) ? 1 : 0;
          if (aVoidOpp !== bVoidOpp) return aVoidOpp - bVoidOpp;
          // Prefer low cards from longer suits
          const aScore = tarotCardHalfPoints(a) * 3 - suitLen.get(a.suit)! * 2;
          const bScore = tarotCardHalfPoints(b) * 3 - suitLen.get(b.suit)! * 2;
          return aScore - bScore;
        });
        return { type: "play_card", cardId: suits[0]!.id };
      }
    } else {
      // Defense leading:
      // A) If a partner is known void in a suit (and still has trumps) & Taker is NOT void -> lead it for partner's cut!
      const suits = pool.filter((c): c is Extract<TarotCard, { kind: "tarot_suit" }> => c.kind === "tarot_suit");
      if (suits.length > 0 && view.taker !== null) {
        const partnerCutSuits = suits.filter(
          (c) =>
            !intel.voidSuits[view.taker!]!.has(c.suit) &&
            partnerIds.some((pid) => intel.voidSuits[pid]!.has(c.suit) && !intel.voidTrumps[pid]),
        );
        if (partnerCutSuits.length > 0) {
          partnerCutSuits.sort((a, b) => tarotCardHalfPoints(a) - tarotCardHalfPoints(b));
          return { type: "play_card", cardId: partnerCutSuits[0]!.id };
        }
        // B) Lead a suit Taker is known void in to force Taker to waste trumps (low card!)
        const forceTakerCut = suits.filter(
          (c) => intel.voidSuits[view.taker!]!.has(c.suit) && !intel.voidTrumps[view.taker!] && tarotCardHalfPoints(c) <= 1,
        );
        if (forceTakerCut.length > 0 && tricksLeft >= 4) {
          return { type: "play_card", cardId: forceTakerCut[0]!.id };
        }
        // C) Lead lowest card from longest suit (classic defense "entame dans la longue")
        const suitLen = new Map<Suit, number>();
        for (const s of STANDARD_SUITS) suitLen.set(s, suits.filter((x) => x.suit === s).length);
        suits.sort((a, b) => {
          const aScore = tarotCardHalfPoints(a) * 4 - suitLen.get(a.suit)! * 2.5;
          const bScore = tarotCardHalfPoints(b) * 4 - suitLen.get(b.suit)! * 2.5;
          return aScore - bScore;
        });
        return { type: "play_card", cardId: suits[0]!.id };
      }
    }

    // Only trumps left to lead: lead lowest non-Petit trump unless master trump endgame
    const trumpPool = pool.filter((c): c is Extract<TarotCard, { kind: "tarot_trump" }> => c.kind === "tarot_trump");
    if (trumpPool.length > 0) {
      trumpPool.sort((a, b) => a.number - b.number);
      return { type: "play_card", cardId: trumpPool[0]!.id };
    }
    return { type: "play_card", cardId: pool[0]!.id };
  }

  // ---- FOLLOWING ----
  const curWin = evaluateTarotTrickWinner(view.currentTrick);
  const curWinIsAttack = isPlayerAttack(curWin.playerId);
  const sameSideWinning = curWinIsAttack === isAttack;
  const remainingPlayers = view.numPlayers - 1 - view.currentTrick.length;
  const isLastToPlay = remainingPlayers === 0;
  const playedPlayerIds = new Set(view.currentTrick.map((tp) => tp.playerId));
  const oppStillToPlay = oppIds.some((oid) => !playedPlayerIds.has(oid));
  const trickHasPetit = view.currentTrick.some((tp) => tp.card.kind === "tarot_trump" && tp.card.number === 1);
  const trickPoints = view.currentTrick.reduce((s, tp) => s + tarotCardHalfPoints(tp.card), 0);

  // Is our side's winning card guaranteed to hold?
  const firstReal = view.currentTrick.find((tp) => tp.card.kind !== "tarot_excuse");
  const ledSuit = firstReal?.card.kind === "tarot_suit" ? firstReal.card.suit : null;
  const curWinGuaranteed =
    sameSideWinning &&
    (!oppStillToPlay ||
      (curWin.card.kind === "tarot_trump" && curWin.card.number >= intel.masterTrump) ||
      (curWin.card.kind === "tarot_suit" &&
        ledSuit !== null &&
        curWin.card.rank > intel.highestUnseenSuitRank[ledSuit] &&
        !oppIds.some((oid) => !playedPlayerIds.has(oid) && intel.voidSuits[oid]!.has(ledSuit) && !intel.voidTrumps[oid])));

  const winningCards = legalCards.filter((c) => {
    if (c.kind === "tarot_excuse") return false;
    return evaluateTarotTrickWinner([...view.currentTrick, { playerId: view.playerId, card: c }]).playerId === view.playerId;
  });

  // Save Petit safely when our side is guaranteed to win (especially on last trick for Petit au Bout!)
  if (petit && curWinGuaranteed) {
    if (isLastTrick || (myTrumps.length <= 2 && intel.remainingTrumps.length > 0)) {
      return { type: "play_card", cardId: petit.id };
    }
  }

  // Never drop Petit to opponent if any other legal card exists
  const safePool = legalCards.filter((c) => !(c.kind === "tarot_trump" && c.number === 1));
  const pool = safePool.length > 0 ? safePool : legalCards;

  if (sameSideWinning) {
    // Feed maximum non-oudler honors if trick is guaranteed for our side!
    if (curWinGuaranteed) {
      const feeders = pool.filter((c) => !isTarotOudler(c) && c.kind === "tarot_suit");
      if (feeders.length > 0) {
        feeders.sort((a, b) => tarotCardHalfPoints(b) - tarotCardHalfPoints(a));
        return { type: "play_card", cardId: feeders[0]!.id };
      }
    }
    // Partner winning, but opponent still behind us -> play low (don't feed opponent!)
    const nonOudler = pool.filter((c) => !isTarotOudler(c));
    const lowPool = nonOudler.length > 0 ? nonOudler : pool;
    lowPool.sort((a, b) => {
      const aPts = tarotCardHalfPoints(a);
      const bPts = tarotCardHalfPoints(b);
      if (aPts !== bPts) return aPts - bPts;
      const aT = a.kind === "tarot_trump" ? a.number : 0;
      const bT = b.kind === "tarot_trump" ? b.number : 0;
      return aT - bT;
    });
    return { type: "play_card", cardId: lowPool[0]!.id };
  }

  // Opponent is currently winning
  const nonPetitWins = winningCards.filter((c) => !(c.kind === "tarot_trump" && c.number === 1));
  const wPool = nonPetitWins.length > 0 ? nonPetitWins : winningCards;

  if (wPool.length > 0) {
    const shouldWin =
      trickHasPetit ||
      trickPoints >= 7 ||
      isLastToPlay ||
      (isAttack && trickPoints >= 4) ||
      wPool.some((c) => c.kind === "tarot_suit");

    if (shouldWin) {
      if (trickHasPetit && oppStillToPlay) {
        // Secure the Petit capture with our highest trump!
        const sorted = [...wPool].sort((a, b) => {
          const va = a.kind === "tarot_trump" ? a.number : 0;
          const vb = b.kind === "tarot_trump" ? b.number : 0;
          return vb - va;
        });
        return { type: "play_card", cardId: sorted[0]!.id };
      }
      if (isLastToPlay || !oppStillToPlay) {
        // Win as cheaply as possible (prefer suit card over trump; lowest winning card)
        const sorted = [...wPool].sort((a, b) => {
          const va = a.kind === "tarot_trump" ? 50 + a.number : a.kind === "tarot_suit" ? a.rank : 0;
          const vb = b.kind === "tarot_trump" ? 50 + b.number : b.kind === "tarot_suit" ? b.rank : 0;
          return va - vb;
        });
        return { type: "play_card", cardId: sorted[0]!.id };
      }
      // Opponent still behind us: win decisively with master/high card if trick is valuable
      if (trickPoints >= 8) {
        const sorted = [...wPool].sort((a, b) => {
          const va = a.kind === "tarot_trump" ? 50 + a.number : a.kind === "tarot_suit" ? a.rank : 0;
          const vb = b.kind === "tarot_trump" ? 50 + b.number : b.kind === "tarot_suit" ? b.rank : 0;
          return vb - va;
        });
        return { type: "play_card", cardId: sorted[0]!.id };
      }
      // Otherwise win cheaply
      const sorted = [...wPool].sort((a, b) => {
        const va = a.kind === "tarot_trump" ? 50 + a.number : a.kind === "tarot_suit" ? a.rank : 0;
        const vb = b.kind === "tarot_trump" ? 50 + b.number : b.kind === "tarot_suit" ? b.rank : 0;
        return va - vb;
      });
      return { type: "play_card", cardId: sorted[0]!.id };
    }
  }

  // Losing the trick: rescue Petit or King/Queen using Excuse!
  if (excuse && (pool.every((c) => tarotCardHalfPoints(c) >= 7 || isTarotOudler(c)) || (petit && legalCards.length === 2))) {
    return { type: "play_card", cardId: excuse.id };
  }

  // Dump lowest point non-oudler card (prefer lowest trump if forced to trump, lowest suit card otherwise)
  const dumpPool = pool.filter((c) => !isTarotOudler(c));
  const finalPool = dumpPool.length > 0 ? dumpPool : pool;
  finalPool.sort((a, b) => {
    const aPts = tarotCardHalfPoints(a);
    const bPts = tarotCardHalfPoints(b);
    if (aPts !== bPts) return aPts - bPts;
    const aRank = a.kind === "tarot_trump" ? 30 + a.number : a.kind === "tarot_suit" ? a.rank : 0;
    const bRank = b.kind === "tarot_trump" ? 30 + b.number : b.kind === "tarot_suit" ? b.rank : 0;
    return aRank - bRank;
  });
  return { type: "play_card", cardId: finalPool[0]!.id };
}

// ============================================================================
// MASTER POLICY (Tier 4: Perfect-Information Monte Carlo / Determinized Rollouts)
// ============================================================================

/** Prune equivalent low suit cards (e.g. 2♣, 3♣, 4♣ -> only keep lowest & highest of consecutive low runs) */
function pruneCandidateMoves(legalCards: readonly TarotCard[]): TarotCard[] {
  if (legalCards.length <= 4) return [...legalCards];
  const kept: TarotCard[] = [];
  const bySuit = new Map<Suit, Extract<TarotCard, { kind: "tarot_suit" }>[]>();
  const trumps: Extract<TarotCard, { kind: "tarot_trump" }>[] = [];

  for (const c of legalCards) {
    if (c.kind === "tarot_excuse") kept.push(c);
    else if (c.kind === "tarot_trump") trumps.push(c);
    else {
      let arr = bySuit.get(c.suit);
      if (!arr) {
        arr = [];
        bySuit.set(c.suit, arr);
      }
      arr.push(c);
    }
  }

  // Keep distinct strategically meaningful suit cards: honors (>=11) + lowest non-honor + highest non-honor
  for (const arr of bySuit.values()) {
    arr.sort((a, b) => a.rank - b.rank);
    const low = arr.filter((c) => c.rank <= 10);
    const high = arr.filter((c) => c.rank >= 11);
    if (low.length > 0) kept.push(low[0]!);
    if (low.length > 1) kept.push(low[low.length - 1]!);
    for (const h of high) kept.push(h);
  }

  // Keep Petit, 21, lowest other trump, middle trump, highest other trump
  trumps.sort((a, b) => a.number - b.number);
  const keepTrumpSet = new Set<string>();
  if (trumps.length <= 5) {
    for (const t of trumps) keepTrumpSet.add(t.id);
  } else {
    keepTrumpSet.add(trumps[0]!.id);
    keepTrumpSet.add(trumps[1]!.id);
    keepTrumpSet.add(trumps[Math.floor(trumps.length / 2)]!.id);
    keepTrumpSet.add(trumps[trumps.length - 2]!.id);
    keepTrumpSet.add(trumps[trumps.length - 1]!.id);
    for (const t of trumps) {
      if (t.number === 1 || t.number === 21) keepTrumpSet.add(t.id);
    }
  }
  for (const t of trumps) {
    if (keepTrumpSet.has(t.id)) kept.push(t);
  }
  return kept;
}

/** Sample a consistent world (hands for other players + unknown chien/ecart) obeying observed voids */
function sampleDeterminizedHands(
  view: TarotView,
  intel: PublicCardIntel,
  rng: SeededRNG,
): { hands: TarotCard[][]; unknownAttackCards: TarotCard[]; unknownDefenseCards: TarotCard[] } {
  const n = view.numPlayers;
  const myIds = new Set(view.hand.map((c) => c.id));
  const unseenPool: TarotCard[] = [];
  for (const c of FULL_TAROT_DECK) {
    if (!intel.seenIds.has(c.id) && !myIds.has(c.id)) {
      unseenPool.push(c);
    }
  }

  // When defending against prise/garde, reserve 6 legal écart cards (non-King, non-Oudler, non-Trump suit cards)
  // BEFORE dealing to players, so we never hallucinate Oudlers/Kings/Trumps hidden in the Taker's écart!
  const needsHiddenEcart =
    view.playerId !== view.taker &&
    (view.highestBid === "prise" || view.highestBid === "garde");
  const needsHiddenChien =
    view.highestBid === "garde_sans" || view.highestBid === "garde_contre";
  const hiddenCount = needsHiddenEcart || needsHiddenChien ? view.chienSize : 0;

  const shuffled = rng.shuffle(unseenPool);
  const hiddenChien: TarotCard[] = [];
  const dealPool: TarotCard[] = [];

  if (needsHiddenEcart) {
    for (const c of shuffled) {
      if (hiddenChien.length < hiddenCount && c.kind === "tarot_suit" && c.rank !== 14) {
        hiddenChien.push(c);
      } else {
        dealPool.push(c);
      }
    }
  } else if (needsHiddenChien) {
    for (const c of shuffled) {
      if (hiddenChien.length < hiddenCount) hiddenChien.push(c);
      else dealPool.push(c);
    }
  } else {
    dealPool.push(...shuffled);
  }

  const hands: TarotCard[][] = Array.from({ length: n }, (_, i) => (i === view.playerId ? [...view.hand] : []));
  const needs = view.handSizes.map((sz, i) => (i === view.playerId ? 0 : sz));
  const leftover: TarotCard[] = [];

  // First pass: assign respecting observed void constraints
  for (const card of dealPool) {
    const eligible: number[] = [];
    for (let p = 0; p < n; p++) {
      if (needs[p]! <= 0) continue;
      if (card.kind === "tarot_suit" && intel.voidSuits[p]!.has(card.suit)) continue;
      if (card.kind === "tarot_trump" && intel.voidTrumps[p]) continue;
      eligible.push(p);
    }
    if (eligible.length > 0) {
      let totalNeed = 0;
      for (const p of eligible) totalNeed += needs[p]!;
      let pick = rng.next() * totalNeed;
      let chosen = eligible[0]!;
      for (const p of eligible) {
        pick -= needs[p]!;
        if (pick <= 0) {
          chosen = p;
          break;
        }
      }
      hands[chosen]!.push(card);
      needs[chosen]!--;
    } else {
      leftover.push(card);
    }
  }

  // Fallback fill for any leftover constrained cards
  let li = 0;
  for (let p = 0; p < n; p++) {
    while (needs[p]! > 0 && li < leftover.length) {
      hands[p]!.push(leftover[li++]!);
      needs[p]!--;
    }
  }

  if (view.highestBid === "garde_contre") {
    return { hands, unknownAttackCards: [], unknownDefenseCards: hiddenChien };
  }
  return { hands, unknownAttackCards: hiddenChien, unknownDefenseCards: [] };
}

/** Fast rollout of one determinized Tarot round from a candidate move to trick N, returning exact FFT score for `playerId` */
function rolloutDeterminizedMove(
  view: TarotView,
  firstCard: TarotCard,
  detHands: readonly (readonly TarotCard[])[],
  unknownAttack: readonly TarotCard[],
  unknownDefense: readonly TarotCard[],
  baseAttackHalf: number,
  baseAttackOudlers: number,
): number {
  const n = view.numPlayers;
  const hands: TarotCard[][] = detHands.map((h) => [...h]);
  const isAtk = (pid: number) => pid === view.taker || pid === view.knownPartner;
  const viewerIsAtk = isAtk(view.playerId);

  let attackHalf = baseAttackHalf;
  let attackOudlers = baseAttackOudlers;
  for (const c of unknownAttack) {
    attackHalf += tarotCardHalfPoints(c);
    if (isTarotOudler(c)) attackOudlers++;
  }
  // unknownDefense doesn't add to attackHalf

  let trick: TrickPlay<TarotCard>[] = [...view.currentTrick];
  let currentPlayer = view.playerId;
  let tricksPlayed = view.tricksPlayed;
  let petitAuBoutSide: "attack" | "defense" | null = null;
  let attackTricks = view.attackTricksWon;
  let defenseTricks = view.defenseTricksWon;
  let excuseByAtk: boolean | null = null;
  let excuseSameSide: boolean | null = null;

  // Apply candidate move first
  const applyCard = (pid: number, card: TarotCard) => {
    const h = hands[pid]!;
    const idx = h.findIndex((x) => x.id === card.id);
    if (idx >= 0) h.splice(idx, 1);
    trick.push({ playerId: pid, card });

    if (trick.length < n) {
      currentPlayer = (pid + 1) % n;
      return;
    }

    const win = evaluateTarotTrickWinner(trick);
    const winIsAtk = isAtk(win.playerId);
    tricksPlayed++;
    const isLast = tricksPlayed === view.totalTricksPerRound;

    for (const tp of trick) {
      if (tp.card.kind === "tarot_excuse") {
        const byAtk = isAtk(tp.playerId);
        const chelemLast =
          isLast &&
          ((byAtk && attackTricks === view.totalTricksPerRound - 1) ||
            (!byAtk && defenseTricks === view.totalTricksPerRound - 1));
        if (isLast && !chelemLast) {
          if (winIsAtk) {
            attackHalf += 9;
            attackOudlers++;
          }
        } else {
          excuseByAtk = byAtk;
          excuseSameSide = chelemLast ? true : byAtk === winIsAtk;
          if (byAtk) {
            attackHalf += 9;
            attackOudlers++;
          }
        }
      } else if (winIsAtk) {
        attackHalf += tarotCardHalfPoints(tp.card);
        if (isTarotOudler(tp.card)) attackOudlers++;
      }
    }

    if (isLast && trick.some((tp) => tp.card.kind === "tarot_trump" && tp.card.number === 1)) {
      petitAuBoutSide = winIsAtk ? "attack" : "defense";
    }
    if (winIsAtk) attackTricks++;
    else defenseTricks++;
    trick = [];
    currentPlayer = win.playerId;
  };

  applyCard(view.playerId, firstCard);

  // Fast greedy-tactical rollout policy to finish remaining tricks
  while (tricksPlayed < view.totalTricksPerRound) {
    const hand = hands[currentPlayer]!;
    const legal = getTarotLegalPlayCards(
      hand,
      trick,
      tricksPlayed === 0,
      view.calledCard,
      currentPlayer,
      view.taker,
    );
    let pick: TarotCard;
    if (legal.length === 1) {
      pick = legal[0]!;
    } else {
      const pIsAtk = isAtk(currentPlayer);
      const isLast = tricksPlayed === view.totalTricksPerRound - 1;
      const isPenult = tricksPlayed === view.totalTricksPerRound - 2;
      const exc = legal.find((c) => c.kind === "tarot_excuse");

      if (exc && isPenult) {
        pick = exc;
      } else if (trick.length === 0) {
        const nonP = legal.filter((c) => !(c.kind === "tarot_trump" && c.number === 1));
        const pool = nonP.length > 0 ? nonP : legal;
        if (pIsAtk) {
          const king = pool.find((c) => c.kind === "tarot_suit" && c.rank === 14);
          if (king) pick = king;
          else {
            const trs = pool.filter((c): c is Extract<TarotCard, { kind: "tarot_trump" }> => c.kind === "tarot_trump");
            if (trs.length >= 5) {
              pick = trs.reduce((best, c) => (c.number > best.number ? c : best), trs[0]!);
            } else {
              pick = pool.reduce((best, c) => (tarotCardHalfPoints(c) < tarotCardHalfPoints(best) ? c : best), pool[0]!);
            }
          }
        } else {
          const suits = pool.filter((c) => c.kind === "tarot_suit");
          const sPool = suits.length > 0 ? suits : pool;
          pick = sPool.reduce((best, c) => (tarotCardHalfPoints(c) < tarotCardHalfPoints(best) ? c : best), sPool[0]!);
        }
      } else {
        const curW = evaluateTarotTrickWinner(trick);
        const sameSide = isAtk(curW.playerId) === pIsAtk;
        const lastInTrick = trick.length === n - 1;
        const pet = legal.find((c) => c.kind === "tarot_trump" && c.number === 1);
        if (pet && isLast && sameSide) {
          pick = pet;
        } else {
          const safe = legal.filter((c) => !(c.kind === "tarot_trump" && c.number === 1));
          const pool = safe.length > 0 ? safe : legal;
          if (sameSide) {
            if (lastInTrick) {
              const feed = pool.filter((c) => !isTarotOudler(c) && c.kind === "tarot_suit");
              pick =
                feed.length > 0
                  ? feed.reduce((b, c) => (tarotCardHalfPoints(c) > tarotCardHalfPoints(b) ? c : b), feed[0]!)
                  : pool.reduce((b, c) => (tarotCardHalfPoints(c) < tarotCardHalfPoints(b) ? c : b), pool[0]!);
            } else {
              pick = pool.reduce((b, c) => (tarotCardHalfPoints(c) < tarotCardHalfPoints(b) ? c : b), pool[0]!);
            }
          } else {
            const hasPet = trick.some((tp) => tp.card.kind === "tarot_trump" && tp.card.number === 1);
            const tPts = trick.reduce((s, tp) => s + tarotCardHalfPoints(tp.card), 0);
            const wins = pool.filter(
              (c) => c.kind !== "tarot_excuse" && evaluateTarotTrickWinner([...trick, { playerId: currentPlayer, card: c }]).playerId === currentPlayer,
            );
            if (wins.length > 0 && (hasPet || tPts >= 7 || lastInTrick)) {
              pick = wins.reduce((b, c) => {
                const va = c.kind === "tarot_trump" ? 50 + c.number : c.kind === "tarot_suit" ? c.rank : 0;
                const vb = b.kind === "tarot_trump" ? 50 + b.number : b.kind === "tarot_suit" ? b.rank : 0;
                return hasPet ? (va > vb ? c : b) : (va < vb ? c : b);
              }, wins[0]!);
            } else if (exc && pool.every((c) => tarotCardHalfPoints(c) >= 7 || isTarotOudler(c))) {
              pick = exc;
            } else {
              const dump = pool.filter((c) => !isTarotOudler(c));
              const dPool = dump.length > 0 ? dump : pool;
              pick = dPool.reduce((b, c) => (tarotCardHalfPoints(c) < tarotCardHalfPoints(b) ? c : b), dPool[0]!);
            }
          }
        }
      }
    }
    applyCard(currentPlayer, pick);
  }

  // Exact FFT round score
  if (excuseByAtk !== null && excuseSameSide === false) {
    attackHalf += excuseByAtk ? -1 : 1;
  }
  const atkPts = attackHalf / 2;
  const threshold = tarotContractThreshold(attackOudlers);
  const diff = atkPts - threshold;
  const won = diff >= 0;
  const mult = view.highestBid ? TAROT_BID_MULTIPLIER[view.highestBid] : 1;
  const base = (25 + Math.abs(diff)) * mult;
  const petitPts = petitAuBoutSide === "attack" ? 10 * mult : petitAuBoutSide === "defense" ? -10 * mult : 0;
  const unitScore = (won ? base : -base) + petitPts;
  return viewerIsAtk ? (n - 1) * unitScore : -unitScore;
}

/** Fast Monte Carlo bid evaluation for Master tier: simulates K random chiens + opponent deals */
function chooseMasterBid(
  view: TarotView,
  legalActions: readonly TarotAction[],
  rng: SeededRNG,
  samples: number,
): TarotAction {
  const staticStrength = evaluateExpertHand(view.hand, view.numPlayers);
  if (staticStrength < 38 || view.numPlayers !== 4) {
    return chooseExpertAction(view, legalActions);
  }

  const bidActions = legalActions.filter(
    (a): a is Extract<TarotAction, { type: "bid" }> => a.type === "bid" && a.bid !== "pass",
  );
  if (bidActions.length === 0) return { type: "bid", bid: "pass" };

  // Filter plausible bids based on static strength to keep bidding ultra-fast
  const candidates = bidActions.filter((a) => {
    if (a.bid === "prise") return staticStrength >= 38 && staticStrength <= 68;
    if (a.bid === "garde") return staticStrength >= 45;
    if (a.bid === "garde_sans") return staticStrength >= 62;
    if (a.bid === "garde_contre") return staticStrength >= 76;
    return false;
  });
  if (candidates.length === 0) return { type: "bid", bid: "pass" };

  const myIds = new Set(view.hand.map((c) => c.id));
  const unseen = FULL_TAROT_DECK.filter((c) => !myIds.has(c.id));
  const n = view.numPlayers;
  const bidSamples = Math.max(10, samples);

  // Simulate K random deals (3 opponent hands + chien) using Common Random Numbers
  const deals = Array.from({ length: bidSamples }, () => {
    const sh = rng.shuffle(unseen);
    const oppHands: TarotCard[][] = [[], [], [], []];
    let idx = 0;
    for (let p = 0; p < n; p++) {
      if (p === view.playerId) {
        oppHands[p] = [...view.hand];
      } else {
        oppHands[p] = sh.slice(idx, idx + 18);
        idx += 18;
      }
    }
    const chien = sh.slice(idx, idx + view.chienSize);
    return { hands: oppHands, chien };
  });

  const makeFastEcart = (combined: TarotCard[], chienSize: number): { kept: TarotCard[]; ecart: TarotCard[] } => {
    const hand = [...combined];
    const ecart: TarotCard[] = [];
    for (let k = 0; k < chienSize; k++) {
      const legalDiscards = getTarotLegalDiscardCards(hand);
      const fakeView: TarotView = { ...view, phase: "discard", hand, ecartRemaining: chienSize - k };
      const chosen = chooseExpertAction(
        fakeView,
        legalDiscards.map((c) => ({ type: "discard_card", cardId: c.id })),
      );
      const cid = chosen.type === "discard_card" ? chosen.cardId : legalDiscards[0]!.id;
      const idx = hand.findIndex((c) => c.id === cid);
      if (idx >= 0) ecart.push(hand.splice(idx, 1)[0]!);
    }
    return { kept: hand, ecart };
  };

  // Disciplined pass baseline: only bid when Monte Carlo rollout shows clear positive expected value
  const passBaseline = view.highestBid === null ? 8 : 22;
  let bestAction: TarotAction = { type: "bid", bid: "pass" };
  let bestEv = passBaseline;

  const leader = (view.dealer + 1) % n;

  for (const cand of candidates) {
    const bid = cand.bid as Exclude<TarotBidType, "pass">;
    let sumScore = 0;
    for (const d of deals) {
      const hands = d.hands.map((h) => [...h]);
      let atkBonus: TarotCard[] = [];
      let defBonus: TarotCard[] = [];

      if (bid === "prise" || bid === "garde") {
        const { kept, ecart } = makeFastEcart([...hands[view.playerId]!, ...d.chien], view.chienSize);
        hands[view.playerId] = kept;
        atkBonus = ecart;
      } else if (bid === "garde_sans") {
        atkBonus = d.chien;
      } else {
        defBonus = d.chien;
      }

      const simView: TarotView = {
        ...view,
        phase: "play",
        hand: hands[view.playerId]!,
        handSizes: [18, 18, 18, 18],
        currentPlayer: leader,
        highestBid: bid,
        taker: view.playerId,
        currentTrick: [],
        playedTricks: [],
        myEcart: atkBonus,
        tricksPlayed: 0,
      };
      // Play leader's first card via fast rollout by stepping from leader
      const leaderHand = hands[leader]!;
      const firstLegal = getTarotLegalPlayCards(leaderHand, [], true, null, leader, view.playerId);
      const leadPick =
        firstLegal.find((c) => c.kind === "tarot_suit" && c.rank === 14 && leader === view.playerId) ??
        firstLegal.reduce((b, c) => (tarotCardHalfPoints(c) < tarotCardHalfPoints(b) ? c : b), firstLegal[0]!);
      const leaderView: TarotView = { ...simView, playerId: leader, hand: leaderHand };
      const leaderScore = rolloutDeterminizedMove(leaderView, leadPick, hands, atkBonus, defBonus, 0, 0);
      // Convert leaderScore to view.playerId's perspective (taker gets (n-1)*unit, defender gets -unit)
      const myScore = leader === view.playerId ? leaderScore : -leaderScore * (n - 1);
      sumScore += myScore;
    }
    const ev = sumScore / bidSamples;
    if (ev > bestEv) {
      bestEv = ev;
      bestAction = cand;
    }
  }

  return bestAction;
}

function chooseMasterAction(
  view: TarotView,
  legalActions: readonly TarotAction[],
  rng: SeededRNG,
  samples: number,
): TarotAction {
  // Use calibrated Expert bidding & écart, then apply Monte Carlo determinized rollout search for trick play
  if (view.phase !== "play") {
    return chooseExpertAction(view, legalActions);
  }

  const legalCards = legalActions
    .filter((a): a is Extract<TarotAction, { type: "play_card" }> => a.type === "play_card")
    .map((a) => view.hand.find((c) => c.id === a.cardId)!);
  if (legalCards.length === 1) return { type: "play_card", cardId: legalCards[0]!.id };

  const candidates = pruneCandidateMoves(legalCards);
  if (candidates.length === 1) return { type: "play_card", cardId: candidates[0]!.id };

  const intel = analyzePublicInfo(view);
  const isAtk = (pid: number) => pid === view.taker || pid === view.knownPartner;

  // Compute already-banked public attack points + our own ecart (if taker)
  let baseAttackHalf = 0;
  let baseAttackOudlers = 0;
  for (const t of view.playedTricks) {
    const win = evaluateTarotTrickWinner(t);
    const winIsAtk = isAtk(win.playerId);
    for (const tp of t) {
      if (tp.card.kind === "tarot_excuse") {
        if (isAtk(tp.playerId)) {
          baseAttackHalf += 9;
          baseAttackOudlers++;
        }
      } else if (winIsAtk) {
        baseAttackHalf += tarotCardHalfPoints(tp.card);
        if (isTarotOudler(tp.card)) baseAttackOudlers++;
      }
    }
  }
  for (const c of view.myEcart) {
    baseAttackHalf += tarotCardHalfPoints(c);
    if (isTarotOudler(c)) baseAttackOudlers++;
  }

  // Evaluate every candidate across the EXACT same K determinized worlds (Common Random Numbers -> low variance)
  // Scale samples higher in endgame when branching is tiny and exact play matters most!
  const tricksLeft = view.totalTricksPerRound - view.tricksPlayed;
  const effSamples = tricksLeft <= 8 ? Math.max(samples, 20) : samples;
  const totals = new Float64Array(candidates.length);
  const worlds = Array.from({ length: effSamples }, () => sampleDeterminizedHands(view, intel, rng));

  for (let w = 0; w < worlds.length; w++) {
    const world = worlds[w]!;
    for (let i = 0; i < candidates.length; i++) {
      totals[i]! += rolloutDeterminizedMove(
        view,
        candidates[i]!,
        world.hands,
        world.unknownAttackCards,
        world.unknownDefenseCards,
        baseAttackHalf,
        baseAttackOudlers,
      );
    }
  }

  // Only override Expert's card-counting choice when Monte Carlo finds a clear expected-score edge (> 1.5 pts/world)
  const expertPick = chooseExpertAction(view, legalActions);
  const expertId = expertPick.type === "play_card" ? expertPick.cardId : "";
  const expertIdx = candidates.findIndex((c) => c.id === expertId);

  let bestIdx = 0;
  let bestVal = -Infinity;
  for (let i = 0; i < candidates.length; i++) {
    if (totals[i]! > bestVal) {
      bestVal = totals[i]!;
      bestIdx = i;
    }
  }
  const overrideMargin = isAtk(view.playerId) ? 1.5 : 4.0;
  if (expertIdx >= 0 && bestVal - totals[expertIdx]! < effSamples * overrideMargin) {
    return { type: "play_card", cardId: candidates[expertIdx]!.id };
  }
  return { type: "play_card", cardId: candidates[bestIdx]!.id };
}

// ============================================================================
// PUBLIC TarotAI CLASS (Supports all 4 difficulty tiers, backward compatible!)
// ============================================================================

export interface TarotAIOptions {
  readonly samples?: number;
}

export class TarotAI implements AIPlayer<TarotView, TarotAction> {
  readonly difficulty: TarotDifficulty;
  readonly samples: number;
  readonly name: string;

  constructor(difficulty: TarotDifficulty = "normal", options: TarotAIOptions = {}) {
    this.difficulty = difficulty;
    this.samples = options.samples ?? 12;
    this.name = `IA Tarot (${TAROT_DIFFICULTY_LABELS[difficulty]})`;
  }

  chooseAction(view: TarotView, legalActions: readonly TarotAction[], rng: SeededRNG): TarotAction {
    switch (this.difficulty) {
      case "novice":
        return chooseNoviceAction(view, legalActions, rng);
      case "normal":
        return chooseNormalAction(view, legalActions);
      case "expert":
        return chooseExpertAction(view, legalActions);
      case "master":
        return chooseMasterAction(view, legalActions, rng, this.samples);
    }
  }
}
