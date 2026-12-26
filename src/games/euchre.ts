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
import type { TrickPlay } from "../core/trick";

const EUCHRE_ORDER: readonly StandardRank[] = ["9", "10", "J", "Q", "K", "A"];

function leftBowerSuit(trump: Suit): Suit {
  switch (trump) {
    case "spades": return "clubs";
    case "clubs": return "spades";
    case "hearts": return "diamonds";
    case "diamonds": return "hearts";
  }
}

export function euchreEffectiveSuit(card: StandardCard, trump: Suit): Suit {
  if (card.rank === "J" && card.suit === leftBowerSuit(trump)) return trump;
  return card.suit;
}

export function euchreCardStrength(card: StandardCard, ledEffSuit: Suit, trump: Suit): number {
  if (card.rank === "J" && card.suit === trump) return 200; // Right Bower!
  if (card.rank === "J" && card.suit === leftBowerSuit(trump)) return 190; // Left Bower!
  if (card.suit === trump) return 100 + EUCHRE_ORDER.indexOf(card.rank);
  if (card.suit === ledEffSuit) return EUCHRE_ORDER.indexOf(card.rank);
  return -1;
}

function createDeck24(): StandardCard[] {
  const keep = new Set<StandardRank>(["9", "10", "J", "Q", "K", "A"]);
  return createDeck32(0).filter((c) => keep.has(c.rank));
}

export interface EuchreConfig {
  readonly targetScore: number; // 10 classic
  readonly playerNames?: readonly string[];
}

export type EuchreAction =
  | { readonly type: "order_up" }
  | { readonly type: "call_suit"; readonly suit: Suit }
  | { readonly type: "pass" }
  | { readonly type: "dealer_discard"; readonly cardId: string }
  | { readonly type: "play_card"; readonly cardId: string };

export interface EuchreState extends BaseGameState {
  readonly gameId: "euchre";
  readonly config: EuchreConfig;
  readonly phase: "bid1" | "bid2" | "dealer_discard" | "play" | "game_over";
  readonly dealer: number;
  readonly currentPlayer: number;
  readonly hands: readonly (readonly StandardCard[])[];
  readonly kitty: readonly StandardCard[];
  readonly upcard: StandardCard | null;
  readonly passes: number;
  readonly maker: number | null;
  readonly trumpSuit: Suit | null;
  readonly tricksWon: readonly [number, number];
  readonly currentTrick: readonly TrickPlay<StandardCard>[];
  readonly teamScores: readonly [number, number];
}

export interface EuchreView {
  readonly playerId: number;
  readonly phase: EuchreState["phase"];
  readonly hand: readonly StandardCard[];
  readonly upcard: StandardCard | null;
  readonly trumpSuit: Suit | null;
  readonly maker: number | null;
  readonly currentTrick: readonly TrickPlay<StandardCard>[];
  readonly teamScores: readonly [number, number];
  readonly targetScore: number;
  readonly roundNumber: number;
}

function dealEuchreRound(
  rng: SeededRNG,
  dealer: number,
  config: EuchreConfig,
  teamScores: readonly [number, number],
  roundNumber: number,
  seed: number,
  playerNames: readonly string[],
  history: readonly GameEvent[],
): EuchreState {
  const deck = rng.shuffle(createDeck24());
  const hands: StandardCard[][] = [[], [], [], []];
  let idx = 0;
  for (let p = 0; p < 4; p++) {
    for (let k = 0; k < 5; k++) hands[(dealer + 1 + p) % 4]!.push(deck[idx++]!);
  }
  const upcard = deck[idx++]!;
  const kitty = deck.slice(idx);
  return {
    gameId: "euchre",
    seed,
    rngState: rng.getState(),
    playerNames,
    roundNumber,
    phase: "bid1",
    config,
    dealer,
    currentPlayer: (dealer + 1) % 4,
    hands: hands.map((h) => sortStandardCards(h, EUCHRE_ORDER) as StandardCard[]),
    kitty,
    upcard,
    passes: 0,
    maker: null,
    trumpSuit: null,
    tricksWon: [0, 0],
    currentTrick: [],
    teamScores,
    history,
  };
}

