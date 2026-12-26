import {
  ANSI,
  createDeck52,
  formatCardAnsi,
  formatHandAnsi,
  removeCardById,
  sortStandardCards,
  STANDARD_SUITS,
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

const JASS_TRUMP_ORDER: readonly StandardRank[] = ["6", "7", "8", "10", "Q", "K", "A", "9", "J"];
const JASS_OBEN_ORDER: readonly StandardRank[] = ["6", "7", "8", "9", "10", "J", "Q", "K", "A"];
const JASS_UNDEN_ORDER: readonly StandardRank[] = ["A", "K", "Q", "J", "10", "9", "8", "7", "6"];

export type JassContract = Suit | "obenabe" | "undenufe";

export function jassCardPoints(card: StandardCard, contract: JassContract): number {
  if (contract === "obenabe") {
    const m: Partial<Record<StandardRank, number>> = { A: 11, K: 4, Q: 3, J: 2, "10": 10, "8": 8 };
    return m[card.rank] ?? 0;
  }
  if (contract === "undenufe") {
    const m: Partial<Record<StandardRank, number>> = { "6": 11, K: 4, Q: 3, J: 2, "10": 10, "8": 8 };
    return m[card.rank] ?? 0;
  }
  if (card.suit === contract) {
    const m: Partial<Record<StandardRank, number>> = { J: 20, "9": 14, A: 11, "10": 10, K: 4, Q: 3 };
    return m[card.rank] ?? 0;
  }
  const m: Partial<Record<StandardRank, number>> = { A: 11, "10": 10, K: 4, Q: 3, J: 2 };
  return m[card.rank] ?? 0;
}

function jassMultiplier(contract: JassContract): number {
  if (contract === "obenabe" || contract === "undenufe") return 3;
  if (contract === "spades" || contract === "clubs") return 2;
  return 1; // hearts/diamonds = ×1
}

function createDeck36(): StandardCard[] {
  const keep = new Set<StandardRank>(["6", "7", "8", "9", "10", "J", "Q", "K", "A"]);
  return createDeck52(0).filter((c) => keep.has(c.rank));
}

export interface JassConfig {
  readonly targetScore: number; // 1000 classic Swiss Chibre
  readonly playerNames?: readonly string[];
}

export type JassAction =
  | { readonly type: "choose_contract"; readonly contract: JassContract }
  | { readonly type: "chibre" } // Pass choice to partner!
  | { readonly type: "play_card"; readonly cardId: string };

export interface JassState extends BaseGameState {
  readonly gameId: "jass";
  readonly config: JassConfig;
  readonly phase: "choose" | "play" | "game_over";
  readonly dealer: number;
  readonly currentPlayer: number;
  readonly chibred: boolean;
  readonly hands: readonly (readonly StandardCard[])[];
  readonly contract: JassContract | null;
  readonly tricksWon: readonly [number, number];
  readonly roundPoints: readonly [number, number]; // raw out of 157 (152 + 5 last trick)
  readonly currentTrick: readonly TrickPlay<StandardCard>[];
  readonly teamScores: readonly [number, number];
}

export interface JassView {
  readonly playerId: number;
  readonly phase: JassState["phase"];
  readonly hand: readonly StandardCard[];
  readonly chibred: boolean;
  readonly contract: JassContract | null;
  readonly currentTrick: readonly TrickPlay<StandardCard>[];
  readonly teamScores: readonly [number, number];
  readonly targetScore: number;
  readonly roundNumber: number;
}

function dealJassRound(
  rng: SeededRNG,
  dealer: number,
  config: JassConfig,
  teamScores: readonly [number, number],
  roundNumber: number,
  seed: number,
  playerNames: readonly string[],
  history: readonly GameEvent[],
): JassState {
  const deck = rng.shuffle(createDeck36());
  const hands: StandardCard[][] = [[], [], [], []];
  for (let i = 0; i < 36; i++) hands[(dealer + 1 + i) % 4]!.push(deck[i]!);
  return {
    gameId: "jass",
    seed,
    rngState: rng.getState(),
    playerNames,
    roundNumber,
    phase: "choose",
    config,
    dealer,
    currentPlayer: (dealer + 1) % 4,
    chibred: false,
    hands: hands.map((h) => sortStandardCards(h, JASS_OBEN_ORDER) as StandardCard[]),
    contract: null,
    tricksWon: [0, 0],
    roundPoints: [0, 0],
    currentTrick: [],
    teamScores,
    history,
  };
}

function jassLegalCards(
  hand: readonly StandardCard[],
  trick: readonly TrickPlay<StandardCard>[],
  contract: JassContract,
): StandardCard[] {
  if (trick.length === 0) return [...hand];
  const ledSuit = trick[0]!.card.suit;
  const same = hand.filter((c) => c.suit === ledSuit);
  if (contract === "obenabe" || contract === "undenufe") {
    return same.length > 0 ? same : [...hand];
  }
  const trump = contract;
  // Swiss Jass rule: you may always play trump even when holding led suit (and undertrump is forbidden unless only lower trumps remain)
  if (same.length > 0) {
    if (ledSuit === trump) {
      // Buur (Jack of trump) never needs to be played if you don't want to (if other trumps exist, all trumps are legal; if only Jack, still legal)
      return same;
    }
    const trumps = hand.filter((c) => c.suit === trump);
    const highestTrumpInTrick = trick
      .filter((tp) => tp.card.suit === trump)
      .reduce((m, tp) => Math.max(m, JASS_TRUMP_ORDER.indexOf(tp.card.rank)), -1);
    const validTrumps = highestTrumpInTrick >= 0
      ? trumps.filter((c) => JASS_TRUMP_ORDER.indexOf(c.rank) > highestTrumpInTrick)
      : trumps;
    return [...same, ...validTrumps];
  }
  return [...hand];
}

export const JassEngine: GameEngine<JassState, JassAction, JassConfig, JassView> = {
  id: "jass",
  name: "Le Jass (Chibre)",
  category: "trick",
  description: "Jass suisse / Chibre (36 cartes 6..A, Atout / Obenabe / Undenufe, Chibre au partenaire, 1000 pts)",
  minPlayers: 4,
  maxPlayers: 4,
  defaultConfig: { targetScore: 1000 },

  createInitialState(config?: Partial<JassConfig>, seed = 42): JassState {
    const full: JassConfig = { ...this.defaultConfig, ...config };
    const names = full.playerNames ?? defaultPlayerNames(4);
    const rng = new SeededRNG(seed);
    return dealJassRound(rng, rng.int(4), full, [0, 0], 1, seed, names, [
      { type: "match_start", message: `Nouvelle partie de Jass (Chibre) en ${full.targetScore} points !` },
    ]);
  },

  getCurrentPlayer(state: JassState): number {
    return state.currentPlayer;
  },

  getLegalActions(state: JassState, playerId = state.currentPlayer): JassAction[] {
    if (state.phase === "game_over" || playerId !== state.currentPlayer) return [];
    if (state.phase === "choose") {
      const actions: JassAction[] = [
        ...STANDARD_SUITS.map((s): JassAction => ({ type: "choose_contract", contract: s })),
        { type: "choose_contract", contract: "obenabe" },
        { type: "choose_contract", contract: "undenufe" },
      ];
      if (!state.chibred) actions.push({ type: "chibre" });
      return actions;
    }
    return jassLegalCards(state.hands[playerId]!, state.currentTrick, state.contract!).map((c) => ({
      type: "play_card",
      cardId: c.id,
    }));
  },

  applyAction(state: JassState, action: JassAction): TransitionResult<JassState> {
    const p = state.currentPlayer;
    const pName = state.playerNames[p]!;
    const events: GameEvent[] = [];

    if (state.phase === "choose") {
      if (action.type === "chibre") {
        const partner = (p + 2) % 4;
        events.push({ type: "chibre", playerId: p, message: `${pName} chibre -> ${state.playerNames[partner]} choisit !` });
        return {
          state: { ...state, chibred: true, currentPlayer: partner, history: [...state.history, ...events] },
          events,
        };
      }
      if (action.type !== "choose_contract") throw new Error("Expected choose_contract");
      const label =
        action.contract === "obenabe"
          ? "Obenabe (×3)"
          : action.contract === "undenufe"
            ? "Undenufe (×3)"
            : `${suitFrenchName(action.contract)} ${suitSymbol(action.contract)} (×${jassMultiplier(action.contract)})`;
      events.push({ type: "contract", playerId: p, message: `${pName} choisit : ${label}` });
      const trump = action.contract === "obenabe" || action.contract === "undenufe" ? null : action.contract;
      return {
        state: {
          ...state,
          phase: "play",
          contract: action.contract,
          hands: state.hands.map((h) => sortStandardCards(h, JASS_OBEN_ORDER, trump) as StandardCard[]),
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

    const contract = state.contract!;
    const win = evaluateStandardTrickWinner(newTrick, {
      trumpSuit: contract === "obenabe" || contract === "undenufe" ? null : contract,
      mode: contract === "obenabe" || contract === "undenufe" ? "no_trump" : "normal",
      trumpOrder: JASS_TRUMP_ORDER,
      plainOrder: contract === "undenufe" ? JASS_UNDEN_ORDER : JASS_OBEN_ORDER,
    });
    const wTeam = win.playerId % 2;
    const tricksWon: [number, number] = [
      state.tricksWon[0] + (wTeam === 0 ? 1 : 0),
      state.tricksWon[1] + (wTeam === 1 ? 1 : 0),
    ];
    const isLast = tricksWon[0] + tricksWon[1] === 9;
    const pts = newTrick.reduce((s, tp) => s + jassCardPoints(tp.card, contract), 0) + (isLast ? 5 : 0);
    const roundPoints: [number, number] = [
      state.roundPoints[0] + (wTeam === 0 ? pts : 0),
      state.roundPoints[1] + (wTeam === 1 ? pts : 0),
    ];

    if (!isLast) {
      return {
        state: {
          ...state,
          hands: newHands,
          currentTrick: [],
          tricksWon,
          roundPoints,
          currentPlayer: win.playerId,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    // Match bonus (+100 raw if 9-0) * multiplier
    const mult = jassMultiplier(contract);
    const g0 = (roundPoints[0] + (tricksWon[0] === 9 ? 100 : 0)) * mult;
    const g1 = (roundPoints[1] + (tricksWon[1] === 9 ? 100 : 0)) * mult;
    const newScores: [number, number] = [state.teamScores[0] + g0, state.teamScores[1] + g1];
    events.push({ type: "round_end", message: `Fin donne #${state.roundNumber} (×${mult}) : N/S +${g0} (${newScores[0]}) | E/O +${g1} (${newScores[1]})` });

    const isOver =
      (newScores[0] >= state.config.targetScore || newScores[1] >= state.config.targetScore) &&
      newScores[0] !== newScores[1];
    if (isOver) {
      const w = newScores[0] > newScores[1] ? 0 : 1;
      events.push({ type: "game_over", message: `VICTOIRE Jass Équipe ${w === 0 ? "N/S" : "E/O"} (${newScores[0]} à ${newScores[1]}) !` });
      return {
        state: { ...state, phase: "game_over", hands: newHands, currentTrick: [], tricksWon, roundPoints, teamScores: newScores, history: [...state.history, ...events] },
        events,
      };
    }

    const rng = SeededRNG.fromState(state.rngState);
    return {
      state: dealJassRound(rng, (state.dealer + 1) % 4, state.config, newScores, state.roundNumber + 1, state.seed, state.playerNames, [...state.history, ...events]),
      events,
    };
  },

  getPlayerView(state: JassState, playerId: number): JassView {
    return {
      playerId,
      phase: state.phase,
      hand: state.hands[playerId]!,
      chibred: state.chibred,
      contract: state.contract,
      currentTrick: state.currentTrick,
      teamScores: state.teamScores,
      targetScore: state.config.targetScore,
      roundNumber: state.roundNumber,
    };
  },

  isGameOver(state: JassState): boolean {
    return state.phase === "game_over";
  },

  getScores(state: JassState): GameScore[] {
    return state.playerNames.map((name, i) => ({ playerId: i, name, score: state.teamScores[i % 2]!, teamId: i % 2 }));
  },

  getWinner(state: JassState): WinnerInfo | null {
    if (state.phase !== "game_over") return null;
    const w = state.teamScores[0] > state.teamScores[1] ? 0 : 1;
    return { winners: w === 0 ? [0, 2] : [1, 3], teamWinner: w, reason: `Équipe ${w === 0 ? "N/S" : "E/O"} gagne ${state.teamScores[w]} à ${state.teamScores[1 - w]}` };
  },

  formatAction(action: JassAction, state?: JassState): string {
    if (action.type === "chibre") return "Chibrer (passer au partenaire)";
    if (action.type === "choose_contract") {
      return action.contract === "obenabe" ? "Obenabe (×3)" : action.contract === "undenufe" ? "Undenufe (×3)" : `Atout ${suitFrenchName(action.contract)} ${suitSymbol(action.contract)}`;
    }
    const c = state?.hands.flat().find((x) => x.id === action.cardId);
    return c ? `Jouer ${formatCardAnsi(c)}` : `Jouer ${action.cardId}`;
  },

  renderState(state: JassState, viewerId: number | "spectator"): string {
    const lines = [
      `${ANSI.bold}${ANSI.brightRed}═══ LE JASS (CHIBRE) — Donne #${state.roundNumber} | Objectif ${state.config.targetScore} pts ═══${ANSI.reset}`,
      `Scores : N/S ${state.teamScores[0]} | E/O ${state.teamScores[1]} | Contrat: ${state.contract ?? "Choix"}`,
    ];
    if (state.currentTrick.length > 0) lines.push(`Table  : ${state.currentTrick.map((t) => `${state.playerNames[t.playerId]}:${formatCardAnsi(t.card)}`).join("  ")}`);
    if (viewerId === "spectator") {
      for (let i = 0; i < 4; i++) lines.push(`  ${state.playerNames[i]!.padEnd(6)} (${state.hands[i]!.length}): ${formatHandAnsi(state.hands[i]!)}`);
    } else {
      lines.push(`Votre main : ${formatHandAnsi(state.hands[viewerId]!)}`);
    }
    return lines.join("\n");
  },

  checkInvariants(state: JassState): string[] {
    const errs: string[] = [];
    const seen = new Set<string>();
    state.hands.forEach((h) => h.forEach((c) => { if (seen.has(c.id)) errs.push(`Dup ${c.id}`); seen.add(c.id); }));
    state.currentTrick.forEach((tp) => { if (seen.has(tp.card.id)) errs.push(`Dup ${tp.card.id}`); seen.add(tp.card.id); });
    const expected = 36 - (state.tricksWon[0] + state.tricksWon[1]) * 4;
    if (seen.size !== expected) errs.push(`Expected ${expected} active cards, got ${seen.size}`);
    return errs;
  },
};
