import { STANDARD_SUITS, type StandardCard, type Suit } from "../core/cards";
import type { AIPlayer } from "../core/engine";
import { SeededRNG } from "../core/rng";
import { evaluateStandardTrickWinner } from "../core/trick";
import {
  BELOTE_PLAIN_ORDER,
  BELOTE_TRUMP_ORDER,
  beloteCardPoints,
  type BeloteAction,
  type BeloteMode,
  type BeloteView,
} from "../games/belote";
import type { CoincheAction, CoincheContractSuit, CoincheView } from "../games/coinche";

function evaluateSuitStrength(cards: readonly StandardCard[], suit: Suit): number {
  const trumps = cards.filter((c) => c.suit === suit);
  let score = 0;
  let hasK = false;
  let hasQ = false;
  for (const c of trumps) {
    if (c.rank === "J") score += 26;
    else if (c.rank === "9") score += 19;
    else if (c.rank === "A") score += 12;
    else if (c.rank === "10") score += 10;
    else if (c.rank === "K") { score += 6; hasK = true; }
    else if (c.rank === "Q") { score += 5; hasQ = true; }
    else score += 3;
  }
  if (hasK && hasQ) score += 15; // Belote-Rebelote!
  if (trumps.length >= 4) score += (trumps.length - 3) * 10;
  // Side Aces & 10s
  for (const c of cards) {
    if (c.suit !== suit) {
      if (c.rank === "A") score += 11;
      else if (c.rank === "10" && cards.some((x) => x.suit === c.suit && x.rank === "A")) score += 7;
    }
  }
  return score;
}

export function chooseBeloteStyleCard(
  hand: readonly StandardCard[],
  legalIds: readonly string[],
  currentTrick: BeloteView["currentTrick"],
  playerId: number,
  taker: number | null,
  trumpSuit: Suit | null,
  mode: BeloteMode,
): string {
  const legal = legalIds.map((id) => hand.find((c) => c.id === id)!);
  if (legal.length === 1) return legal[0]!.id;

  const isTrump = (c: StandardCard) =>
    mode === "all_trump" || (mode === "normal" && trumpSuit !== null && c.suit === trumpSuit);

  const rankStrength = (c: StandardCard) =>
    isTrump(c) ? BELOTE_TRUMP_ORDER.indexOf(c.rank) : BELOTE_PLAIN_ORDER.indexOf(c.rank);

  const pts = (c: StandardCard) => beloteCardPoints(c, trumpSuit, mode);

  // Leading a trick
  if (currentTrick.length === 0) {
    const isTakerTeam = taker !== null && taker % 2 === playerId % 2;
    const trumps = legal.filter(isTrump);
    const nonTrumps = legal.filter((c) => !isTrump(c));

    // Taker team pulls trumps with strong trump (J or 9) if holding >= 3 trumps
    if (isTakerTeam && mode === "normal" && trumps.length >= 3) {
      const topTrump = [...trumps].sort((a, b) => rankStrength(b) - rankStrength(a))[0]!;
      if (topTrump.rank === "J" || topTrump.rank === "9") return topTrump.id;
    }
    // Cash side Aces!
    const sideAce = nonTrumps.find((c) => c.rank === "A");
    if (sideAce) return sideAce.id;
    // Otherwise lead a low non-trump card (avoid leading naked 10!)
    if (nonTrumps.length > 0) {
      const safe = nonTrumps.filter((c) => c.rank !== "10");
      const pool = safe.length > 0 ? safe : nonTrumps;
      return [...pool].sort((a, b) => pts(a) - pts(b) || rankStrength(a) - rankStrength(b))[0]!.id;
    }
    return [...legal].sort((a, b) => rankStrength(a) - rankStrength(b))[0]!.id;
  }

  // Following a trick
  const opts = {
    trumpSuit,
    mode,
    trumpOrder: BELOTE_TRUMP_ORDER,
    plainOrder: BELOTE_PLAIN_ORDER,
  };
  const currentWinner = evaluateStandardTrickWinner(currentTrick, opts);
  const partnerWinning = currentWinner.playerId % 2 === playerId % 2;
  const isLastToPlay = currentTrick.length === 3;

  // Which legal cards beat the current trick?
  const winningCards = legal.filter((c) => {
    const simulated = [...currentTrick, { playerId, card: c }];
    return evaluateStandardTrickWinner(simulated, opts).playerId === playerId;
  });

  if (partnerWinning) {
    // Partner is winning! If last to play or partner played an Ace/Trump J, feed points (10/A) without wasting trump
    const nonTrumpFeed = legal.filter((c) => !isTrump(c));
    if (isLastToPlay && nonTrumpFeed.length > 0) {
      return [...nonTrumpFeed].sort((a, b) => pts(b) - pts(a))[0]!.id;
    }
    // Otherwise play lowest card to save honors
    return [...legal].sort((a, b) => (isTrump(a) ? 50 : 0) + pts(a) - ((isTrump(b) ? 50 : 0) + pts(b)))[0]!.id;
  }

  // Opponent is winning
  if (winningCards.length > 0) {
    if (isLastToPlay) {
      // Win with cheapest card (or high point card that wins cheaply)
      return [...winningCards].sort((a, b) => (isTrump(a) ? 20 : 0) + rankStrength(a) - ((isTrump(b) ? 20 : 0) + rankStrength(b)))[0]!.id;
    }
    // Mid-trick: win decisively with strong card
    return [...winningCards].sort((a, b) => rankStrength(b) - rankStrength(a))[0]!.id;
  }

  // Cannot win -> dump lowest-value non-trump card!
  return [...legal].sort((a, b) => (isTrump(a) ? 100 : 0) + pts(a) * 5 + rankStrength(a) - ((isTrump(b) ? 100 : 0) + pts(b) * 5 + rankStrength(b)))[0]!.id;
}

