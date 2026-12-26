import { isRedSuit, RANKS_52, STANDARD_SUITS, type PlayCard, type StandardCard, type Suit } from "../core/cards";
import type { AIPlayer } from "../core/engine";
import { SeededRNG } from "../core/rng";
import { evaluateStandardTrickWinner } from "../core/trick";
import type { AscenseurAction, AscenseurView } from "../games/ascenseur";
import type { BarbuAction, BarbuContract, BarbuView } from "../games/barbu";
import { evaluateBlackjackHand, type BlackjackAction, type BlackjackView } from "../games/blackjack";
import { BRISCOLA_ORDER, briscolaCardPoints, type BriscolaAction, type BriscolaView } from "../games/briscola";
import { euchreCardStrength, euchreEffectiveSuit, type EuchreAction, type EuchreView } from "../games/euchre";
import type { FreeCellAction, FreeCellView } from "../games/freecell";
import { jassCardPoints, type JassAction, type JassContract, type JassView } from "../games/jass";
import type { PouilleuxAction, PouilleuxView } from "../games/pouilleux";
import { skatCardPoints, type SkatAction, type SkatGameType, type SkatView } from "../games/skat";
import { solitaireRankValue } from "../games/solitaire";
import type { SpadesAction, SpadesView } from "../games/spades";
import { tamalouCardValue, type TamalouAction, type TamalouView } from "../games/tamalou";
import { yanivCardValue, type YanivAction, type YanivView } from "../games/yaniv";

export class SpadesAI implements AIPlayer<SpadesView, SpadesAction> {
  readonly name = "IA Spades Tactique";

  chooseAction(view: SpadesView, legalActions: readonly SpadesAction[]): SpadesAction {
    if (view.phase === "bidding") {
      // Count likely winners: A/K of plain suits + high spades + spade length
      let est = 0;
      const spades = view.hand.filter((c) => c.suit === "spades");
      for (const c of view.hand) {
        if (c.suit === "spades") {
          if (c.rank === "A" || c.rank === "K" || c.rank === "Q") est += 1;
          else if (spades.length >= 4) est += 0.45;
        } else {
          if (c.rank === "A") est += 0.9;
          else if (c.rank === "K") est += 0.55;
        }
      }
      const bid = Math.min(13, Math.max(1, Math.round(est)));
      // Attempt Nil only if zero spades >= 10 and zero Aces/Kings!
      const canNil =
        spades.every((c) => RANKS_52.indexOf(c.rank) < 8) &&
        view.hand.every((c) => c.rank !== "A" && c.rank !== "K");
      const target = canNil ? 0 : bid;
      return legalActions.find((a) => a.type === "bid" && a.tricks === target) ?? legalActions[0]!;
    }

    const legal = legalActions
      .filter((a): a is Extract<SpadesAction, { type: "play_card" }> => a.type === "play_card")
      .map((a) => view.hand.find((c) => c.id === a.cardId)!);
    const r = (c: StandardCard) => RANKS_52.indexOf(c.rank);
    const myBid = view.bids[view.playerId] ?? 1;
    const wantToAvoid = myBid === 0; // Nil!

    if (view.currentTrick.length === 0) {
      if (wantToAvoid) return { type: "play_card", cardId: [...legal].sort((a, b) => r(a) - r(b))[0]!.id };
      // Lead high non-spades (A/K) or low card
      const ace = legal.find((c) => c.suit !== "spades" && c.rank === "A");
      if (ace) return { type: "play_card", cardId: ace.id };
      return { type: "play_card", cardId: [...legal].sort((a, b) => (a.suit === "spades" ? 20 : 0) + r(a) - ((b.suit === "spades" ? 20 : 0) + r(b)))[0]!.id };
    }

    const opts = { trumpSuit: "spades" as const, mode: "normal" as const, trumpOrder: RANKS_52, plainOrder: RANKS_52 };
    const curWin = evaluateStandardTrickWinner(view.currentTrick, opts);
    const partnerWin = curWin.playerId % 2 === view.playerId % 2;

    const winners = legal.filter((c) => evaluateStandardTrickWinner([...view.currentTrick, { playerId: view.playerId, card: c }], opts).playerId === view.playerId);
    const losers = legal.filter((c) => !winners.includes(c));

    if (wantToAvoid || partnerWin) {
      if (losers.length > 0) return { type: "play_card", cardId: [...losers].sort((a, b) => r(b) - r(a))[0]!.id };
      return { type: "play_card", cardId: [...legal].sort((a, b) => r(a) - r(b))[0]!.id };
    }
    if (winners.length > 0) {
      return { type: "play_card", cardId: [...winners].sort((a, b) => (a.suit === "spades" ? 20 : 0) + r(a) - ((b.suit === "spades" ? 20 : 0) + r(b)))[0]!.id };
    }
    return { type: "play_card", cardId: [...legal].sort((a, b) => r(a) - r(b))[0]!.id };
  }
}

