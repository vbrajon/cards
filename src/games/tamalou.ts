import {
  ANSI,
  createDeck52,
  formatCardAnsi,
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

/** Tamalou / Cabo card values: Red King = 0, Ace = 1, 2..10 = face, J/Q/Black K = 10 */
export function tamalouCardValue(card: StandardCard): number {
  if (card.rank === "K" && isRedSuit(card.suit)) return 0;
  if (card.rank === "A") return 1;
  if (card.rank === "J" || card.rank === "Q" || card.rank === "K") return 10;
  return parseInt(card.rank, 10);
}

export interface TamalouConfig {
  readonly numPlayers: 2 | 3 | 4;
  readonly targetScore: number; // 50 pts (lowest wins)
  readonly playerNames?: readonly string[];
}

export type TamalouAction =
  | { readonly type: "call_tamalou" }
  | { readonly type: "take_discard_swap"; readonly slot: number }
  | { readonly type: "draw_stock" }
  | { readonly type: "swap_drawn"; readonly slot: number }
  | { readonly type: "discard_drawn" };

export interface TamalouState extends BaseGameState {
  readonly gameId: "tamalou";
  readonly config: TamalouConfig;
  readonly phase: "turn" | "drawn_decision" | "game_over";
  readonly currentPlayer: number;
  readonly hands: readonly (readonly StandardCard[])[]; // 4 slots per player
  readonly knownSlots: readonly (readonly boolean[])[]; // Which of their own 4 slots each player has seen!
  readonly stock: readonly StandardCard[];
  readonly discardPile: readonly StandardCard[];
  readonly drawnCard: StandardCard | null;
  readonly tamalouCaller: number | null;
  readonly finalTurnsLeft: number;
  readonly scores: readonly number[];
  readonly turnsInRound: number;
}

export interface TamalouView {
  readonly playerId: number;
  readonly phase: TamalouState["phase"];
  readonly mySlots: readonly (StandardCard | null)[]; // null = face-down unknown to player!
  readonly topDiscard: StandardCard | null;
  readonly drawnCard: StandardCard | null;
  readonly tamalouCaller: number | null;
  readonly scores: readonly number[];
  readonly roundNumber: number;
}

function dealTamalouRound(
  rng: SeededRNG,
  starter: number,
  config: TamalouConfig,
  scores: readonly number[],
  roundNumber: number,
  seed: number,
  playerNames: readonly string[],
  history: readonly GameEvent[],
): TamalouState {
  const n = config.numPlayers;
  const deck = rng.shuffle(createDeck52(0));
  const hands: StandardCard[][] = Array.from({ length: n }, () => []);
  let idx = 0;
  for (let p = 0; p < n; p++) {
    for (let k = 0; k < 4; k++) hands[p]!.push(deck[idx++]!);
  }
  const firstDiscard = deck[idx++]!;
  // Official rule: each player peeks at their first 2 cards at round start!
  const knownSlots = Array.from({ length: n }, () => [true, true, false, false]);

  return {
    gameId: "tamalou",
    seed,
    rngState: rng.getState(),
    playerNames,
    roundNumber,
    phase: "turn",
    config,
    currentPlayer: starter,
    hands,
    knownSlots,
    stock: deck.slice(idx),
    discardPile: [firstDiscard],
    drawnCard: null,
    tamalouCaller: null,
    finalTurnsLeft: 0,
    scores,
    turnsInRound: 0,
    history,
  };
}

function finishTamalouRound(state: TamalouState, events: GameEvent[]): TransitionResult<TamalouState> {
  const n = state.config.numPlayers;
  const sums = state.hands.map((h) => h.reduce((s, c) => s + tamalouCardValue(c), 0));
  const caller = state.tamalouCaller;
  const newScores = [...state.scores];

  if (caller !== null) {
    const minOther = Math.min(...sums.filter((_, i) => i !== caller));
    if (sums[caller]! <= minOther) {
      // Successful Tamalou: caller scores 0 (or their sum if > 5), others score their sum
      for (let i = 0; i < n; i++) {
        if (i !== caller) newScores[i]! += sums[i]!;
      }
      events.push({ type: "round_end", message: `TAMALOU réussi par ${state.playerNames[caller]} (${sums[caller]} pts) !` });
    } else {
      // Failed Tamalou: caller gets their sum + 10 penalty!
      for (let i = 0; i < n; i++) {
        newScores[i]! += sums[i]! + (i === caller ? 10 : 0);
      }
      events.push({ type: "round_end", message: `TAMALOU raté par ${state.playerNames[caller]} (${sums[caller]} pts, +10 pénalité) !` });
    }
  } else {
    for (let i = 0; i < n; i++) newScores[i]! += sums[i]!;
    events.push({ type: "round_end", message: `Fin manche #${state.roundNumber} : ${state.playerNames.map((nm, i) => `${nm}=${newScores[i]}`).join(" | ")}` });
  }

  const maxS = Math.max(...newScores);
  const minS = Math.min(...newScores);
  const isOver = maxS >= state.config.targetScore && newScores.filter((s) => s === minS).length === 1;
  if (isOver) {
    const w = newScores.indexOf(minS);
    events.push({ type: "game_over", message: `VICTOIRE Tamalou : ${state.playerNames[w]} gagne avec ${minS} pts !` });
    return { state: { ...state, phase: "game_over", scores: newScores, history: [...state.history, ...events] }, events };
  }

  const rng = SeededRNG.fromState(state.rngState);
  return {
    state: dealTamalouRound(rng, state.roundNumber % n, state.config, newScores, state.roundNumber + 1, state.seed, state.playerNames, [...state.history, ...events]),
    events,
  };
}

export const TamalouEngine: GameEngine<TamalouState, TamalouAction, TamalouConfig, TamalouView> = {
  id: "tamalou",
  name: "Le Tamalou (Cabo)",
  category: "shedding",
  description: "Tamalou / Cabo (4 cartes secrètes par joueur, Roi rouge=0, mémoire + échange, annonce Tamalou, fin 50 pts)",
  minPlayers: 2,
  maxPlayers: 4,
  defaultConfig: { numPlayers: 4, targetScore: 50 },

  createInitialState(config?: Partial<TamalouConfig>, seed = 42): TamalouState {
    const full: TamalouConfig = { ...this.defaultConfig, ...config };
    const names = full.playerNames ?? defaultPlayerNames(full.numPlayers);
    const rng = new SeededRNG(seed);
    return dealTamalouRound(rng, 0, full, Array(full.numPlayers).fill(0), 1, seed, names, [
      { type: "match_start", message: `Nouvelle partie de Tamalou (${full.numPlayers}j, fin à ${full.targetScore} pts) !` },
    ]);
  },

  getCurrentPlayer(state: TamalouState): number {
    return state.currentPlayer;
  },

  getLegalActions(state: TamalouState, playerId = state.currentPlayer): TamalouAction[] {
    if (state.phase === "game_over" || playerId !== state.currentPlayer) return [];
    if (state.phase === "drawn_decision") {
      return [
        { type: "swap_drawn", slot: 0 },
        { type: "swap_drawn", slot: 1 },
        { type: "swap_drawn", slot: 2 },
        { type: "swap_drawn", slot: 3 },
        { type: "discard_drawn" },
      ];
    }
    const actions: TamalouAction[] = [{ type: "draw_stock" }];
    if (state.discardPile.length > 0) {
      for (let slot = 0; slot < 4; slot++) actions.push({ type: "take_discard_swap", slot });
    }
    if (state.tamalouCaller === null && state.turnsInRound >= state.config.numPlayers) {
      actions.push({ type: "call_tamalou" });
    }
    return actions;
  },

  applyAction(state: TamalouState, action: TamalouAction): TransitionResult<TamalouState> {
    const n = state.config.numPlayers;
    const p = state.currentPlayer;
    const pName = state.playerNames[p]!;
    const events: GameEvent[] = [];

    const advanceTurn = (nextState: TamalouState): TransitionResult<TamalouState> => {
      if (nextState.tamalouCaller !== null) {
        const left = nextState.finalTurnsLeft - 1;
        if (left <= 0) return finishTamalouRound({ ...nextState, finalTurnsLeft: 0 }, events);
        return {
          state: { ...nextState, finalTurnsLeft: left, currentPlayer: (p + 1) % n, turnsInRound: nextState.turnsInRound + 1, history: [...nextState.history, ...events] },
          events,
        };
      }
      if (nextState.stock.length === 0 || nextState.turnsInRound >= 40) {
        return finishTamalouRound(nextState, events);
      }
      return {
        state: { ...nextState, currentPlayer: (p + 1) % n, turnsInRound: nextState.turnsInRound + 1, history: [...nextState.history, ...events] },
        events,
      };
    };

    if (action.type === "call_tamalou") {
      events.push({ type: "tamalou", playerId: p, message: `${pName} annonce TAMALOU ! Dernier tour pour les autres.` });
      return {
        state: { ...state, tamalouCaller: p, finalTurnsLeft: n - 1, currentPlayer: (p + 1) % n, history: [...state.history, ...events] },
        events,
      };
    }

    if (action.type === "draw_stock") {
      const stock = [...state.stock];
      const drawn = stock.pop()!;
      return {
        state: { ...state, phase: "drawn_decision", stock, drawnCard: drawn },
        events,
      };
    }

    if (action.type === "take_discard_swap") {
      const discardPile = [...state.discardPile];
      const taken = discardPile.pop()!;
      const oldCard = state.hands[p]![action.slot]!;
      discardPile.push(oldCard);
      const newHands = state.hands.map((h, i) =>
        i === p ? h.map((c, idx) => (idx === action.slot ? taken : c)) : h,
      );
      const newKnown = state.knownSlots.map((k, i) =>
        i === p ? k.map((v, idx) => (idx === action.slot ? true : v)) : k,
      );
      events.push({ type: "swap", playerId: p, message: `${pName} prend ${formatCardAnsi(taken)} -> slot #${action.slot + 1} (jette ${formatCardAnsi(oldCard)})` });
      return advanceTurn({ ...state, hands: newHands, knownSlots: newKnown, discardPile });
    }

    if (action.type === "swap_drawn") {
      const drawn = state.drawnCard!;
      const oldCard = state.hands[p]![action.slot]!;
      const newHands = state.hands.map((h, i) =>
        i === p ? h.map((c, idx) => (idx === action.slot ? drawn : c)) : h,
      );
      const newKnown = state.knownSlots.map((k, i) =>
        i === p ? k.map((v, idx) => (idx === action.slot ? true : v)) : k,
      );
      const discardPile = [...state.discardPile, oldCard];
      events.push({ type: "swap", playerId: p, message: `${pName} échange pioche -> slot #${action.slot + 1} (jette ${formatCardAnsi(oldCard)})` });
      return advanceTurn({ ...state, phase: "turn", hands: newHands, knownSlots: newKnown, discardPile, drawnCard: null });
    }

    // discard_drawn
    const drawn = state.drawnCard!;
    events.push({ type: "discard", playerId: p, message: `${pName} défausse sa pioche (${formatCardAnsi(drawn)})` });
    return advanceTurn({ ...state, phase: "turn", discardPile: [...state.discardPile, drawn], drawnCard: null });
  },

  getPlayerView(state: TamalouState, playerId: number): TamalouView {
    return {
      playerId,
      phase: state.phase,
      mySlots: state.hands[playerId]!.map((c, idx) => (state.knownSlots[playerId]![idx] ? c : null)),
      topDiscard: state.discardPile.at(-1) ?? null,
      drawnCard: state.currentPlayer === playerId ? state.drawnCard : null,
      tamalouCaller: state.tamalouCaller,
      scores: state.scores,
      roundNumber: state.roundNumber,
    };
  },

  isGameOver(state: TamalouState): boolean {
    return state.phase === "game_over";
  },

  getScores(state: TamalouState): GameScore[] {
    return state.playerNames.map((name, i) => ({ playerId: i, name, score: state.scores[i]! }));
  },

  getWinner(state: TamalouState): WinnerInfo | null {
    if (state.phase !== "game_over") return null;
    const min = Math.min(...state.scores);
    const winners = state.scores.map((s, i) => ({ s, i })).filter((x) => x.s === min).map((x) => x.i);
    return { winners, reason: `${winners.map((i) => state.playerNames[i]).join(" & ")} gagne avec ${min} points` };
  },

  formatAction(action: TamalouAction): string {
    switch (action.type) {
      case "call_tamalou": return "ANNONCER TAMALOU !";
      case "draw_stock": return "Piocher (talon)";
      case "take_discard_swap": return `Prendre défausse -> remplacer carte #${action.slot + 1}`;
      case "swap_drawn": return `Garder la pioche -> remplacer carte #${action.slot + 1}`;
      case "discard_drawn": return "Défausser la carte piochée";
    }
  },

  renderState(state: TamalouState, viewerId: number | "spectator"): string {
    const lines = [
      `${ANSI.bold}${ANSI.brightCyan}═══ LE TAMALOU (${state.config.numPlayers}j) — Manche #${state.roundNumber} | Fin à ${state.config.targetScore} pts ═══${ANSI.reset}`,
      `Scores : ${state.playerNames.map((n, i) => `${n}: ${state.scores[i]}`).join(" | ")} | Défausse: ${state.discardPile.at(-1) ? formatCardAnsi(state.discardPile.at(-1)!) : "--"} | Talon: ${state.stock.length}`,
    ];
    if (viewerId === "spectator") {
      for (let i = 0; i < state.config.numPlayers; i++) {
        const sum = state.hands[i]!.reduce((s, c) => s + tamalouCardValue(c), 0);
        lines.push(`  ${state.playerNames[i]!.padEnd(8)} (Σ=${String(sum).padStart(2)}): ${state.hands[i]!.map((c) => formatCardAnsi(c)).join(" ")}`);
      }
    } else {
      const slots = state.hands[viewerId]!.map((c, idx) => (state.knownSlots[viewerId]![idx] ? formatCardAnsi(c) : "🂠"));
      lines.push(`Vos 4 cartes : ${slots.map((s, idx) => `#${idx + 1}[${s}]`).join("  ")}`);
    }
    return lines.join("\n");
  },

  checkInvariants(state: TamalouState): string[] {
    const errs: string[] = [];
    const seen = new Set<string>();
    const add = (c: StandardCard) => { if (seen.has(c.id)) errs.push(`Dup ${c.id}`); seen.add(c.id); };
    state.hands.forEach((h) => h.forEach(add));
    state.stock.forEach(add);
    state.discardPile.forEach(add);
    if (state.drawnCard) add(state.drawnCard);
    if (seen.size !== 52) errs.push(`Expected 52 cards in Tamalou, got ${seen.size}`);
    return errs;
  },
};
