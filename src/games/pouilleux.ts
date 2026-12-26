import {
  ANSI,
  createDeck52,
  formatCardAnsi,
  formatHandAnsi,
  isRedSuit,
  type StandardCard,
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

export interface PouilleuxConfig {
  readonly numPlayers: 3 | 4 | 5;
  readonly playerNames?: readonly string[];
}

export type PouilleuxAction = { readonly type: "pick_card"; readonly targetIndex: number };

export interface PouilleuxState extends BaseGameState {
  readonly gameId: "pouilleux";
  readonly config: PouilleuxConfig;
  readonly phase: "play" | "game_over";
  readonly currentPlayer: number;
  readonly hands: readonly (readonly StandardCard[])[];
  readonly discardedPairsCount: number;
  readonly loser: number | null;
}

export interface PouilleuxView {
  readonly playerId: number;
  readonly phase: PouilleuxState["phase"];
  readonly hand: readonly StandardCard[];
  readonly handSizes: readonly number[];
  readonly targetPlayer: number;
  readonly targetHandSize: number;
}

/** Discards all pairs of same rank AND same color (red/black) — classic French Pouilleux! */
function stripColorPairs(hand: readonly StandardCard[]): { remaining: StandardCard[]; discarded: number } {
  const buckets = new Map<string, StandardCard[]>();
  for (const c of hand) {
    const k = `${c.rank}-${isRedSuit(c.suit) ? "R" : "B"}`;
    const arr = buckets.get(k) ?? [];
    arr.push(c);
    buckets.set(k, arr);
  }
  const remaining: StandardCard[] = [];
  let discarded = 0;
  for (const [, cards] of buckets) {
    if (cards.length === 2) {
      discarded += 2;
    } else {
      remaining.push(...cards);
    }
  }
  return { remaining, discarded };
}

function findNextWithCards(from: number, n: number, hands: readonly (readonly StandardCard[])[]): number {
  for (let step = 1; step <= n; step++) {
    const idx = (from + step) % n;
    if (hands[idx]!.length > 0) return idx;
  }
  return from;
}

function findPrevWithCards(from: number, n: number, hands: readonly (readonly StandardCard[])[]): number {
  for (let step = 1; step <= n; step++) {
    const idx = (from - step + n) % n;
    if (hands[idx]!.length > 0) return idx;
  }
  return from;
}

export const PouilleuxEngine: GameEngine<PouilleuxState, PouilleuxAction, PouilleuxConfig, PouilleuxView> = {
  id: "pouilleux",
  name: "Le Pouilleux (Mistigri)",
  category: "shedding",
  description: "Pouilleux / Mistigri (3–5j, 51 cartes sans Valet de Trèfle, défausse des paires de couleur, éviter le V♠ !)",
  minPlayers: 3,
  maxPlayers: 5,
  defaultConfig: { numPlayers: 4 },

  createInitialState(config?: Partial<PouilleuxConfig>, seed = 42): PouilleuxState {
    const full: PouilleuxConfig = { ...this.defaultConfig, ...config };
    const n = full.numPlayers;
    const names = full.playerNames ?? defaultPlayerNames(n);
    const rng = new SeededRNG(seed);
    // Remove Jack of Clubs so Jack of Spades (V♠) is the lone Pouilleux!
    const deck = rng.shuffle(createDeck52(0).filter((c) => !(c.suit === "clubs" && c.rank === "J")));
    const rawHands: StandardCard[][] = Array.from({ length: n }, () => []);
    for (let i = 0; i < deck.length; i++) rawHands[i % n]!.push(deck[i]!);

    let discardedPairsCount = 0;
    const hands = rawHands.map((h) => {
      const stripped = stripColorPairs(h);
      discardedPairsCount += stripped.discarded;
      return stripped.remaining;
    });

    const active = hands.map((h, i) => (h.length > 0 ? i : -1)).filter((i) => i >= 0);
    const isOver = active.length <= 1;

    return {
      gameId: "pouilleux",
      seed,
      rngState: rng.getState(),
      playerNames: names,
      roundNumber: 1,
      phase: isOver ? "game_over" : "play",
      config: full,
      currentPlayer: active[0] ?? 0,
      hands,
      discardedPairsCount,
      loser: isOver ? (active[0] ?? 0) : null,
      history: [{ type: "match_start", message: `Nouvelle partie de Pouilleux (${n}j, ${discardedPairsCount / 2} paires initiales défaussées) !` }],
    };
  },

  getCurrentPlayer(state: PouilleuxState): number {
    return state.currentPlayer;
  },

  getLegalActions(state: PouilleuxState, playerId = state.currentPlayer): PouilleuxAction[] {
    if (state.phase === "game_over" || playerId !== state.currentPlayer) return [];
    const target = findPrevWithCards(playerId, state.config.numPlayers, state.hands);
    const size = state.hands[target]!.length;
    return Array.from({ length: size }, (_, targetIndex) => ({ type: "pick_card", targetIndex }));
  },

  applyAction(state: PouilleuxState, action: PouilleuxAction): TransitionResult<PouilleuxState> {
    const n = state.config.numPlayers;
    const p = state.currentPlayer;
    const target = findPrevWithCards(p, n, state.hands);
    const targetHand = [...state.hands[target]!];
    const picked = targetHand.splice(action.targetIndex, 1)[0]!;
    const events: GameEvent[] = [];

    const combined = [...state.hands[p]!, picked];
    const stripped = stripColorPairs(combined);
    const discardedPairsCount = state.discardedPairsCount + stripped.discarded;

    const newHands = state.hands.map((h, i) =>
      i === target ? targetHand : i === p ? stripped.remaining : h,
    );
    events.push({
      type: "pick",
      playerId: p,
      message: `${state.playerNames[p]} pioche chez ${state.playerNames[target]}${stripped.discarded > 0 ? " -> forme une paire !" : ""}`,
    });

    const active = newHands.map((h, i) => (h.length > 0 ? i : -1)).filter((i) => i >= 0);
    if (active.length <= 1) {
      const loser = active[0] ?? p;
      events.push({ type: "game_over", message: `${state.playerNames[loser]} garde le Pouilleux (${formatCardAnsi(newHands[loser]![0]!)}) et perd !` });
      return {
        state: { ...state, phase: "game_over", hands: newHands, discardedPairsCount, loser, history: [...state.history, ...events] },
        events,
      };
    }

    const next = findNextWithCards(p, n, newHands);
    return {
      state: { ...state, hands: newHands, discardedPairsCount, currentPlayer: next, history: [...state.history, ...events] },
      events,
    };
  },

  getPlayerView(state: PouilleuxState, playerId: number): PouilleuxView {
    const targetPlayer = findPrevWithCards(playerId, state.config.numPlayers, state.hands);
    return {
      playerId,
      phase: state.phase,
      hand: state.hands[playerId]!,
      handSizes: state.hands.map((h) => h.length),
      targetPlayer,
      targetHandSize: state.hands[targetPlayer]!.length,
    };
  },

  isGameOver(state: PouilleuxState): boolean {
    return state.phase === "game_over";
  },

  getScores(state: PouilleuxState): GameScore[] {
    return state.playerNames.map((name, i) => ({
      playerId: i,
      name,
      score: state.phase === "game_over" ? (i === state.loser ? 0 : 1) : 0,
    }));
  },

  getWinner(state: PouilleuxState): WinnerInfo | null {
    if (state.phase !== "game_over") return null;
    const winners = state.playerNames.map((_, i) => i).filter((i) => i !== state.loser);
    return {
      winners,
      reason: `${state.playerNames[state.loser!]} est le Pouilleux (V♠) !`,
    };
  },

  formatAction(action: PouilleuxAction): string {
    return `Piocher la carte #${action.targetIndex + 1} du voisin`;
  },

  renderState(state: PouilleuxState, viewerId: number | "spectator"): string {
    const lines = [
      `${ANSI.bold}${ANSI.brightYellow}═══ LE POUILLEUX (MISTIGRI) — Paires éliminées: ${state.discardedPairsCount / 2}/25 ═══${ANSI.reset}`,
    ];
    if (viewerId === "spectator") {
      for (let i = 0; i < state.config.numPlayers; i++) {
        lines.push(`  ${state.playerNames[i]!.padEnd(8)} (${state.hands[i]!.length}): ${formatHandAnsi(state.hands[i]!)}`);
      }
    } else {
      lines.push(`Votre main : ${formatHandAnsi(state.hands[viewerId]!)}`);
    }
    return lines.join("\n");
  },

  checkInvariants(state: PouilleuxState): string[] {
    const errs: string[] = [];
    const inHands = state.hands.reduce((s, h) => s + h.length, 0);
    if (inHands + state.discardedPairsCount !== 51) {
      errs.push(`Expected 51 cards in Pouilleux, got ${inHands + state.discardedPairsCount}`);
    }
    return errs;
  },
};