export class AscenseurAI implements AIPlayer<AscenseurView, AscenseurAction> {
  readonly name = "IA Ascenseur Tactique";

  chooseAction(view: AscenseurView, legalActions: readonly AscenseurAction[]): AscenseurAction {
    if (view.phase === "bidding") {
      let est = 0;
      for (const c of view.hand) {
        const isT = view.trumpSuit && c.suit === view.trumpSuit;
        if (isT) est += RANKS_52.indexOf(c.rank) >= 8 ? 0.9 : 0.45;
        else if (c.rank === "A") est += 0.85;
        else if (c.rank === "K") est += 0.45;
      }
      const target = Math.round(est);
      return [...legalActions]
        .filter((a): a is Extract<AscenseurAction, { type: "bid" }> => a.type === "bid")
        .sort((a, b) => Math.abs(a.tricks - target) - Math.abs(b.tricks - target))[0]!;
    }

    const legal = legalActions
      .filter((a): a is Extract<AscenseurAction, { type: "play_card" }> => a.type === "play_card")
      .map((a) => view.hand.find((c) => c.id === a.cardId)!);
    const needMore = view.tricksWon[view.playerId]! < (view.bids[view.playerId] ?? 0);
    const r = (c: StandardCard) => RANKS_52.indexOf(c.rank) + (c.suit === view.trumpSuit ? 20 : 0);

    if (view.currentTrick.length === 0) {
      return { type: "play_card", cardId: [...legal].sort((a, b) => (needMore ? r(b) - r(a) : r(a) - r(b)))[0]!.id };
    }
    const opts = {
      trumpSuit: view.trumpSuit,
      mode: view.trumpSuit ? ("normal" as const) : ("no_trump" as const),
      trumpOrder: RANKS_52,
      plainOrder: RANKS_52,
    };
    const winners = legal.filter((c) => evaluateStandardTrickWinner([...view.currentTrick, { playerId: view.playerId, card: c }], opts).playerId === view.playerId);
    const losers = legal.filter((c) => !winners.includes(c));

    if (needMore && winners.length > 0) {
      return { type: "play_card", cardId: [...winners].sort((a, b) => r(a) - r(b))[0]!.id };
    }
    if (!needMore && losers.length > 0) {
      return { type: "play_card", cardId: [...losers].sort((a, b) => r(b) - r(a))[0]!.id };
    }
    return { type: "play_card", cardId: [...legal].sort((a, b) => r(a) - r(b))[0]!.id };
  }
}

export class BarbuAI implements AIPlayer<BarbuView, BarbuAction> {
  readonly name = "IA Barbu Tactique";

