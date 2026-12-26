import {
  ANSI,
  createDeck54,
  formatCardAnsi,
  formatHandAnsi,
  removeCardsByIds,
  sortStandardCards,
  type PlayCard,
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
import { rankRunValue } from "../core/melds";
import { SeededRNG } from "../core/rng";

export function yanivCardValue(card: PlayCard): number {
  if (card.kind === "joker") return 0;
  if (card.rank === "A") return 1;
  if (card.rank === "J" || card.rank === "Q" || card.rank === "K") return 10;
  return parseInt(card.rank, 10);
}

export function yanivHandSum(hand: readonly PlayCard[]): number {
  return hand.reduce((s, c) => s + yanivCardValue(c), 0);
}

export interface YanivConfig {
  readonly numPlayers: 2 | 3 | 4;
  readonly targetScore: number; // 100 pts (lowest wins)
  readonly yanivThreshold: number; // <= 7 classic
  readonly playerNames?: readonly string[];
}

export type YanivAction =
  | { readonly type: "call_yaniv" }
  | { readonly type: "play_and_draw"; readonly discardIds: readonly string[]; readonly drawFrom: "stock" | "discard" };

export interface YanivState extends BaseGameState {
  readonly gameId: "yaniv";
  readonly config: YanivConfig;
  readonly phase: "play" | "game_over";
  readonly currentPlayer: number;
  readonly hands: readonly (readonly PlayCard[])[];
  readonly stock: readonly PlayCard[];
  readonly discardPile: readonly PlayCard[];
  readonly lastDropped: readonly PlayCard[]; // Cards dropped by previous player (outermost/top is pickable)
  readonly scores: readonly number[];
  readonly turnsInRound: number;
}

export interface YanivView {
  readonly playerId: number;
  readonly phase: YanivState["phase"];
  readonly hand: readonly PlayCard[];
  readonly handSum: number;
  readonly handSizes: readonly number[];
  readonly topDiscard: PlayCard | null;
  readonly stockCount: number;
  readonly scores: readonly number[];
  readonly yanivThreshold: number;
  readonly roundNumber: number;
}

function dealYanivRound(
  rng: SeededRNG,
  starter: number,
  config: YanivConfig,
  scores: readonly number[],
  roundNumber: number,
  seed: number,
  playerNames: readonly string[],
  history: readonly GameEvent[],
): YanivState {
  const n = config.numPlayers;
  const deck = rng.shuffle(createDeck54(0));
  const hands: PlayCard[][] = Array.from({ length: n }, () => []);
  let idx = 0;
  for (let p = 0; p < n; p++) {
    for (let k = 0; k < 5; k++) hands[p]!.push(deck[idx++]!);
  }
  const first = deck[idx++]!;
  return {
    gameId: "yaniv",
    seed,
    rngState: rng.getState(),
    playerNames,
    roundNumber,
    phase: "play",
    config,
    currentPlayer: starter,
    hands: hands.map((h) => sortStandardCards(h)),
    stock: deck.slice(idx),
    discardPile: [first],
    lastDropped: [first],
    scores,
    turnsInRound: 0,
    history,
  };
}

/** Enumerates valid discard combinations: singles, pairs/triples/quads of same rank, or pure runs >= 3 */
function getYanivDiscardSets(hand: readonly PlayCard[]): PlayCard[][] {
  const sets: PlayCard[][] = [];
  // Singles
  for (const c of hand) sets.push([c]);

  // Same-rank groups (2..4)
  const byRank = new Map<string, PlayCard[]>();
  for (const c of hand) {
    const k = c.kind === "joker" ? "joker" : c.rank;
    const arr = byRank.get(k) ?? [];
    arr.push(c);
    byRank.set(k, arr);
  }
  for (const [, grp] of byRank) {
    if (grp.length >= 2) {
      for (let size = 2; size <= grp.length; size++) {
        sets.push(grp.slice(0, size));
      }
    }
  }

  // Same-suit runs >= 3
  const stds = hand.filter((c): c is StandardCard => c.kind === "standard");
  const bySuit = new Map<string, StandardCard[]>();
  for (const c of stds) {
    const arr = bySuit.get(c.suit) ?? [];
    arr.push(c);
    bySuit.set(c.suit, arr);
  }
  for (const [, suited] of bySuit) {
    suited.sort((a, b) => rankRunValue(a.rank, false) - rankRunValue(b.rank, false));
    for (let i = 0; i < suited.length; i++) {
      const run: StandardCard[] = [suited[i]!];
      for (let j = i + 1; j < suited.length; j++) {
        if (rankRunValue(suited[j]!.rank, false) === rankRunValue(suited[j - 1]!.rank, false) + 1) {
          run.push(suited[j]!);
          if (run.length >= 3) sets.push([...run]);
        } else break;
      }
    }
  }
  return sets;
}

export const YanivEngine: GameEngine<YanivState, YanivAction, YanivConfig, YanivView> = {
  id: "yaniv",
  name: "Le Yaniv",
  category: "shedding",
  description: "Yaniv (2–4j, 54 cartes avec Jokers=0, défausse simple/paire/suite, annonce Yaniv ≤ 7, pénalité Assaf +30)",
  minPlayers: 2,
  maxPlayers: 4,
  defaultConfig: { numPlayers: 4, targetScore: 100, yanivThreshold: 7 },

  createInitialState(config?: Partial<YanivConfig>, seed = 42): YanivState {
    const full: YanivConfig = { ...this.defaultConfig, ...config };
    const names = full.playerNames ?? defaultPlayerNames(full.numPlayers);
    const rng = new SeededRNG(seed);
    return dealYanivRound(rng, 0, full, Array(full.numPlayers).fill(0), 1, seed, names, [
      { type: "match_start", message: `Nouvelle partie de Yaniv (${full.numPlayers}j, fin à ${full.targetScore} pts) !` },
    ]);
  },

  getCurrentPlayer(state: YanivState): number {
    return state.currentPlayer;
  },

  getLegalActions(state: YanivState, playerId = state.currentPlayer): YanivAction[] {
    if (state.phase === "game_over" || playerId !== state.currentPlayer) return [];
    const hand = state.hands[playerId]!;
    const actions: YanivAction[] = [];

    if (yanivHandSum(hand) <= state.config.yanivThreshold) {
      actions.push({ type: "call_yaniv" });
    }

    const dropSets = getYanivDiscardSets(hand);
    const canDrawDiscard = state.lastDropped.length > 0;
    for (const drop of dropSets) {
      const ids = drop.map((c) => c.id);
      actions.push({ type: "play_and_draw", discardIds: ids, drawFrom: "stock" });
      if (canDrawDiscard) {
        actions.push({ type: "play_and_draw", discardIds: ids, drawFrom: "discard" });
      }
    }
    return actions;
  },

  applyAction(state: YanivState, action: YanivAction): TransitionResult<YanivState> {
    const n = state.config.numPlayers;
    const p = state.currentPlayer;
    const pName = state.playerNames[p]!;
    const events: GameEvent[] = [];

    if (action.type === "call_yaniv") {
      const sums = state.hands.map(yanivHandSum);
      const callerSum = sums[p]!;
      const assafBy = sums.findIndex((s, i) => i !== p && s <= callerSum);
      const newScores = [...state.scores];

      if (assafBy >= 0) {
        // ASSAF! Caller gets their hand + 30 penalty; everyone else adds their hand (Assaf player gets 0!)
        for (let i = 0; i < n; i++) {
          if (i === p) newScores[i]! += callerSum + 30;
          else if (i !== assafBy) newScores[i]! += sums[i]!;
        }
        events.push({
          type: "round_end",
          playerId: assafBy,
          message: `ASSAF ! ${pName} (${callerSum}) contré par ${state.playerNames[assafBy]} (${sums[assafBy]}) -> +${callerSum + 30} pts !`,
        });
      } else {
        for (let i = 0; i < n; i++) {
          if (i !== p) newScores[i]! += sums[i]!;
        }
        events.push({
          type: "round_end",
          playerId: p,
          message: `YANIV réussi par ${pName} (${callerSum} pts) ! Scores : ${state.playerNames.map((nm, i) => `${nm}=${newScores[i]}`).join(" | ")}`,
        });
      }

      // Classic Yaniv bonus: hitting exact 100 or 50 halves your score! (kept simple: exact 100 -> 50)
      const maxS = Math.max(...newScores);
      const minS = Math.min(...newScores);
      const isOver = maxS >= state.config.targetScore && newScores.filter((s) => s === minS).length === 1;
      if (isOver) {
        const w = newScores.indexOf(minS);
        events.push({ type: "game_over", message: `VICTOIRE Yaniv : ${state.playerNames[w]} gagne avec ${minS} pts !` });
        return { state: { ...state, phase: "game_over", scores: newScores, history: [...state.history, ...events] }, events };
      }

      const rng = SeededRNG.fromState(state.rngState);
      const nextStarter = assafBy >= 0 ? assafBy : p;
      return {
        state: dealYanivRound(rng, nextStarter, state.config, newScores, state.roundNumber + 1, state.seed, state.playerNames, [...state.history, ...events]),
        events,
      };
    }

    // Play cards & draw 1
    const hand = state.hands[p]!;
    const dropped = action.discardIds.map((id) => {
      const f = hand.find((c) => c.id === id);
      if (!f) throw new Error(`Card ${id} not in hand`);
      return f;
    });
    const remaining = removeCardsByIds(hand, action.discardIds);
    let stock = [...state.stock];
    let discardPile = [...state.discardPile];
    let rngState = state.rngState;
    let drawn: PlayCard;

    if (action.drawFrom === "discard" && discardPile.length > 0) {
      drawn = discardPile.pop()!;
    } else {
      if (stock.length === 0) {
        const top = discardPile.pop();
        const rng = SeededRNG.fromState(rngState);
        stock = rng.shuffle(discardPile);
        rngState = rng.getState();
        discardPile = top ? [top] : [];
      }
      drawn = stock.pop()!;
    }

    discardPile.push(...dropped);
    const newHands = state.hands.map((h, i) => (i === p ? sortStandardCards([...remaining, drawn]) : h));
    events.push({
      type: "play",
      playerId: p,
      message: `${pName} pose ${formatHandAnsi(dropped)} et pioche (${action.drawFrom === "stock" ? "talon" : formatCardAnsi(drawn)})`,
    });

    const turnsInRound = state.turnsInRound + 1;
    if (turnsInRound >= 120) {
      // Safeguard against stalled round (e.g., RandomAI never calling Yaniv)
      const sums = newHands.map(yanivHandSum);
      const newScores = state.scores.map((s, i) => s + sums[i]!);
      const maxS = Math.max(...newScores);
      const minS = Math.min(...newScores);
      if (maxS >= state.config.targetScore && newScores.filter((s) => s === minS).length === 1) {
        return { state: { ...state, phase: "game_over", hands: newHands, stock, discardPile, scores: newScores, history: [...state.history, ...events] }, events };
      }
      const rng = SeededRNG.fromState(rngState);
      return {
        state: dealYanivRound(rng, (p + 1) % n, state.config, newScores, state.roundNumber + 1, state.seed, state.playerNames, [...state.history, ...events]),
        events,
      };
    }

    return {
      state: {
        ...state,
        rngState,
        hands: newHands,
        stock,
        discardPile,
        lastDropped: dropped,
        currentPlayer: (p + 1) % n,
        turnsInRound,
        history: [...state.history, ...events],
      },
      events,
    };
  },

  getPlayerView(state: YanivState, playerId: number): YanivView {
    return {
      playerId,
      phase: state.phase,
      hand: state.hands[playerId]!,
      handSum: yanivHandSum(state.hands[playerId]!),
      handSizes: state.hands.map((h) => h.length),
      topDiscard: state.discardPile.at(-1) ?? null,
      stockCount: state.stock.length,
      scores: state.scores,
      yanivThreshold: state.config.yanivThreshold,
      roundNumber: state.roundNumber,
    };
  },

  isGameOver(state: YanivState): boolean {
    return state.phase === "game_over";
  },

  getScores(state: YanivState): GameScore[] {
    return state.playerNames.map((name, i) => ({ playerId: i, name, score: state.scores[i]! }));
  },

  getWinner(state: YanivState): WinnerInfo | null {
    if (state.phase !== "game_over") return null;
    const min = Math.min(...state.scores);
    const winners = state.scores.map((s, i) => ({ s, i })).filter((x) => x.s === min).map((x) => x.i);
    return { winners, reason: `${winners.map((i) => state.playerNames[i]).join(" & ")} gagne avec ${min} points` };
  },

  formatAction(action: YanivAction, state?: YanivState): string {
    if (action.type === "call_yaniv") return "ANNONCER YANIV !";
    const cards = state
      ? (action.discardIds.map((id) => state.hands.flat().find((c) => c.id === id)).filter(Boolean) as PlayCard[])
      : [];
    return `Poser ${cards.length ? formatHandAnsi(cards) : action.discardIds.length + "c"} + pioche ${action.drawFrom === "stock" ? "talon" : "défausse"}`;
  },

  renderState(state: YanivState, viewerId: number | "spectator"): string {
    const lines = [
      `${ANSI.bold}${ANSI.brightMagenta}═══ LE YANIV (${state.config.numPlayers}j) — Manche #${state.roundNumber} | Fin à ${state.config.targetScore} pts ═══${ANSI.reset}`,
      `Scores : ${state.playerNames.map((n, i) => `${n}: ${state.scores[i]}`).join(" | ")} | Défausse: ${state.discardPile.at(-1) ? formatCardAnsi(state.discardPile.at(-1)!) : "--"} | Talon: ${state.stock.length}`,
    ];
    if (viewerId === "spectator") {
      for (let i = 0; i < state.config.numPlayers; i++) {
        lines.push(`  ${state.playerNames[i]!.padEnd(8)} (Σ=${yanivHandSum(state.hands[i]!)}): ${formatHandAnsi(state.hands[i]!)}`);
      }
    } else {
      lines.push(`Votre main (Σ=${yanivHandSum(state.hands[viewerId]!)}): ${formatHandAnsi(state.hands[viewerId]!)}`);
    }
    return lines.join("\n");
  },

  checkInvariants(state: YanivState): string[] {
    const errs: string[] = [];
    const seen = new Set<string>();
    const add = (c: PlayCard) => { if (seen.has(c.id)) errs.push(`Dup ${c.id}`); seen.add(c.id); };
    state.hands.forEach((h) => h.forEach(add));
    state.stock.forEach(add);
    state.discardPile.forEach(add);
    if (seen.size !== 54) errs.push(`Expected 54 cards in Yaniv, got ${seen.size}`);
    return errs;
  },
};
