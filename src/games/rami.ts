import {
  ANSI,
  createDoubleDeck108,
  formatCardAnsi,
  formatHandAnsi,
  removeCardById,
  removeCardsByIds,
  sortStandardCards,
  type PlayCard,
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
  findRamiMeldsInHand,
  ramiHandCardPoints,
  validateRamiMeld,
  type Meld,
} from "../core/melds";
import { SeededRNG } from "../core/rng";

export interface RamiConfig {
  readonly numPlayers: 2 | 3 | 4;
  readonly initialMeldThreshold: number; // 51 pts classic French Rami
  readonly requirePureRunForOpening: boolean; // Tierce franche pour 1ère pose
  readonly targetScore: number; // Game ends when someone hits >= targetScore (lowest wins)
  readonly maxTurnsPerRound: number;
  readonly playerNames?: readonly string[];
}

export type RamiAction =
  | { readonly type: "draw_stock" }
  | { readonly type: "draw_discard" }
  | { readonly type: "open_melds"; readonly melds: readonly (readonly string[])[] }
  | { readonly type: "play_meld"; readonly cardIds: readonly string[] }
  | { readonly type: "layoff"; readonly cardId: string; readonly meldId: string }
  | { readonly type: "discard"; readonly cardId: string };

export interface RamiState extends BaseGameState {
  readonly gameId: "rami";
  readonly config: RamiConfig;
  readonly phase: "draw" | "play_or_discard" | "game_over";
  readonly currentPlayer: number;
  readonly hands: readonly (readonly PlayCard[])[];
  readonly stock: readonly PlayCard[];
  readonly discardPile: readonly PlayCard[];
  readonly tableMelds: readonly Meld[];
  readonly hasOpened: readonly boolean[];
  readonly turnsPlayedThisRound: number;
  readonly scores: readonly number[];
  readonly nextMeldId: number;
}

export interface RamiView {
  readonly playerId: number;
  readonly phase: RamiState["phase"];
  readonly hand: readonly PlayCard[];
  readonly handSizes: readonly number[];
  readonly stockCount: number;
  readonly topDiscard: PlayCard | null;
  readonly tableMelds: readonly Meld[];
  readonly hasOpened: readonly boolean[];
  readonly currentPlayer: number;
  readonly scores: readonly number[];
  readonly roundNumber: number;
  readonly config: RamiConfig;
}

function dealRamiRound(
  rng: SeededRNG,
  starter: number,
  config: RamiConfig,
  scores: readonly number[],
  roundNumber: number,
  seed: number,
  playerNames: readonly string[],
  history: readonly GameEvent[],
): RamiState {
  const n = config.numPlayers;
  const deck = rng.shuffle(createDoubleDeck108());
  const hands: PlayCard[][] = Array.from({ length: n }, () => []);
  let idx = 0;
  for (let p = 0; p < n; p++) {
    for (let k = 0; k < 14; k++) hands[p]!.push(deck[idx++]!);
  }
  const firstDiscard = deck[idx++]!;
  const stock = deck.slice(idx);

  return {
    gameId: "rami",
    seed,
    rngState: rng.getState(),
    playerNames,
    roundNumber,
    phase: "draw",
    config,
    currentPlayer: starter,
    hands: hands.map((h) => sortStandardCards(h)),
    stock,
    discardPile: [firstDiscard],
    tableMelds: [],
    hasOpened: Array(n).fill(false),
    turnsPlayedThisRound: 0,
    scores,
    nextMeldId: 1,
    history,
  };
}