  chooseAction(view: BarbuView, legalActions: readonly BarbuAction[]): BarbuAction {
    if (view.phase === "choose_contract") {
      // Pick the contract best suited to our hand!
      const hearts = view.hand.filter((c) => c.suit === "hearts").length;
      const queens = view.hand.filter((c) => c.rank === "Q").length;
      const hasBarbu = view.hand.some((c) => c.suit === "hearts" && c.rank === "K");
      const scoreContract = (c: BarbuContract, suit?: Suit): number => {
        if (c === "atout" && suit) {
          const cnt = view.hand.filter((x) => x.suit === suit).length;
          const honors = view.hand.filter((x) => x.suit === suit && RANKS_52.indexOf(x.rank) >= 9).length;
          return cnt * 5 + honors * 6;
        }
        if (c === "sans_barbu") return hasBarbu ? -20 : 22;
        if (c === "sans_coeurs") return 24 - hearts * 5;
        if (c === "sans_dames") return 22 - queens * 8;
        if (c === "sans_plis" || c === "salade") {
          const high = view.hand.filter((x) => RANKS_52.indexOf(x.rank) >= 10).length;
          return 20 - high * 4;
        }
        return 12;
      };
      return [...legalActions]
        .filter((a): a is Extract<BarbuAction, { type: "choose_contract" }> => a.type === "choose_contract")
        .sort((a, b) => scoreContract(b.contract, b.trumpSuit) - scoreContract(a.contract, a.trumpSuit))[0]!;
    }

    const legal = legalActions
      .filter((a): a is Extract<BarbuAction, { type: "play_card" }> => a.type === "play_card")
      .map((a) => view.hand.find((c) => c.id === a.cardId)!);
    const isPositive = view.contract === "atout";
    const r = (c: StandardCard) => RANKS_52.indexOf(c.rank) + (c.suit === view.trumpSuit ? 20 : 0);

    const danger = (c: StandardCard) => {
      let d = RANKS_52.indexOf(c.rank);
      if ((view.contract === "sans_barbu" || view.contract === "salade") && c.suit === "hearts" && c.rank === "K") d += 100;
      if ((view.contract === "sans_dames" || view.contract === "salade") && c.rank === "Q") d += 60;
      if ((view.contract === "sans_coeurs" || view.contract === "salade") && c.suit === "hearts") d += 40;
      return d;
    };

    if (view.currentTrick.length === 0) {
      return { type: "play_card", cardId: [...legal].sort((a, b) => (isPositive ? r(b) - r(a) : r(a) - r(b)))[0]!.id };
    }
    const opts = { trumpSuit: view.trumpSuit, mode: view.trumpSuit ? ("normal" as const) : ("no_trump" as const), trumpOrder: RANKS_52, plainOrder: RANKS_52 };
    const winners = legal.filter((c) => evaluateStandardTrickWinner([...view.currentTrick, { playerId: view.playerId, card: c }], opts).playerId === view.playerId);
    const losers = legal.filter((c) => !winners.includes(c));

    if (isPositive) {
      if (winners.length > 0) return { type: "play_card", cardId: [...winners].sort((a, b) => r(a) - r(b))[0]!.id };
      return { type: "play_card", cardId: [...legal].sort((a, b) => r(a) - r(b))[0]!.id };
    }
    // Negative contract: duck with highest dangerous card!
    if (losers.length > 0) return { type: "play_card", cardId: [...losers].sort((a, b) => danger(b) - danger(a))[0]!.id };
    return { type: "play_card", cardId: [...legal].sort((a, b) => r(a) - r(b))[0]!.id };
  }
}

export class JassAI implements AIPlayer<JassView, JassAction> {
  readonly name = "IA Jass Tactique";

  chooseAction(view: JassView, legalActions: readonly JassAction[]): JassAction {
    if (view.phase === "choose") {
      const aces = view.hand.filter((c) => c.rank === "A").length;
      const sixes = view.hand.filter((c) => c.rank === "6").length;
      if (aces >= 3) return { type: "choose_contract", contract: "obenabe" };
      if (sixes >= 3) return { type: "choose_contract", contract: "undenufe" };

      let bestSuit: Suit = "spades";
      let bestScore = -1;
      for (const s of STANDARD_SUITS) {
        const cards = view.hand.filter((c) => c.suit === s);
        let sc = cards.length * 6;
        if (cards.some((c) => c.rank === "J")) sc += 22;
        if (cards.some((c) => c.rank === "9")) sc += 15;
        if (cards.some((c) => c.rank === "A")) sc += 9;
        if (sc > bestScore) { bestScore = sc; bestSuit = s; }
      }
      if (bestScore < 28 && legalActions.some((a) => a.type === "chibre")) {
        return { type: "chibre" };
      }
      return { type: "choose_contract", contract: bestSuit };
    }

    const legal = legalActions
      .filter((a): a is Extract<JassAction, { type: "play_card" }> => a.type === "play_card")
      .map((a) => view.hand.find((c) => c.id === a.cardId)!);
    const c = view.contract!;
    const pts = (card: StandardCard) => jassCardPoints(card, c);

    if (view.currentTrick.length === 0) {
      return { type: "play_card", cardId: [...legal].sort((a, b) => pts(b) - pts(a))[0]!.id };
    }
    const isTrump = (card: StandardCard) => c !== "obenabe" && c !== "undenufe" && card.suit === c;
    const trumpOrder = ["6", "7", "8", "10", "Q", "K", "A", "9", "J"] as const;
    const obenOrder = ["6", "7", "8", "9", "10", "J", "Q", "K", "A"] as const;
    const undenOrder = ["A", "K", "Q", "J", "10", "9", "8", "7", "6"] as const;
    const opts = {
      trumpSuit: c === "obenabe" || c === "undenufe" ? null : c,
      mode: c === "obenabe" || c === "undenufe" ? ("no_trump" as const) : ("normal" as const),
      trumpOrder,
      plainOrder: c === "undenufe" ? undenOrder : obenOrder,
    };
    const curWin = evaluateStandardTrickWinner(view.currentTrick, opts);
    if (curWin.playerId % 2 === view.playerId % 2) {
      return { type: "play_card", cardId: [...legal].sort((a, b) => (isTrump(a) ? -50 : pts(a)) - (isTrump(b) ? -50 : pts(b))).at(-1)!.id };
    }
    const winners = legal.filter((x) => evaluateStandardTrickWinner([...view.currentTrick, { playerId: view.playerId, card: x }], opts).playerId === view.playerId);
    if (winners.length > 0) return { type: "play_card", cardId: [...winners].sort((a, b) => pts(a) - pts(b))[0]!.id };
    return { type: "play_card", cardId: [...legal].sort((a, b) => pts(a) - pts(b))[0]!.id };
  }
}

