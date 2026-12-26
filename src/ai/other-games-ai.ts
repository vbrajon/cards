import { STANDARD_SUITS, type PlayCard, type StandardCard, type Suit } from "../core/cards";
import type { AIPlayer } from "../core/engine";
import {
  findRamiMeldsInHand,
  ginCardPoints,
  ramiHandCardPoints,
  rankRunValue,
  solveOptimalGinMelds,
  validateRamiMeld,
} from "../core/melds";
import { SeededRNG } from "../core/rng";
import { removeCardById } from "../core/cards";
import type { RamiAction, RamiView } from "../games/rami";
import type { GinRamiAction, GinRamiView } from "../games/ginrami";
import { presidentRankPower, type PresidentAction, type PresidentView } from "../games/president";
import type { HuitAmericainAction, HuitAmericainView } from "../games/huit_americain";
import { solitaireRankValue, type SolitaireAction, type SolitaireView } from "../games/solitaire";

export class RamiAI implements AIPlayer<RamiView, RamiAction> {
  readonly name = "IA Rami Tactique";

  private cardKeepScore(card: PlayCard, hand: readonly PlayCard[]): number {
    if (card.kind === "joker") return 1000;
    let score = 0;
    for (const other of hand) {
      if (other.id === card.id || other.kind !== "standard") continue;
      if (other.rank === card.rank && other.suit !== card.suit) score += 12;
      if (other.suit === card.suit) {
        const d = Math.abs(rankRunValue(other.rank, true) - rankRunValue(card.rank, true));
        if (d === 1) score += 14;
        else if (d === 2) score += 6;
      }
    }
    // Prefer discarding high-point isolated cards
    return score - ramiHandCardPoints(card) * 0.4;
  }

  chooseAction(view: RamiView, legalActions: readonly RamiAction[], _rng: SeededRNG): RamiAction {
    if (view.phase === "draw") {
      if (view.topDiscard && legalActions.some((a) => a.type === "draw_discard")) {
        // Take top discard if it completes a layoff or improves melds!
        const canLayoff = view.tableMelds.some((m) => validateRamiMeld([...m.cards, view.topDiscard!]).valid);
        if (canLayoff) return { type: "draw_discard" };
        const beforeMelds = findRamiMeldsInHand(view.hand).length;
        const afterMelds = findRamiMeldsInHand([...view.hand, view.topDiscard]).length;
        if (afterMelds > beforeMelds) return { type: "draw_discard" };
      }
      return { type: "draw_stock" };
    }

    // Priority: Open -> Play Meld -> Layoff -> Discard least useful high-point card
    const open = legalActions.find((a) => a.type === "open_melds");
    if (open) return open;

    const melds = legalActions.filter(
      (a): a is Extract<RamiAction, { type: "play_meld" }> => a.type === "play_meld",
    );
    if (melds.length > 0) {
      return [...melds].sort((a, b) => b.cardIds.length - a.cardIds.length)[0]!;
    }

    const layoff = legalActions.find((a) => a.type === "layoff");
    if (layoff) return layoff;

    const discards = legalActions.filter(
      (a): a is Extract<RamiAction, { type: "discard" }> => a.type === "discard",
    );
    const ranked = [...discards].sort((a, b) => {
      const ca = view.hand.find((c) => c.id === a.cardId)!;
      const cb = view.hand.find((c) => c.id === b.cardId)!;
      return this.cardKeepScore(ca, view.hand) - this.cardKeepScore(cb, view.hand);
    });
    return ranked[0]!;
  }
}

export class GinRamiAI implements AIPlayer<GinRamiView, GinRamiAction> {
  readonly name = "IA Gin Rami Tactique";

