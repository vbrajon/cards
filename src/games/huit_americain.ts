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

export interface HuitAmericainConfig {
  readonly numPlayers: 2 | 3 | 4;
  readonly targetScore: number; // Game ends when someone reaches >= targetScore (lowest score wins!)
  readonly specialCards: {
    readonly eightChangesSuit: boolean; // 8: change suit & cancels draw attack
    readonly twoDrawsTwo: boolean;      // 2: +2 stackable
    readonly aceSkips: boolean;         // As: skips next player
    readonly jackReverses: boolean;     // Valet: reverses direction
    readonly tenPlaysAgain: boolean;    // 10: play again
  };
  readonly playerNames?: readonly string[];
}

export type HuitAmericainAction =
  | { readonly type: "play_card"; readonly cardId: string; readonly chosenSuit?: Suit }
  | { readonly type: "draw" };

export interface HuitAmericainState extends BaseGameState {
  readonly gameId: "8americain";
  readonly config: HuitAmericainConfig;
  readonly phase: "play" | "game_over";
  readonly currentPlayer: number;
  readonly direction: 1 | -1;
  readonly hands: readonly (readonly StandardCard[])[];
  readonly stock: readonly StandardCard[];
  readonly discardPile: readonly StandardCard[];
  readonly activeSuit: Suit;
  readonly pendingDrawCount: number; // Stacked +2 attacks
  readonly scores: readonly number[];
  readonly turnsInRound: number;
}

export interface HuitAmericainView {
  readonly playerId: number;
  readonly numPlayers: number;
  readonly phase: HuitAmericainState["phase"];
  readonly hand: readonly StandardCard[];
  readonly handSizes: readonly number[];
  readonly topCard: StandardCard;
  readonly activeSuit: Suit;
  readonly pendingDrawCount: number;
  readonly direction: 1 | -1;
  readonly stockCount: number;
  readonly currentPlayer: number;
  readonly scores: readonly number[];
  readonly targetScore: number;
  readonly roundNumber: number;
}

function huitCardPoints(card: StandardCard): number {
  if (card.rank === "8") return 50;
  if (card.rank === "A") return 20;
  if (card.rank === "J" || card.rank === "Q" || card.rank === "K") return 10;
  return parseInt(card.rank, 10);
}

function dealHuitRound(
  rng: SeededRNG,
  starter: number,
  config: HuitAmericainConfig,
  scores: readonly number[],
  roundNumber: number,
  seed: number,
  playerNames: readonly string[],
  history: readonly GameEvent[],
): HuitAmericainState {
  const n = config.numPlayers;
  const deck = rng.shuffle(createDeck52(0));
  const cardsPerPlayer = n === 2 ? 8 : 7;
  const hands: StandardCard[][] = Array.from({ length: n }, () => []);
  let idx = 0;
  for (let p = 0; p < n; p++) {
    for (let k = 0; k < cardsPerPlayer; k++) {
      hands[p]!.push(deck[idx++]!);
    }
  }
  const topCard = deck[idx++]!;
  const stock = deck.slice(idx);

  return {
    gameId: "8americain",
    seed,
    rngState: rng.getState(),
    playerNames,
    roundNumber,
    phase: "play",
    config,
    currentPlayer: starter,
    direction: 1,
    hands: hands.map((h) => sortStandardCards(h, RANKS_52) as StandardCard[]),
    stock,
    discardPile: [topCard],
    activeSuit: topCard.suit,
    pendingDrawCount: 0,
    scores,
    turnsInRound: 0,
    history,
  };
}

function canPlayCard(card: StandardCard, state: HuitAmericainState): boolean {
  const top = state.discardPile.at(-1)!;
  const sp = state.config.specialCards;

  if (state.pendingDrawCount > 0) {
    // Must defend with another 2 (stack) or an 8 (cancel attack!)
    if (sp.twoDrawsTwo && card.rank === "2") return true;
    if (sp.eightChangesSuit && card.rank === "8") return true;
    return false;
  }

  if (sp.eightChangesSuit && card.rank === "8") return true;
  return card.suit === state.activeSuit || card.rank === top.rank;
}