export class SkatAI implements AIPlayer<SkatView, SkatAction> {
  readonly name = "IA Skat Tactique";

  chooseAction(view: SkatView, legalActions: readonly SkatAction[]): SkatAction {
    if (view.phase === "bidding") {
      const jacks = view.hand.filter((c) => c.rank === "J").length;
      const aces = view.hand.filter((c) => c.rank === "A").length;
      if (jacks >= 3 && aces >= 2) {
        const g = legalActions.find((a) => a.type === "bid" && a.gameType === "grand");
        if (g) return g;
      }
      let bestSuit: Suit = "clubs";
      let bestCnt = 0;
      for (const s of STANDARD_SUITS) {
        const cnt = view.hand.filter((c) => c.suit === s && c.rank !== "J").length;
        if (cnt > bestCnt) { bestCnt = cnt; bestSuit = s; }
      }
      if (jacks + bestCnt >= 5) {
        const bid = legalActions.find((a) => a.type === "bid" && a.gameType === bestSuit);
        if (bid) return bid;
      }
      return { type: "bid", gameType: "pass" };
    }

    if (view.phase === "discard_skat") {
      // Discard non-trump high-point cards (A/10 from side suits) to bank points in Skat!
      const legal = legalActions
        .filter((a): a is Extract<SkatAction, { type: "discard_skat" }> => a.type === "discard_skat")
        .map((a) => view.hand.find((c) => c.id === a.cardId)!);
      const nonTrump = legal.filter((c) => c.rank !== "J" && c.suit !== view.gameType);
      const pool = nonTrump.length > 0 ? nonTrump : legal;
      return { type: "discard_skat", cardId: [...pool].sort((a, b) => skatCardPoints(b) - skatCardPoints(a))[0]!.id };
    }

    const legal = legalActions
      .filter((a): a is Extract<SkatAction, { type: "play_card" }> => a.type === "play_card")
      .map((a) => view.hand.find((c) => c.id === a.cardId)!);
    const gt = view.gameType!;
    const isNull = gt === "null";
    const strength = (c: StandardCard) =>
      isNull
        ? RANKS_52.indexOf(c.rank)
        : (c.rank === "J" ? 50 : c.suit === gt ? 25 : 0) + skatCardPoints(c);

    if (isNull && view.playerId === view.declarer) {
      return { type: "play_card", cardId: [...legal].sort((a, b) => strength(a) - strength(b))[0]!.id };
    }
    return { type: "play_card", cardId: [...legal].sort((a, b) => strength(b) - strength(a))[0]!.id };
  }
}

export class EuchreAI implements AIPlayer<EuchreView, EuchreAction> {
  readonly name = "IA Euchre Tactique";

  private trumpPower(hand: readonly StandardCard[], suit: Suit): number {
    return hand.reduce((s, c) => {
      if (euchreEffectiveSuit(c, suit) === suit) {
        return s + (c.rank === "J" ? 12 : c.rank === "A" ? 8 : 5);
      }
      return s + (c.rank === "A" ? 5 : 0);
    }, 0);
  }