  chooseAction(view: GinRamiView, legalActions: readonly GinRamiAction[], _rng: SeededRNG): GinRamiAction {
    if (view.phase === "draw") {
      if (view.topDiscard && legalActions.some((a) => a.type === "draw_discard")) {
        const curDw = solveOptimalGinMelds(view.hand).deadwoodPoints;
        const withDiscard = [...view.hand, view.topDiscard];
        let bestAfter = Infinity;
        for (const c of withDiscard) {
          if (c.id === view.topDiscard.id) continue;
          const dw = solveOptimalGinMelds(removeCardById(withDiscard, c.id)).deadwoodPoints;
          if (dw < bestAfter) bestAfter = dw;
        }
        if (bestAfter <= curDw - 4 || bestAfter <= view.knockThreshold) {
          return { type: "draw_discard" };
        }
      }
      return { type: "draw_stock" };
    }

    const bigGin = legalActions.find((a) => a.type === "big_gin");
    if (bigGin) return bigGin;

    // Evaluate all knock options (prefer Gin = 0 deadwood, or low deadwood <= 7 or late stock)
    const knocks = legalActions.filter(
      (a): a is Extract<GinRamiAction, { type: "knock" }> => a.type === "knock",
    );
    if (knocks.length > 0) {
      const bestKnock = [...knocks]
        .map((k) => ({
          action: k,
          dw: solveOptimalGinMelds(removeCardById(view.hand, k.discardCardId)).deadwoodPoints,
        }))
        .sort((a, b) => a.dw - b.dw)[0]!;
      if (bestKnock.dw === 0 || bestKnock.dw <= 7 || view.stockCount <= 16) {
        return bestKnock.action;
      }
    }

    // Choose discard minimizing resulting deadwood (break ties by discarding high deadwood cards)
    const discards = legalActions.filter(
      (a): a is Extract<GinRamiAction, { type: "discard" }> => a.type === "discard",
    );
    let bestAction = discards[0]!;
    let bestScore = Infinity;

    for (const d of discards) {
      const remaining = removeCardById(view.hand, d.cardId);
      const dw = solveOptimalGinMelds(remaining).deadwoodPoints;
      const discardedCard = view.hand.find((c) => c.id === d.cardId)!;
      // Tie-break: prefer discarding high-value isolated cards
      const tieBreak = -ginCardPoints(discardedCard) * 0.05;
      const score = dw + tieBreak;
      if (score < bestScore) {
        bestScore = score;
        bestAction = d;
      }
    }
    return bestAction;
  }
}

export class PresidentAI implements AIPlayer<PresidentView, PresidentAction> {
  readonly name = "IA Président Tactique";

  chooseAction(view: PresidentView, legalActions: readonly PresidentAction[], _rng: SeededRNG): PresidentAction {
    const plays = legalActions.filter(
      (a): a is Extract<PresidentAction, { type: "play" }> => a.type === "play",
    );
    if (plays.length === 0) return { type: "pass" };

    // Always finish immediately if a play empties our hand!
    const finishing = plays.find((p) => p.cardIds.length === view.hand.length);
    if (finishing) return finishing;

    if (!view.tablePlay) {
      // Leading: play lowest power, preferring larger multi-card sets (pairs/triples/quads) to shed quickly!
      return [...plays].sort((a, b) => {
        const ca = view.hand.find((c) => c.id === a.cardIds[0])!;
        const cb = view.hand.find((c) => c.id === b.cardIds[0])!;
        const pa = presidentRankPower(ca, view.revolution);
        const pb = presidentRankPower(cb, view.revolution);
        // Prefer low power and more cards
        return (pa - a.cardIds.length * 1.5) - (pb - b.cardIds.length * 1.5);
      })[0]!;
    }

    // Following: pick lowest legal play that beats table
    const sorted = [...plays].sort((a, b) => {
      const ca = view.hand.find((c) => c.id === a.cardIds[0])!;
      const cb = view.hand.find((c) => c.id === b.cardIds[0])!;
      return presidentRankPower(ca, view.revolution) - presidentRankPower(cb, view.revolution);
    });
    return sorted[0]!;
  }
}

export class HuitAmericainAI implements AIPlayer<HuitAmericainView, HuitAmericainAction> {
  readonly name = "IA 8 Américain Tactique";

  chooseAction(view: HuitAmericainView, legalActions: readonly HuitAmericainAction[], _rng: SeededRNG): HuitAmericainAction {
    const plays = legalActions.filter(
      (a): a is Extract<HuitAmericainAction, { type: "play_card" }> => a.type === "play_card",
    );
    if (plays.length === 0) return { type: "draw" };

    // Prefer non-8 cards first (save 8s as wildcards), prioritizing action cards & high point cards
    const nonEights = plays.filter((a) => view.hand.find((c) => c.id === a.cardId)?.rank !== "8");
    if (nonEights.length > 0) {
      const score = (c: StandardCard) => {
        if (c.rank === "2") return 50;
        if (c.rank === "10") return 45;
        if (c.rank === "A") return 40;
        if (c.rank === "J") return 35;
        if (c.rank === "K" || c.rank === "Q") return 20;
        return parseInt(c.rank, 10);
      };
      return [...nonEights].sort((a, b) => {
        const ca = view.hand.find((c) => c.id === a.cardId)!;
        const cb = view.hand.find((c) => c.id === b.cardId)!;
        return score(cb) - score(ca);
      })[0]!;
    }

    // Playing an 8: choose the suit we have the most of in remaining hand!
    const suitCounts = new Map<Suit, number>();
    for (const s of STANDARD_SUITS) {
      suitCounts.set(s, view.hand.filter((c) => c.rank !== "8" && c.suit === s).length);
    }
    return [...plays].sort((a, b) => (suitCounts.get(b.chosenSuit ?? "spades") ?? 0) - (suitCounts.get(a.chosenSuit ?? "spades") ?? 0))[0]!;
  }
}

