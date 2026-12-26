import type { StandardCard, StandardRank, Suit } from "./cards";

export interface TrickPlay<TCard = StandardCard> {
  readonly playerId: number;
  readonly card: TCard;
}

/**
 * Determines the current winning play in a standard trick-taking game.
 * Supports:
 * - Normal trump suit (`trumpSuit: Suit`)
 * - No Trump (`mode: "no_trump"`)
 * - All Trump (`mode: "all_trump"`)
 */
export function evaluateStandardTrickWinner(
  trick: readonly TrickPlay<StandardCard>[],
  options: {
    trumpSuit: Suit | null;
    mode?: "normal" | "no_trump" | "all_trump";
    trumpOrder: readonly StandardRank[];
    plainOrder: readonly StandardRank[];
  },
): TrickPlay<StandardCard> {
  if (trick.length === 0) {
    throw new Error("Cannot evaluate empty trick");
  }
  const mode = options.mode ?? "normal";
  const ledSuit = trick[0]!.card.suit;
  let winner = trick[0]!;

  const strength = (card: StandardCard): { tier: number; rank: number } => {
    if (mode === "all_trump") {
      if (card.suit === ledSuit) {
        return { tier: 1, rank: options.trumpOrder.indexOf(card.rank) };
      }
      return { tier: 0, rank: -1 };
    }
    if (mode === "no_trump" || !options.trumpSuit) {
      if (card.suit === ledSuit) {
        return { tier: 1, rank: options.plainOrder.indexOf(card.rank) };
      }
      return { tier: 0, rank: -1 };
    }
    // Normal trump mode
    if (card.suit === options.trumpSuit) {
      return { tier: 2, rank: options.trumpOrder.indexOf(card.rank) };
    }
    if (card.suit === ledSuit) {
      return { tier: 1, rank: options.plainOrder.indexOf(card.rank) };
    }
    return { tier: 0, rank: -1 };
  };

  let best = strength(winner.card);
  for (let i = 1; i < trick.length; i++) {
    const play = trick[i]!;
    const s = strength(play.card);
    if (s.tier > best.tier || (s.tier === best.tier && s.rank > best.rank)) {
      winner = play;
      best = s;
    }
  }
  return winner;
}

/**
 * Computes legal plays for Belote / Coinche trick rules:
 * 1. First to play: any card.
 * 2. Must follow led suit if possible.
 *    - If led suit IS trump (or All Trump mode): must play higher trump than current highest trump in trick, if able.
 * 3. Cannot follow led suit:
 *    - In No Trump / All Trump: any card.
 *    - In Normal trump mode:
 *      - If partner is currently winning the trick: may play any card (discard or trump freely).
 *      - If opponent is currently winning: MUST trump if holding trump; and if already trumped, MUST overtrump if able!
 */
export function getBeloteLegalCards(
  hand: readonly StandardCard[],
  trick: readonly TrickPlay<StandardCard>[],
  playerId: number,
  options: {
    trumpSuit: Suit | null;
    mode: "normal" | "no_trump" | "all_trump";
    trumpOrder: readonly StandardRank[];
    plainOrder: readonly StandardRank[];
  },
): StandardCard[] {
  if (trick.length === 0) return [...hand];

  const ledSuit = trick[0]!.card.suit;
  const sameSuit = hand.filter((c) => c.suit === ledSuit);

  const isTrumpLed =
    options.mode === "all_trump" ||
    (options.mode === "normal" && options.trumpSuit !== null && ledSuit === options.trumpSuit);

  if (sameSuit.length > 0) {
    if (isTrumpLed) {
      const highestTrumpInTrick = trick
        .filter((p) => p.card.suit === ledSuit)
        .reduce((max, p) => Math.max(max, options.trumpOrder.indexOf(p.card.rank)), -1);
      const higher = sameSuit.filter((c) => options.trumpOrder.indexOf(c.rank) > highestTrumpInTrick);
      return higher.length > 0 ? higher : sameSuit;
    }
    return sameSuit;
  }

  // Cannot follow led suit
  if (options.mode !== "normal" || !options.trumpSuit) {
    return [...hand];
  }

  const currentWinner = evaluateStandardTrickWinner(trick, options);
  const partnerIsWinning = currentWinner.playerId % 2 === playerId % 2;

  if (partnerIsWinning) {
    return [...hand];
  }

  // Opponent is winning -> must trump if possible
  const trumps = hand.filter((c) => c.suit === options.trumpSuit);
  if (trumps.length === 0) {
    return [...hand];
  }

  // Must overtrump if a trump has already been played
  const highestTrumpInTrick = trick
    .filter((p) => p.card.suit === options.trumpSuit)
    .reduce((max, p) => Math.max(max, options.trumpOrder.indexOf(p.card.rank)), -1);

  if (highestTrumpInTrick >= 0) {
    const higherTrumps = trumps.filter((c) => options.trumpOrder.indexOf(c.rank) > highestTrumpInTrick);
    return higherTrumps.length > 0 ? higherTrumps : trumps;
  }

  return trumps;
}
