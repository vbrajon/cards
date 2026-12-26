import { RANKS_52, STANDARD_SUITS, type StandardCard, type Suit } from "../core/cards";
import type { AIPlayer } from "../core/engine";
import { SeededRNG } from "../core/rng";
import { evaluateStandardTrickWinner } from "../core/trick";
import {
  MANILLE_ORDER,
  manilleCardPoints,
  type ManilleAction,
  type ManilleView,
} from "../games/manille";
import type { DameDePiqueAction, DameDePiqueView } from "../games/damedepique";

export class ManilleAI implements AIPlayer<ManilleView, ManilleAction> {
  readonly name = "IA Manille Tactique";

  private suitScore(hand: readonly StandardCard[], suit: Suit): number {
    const cards = hand.filter((c) => c.suit === suit);
    let s = cards.length * 4;
    for (const c of cards) {
      if (c.rank === "10") s += 14;
      else if (c.rank === "A") s += 10;
      else if (c.rank === "K") s += 6;
      else if (c.rank === "Q") s += 3;
    }
    return s;
  }

  chooseAction(view: ManilleView, legalActions: readonly ManilleAction[], _rng: SeededRNG): ManilleAction {
    if (view.phase === "choose_trump") {
      // Check Sans Atout (many 10s and As across suits)
      const tens = view.hand.filter((c) => c.rank === "10").length;
      const aces = view.hand.filter((c) => c.rank === "A").length;
      if (tens >= 3 && aces >= 2) {
        return { type: "choose_trump", suit: "no_trump" };
      }

      let bestSuit: Suit = "spades";
      let bestScore = -1;
      for (const s of STANDARD_SUITS) {
        const sc = this.suitScore(view.hand, s);
        if (sc > bestScore) {
          bestScore = sc;
          bestSuit = s;
        }
      }

      // Pass to partner ("En face / Voiture") if hand is weak
      if (bestScore < 18 && legalActions.some((a) => a.type === "pass_to_partner")) {
        return { type: "pass_to_partner" };
      }
      return { type: "choose_trump", suit: bestSuit };
    }

    if (view.phase === "coinche_offer") {
      if (view.trumpSuit && this.suitScore(view.hand, view.trumpSuit) >= 30) {
        return { type: "coinche" };
      }
      return { type: "no_coinche" };
    }

    if (view.phase === "surcoinche_offer") {
      if (view.trumpSuit && this.suitScore(view.hand, view.trumpSuit) >= 36) {
        return { type: "surcoinche" };
      }
      return { type: "no_coinche" };
    }

    const legal = legalActions
      .filter((a): a is Extract<ManilleAction, { type: "play_card" }> => a.type === "play_card")
      .map((a) => view.hand.find((c) => c.id === a.cardId)!);
    if (legal.length === 1) return { type: "play_card", cardId: legal[0]!.id };

    const isTrump = (c: StandardCard) => !view.isNoTrump && view.trumpSuit === c.suit;
    const rankStr = (c: StandardCard) => MANILLE_ORDER.indexOf(c.rank);

    if (view.currentTrick.length === 0) {
      // Cash 10s (Manilles) first, else low non-trump
      const ten = legal.find((c) => c.rank === "10");
      if (ten) return { type: "play_card", cardId: ten.id };
      const nonT = legal.filter((c) => !isTrump(c));
      const pool = nonT.length > 0 ? nonT : legal;
      return {
        type: "play_card",
        cardId: [...pool].sort((a, b) => manilleCardPoints(a) - manilleCardPoints(b))[0]!.id,
      };
    }

    const opts = {
      trumpSuit: view.trumpSuit,
      mode: view.isNoTrump ? ("no_trump" as const) : ("normal" as const),
      trumpOrder: MANILLE_ORDER,
      plainOrder: MANILLE_ORDER,
    };
    const curWin = evaluateStandardTrickWinner(view.currentTrick, opts);
    const partnerWinning = curWin.playerId % 2 === view.playerId % 2;
    const isLast = view.currentTrick.length === 3;

    if (partnerWinning) {
      if (isLast) {
        // Feed highest points to winning partner!
        const nonT = legal.filter((c) => !isTrump(c));
        const pool = nonT.length > 0 ? nonT : legal;
        return {
          type: "play_card",
          cardId: [...pool].sort((a, b) => manilleCardPoints(b) - manilleCardPoints(a))[0]!.id,
        };
      }
      return {
        type: "play_card",
        cardId: [...legal].sort((a, b) => manilleCardPoints(a) - manilleCardPoints(b))[0]!.id,
      };
    }

    const winners = legal.filter(
      (c) => evaluateStandardTrickWinner([...view.currentTrick, { playerId: view.playerId, card: c }], opts).playerId === view.playerId,
    );
    if (winners.length > 0) {
      return {
        type: "play_card",
        cardId: [...winners].sort((a, b) => (isTrump(a) ? 20 : 0) + rankStr(a) - ((isTrump(b) ? 20 : 0) + rankStr(b)))[0]!.id,
      };
    }

    return {
      type: "play_card",
      cardId: [...legal].sort((a, b) => manilleCardPoints(a) * 10 + rankStr(a) - (manilleCardPoints(b) * 10 + rankStr(b)))[0]!.id,
    };
  }
}

