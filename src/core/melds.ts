import type { PlayCard, StandardCard, StandardRank, Suit } from "./cards";
import { RANKS_52, SUITS } from "./cards";

export type MeldType = "set" | "run";

export interface Meld {
  readonly id: string;
  readonly type: MeldType;
  readonly cards: readonly PlayCard[];
  /** For a run, the suit & starting rank index (0..12 where Ace can be low=0 or high=13 in Rami) */
  readonly suit?: Suit;
  readonly rank?: StandardRank;
}

/**
 * Rank value for Gin Rummy (Ace = 1, 2..10 = face, J/Q/K = 10)
 */
export function ginCardPoints(card: StandardCard): number {
  if (card.rank === "A") return 1;
  if (card.rank === "J" || card.rank === "Q" || card.rank === "K") return 10;
  return parseInt(card.rank, 10);
}

/**
 * Rank value for French Rami (Ace = 11 in sets or high run, 1 in A-2-3; J/Q/K = 10; Joker = 20 in hand)
 */
export function ramiHandCardPoints(card: PlayCard): number {
  if (card.kind === "joker") return 20;
  if (card.rank === "A") return 11;
  if (card.rank === "J" || card.rank === "Q" || card.rank === "K") return 10;
  return parseInt(card.rank, 10);
}

/** Rank order for runs: A low = 1, 2..10 = 2..10, J=11, Q=12, K=13, A high = 14 */
export function rankRunValue(rank: StandardRank, aceHigh = false): number {
  switch (rank) {
    case "A": return aceHigh ? 14 : 1;
    case "J": return 11;
    case "Q": return 12;
    case "K": return 13;
    default: return parseInt(rank, 10);
  }
}

export function runValueToRank(val: number): StandardRank {
  if (val === 1 || val === 14) return "A";
  if (val === 11) return "J";
  if (val === 12) return "Q";
  if (val === 13) return "K";
  return String(val) as StandardRank;
}

export interface ValidatedMeld {
  valid: boolean;
  type?: MeldType;
  points: number;
  isPure: boolean; // no joker ("franche")
  orderedCards?: PlayCard[];
  suit?: Suit;
  rank?: StandardRank;
}

/**
 * Validates whether a set of cards forms a valid Brelan/Carré (set) or Tierce/Suite (run)
 * in French Rami (jokers allowed, Ace can be low A-2-3 or high Q-K-A, max 1 joker per 3 cards or non-adjacent).
 */
export function validateRamiMeld(cards: readonly PlayCard[], allowAceHigh = true): ValidatedMeld {
  if (cards.length < 3) return { valid: false, points: 0, isPure: false };

  const jokers = cards.filter((c) => c.kind === "joker");
  const naturals = cards.filter((c): c is StandardCard => c.kind === "standard");
  if (naturals.length === 0) return { valid: false, points: 0, isPure: false };
  // Cannot have more jokers than naturals (at most 1 joker in a 3-card meld, etc.)
  if (jokers.length > naturals.length) return { valid: false, points: 0, isPure: false };

  // 1) Check Set (Brelan = 3, Carré = 4): same rank, distinct suits
  if (cards.length <= 4) {
    const rank = naturals[0]!.rank;
    const sameRank = naturals.every((c) => c.rank === rank);
    const suits = new Set(naturals.map((c) => c.suit));
    if (sameRank && suits.size === naturals.length) {
      const unitPts = rank === "A" ? 11 : (rank === "J" || rank === "Q" || rank === "K" ? 10 : parseInt(rank, 10));
      return {
        valid: true,
        type: "set",
        points: unitPts * cards.length,
        isPure: jokers.length === 0,
        orderedCards: [...naturals, ...jokers],
        rank,
      };
    }
  }

  // 2) Check Run (Suite): all naturals same suit, distinct ranks, gaps fillable by jokers
  const suit = naturals[0]!.suit;
  if (naturals.every((c) => c.suit === suit) && cards.length <= 14) {
    const tryRun = (aceHigh: boolean): ValidatedMeld | null => {
      const vals = naturals.map((c) => rankRunValue(c.rank, aceHigh)).sort((a, b) => a - b);
      // Distinct values required
      for (let i = 1; i < vals.length; i++) {
        if (vals[i] === vals[i - 1]) return null;
      }
      const minV = vals[0]!;
      const maxV = vals[vals.length - 1]!;
      const span = maxV - minV + 1;
      const neededInternal = span - vals.length;
      if (neededInternal > jokers.length) return null;

      const extraJokers = jokers.length - neededInternal;
      const maxBound = allowAceHigh ? 14 : 13;
      // Place extra jokers preferentially at high end (for higher points), then low end
      let startV = minV;
      let endV = maxV;
      let rem = extraJokers;
      while (rem > 0 && endV < maxBound) {
        endV++;
        rem--;
      }
      while (rem > 0 && startV > 1) {
        startV--;
        rem--;
      }
      if (rem > 0) return null;
      if (endV - startV + 1 !== cards.length) return null;

      // Build ordered sequence and points
      const byVal = new Map<number, StandardCard>();
      for (const c of naturals) byVal.set(rankRunValue(c.rank, aceHigh), c);
      const ordered: PlayCard[] = [];
      let jIdx = 0;
      let pts = 0;
      for (let v = startV; v <= endV; v++) {
        const nat = byVal.get(v);
        if (nat) {
          ordered.push(nat);
        } else {
          ordered.push(jokers[jIdx++]!);
        }
        if (v === 1) pts += 1;
        else if (v === 14) pts += 11;
        else if (v >= 11) pts += 10;
        else pts += v;
      }

      return {
        valid: true,
        type: "run",
        points: pts,
        isPure: jokers.length === 0,
        orderedCards: ordered,
        suit,
      };
    };

    // Prefer Ace high if valid (gives more points), else Ace low
    const high = allowAceHigh ? tryRun(true) : null;
    const low = tryRun(false);
    if (high && low) return high.points >= low.points ? high : low;
    if (high) return high;
    if (low) return low;
  }

  return { valid: false, points: 0, isPure: false };
}