  chooseAction(view: EuchreView, legalActions: readonly EuchreAction[]): EuchreAction {
    if (view.phase === "bid1" && view.upcard) {
      if (this.trumpPower(view.hand, view.upcard.suit) >= 21) return { type: "order_up" };
      return { type: "pass" };
    }
    if (view.phase === "bid2") {
      const calls = legalActions.filter((a): a is Extract<EuchreAction, { type: "call_suit" }> => a.type === "call_suit");
      const best = [...calls].sort((a, b) => this.trumpPower(view.hand, b.suit) - this.trumpPower(view.hand, a.suit))[0]!;
      if (this.trumpPower(view.hand, best.suit) >= 18 || !legalActions.some((a) => a.type === "pass")) {
        return best;
      }
      return { type: "pass" };
    }
    if (view.phase === "dealer_discard") {
      const legal = legalActions
        .filter((a): a is Extract<EuchreAction, { type: "dealer_discard" }> => a.type === "dealer_discard")
        .map((a) => view.hand.find((c) => c.id === a.cardId)!);
      const trump = view.trumpSuit!;
      return {
        type: "dealer_discard",
        cardId: [...legal].sort((a, b) => euchreCardStrength(a, a.suit, trump) - euchreCardStrength(b, b.suit, trump))[0]!.id,
      };
    }

    const legal = legalActions
      .filter((a): a is Extract<EuchreAction, { type: "play_card" }> => a.type === "play_card")
      .map((a) => view.hand.find((c) => c.id === a.cardId)!);
    const trump = view.trumpSuit!;
    if (view.currentTrick.length === 0) {
      return { type: "play_card", cardId: [...legal].sort((a, b) => euchreCardStrength(b, b.suit, trump) - euchreCardStrength(a, a.suit, trump))[0]!.id };
    }
    const ledEff = euchreEffectiveSuit(view.currentTrick[0]!.card, trump);
    let bestInTrick = -1;
    let winPlayer = view.currentTrick[0]!.playerId;
    for (const tp of view.currentTrick) {
      const s = euchreCardStrength(tp.card, ledEff, trump);
      if (s > bestInTrick) { bestInTrick = s; winPlayer = tp.playerId; }
    }
    if (winPlayer % 2 === view.playerId % 2) {
      return { type: "play_card", cardId: [...legal].sort((a, b) => euchreCardStrength(a, ledEff, trump) - euchreCardStrength(b, ledEff, trump))[0]!.id };
    }
    const beaters = legal.filter((c) => euchreCardStrength(c, ledEff, trump) > bestInTrick);
    if (beaters.length > 0) {
      return { type: "play_card", cardId: [...beaters].sort((a, b) => euchreCardStrength(a, ledEff, trump) - euchreCardStrength(b, ledEff, trump))[0]!.id };
    }
    return { type: "play_card", cardId: [...legal].sort((a, b) => euchreCardStrength(a, ledEff, trump) - euchreCardStrength(b, ledEff, trump))[0]!.id };
  }
}

export class BriscolaAI implements AIPlayer<BriscolaView, BriscolaAction> {
  readonly name = "IA Briscola Tactique";

  chooseAction(view: BriscolaView, legalActions: readonly BriscolaAction[]): BriscolaAction {
    const legal = legalActions.map((a) => view.hand.find((c) => c.id === a.cardId)!);
    const isTrump = (c: StandardCard) => c.suit === view.trumpSuit;

    if (view.currentTrick.length === 0) {
      // Lead lowest-value non-trump card (never lead naked A/3!)
      return {
        type: "play_card",
        cardId: [...legal].sort((a, b) => (isTrump(a) ? 30 : 0) + briscolaCardPoints(a) - ((isTrump(b) ? 30 : 0) + briscolaCardPoints(b)))[0]!.id,
      };
    }

    const opts = { trumpSuit: view.trumpSuit, mode: "normal" as const, trumpOrder: BRISCOLA_ORDER, plainOrder: BRISCOLA_ORDER };
    const trickPts = view.currentTrick.reduce((s, tp) => s + briscolaCardPoints(tp.card), 0);
    const curWin = evaluateStandardTrickWinner(view.currentTrick, opts);
    const partnerWinning = view.numPlayers === 4 && curWin.playerId % 2 === view.playerId % 2;

    if (partnerWinning) {
      // Feed points (carico!) to winning partner without wasting trump
      const nonT = legal.filter((c) => !isTrump(c));
      const pool = nonT.length > 0 ? nonT : legal;
      return { type: "play_card", cardId: [...pool].sort((a, b) => briscolaCardPoints(b) - briscolaCardPoints(a))[0]!.id };
    }

    const winners = legal.filter((c) => evaluateStandardTrickWinner([...view.currentTrick, { playerId: view.playerId, card: c }], opts).playerId === view.playerId);
    // Win if trick has >= 4 points (or win with non-trump)
    if (winners.length > 0 && (trickPts >= 4 || winners.some((c) => !isTrump(c)))) {
      return {
        type: "play_card",
        cardId: [...winners].sort((a, b) => (isTrump(a) ? 20 : 0) + BRISCOLA_ORDER.indexOf(a.rank) - ((isTrump(b) ? 20 : 0) + BRISCOLA_ORDER.indexOf(b.rank)))[0]!.id,
      };
    }
    return {
      type: "play_card",
      cardId: [...legal].sort((a, b) => (isTrump(a) ? 50 : 0) + briscolaCardPoints(a) - ((isTrump(b) ? 50 : 0) + briscolaCardPoints(b)))[0]!.id,
    };
  }
}

