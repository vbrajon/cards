import {
  ANSI,
  createDeck52,
  formatCardAnsi,
  formatHandAnsi,
  removeCardById,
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
import { evaluateStandardTrickWinner, type TrickPlay } from "../core/trick";

/** Briscola strength order low -> high: 2, 4, 5, 6, 7, J, Q, K, 3, A */
export const BRISCOLA_ORDER: readonly StandardRank[] = ["2", "4", "5", "6", "7", "J", "Q", "K", "3", "A"];

export function briscolaCardPoints(card: StandardCard): number {
  switch (card.rank) {
    case "A": return 11;
    case "3": return 10;
    case "K": return 4;
    case "Q": return 3;
    case "J": return 2;
    default: return 0;
  }
}

function createDeck40(): StandardCard[] {
  const keep = new Set<StandardRank>(BRISCOLA_ORDER);
  return createDeck52(0).filter((c) => keep.has(c.rank));
}

export interface BriscolaConfig {
  readonly numPlayers: 2 | 4;
  readonly roundsToWin: number; // Best of 3 (first to 2 rounds)
  readonly playerNames?: readonly string[];
}

export type BriscolaAction = { readonly type: "play_card"; readonly cardId: string };

export interface BriscolaState extends BaseGameState {
  readonly gameId: "briscola";
  readonly config: BriscolaConfig;
  readonly phase: "play" | "game_over";
  readonly currentPlayer: number;
  readonly hands: readonly (readonly StandardCard[])[];
  readonly stock: readonly StandardCard[];
  readonly briscolaCard: StandardCard; // Bottom card of stock (turned face-up)
  readonly trumpSuit: Suit;
  readonly currentTrick: readonly TrickPlay<StandardCard>[];
  readonly tricksPlayed: number;
  readonly roundPoints: readonly [number, number]; // Team 0 vs Team 1 (total = 120)
  readonly roundsWon: readonly [number, number];
}

export interface BriscolaView {
  readonly playerId: number;
  readonly numPlayers: 2 | 4;
  readonly phase: BriscolaState["phase"];
  readonly hand: readonly StandardCard[];
  readonly stockCount: number;
  readonly briscolaCard: StandardCard;
  readonly trumpSuit: Suit;
  readonly currentTrick: readonly TrickPlay<StandardCard>[];
  readonly roundPoints: readonly [number, number];
  readonly roundsWon: readonly [number, number];
  readonly roundNumber: number;
}

function dealBriscolaRound(
  rng: SeededRNG,
  starter: number,
  config: BriscolaConfig,
  roundsWon: readonly [number, number],
  roundNumber: number,
  seed: number,
  playerNames: readonly string[],
  history: readonly GameEvent[],
): BriscolaState {
  const n = config.numPlayers;
  const deck = rng.shuffle(createDeck40());
  const hands: StandardCard[][] = Array.from({ length: n }, () => []);
  let idx = 0;
  for (let p = 0; p < n; p++) {
    for (let k = 0; k < 3; k++) hands[p]!.push(deck[idx++]!);
  }
  const briscolaCard = deck[idx++]!;
  // Briscola card sits at the bottom of the stock (drawn last!)
  const stock = [briscolaCard, ...deck.slice(idx)];

  return {
    gameId: "briscola",
    seed,
    rngState: rng.getState(),
    playerNames,
    roundNumber,
    phase: "play",
    config,
    currentPlayer: starter,
    hands,
    stock,
    briscolaCard,
    trumpSuit: briscolaCard.suit,
    currentTrick: [],
    tricksPlayed: 0,
    roundPoints: [0, 0],
    roundsWon,
    history,
  };
}

export const BriscolaEngine: GameEngine<BriscolaState, BriscolaAction, BriscolaConfig, BriscolaView> = {
  id: "briscola",
  name: "La Briscola",
  category: "trick",
  description: "Briscola italienne (2 ou 4 joueurs, 40 cartes, 3 cartes en main, aucune obligation de fournir, 120 pts)",
  minPlayers: 2,
  maxPlayers: 4,
  defaultConfig: { numPlayers: 2, roundsToWin: 2 },

  createInitialState(config?: Partial<BriscolaConfig>, seed = 42): BriscolaState {
    const full: BriscolaConfig = { ...this.defaultConfig, ...config };
    const names = full.playerNames ?? defaultPlayerNames(full.numPlayers);
    const rng = new SeededRNG(seed);
    return dealBriscolaRound(rng, 0, full, [0, 0], 1, seed, names, [
      { type: "match_start", message: `Nouvelle partie de Briscola (${full.numPlayers}j, premier à ${full.roundsToWin} manches) !` },
    ]);
  },

  getCurrentPlayer(state: BriscolaState): number {
    return state.currentPlayer;
  },

  getLegalActions(state: BriscolaState, playerId = state.currentPlayer): BriscolaAction[] {
    if (state.phase === "game_over" || playerId !== state.currentPlayer) return [];
    // Briscola signature rule: ANY card in hand is always legal!
    return state.hands[playerId]!.map((c) => ({ type: "play_card", cardId: c.id }));
  },

  applyAction(state: BriscolaState, action: BriscolaAction): TransitionResult<BriscolaState> {
    const n = state.config.numPlayers;
    const p = state.currentPlayer;
    const pName = state.playerNames[p]!;
    const events: GameEvent[] = [];

    const card = state.hands[p]!.find((c) => c.id === action.cardId);
    if (!card) throw new Error(`Card ${action.cardId} not in hand`);
    const newHands = state.hands.map((h, i) => (i === p ? removeCardById(h, card.id) : [...h]));
    const newTrick: TrickPlay<StandardCard>[] = [...state.currentTrick, { playerId: p, card }];
    events.push({ type: "play", playerId: p, message: `${pName} joue ${formatCardAnsi(card)}` });

    if (newTrick.length < n) {
      return {
        state: { ...state, hands: newHands, currentTrick: newTrick, currentPlayer: (p + 1) % n, history: [...state.history, ...events] },
        events,
      };
    }

    const win = evaluateStandardTrickWinner(newTrick, {
      trumpSuit: state.trumpSuit,
      mode: "normal",
      trumpOrder: BRISCOLA_ORDER,
      plainOrder: BRISCOLA_ORDER,
    });
    const wTeam = win.playerId % 2;
    const pts = newTrick.reduce((s, tp) => s + briscolaCardPoints(tp.card), 0);
    const roundPoints: [number, number] = [
      state.roundPoints[0] + (wTeam === 0 ? pts : 0),
      state.roundPoints[1] + (wTeam === 1 ? pts : 0),
    ];

    // Draw replenishment cards starting with trick winner
    const stock = [...state.stock];
    if (stock.length >= n) {
      for (let k = 0; k < n; k++) {
        const seat = (win.playerId + k) % n;
        newHands[seat]!.push(stock.pop()!);
      }
    }

    const tricksPlayed = state.tricksPlayed + 1;
    const totalTricks = 40 / n;
    if (tricksPlayed < totalTricks) {
      return {
        state: {
          ...state,
          hands: newHands,
          stock,
          currentTrick: [],
          tricksPlayed,
          roundPoints,
          currentPlayer: win.playerId,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    // End of round: > 60 pts wins the round! (60-60 is a draw)
    const roundsWon: [number, number] = [
      state.roundsWon[0] + (roundPoints[0] > 60 ? 1 : 0),
      state.roundsWon[1] + (roundPoints[1] > 60 ? 1 : 0),
    ];
    events.push({
      type: "round_end",
      message: `Fin manche #${state.roundNumber} (${roundPoints[0]}-${roundPoints[1]}) : Manches ${roundsWon[0]}-${roundsWon[1]}`,
    });

    if (roundsWon[0] >= state.config.roundsToWin || roundsWon[1] >= state.config.roundsToWin) {
      const w = roundsWon[0] > roundsWon[1] ? 0 : 1;
      events.push({ type: "game_over", message: `VICTOIRE Briscola : ${n === 2 ? state.playerNames[w] : `Équipe ${w === 0 ? "N/S" : "E/O"}`} (${roundsWon[0]}-${roundsWon[1]}) !` });
      return {
        state: { ...state, phase: "game_over", hands: newHands, stock, currentTrick: [], tricksPlayed, roundPoints, roundsWon, history: [...state.history, ...events] },
        events,
      };
    }

    const rng = SeededRNG.fromState(state.rngState);
    return {
      state: dealBriscolaRound(rng, state.roundNumber % n, state.config, roundsWon, state.roundNumber + 1, state.seed, state.playerNames, [...state.history, ...events]),
      events,
    };
  },

  getPlayerView(state: BriscolaState, playerId: number): BriscolaView {
    return {
      playerId,
      numPlayers: state.config.numPlayers,
      phase: state.phase,
      hand: state.hands[playerId]!,
      stockCount: state.stock.length,
      briscolaCard: state.briscolaCard,
      trumpSuit: state.trumpSuit,
      currentTrick: state.currentTrick,
      roundPoints: state.roundPoints,
      roundsWon: state.roundsWon,
      roundNumber: state.roundNumber,
    };
  },

  isGameOver(state: BriscolaState): boolean {
    return state.phase === "game_over";
  },

  getScores(state: BriscolaState): GameScore[] {
    return state.playerNames.map((name, i) => ({ playerId: i, name, score: state.roundsWon[i % 2]!, teamId: i % 2 }));
  },

  getWinner(state: BriscolaState): WinnerInfo | null {
    if (state.phase !== "game_over") return null;
    const w = state.roundsWon[0] > state.roundsWon[1] ? 0 : 1;
    const winners = state.config.numPlayers === 2 ? [w] : w === 0 ? [0, 2] : [1, 3];
    return { winners, teamWinner: w, reason: `${winners.map((i) => state.playerNames[i]).join("/")} gagne ${state.roundsWon[w]} à ${state.roundsWon[1 - w]}` };
  },

  formatAction(action: BriscolaAction, state?: BriscolaState): string {
    const c = state?.hands.flat().find((x) => x.id === action.cardId);
    return c ? `Jouer ${formatCardAnsi(c)}` : `Jouer ${action.cardId}`;
  },

  renderState(state: BriscolaState, viewerId: number | "spectator"): string {
    const lines = [
      `${ANSI.bold}${ANSI.brightGreen}═══ LA BRISCOLA (${state.config.numPlayers}j) — Manche #${state.roundNumber} | Briscola: ${formatCardAnsi(state.briscolaCard)} (${suitFrenchName(state.trumpSuit)} ${suitSymbol(state.trumpSuit)}) ═══${ANSI.reset}`,
      `Manches : ${state.roundsWon[0]}-${state.roundsWon[1]} | Points manche: ${state.roundPoints[0]}-${state.roundPoints[1]} | Talon: ${state.stock.length}`,
    ];
    if (state.currentTrick.length > 0) lines.push(`Table   : ${state.currentTrick.map((t) => `${state.playerNames[t.playerId]}:${formatCardAnsi(t.card)}`).join("  ")}`);
    if (viewerId === "spectator") {
      for (let i = 0; i < state.config.numPlayers; i++) lines.push(`  ${state.playerNames[i]!.padEnd(8)} (${state.hands[i]!.length}): ${formatHandAnsi(state.hands[i]!)}`);
    } else {
      lines.push(`Votre main : ${formatHandAnsi(state.hands[viewerId]!)}`);
    }
    return lines.join("\n");
  },

  checkInvariants(state: BriscolaState): string[] {
    const errs: string[] = [];
    const seen = new Set<string>();
    state.hands.forEach((h) => h.forEach((c) => { if (seen.has(c.id)) errs.push(`Dup ${c.id}`); seen.add(c.id); }));
    state.stock.forEach((c) => { if (seen.has(c.id)) errs.push(`Dup ${c.id}`); seen.add(c.id); });
    state.currentTrick.forEach((tp) => { if (seen.has(tp.card.id)) errs.push(`Dup ${tp.card.id}`); seen.add(tp.card.id); });
    const expected = 40 - state.tricksPlayed * state.config.numPlayers;
    if (seen.size !== expected) errs.push(`Expected ${expected} active cards, got ${seen.size}`);
    return errs;
  },
};