export interface GinPartition {
  melds: StandardCard[][];
  deadwood: StandardCard[];
  deadwoodPoints: number;
}

/**
 * Exact optimal Gin Rummy meld partition solver!
 * Finds the subset of disjoint valid melds (sets of 3-4, runs of 3+ with Ace low)
 * that minimizes remaining deadwood points in a 10- or 11-card hand.
 */
export function solveOptimalGinMelds(hand: readonly StandardCard[]): GinPartition {
  const n = hand.length;
  // Generate all candidate valid melds as bitmasks
  const candidates: { mask: number; indices: number[]; savedPoints: number }[] = [];

  // Index cards by rank and by suit
  const byRank = new Map<StandardRank, number[]>();
  const bySuit = new Map<Suit, { idx: number; val: number }[]>();
  for (let i = 0; i < n; i++) {
    const c = hand[i]!;
    const rList = byRank.get(c.rank) ?? [];
    rList.push(i);
    byRank.set(c.rank, rList);

    const sList = bySuit.get(c.suit) ?? [];
    sList.push({ idx: i, val: rankRunValue(c.rank, false) });
    bySuit.set(c.suit, sList);
  }

  // Sets (3 or 4 of a rank)
  for (const [, indices] of byRank) {
    if (indices.length >= 3) {
      // All 3-card combinations
      for (let a = 0; a < indices.length; a++) {
        for (let b = a + 1; b < indices.length; b++) {
          for (let c = b + 1; c < indices.length; c++) {
            const combo = [indices[a]!, indices[b]!, indices[c]!];
            const mask = (1 << combo[0]!) | (1 << combo[1]!) | (1 << combo[2]!);
            const pts = combo.reduce((s, idx) => s + ginCardPoints(hand[idx]!), 0);
            candidates.push({ mask, indices: combo, savedPoints: pts });
          }
        }
      }
      if (indices.length === 4) {
        const mask = indices.reduce((m, idx) => m | (1 << idx), 0);
        const pts = indices.reduce((s, idx) => s + ginCardPoints(hand[idx]!), 0);
        candidates.push({ mask, indices: [...indices], savedPoints: pts });
      }
    }
  }

  // Runs (3+ consecutive in same suit, Ace = 1)
  for (const [, list] of bySuit) {
    list.sort((a, b) => a.val - b.val);
    for (let start = 0; start < list.length; start++) {
      const run: number[] = [list[start]!.idx];
      let mask = 1 << list[start]!.idx;
      let pts = ginCardPoints(hand[list[start]!.idx]!);
      for (let end = start + 1; end < list.length; end++) {
        if (list[end]!.val === list[end - 1]!.val + 1) {
          run.push(list[end]!.idx);
          mask |= 1 << list[end]!.idx;
          pts += ginCardPoints(hand[list[end]!.idx]!);
          if (run.length >= 3) {
            candidates.push({ mask, indices: [...run], savedPoints: pts });
          }
        } else {
          break;
        }
      }
    }
  }

  const totalPoints = hand.reduce((s, c) => s + ginCardPoints(c), 0);
  let bestSaved = 0;
  let bestChosen: number[][] = [];

  const chosen: number[][] = [];
  function dfs(idx: number, usedMask: number, saved: number) {
    if (saved > bestSaved) {
      bestSaved = saved;
      bestChosen = chosen.map((c) => [...c]);
    }
    for (let i = idx; i < candidates.length; i++) {
      const cand = candidates[i]!;
      if ((usedMask & cand.mask) === 0) {
        chosen.push(cand.indices);
        dfs(i + 1, usedMask | cand.mask, saved + cand.savedPoints);
        chosen.pop();
      }
    }
  }

  dfs(0, 0, 0);

  const usedSet = new Set<number>();
  const melds: StandardCard[][] = bestChosen.map((idxs) => {
    idxs.forEach((i) => usedSet.add(i));
    return idxs.map((i) => hand[i]!);
  });
  const deadwood = hand.filter((_, i) => !usedSet.has(i));

  return {
    melds,
    deadwood,
    deadwoodPoints: totalPoints - bestSaved,
  };
}