export class YanivAI implements AIPlayer<YanivView, YanivAction> {
  readonly name = "IA Yaniv Tactique";

  chooseAction(view: YanivView, legalActions: readonly YanivAction[]): YanivAction {
    if (legalActions.some((a) => a.type === "call_yaniv")) {
      // Call Yaniv immediately at <= 5, or <= 7 if nobody is down to 1-2 cards
      const minOppSize = Math.min(...view.handSizes.filter((_, i) => i !== view.playerId));
      if (view.handSum <= 5 || minOppSize >= 3) return { type: "call_yaniv" };
    }

    const plays = legalActions.filter(
      (a): a is Extract<YanivAction, { type: "play_and_draw" }> => a.type === "play_and_draw",
    );
    const topVal = view.topDiscard ? yanivCardValue(view.topDiscard) : 99;
    const takeDiscard = topVal <= 3;

    // Maximize dropped sum of points!
    const score = (a: Extract<YanivAction, { type: "play_and_draw" }>) => {
      const droppedPts = a.discardIds.reduce((s, id) => {
        const c = view.hand.find((x) => x.id === id);
        return s + (c ? yanivCardValue(c) : 0);
      }, 0);
      const drawBonus = a.drawFrom === "discard" ? (takeDiscard ? 8 - topVal : -6) : 0;
      return droppedPts + drawBonus;
    };

    return [...plays].sort((a, b) => score(b) - score(a))[0]!;
  }
}

export class TamalouAI implements AIPlayer<TamalouView, TamalouAction> {
  readonly name = "IA Tamalou Tactique";

  private slotEstValue(card: StandardCard | null): number {
    return card ? tamalouCardValue(card) : 5.5;
  }

  chooseAction(view: TamalouView, legalActions: readonly TamalouAction[]): TamalouAction {
    const worstSlot = () => {
      let bestIdx = 0;
      let bestVal = -1;
      view.mySlots.forEach((c, idx) => {
        const v = this.slotEstValue(c);
        if (v > bestVal) { bestVal = v; bestIdx = idx; }
      });
      return { idx: bestIdx, val: bestVal };
    };

    if (view.phase === "drawn_decision" && view.drawnCard) {
      const drawnVal = tamalouCardValue(view.drawnCard);
      const worst = worstSlot();
      if (drawnVal < worst.val - 0.5) {
        return { type: "swap_drawn", slot: worst.idx };
      }
      return { type: "discard_drawn" };
    }

    // Call Tamalou if all 4 slots are known and total <= 8 (or estimated <= 7)
    const knownAll = view.mySlots.every((c) => c !== null);
    const estTotal = view.mySlots.reduce((s, c) => s + this.slotEstValue(c), 0);
    if (legalActions.some((a) => a.type === "call_tamalou") && ((knownAll && estTotal <= 8) || estTotal <= 6)) {
      return { type: "call_tamalou" };
    }

    // Take discard if <= 3 and strictly improves worst slot!
    if (view.topDiscard) {
      const topVal = tamalouCardValue(view.topDiscard);
      const worst = worstSlot();
      if (topVal <= 3 && topVal < worst.val - 1.5) {
        return { type: "take_discard_swap", slot: worst.idx };
      }
    }
    return { type: "draw_stock" };
  }
}

export class PouilleuxAI implements AIPlayer<PouilleuxView, PouilleuxAction> {
  readonly name = "IA Pouilleux";

  chooseAction(_view: PouilleuxView, legalActions: readonly PouilleuxAction[], rng: SeededRNG): PouilleuxAction {
    return rng.pick(legalActions);
  }
}

export class BlackjackAI implements AIPlayer<BlackjackView, BlackjackAction> {
  readonly name = "IA Blackjack Stratégie de Base";

