import {
  ANSI,
  createDeck52,
  formatCardAnsi,
  formatHandAnsi,
  RANKS_52,
  removeCardById,
  sortStandardCards,
  STANDARD_SUITS,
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

export type BarbuContract =
  | "sans_plis"
  | "sans_coeurs"
  | "sans_dames"
  | "sans_barbu"
  | "sans_deux_derniers"
  | "salade"
  | "atout";

export const BARBU_CONTRACTS: readonly BarbuContract[] = [
  "sans_plis",
  "sans_coeurs",
  "sans_dames",
  "sans_barbu",
  "sans_deux_derniers",
  "salade",
  "atout",
];

export const BARBU_CONTRACT_LABEL: Record<BarbuContract, string> = {
  sans_plis: "Sans Plis (-2/pli)",
  sans_coeurs: "Sans Cœurs (-2/♥, -6 A♥)",
  sans_dames: "Sans Dames (-6/Dame)",
  sans_barbu: "Sans Barbu (-20 R♥)",
  sans_deux_derniers: "Sans 2 Derniers (-10/-20)",
  salade: "Salade (tous les malus !)",
  atout: "Atout (+5/pli)",
};

export interface BarbuConfig {
  readonly roundsPerPlayer: number; // 1 = 7 contracts total (fast), 7 = full 28-deal Barbu!
  readonly playerNames?: readonly string[];
}

export type BarbuAction =
  | { readonly type: "choose_contract"; readonly contract: BarbuContract; readonly trumpSuit?: Suit }
  | { readonly type: "play_card"; readonly cardId: string };

export interface BarbuState extends BaseGameState {
  readonly gameId: "barbu";
  readonly config: BarbuConfig;
  readonly phase: "choose_contract" | "play" | "game_over";
  readonly dealer: number;
  readonly currentPlayer: number;
  readonly hands: readonly (readonly StandardCard[])[];
  readonly remainingContracts: readonly BarbuContract[];
  readonly contract: BarbuContract | null;
  readonly trumpSuit: Suit | null;
  readonly tricksPlayed: number;
  readonly currentTrick: readonly TrickPlay<StandardCard>[];
  readonly roundDeltas: readonly [number, number, number, number];
  readonly scores: readonly [number, number, number, number];
}

export interface BarbuView {
  readonly playerId: number;
  readonly phase: BarbuState["phase"];
  readonly hand: readonly StandardCard[];
  readonly remainingContracts: readonly BarbuContract[];
  readonly contract: BarbuContract | null;
  readonly trumpSuit: Suit | null;
  readonly tricksPlayed: number;
  readonly currentTrick: readonly TrickPlay<StandardCard>[];
  readonly scores: readonly [number, number, number, number];
  readonly roundNumber: number;
}

function dealBarbuRound(
  rng: SeededRNG,
  dealer: number,
  remainingContracts: readonly BarbuContract[],
  config: BarbuConfig,
  scores: readonly [number, number, number, number],
  roundNumber: number,
  seed: number,
  playerNames: readonly string[],
  history: readonly GameEvent[],
): BarbuState {
  const deck = rng.shuffle(createDeck52(0));
  const hands: StandardCard[][] = [[], [], [], []];
  for (let i = 0; i < 52; i++) hands[i % 4]!.push(deck[i]!);
  return {
    gameId: "barbu",
    seed,
    rngState: rng.getState(),
    playerNames,
    roundNumber,
    phase: "choose_contract",
    config,
    dealer,
    currentPlayer: dealer,
    hands: hands.map((h) => sortStandardCards(h, RANKS_52) as StandardCard[]),
    remainingContracts,
    contract: null,
    trumpSuit: null,
    tricksPlayed: 0,
    currentTrick: [],
    roundDeltas: [0, 0, 0, 0],
    scores,
    history,
  };
}

function scoreBarbuTrick(
  contract: BarbuContract,
  trick: readonly TrickPlay<StandardCard>[],
  trickNumber: number, // 1..13
): number {
  const cards = trick.map((tp) => tp.card);
  const heartsPenalty = () =>
    cards.reduce((s, c) => s + (c.suit === "hearts" ? (c.rank === "A" ? -6 : -2) : 0), 0);
  const queensPenalty = () => cards.filter((c) => c.rank === "Q").length * -6;
  const barbuPenalty = () => (cards.some((c) => c.suit === "hearts" && c.rank === "K") ? -20 : 0);
  const lastTwoPenalty = () => (trickNumber === 12 ? -10 : trickNumber === 13 ? -20 : 0);

  switch (contract) {
    case "sans_plis": return -2;
    case "sans_coeurs": return heartsPenalty();
    case "sans_dames": return queensPenalty();
    case "sans_barbu": return barbuPenalty();
    case "sans_deux_derniers": return lastTwoPenalty();
    case "salade": return -2 + heartsPenalty() + queensPenalty() + barbuPenalty() + lastTwoPenalty();
    case "atout": return 5;
  }
}

export const BarbuEngine: GameEngine<BarbuState, BarbuAction, BarbuConfig, BarbuView> = {
  id: "barbu",
  name: "Le Barbu",
  category: "trick",
  description: "Barbu classique (7 contrats : Sans Plis, Sans Cœurs, Sans Dames, Barbu R♥, 2 Derniers, Salade, Atout)",
  minPlayers: 4,
  maxPlayers: 4,
  defaultConfig: { roundsPerPlayer: 1 },

  createInitialState(config?: Partial<BarbuConfig>, seed = 42): BarbuState {
    const full: BarbuConfig = { ...this.defaultConfig, ...config };
    const names = full.playerNames ?? defaultPlayerNames(4);
    const rng = new SeededRNG(seed);
    return dealBarbuRound(rng, 0, [...BARBU_CONTRACTS], full, [0, 0, 0, 0], 1, seed, names, [
      { type: "match_start", message: "Nouvelle partie de Barbu (7 contrats) !" },
    ]);
  },

  getCurrentPlayer(state: BarbuState): number {
    return state.currentPlayer;
  },

  getLegalActions(state: BarbuState, playerId = state.currentPlayer): BarbuAction[] {
    if (state.phase === "game_over" || playerId !== state.currentPlayer) return [];
    if (state.phase === "choose_contract") {
      const actions: BarbuAction[] = [];
      for (const c of state.remainingContracts) {
        if (c === "atout") {
          for (const suit of STANDARD_SUITS) {
            actions.push({ type: "choose_contract", contract: c, trumpSuit: suit });
          }
        } else {
          actions.push({ type: "choose_contract", contract: c });
        }
      }
      return actions;
    }
    const hand = state.hands[playerId]!;
    if (state.currentTrick.length === 0) return hand.map((c) => ({ type: "play_card", cardId: c.id }));
    const ledSuit = state.currentTrick[0]!.card.suit;
    const same = hand.filter((c) => c.suit === ledSuit);
    return (same.length > 0 ? same : hand).map((c) => ({ type: "play_card", cardId: c.id }));
  },

  applyAction(state: BarbuState, action: BarbuAction): TransitionResult<BarbuState> {
    const p = state.currentPlayer;
    const pName = state.playerNames[p]!;
    const events: GameEvent[] = [];

    if (state.phase === "choose_contract") {
      if (action.type !== "choose_contract") throw new Error("Expected choose_contract");
      const remaining = state.remainingContracts.filter((c) => c !== action.contract);
      const trumpSuit = action.contract === "atout" ? (action.trumpSuit ?? "spades") : null;
      events.push({
        type: "contract",
        playerId: p,
        message: `${pName} choisit : ${BARBU_CONTRACT_LABEL[action.contract]}${trumpSuit ? ` (${suitFrenchName(trumpSuit)} ${suitSymbol(trumpSuit)})` : ""}`,
      });
      return {
        state: {
          ...state,
          phase: "play",
          remainingContracts: remaining,
          contract: action.contract,
          trumpSuit,
          hands: state.hands.map((h) => sortStandardCards(h, RANKS_52, trumpSuit) as StandardCard[]),
          currentPlayer: (state.dealer + 1) % 4,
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

    if (newTrick.length < 4) {
      return {
        state: {
          ...state,
          hands: newHands,
          currentTrick: newTrick,
          currentPlayer: (p + 1) % 4,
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
    const tricksPlayed = state.tricksPlayed + 1;
    const pts = scoreBarbuTrick(state.contract!, newTrick, tricksPlayed);
    const roundDeltas: [number, number, number, number] = [
      state.roundDeltas[0] + (win.playerId === 0 ? pts : 0),
      state.roundDeltas[1] + (win.playerId === 1 ? pts : 0),
      state.roundDeltas[2] + (win.playerId === 2 ? pts : 0),
      state.roundDeltas[3] + (win.playerId === 3 ? pts : 0),
    ];

    if (tricksPlayed < 13) {
      return {
        state: {
          ...state,
          hands: newHands,
          currentTrick: [],
          tricksPlayed,
          roundDeltas,
          currentPlayer: win.playerId,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    const newScores: [number, number, number, number] = [
      state.scores[0] + roundDeltas[0],
      state.scores[1] + roundDeltas[1],
      state.scores[2] + roundDeltas[2],
      state.scores[3] + roundDeltas[3],
    ];
    events.push({
      type: "round_end",
      message: `Fin contrat ${state.contract} : ${state.playerNames.map((nm, i) => `${nm}=${newScores[i]}`).join(" | ")}`,
    });

    if (state.remainingContracts.length === 0) {
      const max = Math.max(...newScores);
      const winIdx = newScores.indexOf(max);
      events.push({ type: "game_over", message: `VICTOIRE Barbu : ${state.playerNames[winIdx]} gagne avec ${max} pts !` });
      return {
        state: {
          ...state,
          phase: "game_over",
          hands: newHands,
          currentTrick: [],
          tricksPlayed,
          roundDeltas,
          scores: newScores,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    const rng = SeededRNG.fromState(state.rngState);
    return {
      state: dealBarbuRound(
        rng,
        (state.dealer + 1) % 4,
        state.remainingContracts,
        state.config,
        newScores,
        state.roundNumber + 1,
        state.seed,
        state.playerNames,
        [...state.history, ...events],
      ),
      events,
    };
  },

  getPlayerView(state: BarbuState, playerId: number): BarbuView {
    return {
      playerId,
      phase: state.phase,
      hand: state.hands[playerId]!,
      remainingContracts: state.remainingContracts,
      contract: state.contract,
      trumpSuit: state.trumpSuit,
      tricksPlayed: state.tricksPlayed,
      currentTrick: state.currentTrick,
      scores: state.scores,
      roundNumber: state.roundNumber,
    };
  },

  isGameOver(state: BarbuState): boolean {
    return state.phase === "game_over";
  },

  getScores(state: BarbuState): GameScore[] {
    return state.playerNames.map((name, i) => ({ playerId: i, name, score: state.scores[i]! }));
  },

  getWinner(state: BarbuState): WinnerInfo | null {
    if (state.phase !== "game_over") return null;
    const max = Math.max(...state.scores);
    const winners = state.scores.map((s, i) => ({ s, i })).filter((x) => x.s === max).map((x) => x.i);
    return { winners, reason: `${winners.map((i) => state.playerNames[i]).join(" & ")} gagne avec ${max} points` };
  },

  formatAction(action: BarbuAction, state?: BarbuState): string {
    if (action.type === "choose_contract") {
      return `${BARBU_CONTRACT_LABEL[action.contract]}${action.trumpSuit ? ` (${suitFrenchName(action.trumpSuit)} ${suitSymbol(action.trumpSuit)})` : ""}`;
    }
    const c = state?.hands.flat().find((x) => x.id === action.cardId);
    return c ? `Jouer ${formatCardAnsi(c)}` : `Jouer ${action.cardId}`;
  },

  renderState(state: BarbuState, viewerId: number | "spectator"): string {
    const lines = [
      `${ANSI.bold}${ANSI.brightRed}═══ LE BARBU — Contrat #${state.roundNumber}/7 : ${state.contract ? BARBU_CONTRACT_LABEL[state.contract] : "Choix"} ═══${ANSI.reset}`,
      `Scores : ${state.playerNames.map((n, i) => `${n}: ${state.scores[i]}`).join("  |  ")}`,
    ];
    if (state.currentTrick.length > 0) {
      lines.push(`Table  : ${state.currentTrick.map((t) => `${state.playerNames[t.playerId]}:${formatCardAnsi(t.card)}`).join("  ")}`);
    }
    if (viewerId === "spectator") {
      for (let i = 0; i < 4; i++) lines.push(`  ${state.playerNames[i]!.padEnd(6)} (${state.hands[i]!.length}): ${formatHandAnsi(state.hands[i]!)}`);
    } else {
      lines.push(`Votre main : ${formatHandAnsi(state.hands[viewerId]!)}`);
    }
    return lines.join("\n");
  },

  checkInvariants(state: BarbuState): string[] {
    const errs: string[] = [];
    const seen = new Set<string>();
    state.hands.forEach((h) => h.forEach((c) => { if (seen.has(c.id)) errs.push(`Dup ${c.id}`); seen.add(c.id); }));
    state.currentTrick.forEach((tp) => { if (seen.has(tp.card.id)) errs.push(`Dup ${tp.card.id}`); seen.add(tp.card.id); });
    const expected = 52 - state.tricksPlayed * 4;
    if (seen.size !== expected) errs.push(`Expected ${expected} active cards, got ${seen.size}`);
    return errs;
  },
};
