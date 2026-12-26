import {
  ANSI,
  createDeck52,
  formatCardAnsi,
  formatHandAnsi,
  RANKS_52,
  removeCardById,
  sortStandardCards,
  suitFrenchName,
  suitSymbol,
  type StandardCard,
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
import { evaluateStandardTrickWinner, type TrickPlay } from "../core/trick";

export interface AscenseurConfig {
  readonly numPlayers: 3 | 4 | 5;
  readonly maxCards: number; // Peak of elevator: 1 -> maxCards -> 1 (default 7 => 13 rounds)
  readonly playerNames?: readonly string[];
}

export type AscenseurAction =
  | { readonly type: "bid"; readonly tricks: number }
  | { readonly type: "play_card"; readonly cardId: string };

export interface AscenseurState extends BaseGameState {
  readonly gameId: "ascenseur";
  readonly config: AscenseurConfig;
  readonly phase: "bidding" | "play" | "game_over";
  readonly roundSchedule: readonly number[];
  readonly dealer: number;
  readonly currentPlayer: number;
  readonly cardsThisRound: number;
  readonly hands: readonly (readonly StandardCard[])[];
  readonly turnedTrump: StandardCard | null;
  readonly trumpSuit: Suit | null;
  readonly bids: readonly (number | null)[];
  readonly tricksWon: readonly number[];
  readonly tricksPlayed: number;
  readonly currentTrick: readonly TrickPlay<StandardCard>[];
  readonly scores: readonly number[];
}

export interface AscenseurView {
  readonly playerId: number;
  readonly numPlayers: number;
  readonly phase: AscenseurState["phase"];
  readonly hand: readonly StandardCard[];
  readonly cardsThisRound: number;
  readonly trumpSuit: Suit | null;
  readonly bids: readonly (number | null)[];
  readonly tricksWon: readonly number[];
  readonly currentTrick: readonly TrickPlay<StandardCard>[];
  readonly scores: readonly number[];
  readonly roundNumber: number;
  readonly totalRounds: number;
}

function buildSchedule(maxCards: number): number[] {
  const up: number[] = [];
  for (let k = 1; k <= maxCards; k++) up.push(k);
  for (let k = maxCards - 1; k >= 1; k--) up.push(k);
  return up;
}

function dealAscenseurRound(
  rng: SeededRNG,
  dealer: number,
  schedule: readonly number[],
  roundNumber: number,
  config: AscenseurConfig,
  scores: readonly number[],
  seed: number,
  playerNames: readonly string[],
  history: readonly GameEvent[],
): AscenseurState {
  const n = config.numPlayers;
  const cardsThisRound = schedule[roundNumber - 1]!;
  const deck = rng.shuffle(createDeck52(0));
  const hands: StandardCard[][] = Array.from({ length: n }, () => []);
  let idx = 0;
  for (let c = 0; c < cardsThisRound; c++) {
    for (let p = 0; p < n; p++) hands[(dealer + 1 + p) % n]!.push(deck[idx++]!);
  }
  const turnedTrump = idx < 52 ? deck[idx]! : null;
  const trumpSuit = turnedTrump?.suit ?? null;

  return {
    gameId: "ascenseur",
    seed,
    rngState: rng.getState(),
    playerNames,
    roundNumber,
    phase: "bidding",
    config,
    roundSchedule: schedule,
    dealer,
    currentPlayer: (dealer + 1) % n,
    cardsThisRound,
    hands: hands.map((h) => sortStandardCards(h, RANKS_52, trumpSuit) as StandardCard[]),
    turnedTrump,
    trumpSuit,
    bids: Array(n).fill(null),
    tricksWon: Array(n).fill(0),
    tricksPlayed: 0,
    currentTrick: [],
    scores,
    history,
  };
}

export const AscenseurEngine: GameEngine<
  AscenseurState,
  AscenseurAction,
  AscenseurConfig,
  AscenseurView
> = {
  id: "ascenseur",
  name: "L'Ascenseur (Rikiki)",
  category: "trick",
  description: "Ascenseur / Oh Hell (manches 1→7→1 cartes, pari exact des plis, règle du donneur interdit d'équilibrer)",
  minPlayers: 3,
  maxPlayers: 5,
  defaultConfig: { numPlayers: 4, maxCards: 7 },

  createInitialState(config?: Partial<AscenseurConfig>, seed = 42): AscenseurState {
    const full: AscenseurConfig = { ...this.defaultConfig, ...config };
    const names = full.playerNames ?? defaultPlayerNames(full.numPlayers);
    const schedule = buildSchedule(full.maxCards);
    const rng = new SeededRNG(seed);
    return dealAscenseurRound(
      rng,
      rng.int(full.numPlayers),
      schedule,
      1,
      full,
      Array(full.numPlayers).fill(0),
      seed,
      names,
      [{ type: "match_start", message: `Nouvelle partie d'Ascenseur (${schedule.length} manches, pic à ${full.maxCards} cartes) !` }],
    );
  },

  getCurrentPlayer(state: AscenseurState): number {
    return state.currentPlayer;
  },

  getLegalActions(state: AscenseurState, playerId = state.currentPlayer): AscenseurAction[] {
    if (state.phase === "game_over" || playerId !== state.currentPlayer) return [];
    if (state.phase === "bidding") {
      const actions: AscenseurAction[] = [];
      const isLastBidder = state.bids.filter((b) => b === null).length === 1;
      const sumSoFar = state.bids.reduce<number>((s, b) => s + (b ?? 0), 0);
      for (let t = 0; t <= state.cardsThisRound; t++) {
        // Official "hook" rule: dealer cannot make total bids equal to cardsThisRound
        if (isLastBidder && sumSoFar + t === state.cardsThisRound) continue;
        actions.push({ type: "bid", tricks: t });
      }
      return actions;
    }
    const hand = state.hands[playerId]!;
    if (state.currentTrick.length === 0) return hand.map((c) => ({ type: "play_card", cardId: c.id }));
    const ledSuit = state.currentTrick[0]!.card.suit;
    const same = hand.filter((c) => c.suit === ledSuit);
    return (same.length > 0 ? same : hand).map((c) => ({ type: "play_card", cardId: c.id }));
  },

  applyAction(state: AscenseurState, action: AscenseurAction): TransitionResult<AscenseurState> {
    const n = state.config.numPlayers;
    const p = state.currentPlayer;
    const pName = state.playerNames[p]!;
    const events: GameEvent[] = [];

    if (state.phase === "bidding") {
      if (action.type !== "bid") throw new Error("Expected bid");
      const bids = state.bids.map((b, i) => (i === p ? action.tricks : b));
      events.push({ type: "bid", playerId: p, message: `${pName} parie ${action.tricks} pli(s)` });
      const allBid = bids.every((b) => b !== null);
      return {
        state: {
          ...state,
          phase: allBid ? "play" : "bidding",
          bids,
          currentPlayer: allBid ? (state.dealer + 1) % n : (p + 1) % n,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    if (action.type !== "play_card") throw new Error("Expected play_card");
    const hand = state.hands[p]!;
    const card = hand.find((c) => c.id === action.cardId);
    if (!card) throw new Error(`Card ${action.cardId} not in hand`);

    const newHands = state.hands.map((h, i) => (i === p ? removeCardById(h, card.id) : h));
    const newTrick: TrickPlay<StandardCard>[] = [...state.currentTrick, { playerId: p, card }];
    events.push({ type: "play", playerId: p, message: `${pName} joue ${formatCardAnsi(card)}` });

    if (newTrick.length < n) {
      return {
        state: {
          ...state,
          hands: newHands,
          currentTrick: newTrick,
          currentPlayer: (p + 1) % n,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    const win = evaluateStandardTrickWinner(newTrick, {
      trumpSuit: state.trumpSuit,
      mode: state.trumpSuit ? "normal" : "no_trump",
      trumpOrder: RANKS_52,
      plainOrder: RANKS_52,
    });
    const tricksWon = state.tricksWon.map((t, i) => (i === win.playerId ? t + 1 : t));
    const tricksPlayed = state.tricksPlayed + 1;

    if (tricksPlayed < state.cardsThisRound) {
      return {
        state: {
          ...state,
          hands: newHands,
          currentTrick: [],
          tricksWon,
          tricksPlayed,
          currentPlayer: win.playerId,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    // Score exact contracts: +10 + 2*bid if exact, else -2 * |bid - tricks|
    const newScores = state.scores.map((s, i) => {
      const diff = Math.abs(state.bids[i]! - tricksWon[i]!);
      return s + (diff === 0 ? 10 + 2 * tricksWon[i]! : -2 * diff);
    });
    events.push({
      type: "round_end",
      message: `Fin manche #${state.roundNumber} (${state.cardsThisRound}c) : ${state.playerNames.map((nm, i) => `${nm}=${newScores[i]}`).join(" | ")}`,
    });

    if (state.roundNumber >= state.roundSchedule.length) {
      const max = Math.max(...newScores);
      const winIdx = newScores.indexOf(max);
      events.push({ type: "game_over", message: `VICTOIRE Ascenseur : ${state.playerNames[winIdx]} gagne avec ${max} pts !` });
      return {
        state: {
          ...state,
          phase: "game_over",
          hands: newHands,
          currentTrick: [],
          tricksWon,
          tricksPlayed,
          scores: newScores,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    const rng = SeededRNG.fromState(state.rngState);
    return {
      state: dealAscenseurRound(
        rng,
        (state.dealer + 1) % n,
        state.roundSchedule,
        state.roundNumber + 1,
        state.config,
        newScores,
        state.seed,
        state.playerNames,
        [...state.history, ...events],
      ),
      events,
    };
  },

  getPlayerView(state: AscenseurState, playerId: number): AscenseurView {
    return {
      playerId,
      numPlayers: state.config.numPlayers,
      phase: state.phase,
      hand: state.hands[playerId]!,
      cardsThisRound: state.cardsThisRound,
      trumpSuit: state.trumpSuit,
      bids: state.bids,
      tricksWon: state.tricksWon,
      currentTrick: state.currentTrick,
      scores: state.scores,
      roundNumber: state.roundNumber,
      totalRounds: state.roundSchedule.length,
    };
  },

  isGameOver(state: AscenseurState): boolean {
    return state.phase === "game_over";
  },

  getScores(state: AscenseurState): GameScore[] {
    return state.playerNames.map((name, i) => ({ playerId: i, name, score: state.scores[i]! }));
  },

  getWinner(state: AscenseurState): WinnerInfo | null {
    if (state.phase !== "game_over") return null;
    const max = Math.max(...state.scores);
    const winners = state.scores.map((s, i) => ({ s, i })).filter((x) => x.s === max).map((x) => x.i);
    return { winners, reason: `${winners.map((i) => state.playerNames[i]).join(" & ")} gagne avec ${max} points` };
  },

  formatAction(action: AscenseurAction, state?: AscenseurState): string {
    if (action.type === "bid") return `Parier ${action.tricks} pli(s)`;
    const c = state?.hands.flat().find((x) => x.id === action.cardId);
    return c ? `Jouer ${formatCardAnsi(c)}` : `Jouer ${action.cardId}`;
  },

  renderState(state: AscenseurState, viewerId: number | "spectator"): string {
    const trump = state.trumpSuit ? `${suitFrenchName(state.trumpSuit)} ${suitSymbol(state.trumpSuit)}` : "Sans Atout";
    const lines = [
      `${ANSI.bold}${ANSI.brightCyan}═══ L'ASCENSEUR — Manche #${state.roundNumber}/${state.roundSchedule.length} (${state.cardsThisRound} cartes) | Atout: ${trump} ═══${ANSI.reset}`,
      `Scores : ${state.playerNames.map((n, i) => `${n}: ${state.scores[i]} (${state.tricksWon[i]}/${state.bids[i] ?? "?"})`).join(" | ")}`,
    ];
    if (state.currentTrick.length > 0) {
      lines.push(`Table  : ${state.currentTrick.map((t) => `${state.playerNames[t.playerId]}:${formatCardAnsi(t.card)}`).join("  ")}`);
    }
    if (viewerId === "spectator") {
      for (let i = 0; i < state.config.numPlayers; i++) {
        lines.push(`  ${state.playerNames[i]!.padEnd(6)} (${state.hands[i]!.length}): ${formatHandAnsi(state.hands[i]!)}`);
      }
    } else {
      lines.push(`Votre main : ${formatHandAnsi(state.hands[viewerId]!)}`);
    }
    return lines.join("\n");
  },

  checkInvariants(state: AscenseurState): string[] {
    const errs: string[] = [];
    const seen = new Set<string>();
    state.hands.forEach((h) => h.forEach((c) => { if (seen.has(c.id)) errs.push(`Dup ${c.id}`); seen.add(c.id); }));
    state.currentTrick.forEach((tp) => { if (seen.has(tp.card.id)) errs.push(`Dup ${tp.card.id}`); seen.add(tp.card.id); });
    const expected = (state.cardsThisRound - state.tricksPlayed) * state.config.numPlayers;
    if (seen.size !== expected) errs.push(`Expected ${expected} active cards, got ${seen.size}`);
    return errs;
  },
};
