import {
  ANSI,
  createDeck32,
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

/** Manille order low -> high: 7, 8, 9, J, Q, K, A, 10 (Manille!) */
export const MANILLE_ORDER: readonly StandardRank[] = ["7", "8", "9", "J", "Q", "K", "A", "10"];

export function manilleCardPoints(card: StandardCard): number {
  switch (card.rank) {
    case "10": return 5; // Manille
    case "A": return 4;  // Manillon
    case "K": return 3;
    case "Q": return 2;
    case "J": return 1;
    default: return 0;
  }
}

export interface ManilleConfig {
  readonly targetScore: number;
  readonly allowCoinche: boolean; // Manille coinchée vs muette
  readonly playerNames?: readonly string[];
}

export type ManilleAction =
  | { readonly type: "choose_trump"; readonly suit: Suit | "no_trump" }
  | { readonly type: "pass_to_partner" } // "En face" / "Voiture"
  | { readonly type: "coinche" }
  | { readonly type: "surcoinche" }
  | { readonly type: "no_coinche" }
  | { readonly type: "play_card"; readonly cardId: string };

export interface ManilleState extends BaseGameState {
  readonly gameId: "manille";
  readonly config: ManilleConfig;
  readonly phase: "choose_trump" | "coinche_offer" | "surcoinche_offer" | "play" | "game_over";
  readonly dealer: number;
  readonly chooser: number;
  readonly passedToPartner: boolean;
  readonly currentPlayer: number;
  readonly hands: readonly (readonly StandardCard[])[];
  readonly trumpSuit: Suit | null;
  readonly isNoTrump: boolean;
  readonly multiplier: number; // 1 normal, ×2 sans atout, ×2 coinche, ×2 surcoinche
  readonly coincheDeclines: number;
  readonly currentTrick: readonly TrickPlay<StandardCard>[];
  readonly lastTrick: readonly TrickPlay<StandardCard>[] | null;
  readonly tricksWon: readonly [number, number];
  readonly roundPoints: readonly [number, number]; // out of 68 (60 cards + 8 tricks)
  readonly teamScores: readonly [number, number];
}

export interface ManilleView {
  readonly playerId: number;
  readonly phase: ManilleState["phase"];
  readonly hand: readonly StandardCard[];
  readonly handSizes: readonly number[];
  readonly dealer: number;
  readonly chooser: number;
  readonly passedToPartner: boolean;
  readonly currentPlayer: number;
  readonly trumpSuit: Suit | null;
  readonly isNoTrump: boolean;
  readonly multiplier: number;
  readonly currentTrick: readonly TrickPlay<StandardCard>[];
  readonly tricksWon: readonly [number, number];
  readonly roundPoints: readonly [number, number];
  readonly teamScores: readonly [number, number];
  readonly targetScore: number;
  readonly roundNumber: number;
}

function dealManilleRound(
  rng: SeededRNG,
  dealer: number,
  config: ManilleConfig,
  teamScores: readonly [number, number],
  roundNumber: number,
  seed: number,
  playerNames: readonly string[],
  history: readonly GameEvent[],
): ManilleState {
  const deck = rng.shuffle(createDeck32(0));
  const hands: StandardCard[][] = [[], [], [], []];
  for (let i = 0; i < 32; i++) {
    hands[(dealer + 1 + i) % 4]!.push(deck[i]!);
  }
  return {
    gameId: "manille",
    seed,
    rngState: rng.getState(),
    playerNames,
    roundNumber,
    phase: "choose_trump",
    config,
    dealer,
    chooser: dealer,
    passedToPartner: false,
    currentPlayer: dealer,
    hands: hands.map((h) => sortStandardCards(h, MANILLE_ORDER) as StandardCard[]),
    trumpSuit: null,
    isNoTrump: false,
    multiplier: 1,
    coincheDeclines: 0,
    currentTrick: [],
    lastTrick: null,
    tricksWon: [0, 0],
    roundPoints: [0, 0],
    teamScores,
    history,
  };
}

/**
 * Manille trick legality:
 * - Follow suit if possible; if opponent is currently winning in led suit (and no trump cut), must beat if able!
 * - If void in led suit and opponent is winning: must trump if possible (and overtrump if able).
 * - If partner is winning: may play any card (if following suit, still must follow suit; if void, free).
 */
export function getManilleLegalCards(
  hand: readonly StandardCard[],
  trick: readonly TrickPlay<StandardCard>[],
  playerId: number,
  trumpSuit: Suit | null,
  isNoTrump: boolean,
): StandardCard[] {
  if (trick.length === 0) return [...hand];
  const ledSuit = trick[0]!.card.suit;
  const currentWinner = evaluateStandardTrickWinner(trick, {
    trumpSuit,
    mode: isNoTrump ? "no_trump" : "normal",
    trumpOrder: MANILLE_ORDER,
    plainOrder: MANILLE_ORDER,
  });
  const partnerWinning = currentWinner.playerId % 2 === playerId % 2;

  const sameSuit = hand.filter((c) => c.suit === ledSuit);
  if (sameSuit.length > 0) {
    if (!partnerWinning && currentWinner.card.suit === ledSuit) {
      const winRank = MANILLE_ORDER.indexOf(currentWinner.card.rank);
      const higher = sameSuit.filter((c) => MANILLE_ORDER.indexOf(c.rank) > winRank);
      if (higher.length > 0) return higher;
    }
    return sameSuit;
  }

  if (isNoTrump || !trumpSuit || partnerWinning) return [...hand];

  const trumps = hand.filter((c) => c.suit === trumpSuit);
  if (trumps.length === 0) return [...hand];

  if (currentWinner.card.suit === trumpSuit) {
    const winRank = MANILLE_ORDER.indexOf(currentWinner.card.rank);
    const higher = trumps.filter((c) => MANILLE_ORDER.indexOf(c.rank) > winRank);
    if (higher.length > 0) return higher;
  }
  return trumps;
}

export const ManilleEngine: GameEngine<ManilleState, ManilleAction, ManilleConfig, ManilleView> = {
  id: "manille",
  name: "La Manille",
  category: "trick",
  description: "Manille muette ou coinchée (10=Manille 5pts, As=4pts, Voiture/En face, Sans Atout ×2, Coinche/Surcoinche)",
  minPlayers: 4,
  maxPlayers: 4,
  defaultConfig: {
    targetScore: 101,
    allowCoinche: true,
  },

  createInitialState(config?: Partial<ManilleConfig>, seed = 42): ManilleState {
    const fullConfig: ManilleConfig = { ...this.defaultConfig, ...config };
    const names = fullConfig.playerNames ?? defaultPlayerNames(4);
    const rng = new SeededRNG(seed);
    return dealManilleRound(rng, rng.int(4), fullConfig, [0, 0], 1, seed, names, [
      { type: "match_start", message: `Nouvelle partie de Manille en ${fullConfig.targetScore} points !` },
    ]);
  },

  getCurrentPlayer(state: ManilleState): number {
    return state.currentPlayer;
  },

  getLegalActions(state: ManilleState, playerId = state.currentPlayer): ManilleAction[] {
    if (state.phase === "game_over" || playerId !== state.currentPlayer) return [];

    if (state.phase === "choose_trump") {
      const actions: ManilleAction[] = [
        ...STANDARD_SUITS.map((suit): ManilleAction => ({ type: "choose_trump", suit })),
        { type: "choose_trump", suit: "no_trump" },
      ];
      if (!state.passedToPartner) {
        actions.push({ type: "pass_to_partner" });
      }
      return actions;
    }

    if (state.phase === "coinche_offer") {
      return [{ type: "coinche" }, { type: "no_coinche" }];
    }

    if (state.phase === "surcoinche_offer") {
      return [{ type: "surcoinche" }, { type: "no_coinche" }];
    }

    const legal = getManilleLegalCards(
      state.hands[playerId]!,
      state.currentTrick,
      playerId,
      state.trumpSuit,
      state.isNoTrump,
    );
    return legal.map((c) => ({ type: "play_card", cardId: c.id }));
  },

  applyAction(state: ManilleState, action: ManilleAction): TransitionResult<ManilleState> {
    const p = state.currentPlayer;
    const pName = state.playerNames[p]!;
    const events: GameEvent[] = [];

    if (state.phase === "choose_trump") {
      if (action.type === "pass_to_partner") {
        const partner = (p + 2) % 4;
        events.push({
          type: "voiture",
          playerId: p,
          message: `${pName} fait En Face (Voiture) -> ${state.playerNames[partner]} choisit l'atout !`,
        });
        return {
          state: {
            ...state,
            chooser: partner,
            passedToPartner: true,
            currentPlayer: partner,
            history: [...state.history, ...events],
          },
          events,
        };
      }
      if (action.type === "choose_trump") {
        const isNoTrump = action.suit === "no_trump";
        const trumpSuit = isNoTrump ? null : action.suit;
        const mult = isNoTrump ? 2 : 1;
        const label = isNoTrump ? "Sans Atout (×2)" : `${suitFrenchName(action.suit)} ${suitSymbol(action.suit)}`;
        events.push({ type: "trump", playerId: p, message: `${pName} choisit : ${label}` });
        const sortedHands = state.hands.map((h) => sortStandardCards(h, MANILLE_ORDER, trumpSuit) as StandardCard[]);

        if (state.config.allowCoinche) {
          return {
            state: {
              ...state,
              phase: "coinche_offer",
              hands: sortedHands,
              trumpSuit,
              isNoTrump,
              multiplier: mult,
              currentPlayer: (state.dealer + 1) % 4, // opponent left of dealer
              history: [...state.history, ...events],
            },
            events,
          };
        }
        return {
          state: {
            ...state,
            phase: "play",
            hands: sortedHands,
            trumpSuit,
            isNoTrump,
            multiplier: mult,
            currentPlayer: (state.dealer + 1) % 4,
            history: [...state.history, ...events],
          },
          events,
        };
      }
      throw new Error(`Invalid action ${action.type} in choose_trump`);
    }

    if (state.phase === "coinche_offer") {
      if (action.type === "coinche") {
        events.push({ type: "coinche", playerId: p, message: `${pName} COINCHE (×2) !` });
        return {
          state: {
            ...state,
            phase: "surcoinche_offer",
            multiplier: state.multiplier * 2,
            currentPlayer: state.chooser,
            history: [...state.history, ...events],
          },
          events,
        };
      }
      if (action.type === "no_coinche") {
        const declines = state.coincheDeclines + 1;
        if (declines === 1) {
          // Offer to the other opponent
          return {
            state: {
              ...state,
              coincheDeclines: declines,
              currentPlayer: (p + 2) % 4,
            },
            events,
          };
        }
        return {
          state: {
            ...state,
            phase: "play",
            currentPlayer: (state.dealer + 1) % 4,
          },
          events,
        };
      }
      throw new Error(`Invalid action ${action.type} in coinche_offer`);
    }

    if (state.phase === "surcoinche_offer") {
      if (action.type === "surcoinche") {
        events.push({ type: "surcoinche", playerId: p, message: `${pName} SURCOINCHE (×2) !` });
        return {
          state: {
            ...state,
            phase: "play",
            multiplier: state.multiplier * 2,
            currentPlayer: (state.dealer + 1) % 4,
            history: [...state.history, ...events],
          },
          events,
        };
      }
      return {
        state: {
          ...state,
          phase: "play",
          currentPlayer: (state.dealer + 1) % 4,
        },
        events,
      };
    }

    // Play phase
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

    const winnerPlay = evaluateStandardTrickWinner(newTrick, {
      trumpSuit: state.trumpSuit,
      mode: state.isNoTrump ? "no_trump" : "normal",
      trumpOrder: MANILLE_ORDER,
      plainOrder: MANILLE_ORDER,
    });
    const winTeam = winnerPlay.playerId % 2;
    const trickPts = newTrick.reduce((s, tp) => s + manilleCardPoints(tp.card), 0) + 1; // +1 pt per trick
    const tricksWon: [number, number] = [
      state.tricksWon[0] + (winTeam === 0 ? 1 : 0),
      state.tricksWon[1] + (winTeam === 1 ? 1 : 0),
    ];
    const roundPoints: [number, number] = [
      state.roundPoints[0] + (winTeam === 0 ? trickPts : 0),
      state.roundPoints[1] + (winTeam === 1 ? trickPts : 0),
    ];

    events.push({
      type: "trick_won",
      playerId: winnerPlay.playerId,
      message: `${state.playerNames[winnerPlay.playerId]} gagne le pli (+${trickPts} pts)`,
    });

    if (tricksWon[0] + tricksWon[1] < 8) {
      return {
        state: {
          ...state,
          hands: newHands,
          currentTrick: [],
          lastTrick: newTrick,
          currentPlayer: winnerPlay.playerId,
          tricksWon,
          roundPoints,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    // End of round: total is 68 pts (60 cards + 8 tricks). Winner scores (pts - 34) * multiplier.
    // Capot (all 8 tricks = 68 pts) -> 68 * multiplier!
    const gained: [number, number] = [0, 0];
    if (roundPoints[0] > 34) {
      const base = tricksWon[0] === 8 ? 68 : roundPoints[0] - 34;
      gained[0] = base * state.multiplier;
    } else if (roundPoints[1] > 34) {
      const base = tricksWon[1] === 8 ? 68 : roundPoints[1] - 34;
      gained[1] = base * state.multiplier;
    }

    const newScores: [number, number] = [state.teamScores[0] + gained[0], state.teamScores[1] + gained[1]];
    events.push({
      type: "round_end",
      message: `Fin donne #${state.roundNumber} (${roundPoints[0]}-${roundPoints[1]}, ×${state.multiplier}) : N/S +${gained[0]} | E/O +${gained[1]}`,
    });

    const isOver =
      (newScores[0] >= state.config.targetScore || newScores[1] >= state.config.targetScore) &&
      newScores[0] !== newScores[1];

    if (isOver) {
      const win = newScores[0] > newScores[1] ? 0 : 1;
      events.push({
        type: "game_over",
        message: `VICTOIRE Manille Équipe ${win === 0 ? "N/S" : "E/O"} (${newScores[0]} à ${newScores[1]}) !`,
      });
      return {
        state: {
          ...state,
          phase: "game_over",
          hands: newHands,
          currentTrick: [],
          lastTrick: newTrick,
          tricksWon,
          roundPoints,
          teamScores: newScores,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    const rng = SeededRNG.fromState(state.rngState);
    const next = dealManilleRound(
      rng,
      (state.dealer + 1) % 4,
      state.config,
      newScores,
      state.roundNumber + 1,
      state.seed,
      state.playerNames,
      [...state.history, ...events],
    );
    return { state: next, events };
  },

  getPlayerView(state: ManilleState, playerId: number): ManilleView {
    return {
      playerId,
      phase: state.phase,
      hand: state.hands[playerId]!,
      handSizes: state.hands.map((h) => h.length),
      dealer: state.dealer,
      chooser: state.chooser,
      passedToPartner: state.passedToPartner,
      currentPlayer: state.currentPlayer,
      trumpSuit: state.trumpSuit,
      isNoTrump: state.isNoTrump,
      multiplier: state.multiplier,
      currentTrick: state.currentTrick,
      tricksWon: state.tricksWon,
      roundPoints: state.roundPoints,
      teamScores: state.teamScores,
      targetScore: state.config.targetScore,
      roundNumber: state.roundNumber,
    };
  },

  isGameOver(state: ManilleState): boolean {
    return state.phase === "game_over";
  },

  getScores(state: ManilleState): GameScore[] {
    return state.playerNames.map((name, i) => ({
      playerId: i,
      name,
      score: state.teamScores[i % 2]!,
      teamId: i % 2,
    }));
  },

  getWinner(state: ManilleState): WinnerInfo | null {
    if (state.phase !== "game_over") return null;
    const win = state.teamScores[0] > state.teamScores[1] ? 0 : 1;
    return {
      winners: win === 0 ? [0, 2] : [1, 3],
      teamWinner: win,
      reason: `Équipe ${win === 0 ? "N/S" : "E/O"} gagne ${state.teamScores[win]} à ${state.teamScores[1 - win]}`,
    };
  },

  formatAction(action: ManilleAction, state?: ManilleState): string {
    switch (action.type) {
      case "choose_trump":
        return action.suit === "no_trump"
          ? "Sans Atout (×2)"
          : `Atout ${suitFrenchName(action.suit)} ${suitSymbol(action.suit)}`;
      case "pass_to_partner": return "En face (Voiture)";
      case "coinche": return "Coincher (×2)";
      case "surcoinche": return "Surcoincher (×2)";
      case "no_coinche": return "Jouer";
      case "play_card": {
        const c = state?.hands.flat().find((x) => x.id === action.cardId);
        return c ? `Jouer ${formatCardAnsi(c)}` : `Jouer ${action.cardId}`;
      }
    }
  },

  renderState(state: ManilleState, viewerId: number | "spectator"): string {
    const lines: string[] = [];
    const trumpStr = state.isNoTrump
      ? "Sans Atout"
      : state.trumpSuit
        ? `${suitFrenchName(state.trumpSuit)} ${suitSymbol(state.trumpSuit)}`
        : "Choix atout";
    lines.push(`${ANSI.bold}${ANSI.brightBlue}═══ LA MANILLE — Donne #${state.roundNumber} | Objectif ${state.config.targetScore} pts ═══${ANSI.reset}`);
    lines.push(`Scores : N/S ${state.teamScores[0]}  |  E/O ${state.teamScores[1]}  |  Atout: ${trumpStr} (×${state.multiplier})`);
    if (state.currentTrick.length > 0) {
      lines.push(`Table  : ${state.currentTrick.map((t) => `${state.playerNames[t.playerId]}:${formatCardAnsi(t.card)}`).join("  ")}`);
    }
    if (viewerId === "spectator") {
      for (let i = 0; i < 4; i++) {
        const m = i === state.currentPlayer && state.phase !== "game_over" ? `${ANSI.brightYellow}▶${ANSI.reset}` : " ";
        lines.push(`${m} ${state.playerNames[i]!.padEnd(6)} (${state.hands[i]!.length}): ${formatHandAnsi(state.hands[i]!)}`);
      }
    } else {
      lines.push(`Votre main (${state.playerNames[viewerId]}): ${formatHandAnsi(state.hands[viewerId]!)}`);
    }
    return lines.join("\n");
  },

  checkInvariants(state: ManilleState): string[] {
    const errs: string[] = [];
    const seen = new Set<string>();
    state.hands.forEach((h) => h.forEach((c) => { if (seen.has(c.id)) errs.push(`Dup ${c.id}`); seen.add(c.id); }));
    state.currentTrick.forEach((tp) => { if (seen.has(tp.card.id)) errs.push(`Dup ${tp.card.id}`); seen.add(tp.card.id); });
    const expected = 32 - (state.tricksWon[0] + state.tricksWon[1]) * 4;
    if (seen.size !== expected) errs.push(`Expected ${expected} active cards, got ${seen.size}`);
    return errs;
  },
};