export class DameDePiqueAI implements AIPlayer<DameDePiqueView, DameDePiqueAction> {
  readonly name = "IA Dame de Pique Tactique";

  private dangerScore(card: StandardCard): number {
    if (card.suit === "spades" && card.rank === "Q") return 100;
    if (card.suit === "spades" && card.rank === "A") return 90;
    if (card.suit === "spades" && card.rank === "K") return 85;
    const r = RANKS_52.indexOf(card.rank);
    if (card.suit === "hearts") return 50 + r * 3;
    return r * 2;
  }

  chooseAction(view: DameDePiqueView, legalActions: readonly DameDePiqueAction[], _rng: SeededRNG): DameDePiqueAction {
    if (view.phase === "pass") {
      // Pass the 3 most dangerous cards (Q♠, A♠, K♠, high Hearts, high other cards)
      const cards = legalActions.map((a) => view.hand.find((c) => c.id === a.cardId)!);
      const worst = [...cards].sort((a, b) => this.dangerScore(b) - this.dangerScore(a))[0]!;
      return { type: "pass_card", cardId: worst.id };
    }

    const legal = legalActions.map((a) => view.hand.find((c) => c.id === a.cardId)!);
    if (legal.length === 1) return { type: "play_card", cardId: legal[0]!.id };

    const rIdx = (c: StandardCard) => RANKS_52.indexOf(c.rank);

    // Leading: lead low cards to stay out of the lead (prefer non-hearts, avoid leading high spades)
    if (view.currentTrick.length === 0) {
      const sorted = [...legal].sort((a, b) => {
        const aPen = (a.suit === "spades" && rIdx(a) >= 10 ? 30 : 0) + rIdx(a);
        const bPen = (b.suit === "spades" && rIdx(b) >= 10 ? 30 : 0) + rIdx(b);
        return aPen - bPen;
      });
      return { type: "play_card", cardId: sorted[0]!.id };
    }

    const ledSuit = view.currentTrick[0]!.card.suit;
    const followingSuit = legal[0]!.suit === ledSuit;

    if (!followingSuit) {
      // Void in led suit! Dump Q♠ first, then A♠/K♠, then highest Heart, then highest card!
      const dump = [...legal].sort((a, b) => this.dangerScore(b) - this.dangerScore(a))[0]!;
      return { type: "play_card", cardId: dump.id };
    }

    // Following suit: find highest card currently winning the trick
    const maxLedRank = view.currentTrick
      .filter((tp) => tp.card.suit === ledSuit)
      .reduce((m, tp) => Math.max(m, rIdx(tp.card)), -1);
    const trickHasPenalty = view.currentTrick.some(
      (tp) => tp.card.suit === "hearts" || (tp.card.suit === "spades" && tp.card.rank === "Q"),
    );

    const under = legal.filter((c) => rIdx(c) < maxLedRank);
    if (under.length > 0) {
      // Duck with the HIGHEST card that stays safely under!
      const bestDuck = [...under].sort((a, b) => rIdx(b) - rIdx(a))[0]!;
      return { type: "play_card", cardId: bestDuck.id };
    }

    // Must overtake: if last to play and trick has 0 penalty points, win with highest card safely (except Q♠!)
    if (view.currentTrick.length === 3 && !trickHasPenalty) {
      const safe = legal.filter((c) => !(c.suit === "spades" && c.rank === "Q"));
      const pool = safe.length > 0 ? safe : legal;
      return { type: "play_card", cardId: [...pool].sort((a, b) => rIdx(b) - rIdx(a))[0]!.id };
    }

    // Forced to win with penalty or mid-trick -> play lowest overtaking card (avoid playing Q♠ if possible)
    const noQ = legal.filter((c) => !(c.suit === "spades" && c.rank === "Q"));
    const pool = noQ.length > 0 ? noQ : legal;
    return { type: "play_card", cardId: [...pool].sort((a, b) => rIdx(a) - rIdx(b))[0]!.id };
  }
}