  chooseAction(view: BlackjackView, legalActions: readonly BlackjackAction[]): BlackjackAction {
    const cards = view.activeHand.cards;
    const ev = evaluateBlackjackHand(cards);
    const dealerVal =
      view.dealerUpcard.rank === "A"
        ? 11
        : ["K", "Q", "J"].includes(view.dealerUpcard.rank)
          ? 10
          : parseInt(view.dealerUpcard.rank, 10);

    // Basic strategy: always split Aces and 8s
    if (legalActions.some((a) => a.type === "split")) {
      const r = cards[0]!.rank;
      if (r === "A" || r === "8") return { type: "split" };
    }

    // Basic strategy double down on 11 (always) or 10 (vs dealer <= 9) or 9 (vs 3..6)
    if (legalActions.some((a) => a.type === "double") && !ev.soft) {
      if (ev.total === 11 || (ev.total === 10 && dealerVal <= 9) || (ev.total === 9 && dealerVal >= 3 && dealerVal <= 6)) {
        return { type: "double" };
      }
    }

    // Soft totals
    if (ev.soft) {
      if (ev.total >= 19) return { type: "stand" };
      if (ev.total === 18 && dealerVal <= 8) return { type: "stand" };
      return { type: "hit" };
    }

    // Hard totals
    if (ev.total >= 17) return { type: "stand" };
    if (ev.total >= 13 && dealerVal <= 6) return { type: "stand" };
    if (ev.total === 12 && dealerVal >= 4 && dealerVal <= 6) return { type: "stand" };
    return { type: "hit" };
  }
}

export class FreeCellAI implements AIPlayer<FreeCellView, FreeCellAction> {
  readonly name = "IA FreeCell Solveur";
  private plan: FreeCellAction[] = [];
  private lastMoves = -1;

  private isSafeFoundation(card: StandardCard, foundations: readonly (readonly StandardCard[])[]): boolean {
    const v = solitaireRankValue(card.rank);
    if (v <= 2) return true;
    const red = isRedSuit(card.suit);
    for (let i = 0; i < 4; i++) {
      if (isRedSuit(STANDARD_SUITS[i]!) !== red && foundations[i]!.length < v - 1) return false;
    }
    return true;
  }