export class BeloteAI implements AIPlayer<BeloteView, BeloteAction> {
  readonly name = "IA Belote Tactique";

  chooseAction(view: BeloteView, legalActions: readonly BeloteAction[], _rng: SeededRNG): BeloteAction {
    if (view.phase === "bid_round1" && view.turnedCard) {
      const hypothetical = [...view.hand, view.turnedCard];
      const score = evaluateSuitStrength(hypothetical, view.turnedCard.suit);
      if (score >= 52) {
        return legalActions.find((a) => a.type === "take") ?? legalActions[0]!;
      }
      return legalActions.find((a) => a.type === "pass") ?? legalActions[0]!;
    }

    if (view.phase === "bid_round2") {
      let bestAction: BeloteAction | null = null;
      let bestScore = 54;
      for (const action of legalActions) {
        if (action.type === "choose_suit") {
          const s = evaluateSuitStrength(view.hand, action.suit);
          if (s > bestScore) {
            bestScore = s;
            bestAction = action;
          }
        } else if (action.type === "choose_mode") {
          if (action.mode === "no_trump") {
            const aces = view.hand.filter((c) => c.rank === "A").length;
            const tens = view.hand.filter((c) => c.rank === "10").length;
            const s = aces * 22 + tens * 8;
            if (s > bestScore) {
              bestScore = s;
              bestAction = action;
            }
          } else if (action.mode === "all_trump") {
            const jacks = view.hand.filter((c) => c.rank === "J").length;
            const nines = view.hand.filter((c) => c.rank === "9").length;
            const s = jacks * 24 + nines * 14;
            if (s > bestScore) {
              bestScore = s;
              bestAction = action;
            }
          }
        }
      }
      return bestAction ?? legalActions.find((a) => a.type === "pass") ?? legalActions[0]!;
    }

    const playIds = legalActions
      .filter((a): a is Extract<BeloteAction, { type: "play_card" }> => a.type === "play_card")
      .map((a) => a.cardId);
    const chosenId = chooseBeloteStyleCard(
      view.hand,
      playIds,
      view.currentTrick,
      view.playerId,
      view.taker,
      view.trumpSuit,
      view.mode,
    );
    return { type: "play_card", cardId: chosenId };
  }
}