/**
 * Checks whether `card` can be laid off onto an existing Gin Rummy meld (set of 3 -> 4, or extend run).
 */
export function canLayOffGinCard(meld: readonly StandardCard[], card: StandardCard): boolean {
  if (meld.length < 3) return false;
  // Set check
  const isSet = meld.every((c) => c.rank === meld[0]!.rank);
  if (isSet) {
    return (
      meld.length < 4 &&
      card.rank === meld[0]!.rank &&
      !meld.some((c) => c.suit === card.suit)
    );
  }
  // Run check
  if (card.suit !== meld[0]!.suit) return false;
  const vals = meld.map((c) => rankRunValue(c.rank, false)).sort((a, b) => a - b);
  const v = rankRunValue(card.rank, false);
  return v === vals[0]! - 1 || v === vals[vals.length - 1]! + 1;
}

/**
 * Helper to find candidate melds in a Rami hand (for AI and CLI suggestions).
 */
export function findRamiMeldsInHand(hand: readonly PlayCard[]): PlayCard[][] {
  const results: PlayCard[][] = [];
  const naturals = hand.filter((c): c is StandardCard => c.kind === "standard");
  const jokers = hand.filter((c) => c.kind === "joker");

  // 1) Pure runs per suit (dedup duplicate ranks from double deck)
  for (const suit of SUITS) {
    const ofSuit = naturals.filter((c) => c.suit === suit);
    const byValLow = new Map<number, StandardCard>();
    const byValHigh = new Map<number, StandardCard>();
    for (const c of ofSuit) {
      byValLow.set(rankRunValue(c.rank, false), c);
      byValHigh.set(rankRunValue(c.rank, true), c);
    }

    for (const map of [byValHigh, byValLow]) {
      const vals = [...map.keys()].sort((a, b) => a - b);
      let seq: StandardCard[] = [];
      for (let i = 0; i < vals.length; i++) {
        if (seq.length === 0 || vals[i]! === vals[i - 1]! + 1) {
          seq.push(map.get(vals[i]!)!);
        } else {
          if (seq.length >= 3) results.push([...seq]);
          seq = [map.get(vals[i]!)!];
        }
      }
      if (seq.length >= 3) results.push([...seq]);
    }

    // 2-card gap runs with 1 joker
    if (jokers.length > 0) {
      const vals = [...byValHigh.keys()].sort((a, b) => a - b);
      for (let i = 0; i < vals.length - 1; i++) {
        const diff = vals[i + 1]! - vals[i]!;
        if (diff === 1 || diff === 2) {
          const combo: PlayCard[] = [byValHigh.get(vals[i]!)!, byValHigh.get(vals[i + 1]!)!, jokers[0]!];
          if (validateRamiMeld(combo).valid) results.push(combo);
        }
      }
    }
  }

  // 2) Sets by rank (distinct suits)
  for (const rank of RANKS_52) {
    const bySuit = new Map<Suit, StandardCard>();
    for (const c of naturals) {
      if (c.rank === rank && !bySuit.has(c.suit)) {
        bySuit.set(c.suit, c);
      }
    }
    const unique = [...bySuit.values()];
    if (unique.length >= 3) {
      results.push(unique.slice(0, 4));
      if (unique.length === 4) {
        results.push(unique.slice(0, 3));
      }
    } else if (unique.length === 2 && jokers.length > 0) {
      results.push([...unique, jokers[0]!]);
    }
  }

  return results;
}