export const EuchreEngine: GameEngine<EuchreState, EuchreAction, EuchreConfig, EuchreView> = {
  id: "euchre",
  name: "L'Euchre",
  category: "trick",
  description: "Euchre (24 cartes 9..A, Right & Left Bower, 5 plis par donne, Euchred +2 pts, objectif 10 pts)",
  minPlayers: 4,
  maxPlayers: 4,
  defaultConfig: { targetScore: 10 },

  createInitialState(config?: Partial<EuchreConfig>, seed = 42): EuchreState {
    const full: EuchreConfig = { ...this.defaultConfig, ...config };
    const names = full.playerNames ?? defaultPlayerNames(4);
    const rng = new SeededRNG(seed);
    return dealEuchreRound(rng, rng.int(4), full, [0, 0], 1, seed, names, [
      { type: "match_start", message: `Nouvelle partie d'Euchre en ${full.targetScore} points !` },
    ]);
  },

  getCurrentPlayer(state: EuchreState): number {
    return state.currentPlayer;
  },

  getLegalActions(state: EuchreState, playerId = state.currentPlayer): EuchreAction[] {
    if (state.phase === "game_over" || playerId !== state.currentPlayer) return [];
    if (state.phase === "bid1") return [{ type: "order_up" }, { type: "pass" }];
    if (state.phase === "bid2") {
      const others = STANDARD_SUITS.filter((s) => s !== state.upcard?.suit).map(
        (suit): EuchreAction => ({ type: "call_suit", suit }),
      );
      // Stick the dealer: dealer must call on 4th pass in round 2!
      if (state.passes === 3) return others;
      return [...others, { type: "pass" }];
    }
    if (state.phase === "dealer_discard") {
      return state.hands[playerId]!.map((c) => ({ type: "dealer_discard", cardId: c.id }));
    }
    const hand = state.hands[playerId]!;
    const trump = state.trumpSuit!;
    if (state.currentTrick.length === 0) return hand.map((c) => ({ type: "play_card", cardId: c.id }));
    const ledEff = euchreEffectiveSuit(state.currentTrick[0]!.card, trump);
    const same = hand.filter((c) => euchreEffectiveSuit(c, trump) === ledEff);
    return (same.length > 0 ? same : hand).map((c) => ({ type: "play_card", cardId: c.id }));
  },

  applyAction(state: EuchreState, action: EuchreAction): TransitionResult<EuchreState> {
    const p = state.currentPlayer;
    const pName = state.playerNames[p]!;
    const events: GameEvent[] = [];

    if (state.phase === "bid1") {
      if (action.type === "order_up") {
        const trump = state.upcard!.suit;
        const newHands = state.hands.map((h, i) =>
          i === state.dealer ? (sortStandardCards([...h, state.upcard!], EUCHRE_ORDER, trump) as StandardCard[]) : h,
        );
        events.push({ type: "bid", playerId: p, message: `${pName} prend ${formatCardAnsi(state.upcard!)} (Atout ${suitFrenchName(trump)})` });
        return {
          state: { ...state, phase: "dealer_discard", hands: newHands, upcard: null, maker: p, trumpSuit: trump, currentPlayer: state.dealer, history: [...state.history, ...events] },
          events,
        };
      }
      const passes = state.passes + 1;
      events.push({ type: "pass", playerId: p, message: `${pName} passe` });
      if (passes >= 4) {
        return { state: { ...state, phase: "bid2", passes: 0, currentPlayer: (state.dealer + 1) % 4, history: [...state.history, ...events] }, events };
      }
      return { state: { ...state, passes, currentPlayer: (p + 1) % 4, history: [...state.history, ...events] }, events };
    }

    if (state.phase === "bid2") {
      if (action.type === "call_suit") {
        events.push({ type: "bid", playerId: p, message: `${pName} choisit ${suitFrenchName(action.suit)} ${suitSymbol(action.suit)}` });
        return {
          state: {
            ...state,
            phase: "play",
            maker: p,
            trumpSuit: action.suit,
            hands: state.hands.map((h) => sortStandardCards(h, EUCHRE_ORDER, action.suit) as StandardCard[]),
            currentPlayer: (state.dealer + 1) % 4,
            history: [...state.history, ...events],
          },
          events,
        };
      }
      return { state: { ...state, passes: state.passes + 1, currentPlayer: (p + 1) % 4 }, events };
    }

    if (state.phase === "dealer_discard") {
      if (action.type !== "dealer_discard") throw new Error("Expected dealer_discard");
      const card = state.hands[p]!.find((c) => c.id === action.cardId);
      if (!card) throw new Error("Card not in hand");
      const newHands = state.hands.map((h, i) => (i === p ? removeCardById(h, card.id) : h));
      return {
        state: {
          ...state,
          phase: "play",
          hands: newHands,
          kitty: [...state.kitty, card],
          currentPlayer: (state.dealer + 1) % 4,
        },
        events,
      };
    }

    if (action.type !== "play_card") throw new Error("Expected play_card");
    const card = state.hands[p]!.find((c) => c.id === action.cardId);
    if (!card) throw new Error("Card not in hand");
    const newHands = state.hands.map((h, i) => (i === p ? removeCardById(h, card.id) : h));
    const newTrick: TrickPlay<StandardCard>[] = [...state.currentTrick, { playerId: p, card }];
    events.push({ type: "play", playerId: p, message: `${pName} joue ${formatCardAnsi(card)}` });

    if (newTrick.length < 4) {
      return { state: { ...state, hands: newHands, currentTrick: newTrick, currentPlayer: (p + 1) % 4, history: [...state.history, ...events] }, events };
    }

    const trump = state.trumpSuit!;
    const ledEff = euchreEffectiveSuit(newTrick[0]!.card, trump);
    let win = newTrick[0]!;
    let bestS = euchreCardStrength(win.card, ledEff, trump);
    for (let i = 1; i < 4; i++) {
      const s = euchreCardStrength(newTrick[i]!.card, ledEff, trump);
      if (s > bestS) { bestS = s; win = newTrick[i]!; }
    }
    const wTeam = win.playerId % 2;
    const tricksWon: [number, number] = [
      state.tricksWon[0] + (wTeam === 0 ? 1 : 0),
      state.tricksWon[1] + (wTeam === 1 ? 1 : 0),
    ];

    if (tricksWon[0] + tricksWon[1] < 5) {
      return { state: { ...state, hands: newHands, currentTrick: [], tricksWon, currentPlayer: win.playerId, history: [...state.history, ...events] }, events };
    }

    const makerTeam = state.maker! % 2;
    const defTeam = 1 - makerTeam;
    const newScores: [number, number] = [state.teamScores[0], state.teamScores[1]];
    if (tricksWon[makerTeam]! === 5) newScores[makerTeam]! += 2;
    else if (tricksWon[makerTeam]! >= 3) newScores[makerTeam]! += 1;
    else newScores[defTeam]! += 2; // Euchred!

    events.push({ type: "round_end", message: `Fin donne #${state.roundNumber} (${tricksWon[0]}-${tricksWon[1]}) : N/S ${newScores[0]} | E/O ${newScores[1]}` });

    if (newScores[0] >= state.config.targetScore || newScores[1] >= state.config.targetScore) {
      const w = newScores[0] >= newScores[1] ? 0 : 1;
      events.push({ type: "game_over", message: `VICTOIRE Euchre Équipe ${w === 0 ? "N/S" : "E/O"} (${newScores[0]} à ${newScores[1]}) !` });
      return {
        state: { ...state, phase: "game_over", hands: newHands, currentTrick: [], tricksWon, teamScores: newScores, history: [...state.history, ...events] },
        events,
      };
    }

    const rng = SeededRNG.fromState(state.rngState);
    return {
      state: dealEuchreRound(rng, (state.dealer + 1) % 4, state.config, newScores, state.roundNumber + 1, state.seed, state.playerNames, [...state.history, ...events]),
      events,
    };
  },

  getPlayerView(state: EuchreState, playerId: number): EuchreView {
    return {
      playerId,
      phase: state.phase,
      hand: state.hands[playerId]!,
      upcard: state.upcard,
      trumpSuit: state.trumpSuit,
      maker: state.maker,
      currentTrick: state.currentTrick,
      teamScores: state.teamScores,
      targetScore: state.config.targetScore,
      roundNumber: state.roundNumber,
    };
  },

  isGameOver(state: EuchreState): boolean {
    return state.phase === "game_over";
  },

  getScores(state: EuchreState): GameScore[] {
    return state.playerNames.map((name, i) => ({ playerId: i, name, score: state.teamScores[i % 2]!, teamId: i % 2 }));
  },

  getWinner(state: EuchreState): WinnerInfo | null {
    if (state.phase !== "game_over") return null;
    const w = state.teamScores[0] >= state.teamScores[1] ? 0 : 1;
    return { winners: w === 0 ? [0, 2] : [1, 3], teamWinner: w, reason: `Équipe ${w === 0 ? "N/S" : "E/O"} gagne ${state.teamScores[w]} à ${state.teamScores[1 - w]}` };
  },

  formatAction(action: EuchreAction, state?: EuchreState): string {
    if (action.type === "order_up") return "Prendre la retourne";
    if (action.type === "pass") return "Passer";
    if (action.type === "call_suit") return `Choisir ${suitFrenchName(action.suit)} ${suitSymbol(action.suit)}`;
    const c = state?.hands.flat().find((x) => x.id === action.cardId);
    const lbl = c ? formatCardAnsi(c) : action.cardId;
    return action.type === "dealer_discard" ? `Écarter ${lbl}` : `Jouer ${lbl}`;
  },

  renderState(state: EuchreState, viewerId: number | "spectator"): string {
    const lines = [
      `${ANSI.bold}${ANSI.brightBlue}═══ L'EUCHRE — Donne #${state.roundNumber} | Objectif ${state.config.targetScore} pts ═══${ANSI.reset}`,
      `Scores : N/S ${state.teamScores[0]} | E/O ${state.teamScores[1]} | Atout: ${state.trumpSuit ? `${suitFrenchName(state.trumpSuit)} ${suitSymbol(state.trumpSuit)}` : "Enchères"}`,
    ];
    if (state.currentTrick.length > 0) lines.push(`Table  : ${state.currentTrick.map((t) => `${state.playerNames[t.playerId]}:${formatCardAnsi(t.card)}`).join("  ")}`);
    if (viewerId === "spectator") {
      for (let i = 0; i < 4; i++) lines.push(`  ${state.playerNames[i]!.padEnd(6)} (${state.hands[i]!.length}): ${formatHandAnsi(state.hands[i]!)}`);
    } else {
      lines.push(`Votre main : ${formatHandAnsi(state.hands[viewerId]!)}`);
    }
    return lines.join("\n");
  },

  checkInvariants(state: EuchreState): string[] {
    const errs: string[] = [];
    const seen = new Set<string>();
    state.hands.forEach((h) => h.forEach((c) => { if (seen.has(c.id)) errs.push(`Dup ${c.id}`); seen.add(c.id); }));
    state.kitty.forEach((c) => { if (seen.has(c.id)) errs.push(`Dup ${c.id}`); seen.add(c.id); });
    if (state.upcard) { if (seen.has(state.upcard.id)) errs.push(`Dup upcard`); seen.add(state.upcard.id); }
    state.currentTrick.forEach((tp) => { if (seen.has(tp.card.id)) errs.push(`Dup ${tp.card.id}`); seen.add(tp.card.id); });
    const expected = 24 - (state.tricksWon[0] + state.tricksWon[1]) * 4;
    if (seen.size !== expected) errs.push(`Expected ${expected} active cards, got ${seen.size}`);
    return errs;
  },
};