export class CoincheAI implements AIPlayer<CoincheView, CoincheAction> {
  readonly name = "IA Coinche Tactique";

  private estimateContract(hand: readonly StandardCard[], suit: CoincheContractSuit): number {
    if (suit === "no_trump") {
      const aces = hand.filter((c) => c.rank === "A").length;
      const tens = hand.filter((c) => c.rank === "10").length;
      return aces * 28 + tens * 12 + 20;
    }
    if (suit === "all_trump") {
      const jacks = hand.filter((c) => c.rank === "J").length;
      const nines = hand.filter((c) => c.rank === "9").length;
      return jacks * 28 + nines * 16 + 24;
    }
    const raw = evaluateSuitStrength(hand, suit);
    // Map raw strength (~45..125) to realistic team contract estimate (~70..145)
    return Math.round(raw * 1.15 + 22);
  }

  chooseAction(view: CoincheView, legalActions: readonly CoincheAction[], _rng: SeededRNG): CoincheAction {
    if (view.phase === "surcoinche_decision") {
      if (view.currentBid) {
        const est = this.estimateContract(view.hand, view.currentBid.suit);
        if (est >= view.currentBid.value + 30) {
          return { type: "surcoinche" };
        }
      }
      return { type: "pass" };
    }

    if (view.phase === "bidding") {
      // Check if we should coinche an aggressive opponent bid
      if (view.currentBid && view.currentBid.playerId % 2 !== view.playerId % 2) {
        const oppSuit = view.currentBid.suit;
        if (oppSuit !== "no_trump" && oppSuit !== "all_trump") {
          const ourTrumps = view.hand.filter((c) => c.suit === oppSuit);
          const hasJ = ourTrumps.some((c) => c.rank === "J");
          const has9 = ourTrumps.some((c) => c.rank === "9");
          if (
            (hasJ && has9 && ourTrumps.length >= 3) ||
            (view.currentBid.value >= 120 && hasJ && ourTrumps.length >= 3) ||
            view.currentBid.isCapot
          ) {
            const coinche = legalActions.find((a) => a.type === "coinche");
            if (coinche) return coinche;
          }
        }
      }

      // Evaluate best suit/mode to bid
      const suits: CoincheContractSuit[] = [...STANDARD_SUITS, "no_trump", "all_trump"];
      let bestSuit: CoincheContractSuit = "spades";
      let bestEst = 0;
      for (const s of suits) {
        let est = this.estimateContract(view.hand, s);
        // Partner support bonus!
        if (view.currentBid && view.currentBid.playerId % 2 === view.playerId % 2 && view.currentBid.suit === s) {
          est += 25;
        }
        if (est > bestEst) {
          bestEst = est;
          bestSuit = s;
        }
      }

      // Round down to nearest 10, cap at 140 unless ultra-strong
      const desired = Math.min(140, Math.floor(bestEst / 10) * 10);
      const minNeeded = view.currentBid ? view.currentBid.value + 10 : 80;

      // Don't outbid our own partner unnecessarily
      const partnerHolds = view.currentBid && view.currentBid.playerId % 2 === view.playerId % 2;
      if (!partnerHolds && desired >= minNeeded && desired >= 80) {
        // Bid minimally above current bid (smart bidding!)
        const bidVal = Math.max(80, minNeeded);
        const action = legalActions.find(
          (a) => a.type === "bid" && !a.isCapot && !a.isGenerale && a.suit === bestSuit && a.value === bidVal,
        );
        if (action) return action;
      }

      return legalActions.find((a) => a.type === "pass") ?? legalActions[0]!;
    }

    const playIds = legalActions
      .filter((a): a is Extract<CoincheAction, { type: "play_card" }> => a.type === "play_card")
      .map((a) => a.cardId);
    const chosenId = chooseBeloteStyleCard(
      view.hand,
      playIds,
      view.currentTrick,
      view.playerId,
      view.currentBid?.playerId ?? null,
      view.trumpSuit,
      view.mode,
    );
    return { type: "play_card", cardId: chosenId };
  }
}