  private solvePlan(initial: FreeCellView): FreeCellAction[] {
    interface Node {
      cascades: StandardCard[][];
      cells: (StandardCard | null)[];
      foundations: StandardCard[][];
      path: FreeCellAction[];
      h: number;
    }

    const hashState = (n: Node) =>
      n.foundations.map((f) => f.length).join(",") +
      "|" +
      n.cells.map((c) => c?.id ?? "-").sort().join(",") +
      "|" +
      n.cascades.map((col) => col.map((c) => c.id).join(".")).sort().join("/");

    const heuristic = (n: Node) => {
      const fTotal = n.foundations.reduce((s, f) => s + f.length, 0);
      const freeCells = n.cells.filter((c) => c === null).length;
      const emptyCols = n.cascades.filter((c) => c.length === 0).length;
      const needed = new Set<string>();
      for (let f = 0; f < 4; f++) {
        const r = n.foundations[f]!.length + 1;
        if (r <= 13) needed.add(`${STANDARD_SUITS[f]}-${r}`);
      }
      let ordered = 0;
      let bury = 0;
      for (const col of n.cascades) {
        for (let i = 0; i < col.length; i++) {
          const c = col[i]!;
          if (needed.has(`${c.suit}-${solitaireRankValue(c.rank)}`)) bury += (col.length - 1 - i) * 4;
          if (
            i > 0 &&
            isRedSuit(c.suit) !== isRedSuit(col[i - 1]!.suit) &&
            solitaireRankValue(c.rank) === solitaireRankValue(col[i - 1]!.rank) - 1
          ) {
            ordered++;
          }
        }
      }
      return fTotal * 100 + ordered * 10 + freeCells * 8 + emptyCols * 12 - bury - n.path.length * 0.2;
    };

    const start: Node = {
      cascades: initial.cascades.map((c) => [...c]),
      cells: [...initial.cells],
      foundations: initial.foundations.map((f) => [...f]),
      path: [],
      h: 0,
    };
    start.h = heuristic(start);

    const visited = new Set<string>([hashState(start)]);
    const open: Node[] = [start];
    let bestNode = start;
    let bestFoundations = start.foundations.reduce((s, f) => s + f.length, 0);

    const canF = (c: StandardCard, f: StandardCard[], fIdx: number) =>
      c.suit === STANDARD_SUITS[fIdx] &&
      (f.length === 0 ? c.rank === "A" : solitaireRankValue(c.rank) === solitaireRankValue(f.at(-1)!.rank) + 1);
    const canC = (c: StandardCard, col: StandardCard[]) =>
      col.length === 0 ||
      (isRedSuit(c.suit) !== isRedSuit(col.at(-1)!.suit) &&
        solitaireRankValue(c.rank) === solitaireRankValue(col.at(-1)!.rank) - 1);

    let expanded = 0;
    while (open.length > 0 && expanded < 1400) {
      // Pop highest-h node
      let maxI = 0;
      for (let i = 1; i < open.length; i++) {
        if (open[i]!.h > open[maxI]!.h) maxI = i;
      }
      const cur = open.splice(maxI, 1)[0]!;
      expanded++;

      const fCnt = cur.foundations.reduce((s, f) => s + f.length, 0);
      if (fCnt === 52) return cur.path;
      if (fCnt > bestFoundations) {
        bestFoundations = fCnt;
        bestNode = cur;
      }
      if (cur.path.length >= 260) continue;

      // Auto-expand safe foundation move first (zero branching!)
      let safeAction: FreeCellAction | null = null;
      for (let col = 0; col < 8 && !safeAction; col++) {
        const top = cur.cascades[col]!.at(-1);
        if (!top) continue;
        for (let f = 0; f < 4; f++) {
          if (canF(top, cur.foundations[f]!, f) && this.isSafeFoundation(top, cur.foundations)) {
            safeAction = { type: "cascade_to_foundation", col, fIdx: f };
            break;
          }
        }
      }
      for (let cell = 0; cell < 4 && !safeAction; cell++) {
        const c = cur.cells[cell];
        if (!c) continue;
        for (let f = 0; f < 4; f++) {
          if (canF(c, cur.foundations[f]!, f) && this.isSafeFoundation(c, cur.foundations)) {
            safeAction = { type: "cell_to_foundation", cell, fIdx: f };
            break;
          }
        }
      }

      const nextActions: FreeCellAction[] = [];
      if (safeAction) {
        nextActions.push(safeAction);
      } else {
        for (let col = 0; col < 8; col++) {
          const top = cur.cascades[col]!.at(-1);
          if (!top) continue;
          for (let f = 0; f < 4; f++) if (canF(top, cur.foundations[f]!, f)) nextActions.push({ type: "cascade_to_foundation", col, fIdx: f });
        }
        for (let cell = 0; cell < 4; cell++) {
          const c = cur.cells[cell];
          if (!c) continue;
          for (let f = 0; f < 4; f++) if (canF(c, cur.foundations[f]!, f)) nextActions.push({ type: "cell_to_foundation", cell, fIdx: f });
          for (let col = 0; col < 8; col++) if (canC(c, cur.cascades[col]!)) nextActions.push({ type: "cell_to_cascade", cell, col });
        }
        for (let fromCol = 0; fromCol < 8; fromCol++) {
          const top = cur.cascades[fromCol]!.at(-1);
          if (!top) continue;
          for (let toCol = 0; toCol < 8; toCol++) {
            if (fromCol === toCol) continue;
            if (cur.cascades[fromCol]!.length === 1 && cur.cascades[toCol]!.length === 0) continue;
            if (canC(top, cur.cascades[toCol]!)) nextActions.push({ type: "cascade_to_cascade", fromCol, toCol });
          }
        }
        const emptyCell = cur.cells.indexOf(null);
        if (emptyCell >= 0) {
          for (let col = 0; col < 8; col++) {
            if (cur.cascades[col]!.length > 0) nextActions.push({ type: "cascade_to_cell", col, cell: emptyCell });
          }
        }
      }

      for (const a of nextActions) {
        const cascades = cur.cascades.map((c) => [...c]);
        const cells = [...cur.cells];
        const foundations = cur.foundations.map((f) => [...f]);
        if (a.type === "cascade_to_foundation") foundations[a.fIdx]!.push(cascades[a.col]!.pop()!);
        else if (a.type === "cell_to_foundation") { foundations[a.fIdx]!.push(cells[a.cell]!); cells[a.cell] = null; }
        else if (a.type === "cascade_to_cascade") cascades[a.toCol]!.push(cascades[a.fromCol]!.pop()!);
        else if (a.type === "cell_to_cascade") { cascades[a.col]!.push(cells[a.cell]!); cells[a.cell] = null; }
        else if (a.type === "cascade_to_cell") cells[a.cell] = cascades[a.col]!.pop()!;

        const child: Node = { cascades, cells, foundations, path: [...cur.path, a], h: 0 };
        const key = hashState(child);
        if (visited.has(key)) continue;
        visited.add(key);
        child.h = heuristic(child);
        open.push(child);
      }
      // Keep frontier compact for speed
      if (open.length > 400) {
        open.sort((a, b) => b.h - a.h);
        open.length = 200;
      }
    }

    return bestNode.path;
  }

  chooseAction(view: FreeCellView, _legalActions: readonly FreeCellAction[]): FreeCellAction {
    if (view.moves === 0 || view.moves < this.lastMoves) {
      this.plan = this.solvePlan(view);
    }
    this.lastMoves = view.moves;
    return this.plan[view.moves] ?? { type: "resign" };
  }
}