export class SolitaireAI implements AIPlayer<SolitaireView, SolitaireAction> {
  readonly name = "IA Solitaire Résolveur";
  private recentTableauMoves = new Set<string>();
  private lastMovesCount = -1;

  chooseAction(view: SolitaireView, legalActions: readonly SolitaireAction[], _rng: SeededRNG): SolitaireAction {
    // Reset memory on a new game
    if (view.moves <= 1 || view.moves < this.lastMovesCount) {
      this.recentTableauMoves.clear();
    }
    this.lastMovesCount = view.moves;

    // 1. Always move Aces and 2s immediately to foundations (always safe!)
    for (const a of legalActions) {
      if (a.type === "tableau_to_foundation") {
        const card = view.tableau[a.col]!.at(-1)?.card;
        if (card && solitaireRankValue(card.rank) <= 2) return a;
      }
      if (a.type === "waste_to_foundation" && view.wasteTop && solitaireRankValue(view.wasteTop.rank) <= 2) {
        return a;
      }
    }

    // 2. Tableau -> Tableau that REVEALS a face-down card (prefer column with most face-down cards!)
    const revealingMoves = legalActions.filter(
      (a): a is Extract<SolitaireAction, { type: "tableau_to_tableau" }> => {
        if (a.type !== "tableau_to_tableau") return false;
        const fromPile = view.tableau[a.fromCol]!;
        if (a.cardIndex === 0) {
          // Moving whole column onto another non-empty column frees a King slot!
          const movingCard = fromPile[0]?.card;
          if (!movingCard || movingCard.rank === "K") return false;
          // Only useful if we have a King ready to take the empty slot
          const hasWaitingKing =
            view.wasteTop?.rank === "K" ||
            view.tableau.some((col) => col.some((item, idx) => idx > 0 && item.faceUp && item.card?.rank === "K"));
          return hasWaitingKing && view.tableau[a.toCol]!.length > 0;
        }
        return !fromPile[a.cardIndex - 1]!.faceUp;
      },
    );
    if (revealingMoves.length > 0) {
      const best = [...revealingMoves].sort((a, b) => {
        const hiddenA = view.tableau[a.fromCol]!.filter((x) => !x.faceUp).length;
        const hiddenB = view.tableau[b.fromCol]!.filter((x) => !x.faceUp).length;
        return hiddenB - hiddenA;
      })[0]!;
      this.recentTableauMoves.clear();
      return best;
    }

    // 3. Tableau -> Foundation (always good progress)
    const tabToFound = legalActions.find((a) => a.type === "tableau_to_foundation");
    if (tabToFound) {
      this.recentTableauMoves.clear();
      return tabToFound;
    }

    // 4. Waste -> Foundation
    const wasteToFound = legalActions.find((a) => a.type === "waste_to_foundation");
    if (wasteToFound) {
      this.recentTableauMoves.clear();
      return wasteToFound;
    }

    // 5. Waste -> Tableau
    const wasteToTab = legalActions.find((a) => a.type === "waste_to_tableau");
    if (wasteToTab) {
      this.recentTableauMoves.clear();
      return wasteToTab;
    }

    // 6. Draw stock or recycle waste
    const draw = legalActions.find((a) => a.type === "draw_stock");
    if (draw) return draw;

    const recycle = legalActions.find((a) => a.type === "recycle_waste");
    if (recycle) return recycle;

    // 7. Non-repeating tableau consolidation move (only if card is not oscillating)
    for (const a of legalActions) {
      if (a.type === "tableau_to_tableau") {
        const card = view.tableau[a.fromCol]?.[a.cardIndex]?.card;
        if (!card) continue;
        const key = `${card.id}->${a.toCol}`;
        if (!this.recentTableauMoves.has(key) && a.cardIndex === 0 && view.tableau[a.toCol]!.length > 0) {
          this.recentTableauMoves.add(key);
          return a;
        }
      }
    }

    // 8. Resign cleanly if truly stuck
    return { type: "resign" };
  }
}