/** Finds valid opening meld sets (disjoint melds totaling >= threshold, with a pure run if required) */
function findValidOpeningOptions(
  hand: readonly PlayCard[],
  threshold: number,
  requirePureRun: boolean,
): PlayCard[][][] {
  const candidates = findRamiMeldsInHand(hand)
    .map((cards) => ({ cards, info: validateRamiMeld(cards) }))
    .filter((x) => x.info.valid)
    .sort((a, b) => b.info.points - a.info.points)
    .slice(0, 14);

  const options: PlayCard[][][] = [];
  const chosen: { cards: PlayCard[]; info: ReturnType<typeof validateRamiMeld> }[] = [];

  function dfs(idx: number, usedIds: Set<string>, pts: number, hasPureRun: boolean) {
    if (options.length >= 6) return;
    if (pts >= threshold && (!requirePureRun || hasPureRun)) {
      // Must leave at least 0 cards (or 1 to discard, or 0 for Rami Sec!)
      options.push(chosen.map((c) => c.cards));
      return;
    }
    if (chosen.length >= 4) return;
    for (let i = idx; i < candidates.length; i++) {
      const cand = candidates[i]!;
      if (cand.cards.some((c) => usedIds.has(c.id))) continue;
      cand.cards.forEach((c) => usedIds.add(c.id));
      chosen.push(cand);
      dfs(
        i + 1,
        usedIds,
        pts + cand.info.points,
        hasPureRun || (cand.info.type === "run" && cand.info.isPure),
      );
      chosen.pop();
      cand.cards.forEach((c) => usedIds.delete(c.id));
    }
  }

  dfs(0, new Set(), 0, false);
  return options;
}

function finishRamiRound(
  state: RamiState,
  winnerId: number | null,
  isRamiSec: boolean,
  newHands: readonly (readonly PlayCard[])[],
  events: GameEvent[],
): TransitionResult<RamiState> {
  const n = state.config.numPlayers;
  const newScores = [...state.scores];
  const penaltyMult = isRamiSec ? 2 : 1;

  if (winnerId !== null) {
    for (let i = 0; i < n; i++) {
      if (i !== winnerId) {
        const handPts = newHands[i]!.reduce((s, c) => s + ramiHandCardPoints(c), 0);
        // If opponent never opened, classic penalty is 100 pts (or hand points if higher)
        const base = !state.hasOpened[i] ? Math.max(100, handPts) : handPts;
        newScores[i]! += base * penaltyMult;
      }
    }
    events.push({
      type: "round_end",
      playerId: winnerId,
      message: `${isRamiSec ? "RAMI SEC ! " : ""}${state.playerNames[winnerId]} vide sa main ! Scores : ${state.playerNames.map((nm, i) => `${nm}=${newScores[i]}`).join(" | ")}`,
    });
  } else {
    // Draw round by turn cap: everyone adds their hand points
    for (let i = 0; i < n; i++) {
      newScores[i]! += newHands[i]!.reduce((s, c) => s + ramiHandCardPoints(c), 0);
    }
    events.push({
      type: "round_end",
      message: `Manche #${state.roundNumber} clôturée (limite de tours) : ${state.playerNames.map((nm, i) => `${nm}=${newScores[i]}`).join(" | ")}`,
    });
  }

  const maxScore = Math.max(...newScores);
  const minScore = Math.min(...newScores);
  const isOver = maxScore >= state.config.targetScore && newScores.filter((s) => s === minScore).length === 1;

  if (isOver) {
    const winIdx = newScores.indexOf(minScore);
    events.push({
      type: "game_over",
      message: `VICTOIRE RAMI : ${state.playerNames[winIdx]} gagne avec ${minScore} pts !`,
    });
    return {
      state: {
        ...state,
        phase: "game_over",
        hands: newHands,
        scores: newScores,
        history: [...state.history, ...events],
      },
      events,
    };
  }

  const rng = SeededRNG.fromState(state.rngState);
  const next = dealRamiRound(
    rng,
    (state.roundNumber) % n,
    state.config,
    newScores,
    state.roundNumber + 1,
    state.seed,
    state.playerNames,
    [...state.history, ...events],
  );
  return { state: next, events };
}

