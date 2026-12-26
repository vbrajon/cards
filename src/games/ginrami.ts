import {
  ANSI,
  createDeck52,
  formatCardAnsi,
  formatHandAnsi,
  RANKS_52,
  removeCardById,
  sortStandardCards,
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
import {
  canLayOffGinCard,
  ginCardPoints,
  solveOptimalGinMelds,
} from "../core/melds";
import { SeededRNG } from "../core/rng";

export interface GinRamiConfig {
  readonly targetScore: number; // 100 pts standard
  readonly variant: "standard" | "oklahoma" | "straight";
  readonly playerNames?: readonly string[];
}

export type GinRamiAction =
  | { readonly type: "draw_stock" }
  | { readonly type: "draw_discard" }
  | { readonly type: "discard"; readonly cardId: string }
  | { readonly type: "knock"; readonly discardCardId: string }
  | { readonly type: "big_gin" };

export interface GinRamiState extends BaseGameState {
  readonly gameId: "ginrami";
  readonly config: GinRamiConfig;
  readonly phase: "draw" | "discard" | "game_over";
  readonly dealer: number;
  readonly currentPlayer: number;
  readonly hands: readonly [readonly StandardCard[], readonly StandardCard[]];
  readonly stock: readonly StandardCard[];
  readonly discardPile: readonly StandardCard[];
  readonly knockThreshold: number; // 10 standard, 0 straight, upcard value Oklahoma
  readonly lastDrawnDiscardId: string | null; // Official rule: cannot re-discard the exact card just drawn from discard
  readonly turnsInRound: number;
  readonly scores: readonly [number, number];
}

export interface GinRamiView {
  readonly playerId: number;
  readonly phase: GinRamiState["phase"];
  readonly hand: readonly StandardCard[];
  readonly opponentHandSize: number;
  readonly stockCount: number;
  readonly topDiscard: StandardCard | null;
  readonly knockThreshold: number;
  readonly currentPlayer: number;
  readonly scores: readonly [number, number];
  readonly targetScore: number;
  readonly roundNumber: number;
}

function dealGinRound(
  rng: SeededRNG,
  dealer: number,
  config: GinRamiConfig,
  scores: readonly [number, number],
  roundNumber: number,
  seed: number,
  playerNames: readonly string[],
  history: readonly GameEvent[],
): GinRamiState {
  const deck = rng.shuffle(createDeck52(0));
  const h0 = sortStandardCards(deck.slice(0, 10), RANKS_52) as StandardCard[];
  const h1 = sortStandardCards(deck.slice(10, 20), RANKS_52) as StandardCard[];
  const upcard = deck[20]!;
  const stock = deck.slice(21);

  let knockThreshold = 10;
  if (config.variant === "straight") knockThreshold = 0;
  else if (config.variant === "oklahoma") knockThreshold = ginCardPoints(upcard);

  return {
    gameId: "ginrami",
    seed,
    rngState: rng.getState(),
    playerNames,
    roundNumber,
    phase: "draw",
    config,
    dealer,
    currentPlayer: 1 - dealer,
    hands: [h0, h1],
    stock,
    discardPile: [upcard],
    knockThreshold,
    lastDrawnDiscardId: null,
    turnsInRound: 0,
    scores,
    history,
  };
}

function resolveGinShowdown(
  state: GinRamiState,
  knocker: number,
  knockerHand: readonly StandardCard[],
  defenderHand: readonly StandardCard[],
  isBigGin: boolean,
  newDiscard: readonly StandardCard[],
  events: GameEvent[],
): TransitionResult<GinRamiState> {
  const defender = 1 - knocker;
  const kPart = solveOptimalGinMelds(knockerHand);
  const dPart = solveOptimalGinMelds(defenderHand);

  let defDeadwood = [...dPart.deadwood];
  const kMelds = kPart.melds.map((m) => [...m]);
  const isGin = kPart.deadwoodPoints === 0;

  // Defender may lay off deadwood cards onto knocker's melds ONLY if knocker did not Gin
  if (!isGin && !isBigGin) {
    let changed = true;
    while (changed) {
      changed = false;
      for (let i = defDeadwood.length - 1; i >= 0; i--) {
        const card = defDeadwood[i]!;
        const target = kMelds.find((m) => canLayOffGinCard(m, card));
        if (target) {
          target.push(card);
          defDeadwood.splice(i, 1);
          changed = true;
        }
      }
    }
  }

  const kPts = kPart.deadwoodPoints;
  const dPts = defDeadwood.reduce((s, c) => s + ginCardPoints(c), 0);
  const newScores: [number, number] = [state.scores[0], state.scores[1]];

  if (isBigGin) {
    const gained = 31 + dPts;
    newScores[knocker] += gained;
    events.push({
      type: "big_gin",
      playerId: knocker,
      message: `BIG GIN ! ${state.playerNames[knocker]} marque +${gained} pts (31 + ${dPts}) !`,
    });
  } else if (isGin) {
    const gained = 25 + dPts;
    newScores[knocker] += gained;
    events.push({
      type: "gin",
      playerId: knocker,
      message: `GIN ! ${state.playerNames[knocker]} marque +${gained} pts (25 + ${dPts}) !`,
    });
  } else if (kPts < dPts) {
    const gained = dPts - kPts;
    newScores[knocker] += gained;
    events.push({
      type: "knock_win",
      playerId: knocker,
      message: `${state.playerNames[knocker]} pose (bois mort ${kPts} vs ${dPts}) -> +${gained} pts !`,
    });
  } else {
    // Undercut!
    const gained = 25 + (kPts - dPts);
    newScores[defender] += gained;
    events.push({
      type: "undercut",
      playerId: defender,
      message: `UNDERCUT ! ${state.playerNames[defender]} (${dPts} <= ${kPts}) marque +${gained} pts !`,
    });
  }

  const newHands: [readonly StandardCard[], readonly StandardCard[]] =
    knocker === 0 ? [knockerHand, defenderHand] : [defenderHand, knockerHand];

  if (newScores[0] >= state.config.targetScore || newScores[1] >= state.config.targetScore) {
    const win = newScores[0] >= newScores[1] ? 0 : 1;
    events.push({
      type: "game_over",
      message: `VICTOIRE GIN RAMI : ${state.playerNames[win]} gagne ${newScores[win]} à ${newScores[1 - win]} !`,
    });
    return {
      state: {
        ...state,
        phase: "game_over",
        hands: newHands,
        discardPile: newDiscard,
        scores: newScores,
        history: [...state.history, ...events],
      },
      events,
    };
  }

  const rng = SeededRNG.fromState(state.rngState);
  const next = dealGinRound(
    rng,
    1 - state.dealer,
    state.config,
    newScores,
    state.roundNumber + 1,
    state.seed,
    state.playerNames,
    [...state.history, ...events],
  );
  return { state: next, events };
}

export const GinRamiEngine: GameEngine<GinRamiState, GinRamiAction, GinRamiConfig, GinRamiView> = {
  id: "ginrami",
  name: "Gin Rami",
  category: "meld",
  description: "Gin Rami officiel (2 joueurs, 52 cartes, solveur optimal de bois mort, Knock/Gin/Big Gin/Undercut, Oklahoma & Straight)",
  minPlayers: 2,
  maxPlayers: 2,
  defaultConfig: {
    targetScore: 100,
    variant: "standard",
  },

  createInitialState(config?: Partial<GinRamiConfig>, seed = 42): GinRamiState {
    const fullConfig: GinRamiConfig = { ...this.defaultConfig, ...config };
    const names = fullConfig.playerNames ?? defaultPlayerNames(2);
    const rng = new SeededRNG(seed);
    return dealGinRound(rng, rng.int(2), fullConfig, [0, 0], 1, seed, names, [
      { type: "match_start", message: `Nouvelle partie de Gin Rami (${fullConfig.variant}) en ${fullConfig.targetScore} pts !` },
    ]);
  },

  getCurrentPlayer(state: GinRamiState): number {
    return state.currentPlayer;
  },

  getLegalActions(state: GinRamiState, playerId = state.currentPlayer): GinRamiAction[] {
    if (state.phase === "game_over" || playerId !== state.currentPlayer) return [];

    if (state.phase === "draw") {
      const actions: GinRamiAction[] = [{ type: "draw_stock" }];
      if (state.discardPile.length > 0) actions.push({ type: "draw_discard" });
      return actions;
    }

    const hand = state.hands[playerId]!;
    const actions: GinRamiAction[] = [];

    // Check Big Gin (all 11 cards melded -> 0 deadwood)
    if (solveOptimalGinMelds(hand).deadwoodPoints === 0) {
      actions.push({ type: "big_gin" });
    }

    // For each possible discard (excluding exact card just picked from discard pile), check knock & discard
    for (const c of hand) {
      if (state.lastDrawnDiscardId && c.id === state.lastDrawnDiscardId) continue;
      const remaining = removeCardById(hand, c.id);
      const part = solveOptimalGinMelds(remaining);
      if (part.deadwoodPoints <= state.knockThreshold) {
        actions.push({ type: "knock", discardCardId: c.id });
      }
      actions.push({ type: "discard", cardId: c.id });
    }

    return actions;
  },

  applyAction(state: GinRamiState, action: GinRamiAction): TransitionResult<GinRamiState> {
    const p = state.currentPlayer;
    const pName = state.playerNames[p]!;
    const events: GameEvent[] = [];

    if (state.phase === "draw") {
      if (action.type === "draw_stock") {
        const stock = [...state.stock];
        const drawn = stock.pop()!;
        const newHand = sortStandardCards([...state.hands[p]!, drawn], RANKS_52) as StandardCard[];
        const newHands: [readonly StandardCard[], readonly StandardCard[]] =
          p === 0 ? [newHand, state.hands[1]] : [state.hands[0], newHand];
        events.push({ type: "draw", playerId: p, message: `${pName} pioche au talon.` });
        return {
          state: {
            ...state,
            phase: "discard",
            hands: newHands,
            stock,
            lastDrawnDiscardId: null,
            history: [...state.history, ...events],
          },
          events,
        };
      }
      if (action.type === "draw_discard") {
        const discardPile = [...state.discardPile];
        const drawn = discardPile.pop()!;
        const newHand = sortStandardCards([...state.hands[p]!, drawn], RANKS_52) as StandardCard[];
        const newHands: [readonly StandardCard[], readonly StandardCard[]] =
          p === 0 ? [newHand, state.hands[1]] : [state.hands[0], newHand];
        events.push({
          type: "draw",
          playerId: p,
          message: `${pName} prend ${formatCardAnsi(drawn)} de la défausse.`,
        });
        return {
          state: {
            ...state,
            phase: "discard",
            hands: newHands,
            discardPile,
            lastDrawnDiscardId: drawn.id,
            history: [...state.history, ...events],
          },
          events,
        };
      }
      throw new Error(`Invalid action ${action.type} in draw phase`);
    }

    // Discard / Knock / Big Gin phase
    const hand = state.hands[p]!;
    if (action.type === "big_gin") {
      if (solveOptimalGinMelds(hand).deadwoodPoints !== 0) throw new Error("Not a valid Big Gin");
      return resolveGinShowdown(state, p, hand, state.hands[1 - p]!, true, state.discardPile, events);
    }

    if (action.type === "knock") {
      const card = hand.find((c) => c.id === action.discardCardId);
      if (!card) throw new Error("Card not in hand");
      const remaining = removeCardById(hand, card.id);
      if (solveOptimalGinMelds(remaining).deadwoodPoints > state.knockThreshold) {
        throw new Error("Deadwood exceeds knock threshold");
      }
      const newDiscard = [...state.discardPile, card];
      return resolveGinShowdown(state, p, remaining, state.hands[1 - p]!, false, newDiscard, events);
    }

    if (action.type === "discard") {
      const card = hand.find((c) => c.id === action.cardId);
      if (!card) throw new Error("Card not in hand");
      const remaining = removeCardById(hand, card.id);
      const newDiscard = [...state.discardPile, card];
      const newHands: [readonly StandardCard[], readonly StandardCard[]] =
        p === 0 ? [remaining, state.hands[1]] : [state.hands[0], remaining];
      events.push({ type: "discard", playerId: p, message: `${pName} défausse ${formatCardAnsi(card)}` });

      // Official Gin Rummy rule: if only 2 cards remain in stock (or stalemate turn limit), round is a draw -> redeal!
      const turnsInRound = state.turnsInRound + 1;
      if (state.stock.length <= 2 || turnsInRound >= 80) {
        events.push({ type: "round_draw", message: "Talon épuisé — manche nulle, nouvelle donne !" });
        const rng = SeededRNG.fromState(state.rngState);
        const next = dealGinRound(
          rng,
          1 - state.dealer,
          state.config,
          state.scores,
          state.roundNumber + 1,
          state.seed,
          state.playerNames,
          [...state.history, ...events],
        );
        return { state: next, events };
      }

      return {
        state: {
          ...state,
          phase: "draw",
          hands: newHands,
          discardPile: newDiscard,
          lastDrawnDiscardId: null,
          turnsInRound,
          currentPlayer: 1 - p,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    throw new Error("Unknown Gin Rami action");
  },

  getPlayerView(state: GinRamiState, playerId: number): GinRamiView {
    return {
      playerId,
      phase: state.phase,
      hand: state.hands[playerId]!,
      opponentHandSize: state.hands[1 - playerId]!.length,
      stockCount: state.stock.length,
      topDiscard: state.discardPile.at(-1) ?? null,
      knockThreshold: state.knockThreshold,
      currentPlayer: state.currentPlayer,
      scores: state.scores,
      targetScore: state.config.targetScore,
      roundNumber: state.roundNumber,
    };
  },

  isGameOver(state: GinRamiState): boolean {
    return state.phase === "game_over";
  },

  getScores(state: GinRamiState): GameScore[] {
    return state.playerNames.map((name, i) => ({
      playerId: i,
      name,
      score: state.scores[i]!,
    }));
  },

  getWinner(state: GinRamiState): WinnerInfo | null {
    if (state.phase !== "game_over") return null;
    const win = state.scores[0] >= state.scores[1] ? 0 : 1;
    return {
      winners: [win],
      reason: `${state.playerNames[win]} gagne ${state.scores[win]} à ${state.scores[1 - win]}`,
    };
  },

  formatAction(action: GinRamiAction, state?: GinRamiState): string {
    switch (action.type) {
      case "draw_stock": return "Piocher (talon)";
      case "draw_discard": return `Prendre défausse (${state?.discardPile.at(-1) ? formatCardAnsi(state.discardPile.at(-1)!) : ""})`;
      case "big_gin": return "BIG GIN ! (0 bois mort sur 11 cartes)";
      case "knock": {
        const c = state?.hands.flat().find((x) => x.id === action.discardCardId);
        return `POSER / KNOCK (défausser ${c ? formatCardAnsi(c) : action.discardCardId})`;
      }
      case "discard": {
        const c = state?.hands.flat().find((x) => x.id === action.cardId);
        return `Défausser ${c ? formatCardAnsi(c) : action.cardId}`;
      }
    }
  },

  renderState(state: GinRamiState, viewerId: number | "spectator"): string {
    const lines: string[] = [];
    lines.push(`${ANSI.bold}${ANSI.brightCyan}═══ GIN RAMI — Manche #${state.roundNumber} | Objectif ${state.config.targetScore} pts (Seuil: ${state.knockThreshold}) ═══${ANSI.reset}`);
    lines.push(`Scores : ${state.playerNames[0]}: ${state.scores[0]}  |  ${state.playerNames[1]}: ${state.scores[1]}  |  Talon: ${state.stock.length}  |  Défausse: ${state.discardPile.at(-1) ? formatCardAnsi(state.discardPile.at(-1)!) : "vide"}`);
    if (viewerId === "spectator") {
      for (let i = 0; i < 2; i++) {
        const part = solveOptimalGinMelds(state.hands[i]!);
        const m = i === state.currentPlayer && state.phase !== "game_over" ? `${ANSI.brightYellow}▶${ANSI.reset}` : " ";
        lines.push(`${m} ${state.playerNames[i]!.padEnd(8)} (BM:${part.deadwoodPoints}): ${formatHandAnsi(state.hands[i]!)}`);
      }
    } else {
      const part = solveOptimalGinMelds(state.hands[viewerId]!);
      lines.push(`Votre main (Bois mort optimal: ${part.deadwoodPoints} pts): ${formatHandAnsi(state.hands[viewerId]!)}`);
    }
    return lines.join("\n");
  },

  checkInvariants(state: GinRamiState): string[] {
    const errs: string[] = [];
    const seen = new Set<string>();
    const add = (c: StandardCard) => { if (seen.has(c.id)) errs.push(`Dup ${c.id}`); seen.add(c.id); };
    state.hands[0].forEach(add);
    state.hands[1].forEach(add);
    state.stock.forEach(add);
    state.discardPile.forEach(add);
    if (seen.size !== 52) errs.push(`Expected 52 cards in Gin Rami, got ${seen.size}`);
    return errs;
  },
};
