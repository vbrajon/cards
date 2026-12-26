import {
  ANSI,
  createDeck32,
  formatCardAnsi,
  formatHandAnsi,
  removeCardById,
  sortStandardCards,
  suitFrenchName,
  suitSymbol,
  type StandardCard,
  type StandardRank,
  type Suit,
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

const SKAT_PLAIN_ORDER: readonly StandardRank[] = ["7", "8", "9", "Q", "K", "10", "A"];
const SKAT_NULL_ORDER: readonly StandardRank[] = ["7", "8", "9", "10", "J", "Q", "K", "A"];
const SKAT_JACK_SUIT_POWER: readonly Suit[] = ["diamonds", "hearts", "spades", "clubs"]; // low -> high

export type SkatGameType = "diamonds" | "hearts" | "spades" | "clubs" | "grand" | "null";

const SKAT_BASE_VALUE: Record<SkatGameType, number> = {
  diamonds: 9,
  hearts: 10,
  spades: 11,
  clubs: 12,
  grand: 24,
  null: 23,
};

export function skatCardPoints(card: StandardCard): number {
  switch (card.rank) {
    case "A": return 11;
    case "10": return 10;
    case "K": return 4;
    case "Q": return 3;
    case "J": return 2;
    default: return 0;
  }
}

function isSkatTrump(card: StandardCard, gameType: SkatGameType): boolean {
  if (gameType === "null") return false;
  if (card.rank === "J") return true;
  if (gameType === "grand") return false;
  return card.suit === gameType;
}

function skatEffectiveSuit(card: StandardCard, gameType: SkatGameType): Suit | "trump" {
  return isSkatTrump(card, gameType) ? "trump" : card.suit;
}

function skatTrickWinner(trick: readonly TrickPlay<StandardCard>[], gameType: SkatGameType): TrickPlay<StandardCard> {
  const ledEff = skatEffectiveSuit(trick[0]!.card, gameType);
  const strength = (c: StandardCard): number => {
    if (gameType === "null") {
      return c.suit === trick[0]!.card.suit ? SKAT_NULL_ORDER.indexOf(c.rank) : -1;
    }
    if (c.rank === "J") return 100 + SKAT_JACK_SUIT_POWER.indexOf(c.suit);
    if (gameType !== "grand" && c.suit === gameType) return 50 + SKAT_PLAIN_ORDER.indexOf(c.rank);
    if (skatEffectiveSuit(c, gameType) === ledEff) return SKAT_PLAIN_ORDER.indexOf(c.rank);
    return -1;
  };
  let best = trick[0]!;
  let bestS = strength(best.card);
  for (let i = 1; i < trick.length; i++) {
    const s = strength(trick[i]!.card);
    if (s > bestS) {
      bestS = s;
      best = trick[i]!;
    }
  }
  return best;
}

export interface SkatConfig {
  readonly roundsToPlay: number;
  readonly playerNames?: readonly string[];
}

export type SkatAction =
  | { readonly type: "bid"; readonly gameType: SkatGameType | "pass" }
  | { readonly type: "discard_skat"; readonly cardId: string }
  | { readonly type: "play_card"; readonly cardId: string };

export interface SkatState extends BaseGameState {
  readonly gameId: "skat";
  readonly config: SkatConfig;
  readonly phase: "bidding" | "discard_skat" | "play" | "game_over";
  readonly dealer: number;
  readonly currentPlayer: number;
  readonly hands: readonly [readonly StandardCard[], readonly StandardCard[], readonly StandardCard[]];
  readonly skat: readonly StandardCard[];
  readonly bidsDone: number;
  readonly declarer: number | null;
  readonly gameType: SkatGameType | null;
  readonly currentTrick: readonly TrickPlay<StandardCard>[];
  readonly tricksPlayed: number;
  readonly declarerPoints: number;
  readonly declarerTricks: number;
  readonly scores: readonly [number, number, number];
}

export interface SkatView {
  readonly playerId: number;
  readonly phase: SkatState["phase"];
  readonly hand: readonly StandardCard[];
  readonly declarer: number | null;
  readonly gameType: SkatGameType | null;
  readonly currentTrick: readonly TrickPlay<StandardCard>[];
  readonly tricksPlayed: number;
  readonly scores: readonly [number, number, number];
  readonly roundNumber: number;
  readonly roundsToPlay: number;
}

function dealSkatRound(
  rng: SeededRNG,
  dealer: number,
  config: SkatConfig,
  scores: readonly [number, number, number],
  roundNumber: number,
  seed: number,
  playerNames: readonly string[],
  history: readonly GameEvent[],
): SkatState {
  const deck = rng.shuffle(createDeck32(0));
  const h0 = sortStandardCards(deck.slice(0, 10), SKAT_NULL_ORDER) as StandardCard[];
  const h1 = sortStandardCards(deck.slice(10, 20), SKAT_NULL_ORDER) as StandardCard[];
  const h2 = sortStandardCards(deck.slice(20, 30), SKAT_NULL_ORDER) as StandardCard[];
  const skat = deck.slice(30, 32);
  return {
    gameId: "skat",
    seed,
    rngState: rng.getState(),
    playerNames,
    roundNumber,
    phase: "bidding",
    config,
    dealer,
    currentPlayer: (dealer + 1) % 3,
    hands: [h0, h1, h2],
    skat,
    bidsDone: 0,
    declarer: null,
    gameType: null,
    currentTrick: [],
    tricksPlayed: 0,
    declarerPoints: 0,
    declarerTricks: 0,
    scores,
    history,
  };
}

const SKAT_BID_RANKING: readonly SkatGameType[] = ["diamonds", "hearts", "spades", "clubs", "null", "grand"];

export const SkatEngine: GameEngine<SkatState, SkatAction, SkatConfig, SkatView> = {
  id: "skat",
  name: "Le Skat",
  category: "trick",
  description: "Skat allemand (3 joueurs, 32 cartes + 2 au Skat, 4 Valets atouts maîtres, Couleur / Grand / Null, 120 pts)",
  minPlayers: 3,
  maxPlayers: 3,
  defaultConfig: { roundsToPlay: 9 },

  createInitialState(config?: Partial<SkatConfig>, seed = 42): SkatState {
    const full: SkatConfig = { ...this.defaultConfig, ...config };
    const names = full.playerNames ?? defaultPlayerNames(3);
    const rng = new SeededRNG(seed);
    return dealSkatRound(rng, rng.int(3), full, [0, 0, 0], 1, seed, names, [
      { type: "match_start", message: `Nouvelle partie de Skat (${full.roundsToPlay} donnes) !` },
    ]);
  },

  getCurrentPlayer(state: SkatState): number {
    return state.currentPlayer;
  },

  getLegalActions(state: SkatState, playerId = state.currentPlayer): SkatAction[] {
    if (state.phase === "game_over" || playerId !== state.currentPlayer) return [];
    if (state.phase === "bidding") {
      const actions: SkatAction[] = [{ type: "bid", gameType: "pass" }];
      const minIdx = state.gameType ? SKAT_BID_RANKING.indexOf(state.gameType) + 1 : 0;
      for (let i = minIdx; i < SKAT_BID_RANKING.length; i++) {
        actions.push({ type: "bid", gameType: SKAT_BID_RANKING[i]! });
      }
      return actions;
    }
    if (state.phase === "discard_skat") {
      return state.hands[playerId]!.map((c) => ({ type: "discard_skat", cardId: c.id }));
    }
    const hand = state.hands[playerId]!;
    if (state.currentTrick.length === 0) return hand.map((c) => ({ type: "play_card", cardId: c.id }));
    const ledEff = skatEffectiveSuit(state.currentTrick[0]!.card, state.gameType!);
    const same = hand.filter((c) => skatEffectiveSuit(c, state.gameType!) === ledEff);
    return (same.length > 0 ? same : hand).map((c) => ({ type: "play_card", cardId: c.id }));
  },

  applyAction(state: SkatState, action: SkatAction): TransitionResult<SkatState> {
    const p = state.currentPlayer;
    const pName = state.playerNames[p]!;
    const events: GameEvent[] = [];

    if (state.phase === "bidding") {
      if (action.type !== "bid") throw new Error("Expected bid");
      let declarer = state.declarer;
      let gameType = state.gameType;
      if (action.gameType !== "pass") {
        declarer = p;
        gameType = action.gameType;
      }
      events.push({ type: "bid", playerId: p, message: `${pName} : ${action.gameType === "pass" ? "Passe" : action.gameType.toUpperCase()}` });
      const bidsDone = state.bidsDone + 1;
      if (bidsDone < 3) {
        return {
          state: { ...state, declarer, gameType, bidsDone, currentPlayer: (p + 1) % 3, history: [...state.history, ...events] },
          events,
        };
      }
      if (declarer === null || gameType === null) {
        events.push({ type: "redeal", message: "Tout le monde passe — nouvelle donne !" });
        const rng = SeededRNG.fromState(state.rngState);
        return {
          state: dealSkatRound(rng, (state.dealer + 1) % 3, state.config, state.scores, state.roundNumber, state.seed, state.playerNames, [...state.history, ...events]),
          events,
        };
      }
      // Declarer picks up the 2 Skat cards and discards 2
      const hands = state.hands.map((h, i) =>
        i === declarer ? (sortStandardCards([...h, ...state.skat], SKAT_NULL_ORDER) as StandardCard[]) : h,
      ) as [readonly StandardCard[], readonly StandardCard[], readonly StandardCard[]];
      events.push({ type: "skat", playerId: declarer, message: `${state.playerNames[declarer]} prend le Skat et écarte 2 cartes.` });
      return {
        state: { ...state, phase: "discard_skat", declarer, gameType, hands, skat: [], currentPlayer: declarer, history: [...state.history, ...events] },
        events,
      };
    }

    if (state.phase === "discard_skat") {
      if (action.type !== "discard_skat") throw new Error("Expected discard_skat");
      const hand = state.hands[p]!;
      const card = hand.find((c) => c.id === action.cardId);
      if (!card) throw new Error(`Card ${action.cardId} not in hand`);
      const newHands = state.hands.map((h, i) => (i === p ? removeCardById(h, card.id) : h)) as [
        readonly StandardCard[],
        readonly StandardCard[],
        readonly StandardCard[],
      ];
      const newSkat = [...state.skat, card];
      if (newSkat.length < 2) {
        return { state: { ...state, hands: newHands, skat: newSkat }, events };
      }
      const skatPts = newSkat.reduce((s, c) => s + skatCardPoints(c), 0);
      return {
        state: {
          ...state,
          phase: "play",
          hands: newHands,
          skat: newSkat,
          declarerPoints: state.gameType === "null" ? 0 : skatPts,
          currentPlayer: (state.dealer + 1) % 3,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    if (action.type !== "play_card") throw new Error("Expected play_card");
    const hand = state.hands[p]!;
    const card = hand.find((c) => c.id === action.cardId);
    if (!card) throw new Error(`Card ${action.cardId} not in hand`);

    const newHands = state.hands.map((h, i) => (i === p ? removeCardById(h, card.id) : h)) as [
      readonly StandardCard[],
      readonly StandardCard[],
      readonly StandardCard[],
    ];
    const newTrick: TrickPlay<StandardCard>[] = [...state.currentTrick, { playerId: p, card }];
    events.push({ type: "play", playerId: p, message: `${pName} joue ${formatCardAnsi(card)}` });

    if (newTrick.length < 3) {
      return {
        state: { ...state, hands: newHands, currentTrick: newTrick, currentPlayer: (p + 1) % 3, history: [...state.history, ...events] },
        events,
      };
    }

    const win = skatTrickWinner(newTrick, state.gameType!);
    const trickPts = newTrick.reduce((s, tp) => s + skatCardPoints(tp.card), 0);
    const declarerWon = win.playerId === state.declarer;
    const declarerPoints = state.declarerPoints + (declarerWon ? trickPts : 0);
    const declarerTricks = state.declarerTricks + (declarerWon ? 1 : 0);
    const tricksPlayed = state.tricksPlayed + 1;

    if (tricksPlayed < 10) {
      return {
        state: {
          ...state,
          hands: newHands,
          currentTrick: [],
          tricksPlayed,
          declarerPoints,
          declarerTricks,
          currentPlayer: win.playerId,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    // Score Skat deal
    const gt = state.gameType!;
    const base = SKAT_BASE_VALUE[gt];
    let delta = 0;
    if (gt === "null") {
      delta = declarerTricks === 0 ? base : -2 * base;
    } else {
      const won = declarerPoints >= 61;
      const mult = 2 + (declarerPoints >= 90 || declarerPoints < 30 ? 1 : 0) + (declarerTricks === 10 || declarerTricks === 0 ? 1 : 0);
      delta = won ? base * mult : -2 * base * mult;
    }
    const newScores: [number, number, number] = [state.scores[0], state.scores[1], state.scores[2]];
    newScores[state.declarer!]! += delta;
    events.push({
      type: "round_end",
      message: `Donne #${state.roundNumber} (${gt}) : ${state.playerNames[state.declarer!]} fait ${declarerPoints} pts (${delta >= 0 ? "+" : ""}${delta})`,
    });

    if (state.roundNumber >= state.config.roundsToPlay) {
      const max = Math.max(...newScores);
      const w = newScores.indexOf(max);
      events.push({ type: "game_over", message: `VICTOIRE Skat : ${state.playerNames[w]} gagne avec ${max} pts !` });
      return {
        state: { ...state, phase: "game_over", hands: newHands, currentTrick: [], tricksPlayed, declarerPoints, declarerTricks, scores: newScores, history: [...state.history, ...events] },
        events,
      };
    }

    const rng = SeededRNG.fromState(state.rngState);
    return {
      state: dealSkatRound(rng, (state.dealer + 1) % 3, state.config, newScores, state.roundNumber + 1, state.seed, state.playerNames, [...state.history, ...events]),
      events,
    };
  },

  getPlayerView(state: SkatState, playerId: number): SkatView {
    return {
      playerId,
      phase: state.phase,
      hand: state.hands[playerId]!,
      declarer: state.declarer,
      gameType: state.gameType,
      currentTrick: state.currentTrick,
      tricksPlayed: state.tricksPlayed,
      scores: state.scores,
      roundNumber: state.roundNumber,
      roundsToPlay: state.config.roundsToPlay,
    };
  },

  isGameOver(state: SkatState): boolean {
    return state.phase === "game_over";
  },

  getScores(state: SkatState): GameScore[] {
    return state.playerNames.map((name, i) => ({ playerId: i, name, score: state.scores[i]! }));
  },

  getWinner(state: SkatState): WinnerInfo | null {
    if (state.phase !== "game_over") return null;
    const max = Math.max(...state.scores);
    const winners = state.scores.map((s, i) => ({ s, i })).filter((x) => x.s === max).map((x) => x.i);
    return { winners, reason: `${winners.map((i) => state.playerNames[i]).join(" & ")} gagne avec ${max} points` };
  },

  formatAction(action: SkatAction, state?: SkatState): string {
    if (action.type === "bid") return action.gameType === "pass" ? "Passer" : `Jouer ${action.gameType.toUpperCase()}`;
    const c = state?.hands.flat().find((x) => x.id === action.cardId);
    const lbl = c ? formatCardAnsi(c) : action.cardId;
    return action.type === "discard_skat" ? `Écarter au Skat ${lbl}` : `Jouer ${lbl}`;
  },

  renderState(state: SkatState, viewerId: number | "spectator"): string {
    const lines = [
      `${ANSI.bold}${ANSI.brightYellow}═══ LE SKAT — Donne #${state.roundNumber}/${state.config.roundsToPlay} | Contrat: ${state.gameType?.toUpperCase() ?? "Enchères"} ═══${ANSI.reset}`,
      `Scores : ${state.playerNames.map((n, i) => `${n}: ${state.scores[i]}`).join("  |  ")}`,
    ];
    if (state.currentTrick.length > 0) lines.push(`Table  : ${state.currentTrick.map((t) => `${state.playerNames[t.playerId]}:${formatCardAnsi(t.card)}`).join("  ")}`);
    if (viewerId === "spectator") {
      for (let i = 0; i < 3; i++) lines.push(`  ${state.playerNames[i]!.padEnd(8)} (${state.hands[i]!.length}): ${formatHandAnsi(state.hands[i]!)}`);
    } else {
      lines.push(`Votre main : ${formatHandAnsi(state.hands[viewerId]!)}`);
    }
    return lines.join("\n");
  },

  checkInvariants(state: SkatState): string[] {
    const errs: string[] = [];
    const seen = new Set<string>();
    state.hands.forEach((h) => h.forEach((c) => { if (seen.has(c.id)) errs.push(`Dup ${c.id}`); seen.add(c.id); }));
    state.skat.forEach((c) => { if (seen.has(c.id)) errs.push(`Dup ${c.id}`); seen.add(c.id); });
    state.currentTrick.forEach((tp) => { if (seen.has(tp.card.id)) errs.push(`Dup ${tp.card.id}`); seen.add(tp.card.id); });
    const expected = 32 - state.tricksPlayed * 3;
    if (seen.size !== expected) errs.push(`Expected ${expected} active cards, got ${seen.size}`);
    return errs;
  },
};