export const RamiEngine: GameEngine<RamiState, RamiAction, RamiConfig, RamiView> = {
  id: "rami",
  name: "Le Rami",
  category: "meld",
  description: "Rami français (2 à 4 joueurs, 108 cartes avec Jokers, pose 51 pts + tierce franche, complétions, Rami Sec)",
  minPlayers: 2,
  maxPlayers: 4,
  defaultConfig: {
    numPlayers: 4,
    initialMeldThreshold: 51,
    requirePureRunForOpening: true,
    targetScore: 300,
    maxTurnsPerRound: 160,
  },

  createInitialState(config?: Partial<RamiConfig>, seed = 42): RamiState {
    const fullConfig: RamiConfig = { ...this.defaultConfig, ...config };
    const names = fullConfig.playerNames ?? defaultPlayerNames(fullConfig.numPlayers);
    const rng = new SeededRNG(seed);
    return dealRamiRound(
      rng,
      0,
      fullConfig,
      Array(fullConfig.numPlayers).fill(0),
      1,
      seed,
      names,
      [{ type: "match_start", message: `Nouvelle partie de Rami à ${fullConfig.numPlayers} joueurs (fin à ${fullConfig.targetScore} pts) !` }],
    );
  },

  getCurrentPlayer(state: RamiState): number {
    return state.currentPlayer;
  },

  getLegalActions(state: RamiState, playerId = state.currentPlayer): RamiAction[] {
    if (state.phase === "game_over" || playerId !== state.currentPlayer) return [];

    if (state.phase === "draw") {
      const actions: RamiAction[] = [{ type: "draw_stock" }];
      if (state.discardPile.length > 0 && state.hasOpened[playerId]) {
        actions.push({ type: "draw_discard" });
      }
      return actions;
    }

    const hand = state.hands[playerId]!;
    const actions: RamiAction[] = [];

    if (!state.hasOpened[playerId]) {
      const openings = findValidOpeningOptions(
        hand,
        state.config.initialMeldThreshold,
        state.config.requirePureRunForOpening,
      );
      for (const opt of openings) {
        actions.push({ type: "open_melds", melds: opt.map((m) => m.map((c) => c.id)) });
      }
    } else {
      // Can play new melds
      const melds = findRamiMeldsInHand(hand).slice(0, 8);
      for (const m of melds) {
        actions.push({ type: "play_meld", cardIds: m.map((c) => c.id) });
      }
      // Can lay off single cards onto existing table melds
      for (const c of hand) {
        for (const tm of state.tableMelds) {
          if (validateRamiMeld([...tm.cards, c]).valid) {
            actions.push({ type: "layoff", cardId: c.id, meldId: tm.id });
          }
        }
      }
    }

    // Can discard any card in hand to end turn
    for (const c of hand) {
      actions.push({ type: "discard", cardId: c.id });
    }
    return actions;
  },

  applyAction(state: RamiState, action: RamiAction): TransitionResult<RamiState> {
    const p = state.currentPlayer;
    const pName = state.playerNames[p]!;
    const events: GameEvent[] = [];

    if (state.phase === "draw") {
      let stock = [...state.stock];
      let discardPile = [...state.discardPile];
      let rngState = state.rngState;

      if (action.type === "draw_stock") {
        if (stock.length === 0) {
          // Recycle discard pile except top card
          const top = discardPile.pop();
          const rng = SeededRNG.fromState(rngState);
          stock = rng.shuffle(discardPile);
          rngState = rng.getState();
          discardPile = top ? [top] : [];
        }
        if (stock.length === 0) {
          // Extremely rare: no cards left anywhere -> end round
          return finishRamiRound(state, null, false, state.hands, events);
        }
        const drawn = stock.pop()!;
        const newHands = state.hands.map((h, i) =>
          i === p ? sortStandardCards([...h, drawn]) : h,
        );
        events.push({ type: "draw", playerId: p, message: `${pName} pioche dans le talon.` });
        return {
          state: {
            ...state,
            phase: "play_or_discard",
            rngState,
            hands: newHands,
            stock,
            discardPile,
            history: [...state.history, ...events],
          },
          events,
        };
      }
      if (action.type === "draw_discard") {
        if (discardPile.length === 0) throw new Error("Empty discard pile");
        const drawn = discardPile.pop()!;
        const newHands = state.hands.map((h, i) =>
          i === p ? sortStandardCards([...h, drawn]) : h,
        );
        events.push({
          type: "draw",
          playerId: p,
          message: `${pName} prend ${formatCardAnsi(drawn)} de la défausse.`,
        });
        return {
          state: {
            ...state,
            phase: "play_or_discard",
            hands: newHands,
            discardPile,
            history: [...state.history, ...events],
          },
          events,
        };
      }
      throw new Error(`Invalid action ${action.type} in draw phase`);
    }

    // Play or discard phase
    if (action.type === "open_melds") {
      const hand = state.hands[p]!;
      const allIds = action.melds.flat();
      let totalPts = 0;
      let hasPureRun = false;
      const createdMelds: Meld[] = [];
      let nextMeldId = state.nextMeldId;

      for (const ids of action.melds) {
        const cards = ids.map((id) => {
          const found = hand.find((c) => c.id === id);
          if (!found) throw new Error(`Card ${id} not in hand`);
          return found;
        });
        const v = validateRamiMeld(cards);
        if (!v.valid) throw new Error("Invalid meld in open_melds");
        totalPts += v.points;
        if (v.type === "run" && v.isPure) hasPureRun = true;
        createdMelds.push({
          id: `M${nextMeldId++}`,
          type: v.type!,
          cards: v.orderedCards!,
          suit: v.suit,
          rank: v.rank,
        });
      }

      if (totalPts < state.config.initialMeldThreshold) {
        throw new Error(`Opening below threshold (${totalPts} < ${state.config.initialMeldThreshold})`);
      }
      if (state.config.requirePureRunForOpening && !hasPureRun) {
        throw new Error("Opening requires a pure run (tierce franche)");
      }

      const remaining = removeCardsByIds(hand, allIds);
      const newHands = state.hands.map((h, i) => (i === p ? remaining : h));
      const newOpened = state.hasOpened.map((v, i) => (i === p ? true : v));
      const isRamiSec = remaining.length <= 1;

      events.push({
        type: "open",
        playerId: p,
        message: `${pName} ouvre (${totalPts} pts) : ${createdMelds.map((m) => `[${formatHandAnsi(m.cards)}]`).join(" ")}`,
      });

      if (remaining.length === 0) {
        return finishRamiRound(
          { ...state, tableMelds: [...state.tableMelds, ...createdMelds], hasOpened: newOpened, nextMeldId },
          p,
          true,
          newHands,
          events,
        );
      }

      // If Rami Sec leaves 1 card to discard, mark opening as true; wait—if they discard that last card on this turn, we detect Rami Sec if remaining === 0 on open_melds!
      void isRamiSec;
      return {
        state: {
          ...state,
          hands: newHands,
          tableMelds: [...state.tableMelds, ...createdMelds],
          hasOpened: newOpened,
          nextMeldId,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    if (action.type === "play_meld") {
      if (!state.hasOpened[p]) throw new Error("Must open before playing melds");
      const hand = state.hands[p]!;
      const cards = action.cardIds.map((id) => {
        const found = hand.find((c) => c.id === id);
        if (!found) throw new Error(`Card ${id} not in hand`);
        return found;
      });
      const v = validateRamiMeld(cards);
      if (!v.valid) throw new Error("Invalid meld");

      const meld: Meld = {
        id: `M${state.nextMeldId}`,
        type: v.type!,
        cards: v.orderedCards!,
        suit: v.suit,
        rank: v.rank,
      };
      const remaining = removeCardsByIds(hand, action.cardIds);
      const newHands = state.hands.map((h, i) => (i === p ? remaining : h));
      events.push({
        type: "meld",
        playerId: p,
        message: `${pName} pose [${formatHandAnsi(meld.cards)}]`,
      });

      if (remaining.length === 0) {
        return finishRamiRound(
          { ...state, tableMelds: [...state.tableMelds, meld], nextMeldId: state.nextMeldId + 1 },
          p,
          false,
          newHands,
          events,
        );
      }
      return {
        state: {
          ...state,
          hands: newHands,
          tableMelds: [...state.tableMelds, meld],
          nextMeldId: state.nextMeldId + 1,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    if (action.type === "layoff") {
      if (!state.hasOpened[p]) throw new Error("Must open before laying off");
      const hand = state.hands[p]!;
      const card = hand.find((c) => c.id === action.cardId);
      if (!card) throw new Error(`Card ${action.cardId} not in hand`);
      const mIdx = state.tableMelds.findIndex((m) => m.id === action.meldId);
      if (mIdx === -1) throw new Error(`Meld ${action.meldId} not found`);
      const target = state.tableMelds[mIdx]!;
      const v = validateRamiMeld([...target.cards, card]);
      if (!v.valid) throw new Error("Cannot lay off card onto meld");

      const updatedMeld: Meld = { ...target, cards: v.orderedCards! };
      const newMelds = state.tableMelds.map((m, i) => (i === mIdx ? updatedMeld : m));
      const remaining = removeCardById(hand, card.id);
      const newHands = state.hands.map((h, i) => (i === p ? remaining : h));
      events.push({
        type: "layoff",
        playerId: p,
        message: `${pName} complète ${target.id} avec ${formatCardAnsi(card)}`,
      });

      if (remaining.length === 0) {
        return finishRamiRound({ ...state, tableMelds: newMelds }, p, false, newHands, events);
      }
      return {
        state: {
          ...state,
          hands: newHands,
          tableMelds: newMelds,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    if (action.type === "discard") {
      const hand = state.hands[p]!;
      const card = hand.find((c) => c.id === action.cardId);
      if (!card) throw new Error(`Card ${action.cardId} not in hand`);
      const remaining = removeCardById(hand, card.id);
      const newHands = state.hands.map((h, i) => (i === p ? remaining : h));
      const newDiscard = [...state.discardPile, card];
      events.push({
        type: "discard",
        playerId: p,
        message: `${pName} défausse ${formatCardAnsi(card)}`,
      });

      if (remaining.length === 0) {
        return finishRamiRound({ ...state, discardPile: newDiscard }, p, false, newHands, events);
      }

      const turns = state.turnsPlayedThisRound + 1;
      if (turns >= state.config.maxTurnsPerRound) {
        return finishRamiRound({ ...state, discardPile: newDiscard, turnsPlayedThisRound: turns }, null, false, newHands, events);
      }

      return {
        state: {
          ...state,
          phase: "draw",
          hands: newHands,
          discardPile: newDiscard,
          turnsPlayedThisRound: turns,
          currentPlayer: (p + 1) % state.config.numPlayers,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    throw new Error(`Unknown Rami action`);
  },

  getPlayerView(state: RamiState, playerId: number): RamiView {
    return {
      playerId,
      phase: state.phase,
      hand: state.hands[playerId]!,
      handSizes: state.hands.map((h) => h.length),
      stockCount: state.stock.length,
      topDiscard: state.discardPile[state.discardPile.length - 1] ?? null,
      tableMelds: state.tableMelds,
      hasOpened: state.hasOpened,
      currentPlayer: state.currentPlayer,
      scores: state.scores,
      roundNumber: state.roundNumber,
      config: state.config,
    };
  },

  isGameOver(state: RamiState): boolean {
    return state.phase === "game_over";
  },

  getScores(state: RamiState): GameScore[] {
    return state.playerNames.map((name, i) => ({
      playerId: i,
      name,
      score: state.scores[i]!,
    }));
  },

  getWinner(state: RamiState): WinnerInfo | null {
    if (state.phase !== "game_over") return null;
    const min = Math.min(...state.scores);
    const winners = state.scores.map((s, i) => ({ s, i })).filter((x) => x.s === min).map((x) => x.i);
    return {
      winners,
      reason: `${winners.map((i) => state.playerNames[i]).join(" & ")} gagne avec ${min} points`,
    };
  },

  formatAction(action: RamiAction, state?: RamiState): string {
    switch (action.type) {
      case "draw_stock": return "Piocher (talon)";
      case "draw_discard": return `Prendre défausse (${state?.discardPile.at(-1) ? formatCardAnsi(state.discardPile.at(-1)!) : ""})`;
      case "open_melds": return `Ouvrir (${action.melds.length} combinaison(s))`;
      case "play_meld": {
        if (state) {
          const cards = action.cardIds.map((id) => state.hands.flat().find((c) => c.id === id)).filter(Boolean) as PlayCard[];
          if (cards.length > 0) return `Poser [${formatHandAnsi(cards)}]`;
        }
        return `Poser combinaison (${action.cardIds.length} cartes)`;
      }
      case "layoff": {
        const c = state?.hands.flat().find((x) => x.id === action.cardId);
        return `Compléter ${action.meldId} avec ${c ? formatCardAnsi(c) : action.cardId}`;
      }
      case "discard": {
        const c = state?.hands.flat().find((x) => x.id === action.cardId);
        return `Défausser ${c ? formatCardAnsi(c) : action.cardId}`;
      }
    }
  },

  renderState(state: RamiState, viewerId: number | "spectator"): string {
    const lines: string[] = [];
    lines.push(`${ANSI.bold}${ANSI.brightGreen}═══ LE RAMI (${state.config.numPlayers}j) — Manche #${state.roundNumber} | Fin à ${state.config.targetScore} pts ═══${ANSI.reset}`);
    lines.push(`Scores : ${state.playerNames.map((n, i) => `${n}: ${state.scores[i]}${state.hasOpened[i] ? "✓" : ""}`).join("  |  ")}`);
    lines.push(`Talon: ${state.stock.length} | Défausse: ${state.discardPile.length > 0 ? formatCardAnsi(state.discardPile.at(-1)!) : "vide"}`);
    if (state.tableMelds.length > 0) {
      lines.push(`Table  : ${state.tableMelds.map((m) => `${m.id}[${formatHandAnsi(m.cards)}]`).join("  ")}`);
    }
    if (viewerId === "spectator") {
      for (let i = 0; i < state.config.numPlayers; i++) {
        const m = i === state.currentPlayer && state.phase !== "game_over" ? `${ANSI.brightYellow}▶${ANSI.reset}` : " ";
        lines.push(`${m} ${state.playerNames[i]!.padEnd(8)} (${String(state.hands[i]!.length).padStart(2)}): ${formatHandAnsi(state.hands[i]!)}`);
      }
    } else {
      lines.push(`Votre main (${state.playerNames[viewerId]}): ${formatHandAnsi(state.hands[viewerId]!)}`);
    }
    return lines.join("\n");
  },

  checkInvariants(state: RamiState): string[] {
    const errs: string[] = [];
    const seen = new Set<string>();
    const add = (c: PlayCard) => {
      if (seen.has(c.id)) errs.push(`Duplicate card ${c.id}`);
      seen.add(c.id);
    };
    state.hands.forEach((h) => h.forEach(add));
    state.stock.forEach(add);
    state.discardPile.forEach(add);
    state.tableMelds.forEach((m) => m.cards.forEach(add));
    if (seen.size !== 108) errs.push(`Expected 108 cards in Rami, got ${seen.size}`);
    return errs;
  },
};