function drawFromStock(
  stock: StandardCard[],
  discardPile: StandardCard[],
  rngState: number,
  count: number,
): { drawn: StandardCard[]; stock: StandardCard[]; discardPile: StandardCard[]; rngState: number } {
  const drawn: StandardCard[] = [];
  let s = [...stock];
  let d = [...discardPile];
  let rs = rngState;

  for (let k = 0; k < count; k++) {
    if (s.length === 0) {
      if (d.length <= 1) break;
      const top = d.pop()!;
      const rng = SeededRNG.fromState(rs);
      s = rng.shuffle(d);
      rs = rng.getState();
      d = [top];
    }
    const c = s.pop();
    if (c) drawn.push(c);
  }
  return { drawn, stock: s, discardPile: d, rngState: rs };
}

export const HuitAmericainEngine: GameEngine<
  HuitAmericainState,
  HuitAmericainAction,
  HuitAmericainConfig,
  HuitAmericainView
> = {
  id: "8americain",
  name: "Le 8 Américain",
  category: "shedding",
  description: "8 Américain (2 à 4 joueurs, 8 change couleur & bloque attaque, 2 = +2 cumulable, As saute, Valet inverse, 10 rejoue)",
  minPlayers: 2,
  maxPlayers: 4,
  defaultConfig: {
    numPlayers: 4,
    targetScore: 100,
    specialCards: {
      eightChangesSuit: true,
      twoDrawsTwo: true,
      aceSkips: true,
      jackReverses: true,
      tenPlaysAgain: true,
    },
  },

  createInitialState(config?: Partial<HuitAmericainConfig>, seed = 42): HuitAmericainState {
    const fullConfig: HuitAmericainConfig = {
      ...this.defaultConfig,
      ...config,
      specialCards: { ...this.defaultConfig.specialCards, ...config?.specialCards },
    };
    const names = fullConfig.playerNames ?? defaultPlayerNames(fullConfig.numPlayers);
    const rng = new SeededRNG(seed);
    return dealHuitRound(
      rng,
      0,
      fullConfig,
      Array(fullConfig.numPlayers).fill(0),
      1,
      seed,
      names,
      [{ type: "match_start", message: `Nouvelle partie de 8 Américain (${fullConfig.numPlayers}j, fin à ${fullConfig.targetScore} pts) !` }],
    );
  },

  getCurrentPlayer(state: HuitAmericainState): number {
    return state.currentPlayer;
  },

  getLegalActions(state: HuitAmericainState, playerId = state.currentPlayer): HuitAmericainAction[] {
    if (state.phase === "game_over" || playerId !== state.currentPlayer) return [];
    const hand = state.hands[playerId]!;
    const actions: HuitAmericainAction[] = [];

    for (const c of hand) {
      if (canPlayCard(c, state)) {
        if (state.config.specialCards.eightChangesSuit && c.rank === "8") {
          for (const suit of STANDARD_SUITS) {
            actions.push({ type: "play_card", cardId: c.id, chosenSuit: suit });
          }
        } else {
          actions.push({ type: "play_card", cardId: c.id });
        }
      }
    }

    // Can always draw (mandatory if no playable card, or to accept pendingDrawCount)
    actions.push({ type: "draw" });
    return actions;
  },

  applyAction(state: HuitAmericainState, action: HuitAmericainAction): TransitionResult<HuitAmericainState> {
    const n = state.config.numPlayers;
    const p = state.currentPlayer;
    const pName = state.playerNames[p]!;
    const events: GameEvent[] = [];

    if (action.type === "draw") {
      const count = state.pendingDrawCount > 0 ? state.pendingDrawCount : 1;
      const res = drawFromStock([...state.stock], [...state.discardPile], state.rngState, count);
      const newHands = state.hands.map((h, i) =>
        i === p ? (sortStandardCards([...h, ...res.drawn], RANKS_52) as StandardCard[]) : h,
      );
      events.push({
        type: "draw",
        playerId: p,
        message: `${pName} pioche ${res.drawn.length} carte(s).`,
      });
      const nextPlayer = (p + state.direction + n) % n;
      const turns = state.turnsInRound + 1;
      if (turns > 250) {
        // Guard against deadlocked empty stock
        const newScores = state.scores.map(
          (s, i) => s + newHands[i]!.reduce((acc, c) => acc + huitCardPoints(c), 0),
        );
        const rng = SeededRNG.fromState(res.rngState);
        const next = dealHuitRound(rng, (state.roundNumber) % n, state.config, newScores, state.roundNumber + 1, state.seed, state.playerNames, [...state.history, ...events]);
        return { state: next, events };
      }
      return {
        state: {
          ...state,
          rngState: res.rngState,
          hands: newHands,
          stock: res.stock,
          discardPile: res.discardPile,
          pendingDrawCount: 0,
          currentPlayer: nextPlayer,
          turnsInRound: turns,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    // Play card
    const hand = state.hands[p]!;
    const card = hand.find((c) => c.id === action.cardId);
    if (!card || !canPlayCard(card, state)) {
      throw new Error(`Illegal play ${action.cardId}`);
    }

    const remaining = removeCardById(hand, card.id);
    const newHands = state.hands.map((h, i) => (i === p ? remaining : h));
    const newDiscard = [...state.discardPile, card];
    const sp = state.config.specialCards;

    let direction = state.direction;
    let activeSuit = card.suit;
    let pendingDrawCount = state.pendingDrawCount;
    let step = 1;

    if (sp.eightChangesSuit && card.rank === "8") {
      activeSuit = action.chosenSuit ?? card.suit;
      if (pendingDrawCount > 0) {
        events.push({ type: "cancel", playerId: p, message: `${pName} contre l'attaque avec un 8 !` });
        pendingDrawCount = 0;
      }
      events.push({
        type: "play",
        playerId: p,
        message: `${pName} joue ${formatCardAnsi(card)} et demande ${suitFrenchName(activeSuit)} ${suitSymbol(activeSuit)} !`,
      });
    } else {
      events.push({ type: "play", playerId: p, message: `${pName} joue ${formatCardAnsi(card)}` });
      if (sp.twoDrawsTwo && card.rank === "2") {
        pendingDrawCount += 2;
        events.push({ type: "attack", message: `Attaque +${pendingDrawCount} cartes !` });
      } else if (sp.aceSkips && card.rank === "A") {
        step = 2;
        events.push({ type: "skip", message: "Tour suivant sauté !" });
      } else if (sp.jackReverses && card.rank === "J") {
        if (n === 2) {
          step = 2; // In 2-player, reverse acts as skip
        } else {
          direction = (direction * -1) as 1 | -1;
        }
        events.push({ type: "reverse", message: "Changement de sens !" });
      } else if (sp.tenPlaysAgain && card.rank === "10" && remaining.length > 0) {
        step = 0;
        events.push({ type: "replay", message: `${pName} rejoue (10) !` });
      }
    }

    if (remaining.length === 1) {
      events.push({ type: "last_card", playerId: p, message: `${pName} annonce : CARTE !` });
    }

    // Round end if player emptied hand!
    if (remaining.length === 0) {
      const gained = newHands.map((h) => h.reduce((s, c) => s + huitCardPoints(c), 0));
      const newScores = state.scores.map((s, i) => s + gained[i]!);
      events.push({
        type: "round_end",
        playerId: p,
        message: `${pName} remporte la manche #${state.roundNumber} ! Scores : ${state.playerNames.map((nm, i) => `${nm}=${newScores[i]}`).join(" | ")}`,
      });

      const maxScore = Math.max(...newScores);
      const minScore = Math.min(...newScores);
      const isOver = maxScore >= state.config.targetScore && newScores.filter((s) => s === minScore).length === 1;

      if (isOver) {
        const winIdx = newScores.indexOf(minScore);
        events.push({
          type: "game_over",
          message: `VICTOIRE 8 AMÉRICAIN : ${state.playerNames[winIdx]} gagne avec ${minScore} pts !`,
        });
        return {
          state: {
            ...state,
            phase: "game_over",
            hands: newHands,
            discardPile: newDiscard,
            activeSuit,
            pendingDrawCount: 0,
            scores: newScores,
            history: [...state.history, ...events],
          },
          events,
        };
      }

      const rng = SeededRNG.fromState(state.rngState);
      const next = dealHuitRound(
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

    const nextPlayer = (p + direction * step + n * 2) % n;
    return {
      state: {
        ...state,
        hands: newHands,
        discardPile: newDiscard,
        direction,
        activeSuit,
        pendingDrawCount,
        currentPlayer: nextPlayer,
        turnsInRound: state.turnsInRound + 1,
        history: [...state.history, ...events],
      },
      events,
    };
  },

  getPlayerView(state: HuitAmericainState, playerId: number): HuitAmericainView {
    return {
      playerId,
      numPlayers: state.config.numPlayers,
      phase: state.phase,
      hand: state.hands[playerId]!,
      handSizes: state.hands.map((h) => h.length),
      topCard: state.discardPile.at(-1)!,
      activeSuit: state.activeSuit,
      pendingDrawCount: state.pendingDrawCount,
      direction: state.direction,
      stockCount: state.stock.length,
      currentPlayer: state.currentPlayer,
      scores: state.scores,
      targetScore: state.config.targetScore,
      roundNumber: state.roundNumber,
    };
  },

  isGameOver(state: HuitAmericainState): boolean {
    return state.phase === "game_over";
  },

  getScores(state: HuitAmericainState): GameScore[] {
    return state.playerNames.map((name, i) => ({
      playerId: i,
      name,
      score: state.scores[i]!,
    }));
  },

  getWinner(state: HuitAmericainState): WinnerInfo | null {
    if (state.phase !== "game_over") return null;
    const min = Math.min(...state.scores);
    const winners = state.scores.map((s, i) => ({ s, i })).filter((x) => x.s === min).map((x) => x.i);
    return {
      winners,
      reason: `${winners.map((i) => state.playerNames[i]).join(" & ")} gagne avec ${min} points`,
    };
  },

  formatAction(action: HuitAmericainAction, state?: HuitAmericainState): string {
    if (action.type === "draw") {
      return state && state.pendingDrawCount > 0
        ? `Piocher ${state.pendingDrawCount} cartes (subir l'attaque)`
        : "Piocher 1 carte";
    }
    const c = state?.hands.flat().find((x) => x.id === action.cardId);
    const label = c ? formatCardAnsi(c) : action.cardId;
    return action.chosenSuit
      ? `Jouer ${label} -> ${suitFrenchName(action.chosenSuit)} ${suitSymbol(action.chosenSuit)}`
      : `Jouer ${label}`;
  },

  renderState(state: HuitAmericainState, viewerId: number | "spectator"): string {
    const lines: string[] = [];
    lines.push(`${ANSI.bold}${ANSI.brightMagenta}═══ LE 8 AMÉRICAIN (${state.config.numPlayers}j) — Manche #${state.roundNumber} | Fin à ${state.config.targetScore} pts ═══${ANSI.reset}`);
    lines.push(`Scores : ${state.playerNames.map((n, i) => `${n}: ${state.scores[i]}`).join("  |  ")}`);
    lines.push(`Défausse: ${formatCardAnsi(state.discardPile.at(-1)!)} | Couleur: ${suitFrenchName(state.activeSuit)} ${suitSymbol(state.activeSuit)} | Talon: ${state.stock.length}${state.pendingDrawCount > 0 ? ` | Attaque: +${state.pendingDrawCount}` : ""}`);
    if (viewerId === "spectator") {
      for (let i = 0; i < state.config.numPlayers; i++) {
        const m = i === state.currentPlayer && state.phase !== "game_over" ? `${ANSI.brightYellow}▶${ANSI.reset}` : " ";
        lines.push(`${m} ${state.playerNames[i]!.padEnd(8)} (${state.hands[i]!.length}): ${formatHandAnsi(state.hands[i]!)}`);
      }
    } else {
      lines.push(`Votre main (${state.playerNames[viewerId]}): ${formatHandAnsi(state.hands[viewerId]!)}`);
    }
    return lines.join("\n");
  },

  checkInvariants(state: HuitAmericainState): string[] {
    const errs: string[] = [];
    const seen = new Set<string>();
    const add = (c: StandardCard) => { if (seen.has(c.id)) errs.push(`Dup ${c.id}`); seen.add(c.id); };
    state.hands.forEach((h) => h.forEach(add));
    state.stock.forEach(add);
    state.discardPile.forEach(add);
    if (seen.size !== 52) errs.push(`Expected 52 cards in 8 Américain, got ${seen.size}`);
    return errs;
  },
};
