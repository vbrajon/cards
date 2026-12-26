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
import { SeededRNG } from "../core/rng";
import { evaluateStandardTrickWinner, type TrickPlay } from "../core/trick";

export type PassDirection = "left" | "right" | "across" | "none";

export interface DameDePiqueConfig {
  readonly targetScore: number; // Game ends when someone reaches >= targetScore (lowest score wins!)
  readonly jackOfDiamondsBonus: boolean; // Variante Valet de Carreau = -10 pts
  readonly passMode: "cyclic" | "always_left" | "none";
  readonly playerNames?: readonly string[];
}

export type DameDePiqueAction =
  | { readonly type: "pass_card"; readonly cardId: string }
  | { readonly type: "play_card"; readonly cardId: string };

export interface DameDePiqueState extends BaseGameState {
  readonly gameId: "damedepique";
  readonly config: DameDePiqueConfig;
  readonly phase: "pass" | "play" | "game_over";
  readonly passDirection: PassDirection;
  readonly currentPlayer: number;
  readonly hands: readonly (readonly StandardCard[])[];
  readonly pendingPasses: readonly (readonly StandardCard[])[]; // 3 cards per player
  readonly heartsBroken: boolean;
  readonly tricksPlayed: number;
  readonly currentTrick: readonly TrickPlay<StandardCard>[];
  readonly lastTrick: readonly TrickPlay<StandardCard>[] | null;
  readonly roundPenaltyCards: readonly (readonly StandardCard[])[];
  readonly scores: readonly number[];
}

export interface DameDePiqueView {
  readonly playerId: number;
  readonly phase: DameDePiqueState["phase"];
  readonly passDirection: PassDirection;
  readonly hand: readonly StandardCard[];
  readonly handSizes: readonly number[];
  readonly pendingPassCount: number;
  readonly currentPlayer: number;
  readonly heartsBroken: boolean;
  readonly tricksPlayed: number;
  readonly currentTrick: readonly TrickPlay<StandardCard>[];
  readonly roundPoints: readonly number[];
  readonly scores: readonly number[];
  readonly targetScore: number;
  readonly roundNumber: number;
}

function getPassDirection(roundNumber: number, mode: DameDePiqueConfig["passMode"]): PassDirection {
  if (mode === "none") return "none";
  if (mode === "always_left") return "left";
  const dirs: PassDirection[] = ["left", "right", "across", "none"];
  return dirs[(roundNumber - 1) % 4]!;
}

function cardPenaltyPoints(card: StandardCard, jackBonus: boolean): number {
  if (card.suit === "hearts") return 1;
  if (card.suit === "spades" && card.rank === "Q") return 13;
  if (jackBonus && card.suit === "diamonds" && card.rank === "J") return -10;
  return 0;
}

function isPenaltyCard(card: StandardCard): boolean {
  return card.suit === "hearts" || (card.suit === "spades" && card.rank === "Q");
}

function findTwoOfClubsOwner(hands: readonly (readonly StandardCard[])[]): number {
  for (let i = 0; i < hands.length; i++) {
    if (hands[i]!.some((c) => c.suit === "clubs" && c.rank === "2")) return i;
  }
  return 0;
}

function dealDameDePiqueRound(
  rng: SeededRNG,
  config: DameDePiqueConfig,
  scores: readonly number[],
  roundNumber: number,
  seed: number,
  playerNames: readonly string[],
  history: readonly GameEvent[],
): DameDePiqueState {
  const deck = rng.shuffle(createDeck52(0));
  const hands: StandardCard[][] = [[], [], [], []];
  for (let i = 0; i < 52; i++) {
    hands[i % 4]!.push(deck[i]!);
  }
  const sorted = hands.map((h) => sortStandardCards(h, RANKS_52) as StandardCard[]);
  const passDirection = getPassDirection(roundNumber, config.passMode);
  const startPlayer = passDirection === "none" ? findTwoOfClubsOwner(sorted) : 0;

  return {
    gameId: "damedepique",
    seed,
    rngState: rng.getState(),
    playerNames,
    roundNumber,
    phase: passDirection === "none" ? "play" : "pass",
    config,
    passDirection,
    currentPlayer: startPlayer,
    hands: sorted,
    pendingPasses: [[], [], [], []],
    heartsBroken: false,
    tricksPlayed: 0,
    currentTrick: [],
    lastTrick: null,
    roundPenaltyCards: [[], [], [], []],
    scores,
    history,
  };
}

export function getDameDePiqueLegalPlayCards(
  hand: readonly StandardCard[],
  trick: readonly TrickPlay<StandardCard>[],
  tricksPlayed: number,
  heartsBroken: boolean,
): StandardCard[] {
  // Trick 0 lead: MUST play 2 of clubs
  if (tricksPlayed === 0 && trick.length === 0) {
    const twoClubs = hand.find((c) => c.suit === "clubs" && c.rank === "2");
    if (twoClubs) return [twoClubs];
  }

  if (trick.length === 0) {
    if (!heartsBroken) {
      const nonHearts = hand.filter((c) => c.suit !== "hearts");
      if (nonHearts.length > 0) return nonHearts;
    }
    return [...hand];
  }

  const ledSuit = trick[0]!.card.suit;
  const sameSuit = hand.filter((c) => c.suit === ledSuit);
  if (sameSuit.length > 0) return sameSuit;

  // Trick 0: cannot dump hearts or Queen of Spades unless hand is exclusively penalty cards
  if (tricksPlayed === 0) {
    const safe = hand.filter((c) => !isPenaltyCard(c));
    if (safe.length > 0) return safe;
  }

  return [...hand];
}

export const DameDePiqueEngine: GameEngine<
  DameDePiqueState,
  DameDePiqueAction,
  DameDePiqueConfig,
  DameDePiqueView
> = {
  id: "damedepique",
  name: "La Dame de Pique",
  category: "trick",
  description: "Dame de Pique / Hearts (échange 3 cartes cyclique, 2♣ entame, Cœurs brisés, Chelem, Valet de Carreau)",
  minPlayers: 4,
  maxPlayers: 4,
  defaultConfig: {
    targetScore: 100,
    jackOfDiamondsBonus: false,
    passMode: "cyclic",
  },

  createInitialState(config?: Partial<DameDePiqueConfig>, seed = 42): DameDePiqueState {
    const fullConfig: DameDePiqueConfig = { ...this.defaultConfig, ...config };
    const names = fullConfig.playerNames ?? defaultPlayerNames(4);
    const rng = new SeededRNG(seed);
    return dealDameDePiqueRound(rng, fullConfig, [0, 0, 0, 0], 1, seed, names, [
      { type: "match_start", message: `Nouvelle partie de Dame de Pique (fin à ${fullConfig.targetScore} pts) !` },
    ]);
  },

  getCurrentPlayer(state: DameDePiqueState): number {
    return state.currentPlayer;
  },

  getLegalActions(state: DameDePiqueState, playerId = state.currentPlayer): DameDePiqueAction[] {
    if (state.phase === "game_over" || playerId !== state.currentPlayer) return [];
    const hand = state.hands[playerId]!;
    if (state.phase === "pass") {
      return hand.map((c) => ({ type: "pass_card", cardId: c.id }));
    }
    const legal = getDameDePiqueLegalPlayCards(
      hand,
      state.currentTrick,
      state.tricksPlayed,
      state.heartsBroken,
    );
    return legal.map((c) => ({ type: "play_card", cardId: c.id }));
  },

  applyAction(state: DameDePiqueState, action: DameDePiqueAction): TransitionResult<DameDePiqueState> {
    const p = state.currentPlayer;
    const pName = state.playerNames[p]!;
    const events: GameEvent[] = [];

    if (state.phase === "pass") {
      if (action.type !== "pass_card") throw new Error("Expected pass_card");
      const hand = state.hands[p]!;
      const card = hand.find((c) => c.id === action.cardId);
      if (!card) throw new Error(`Card ${action.cardId} not in hand`);

      const newHands = state.hands.map((h, i) => (i === p ? removeCardById(h, card.id) : [...h]));
      const newPending = state.pendingPasses.map((arr, i) => (i === p ? [...arr, card] : [...arr]));

      if (newPending[p]!.length < 3) {
        return {
          state: { ...state, hands: newHands, pendingPasses: newPending },
          events,
        };
      }

      if (p < 3) {
        return {
          state: { ...state, hands: newHands, pendingPasses: newPending, currentPlayer: p + 1 },
          events,
        };
      }

      // All 4 players selected 3 cards: distribute according to direction!
      const offset = state.passDirection === "left" ? 1 : state.passDirection === "right" ? 3 : 2;
      const finalHands = newHands.map((h, i) => {
        const sender = (i - offset + 4) % 4;
        return sortStandardCards([...h, ...newPending[sender]!], RANKS_52) as StandardCard[];
      });
      const starter = findTwoOfClubsOwner(finalHands);
      const dirFr = state.passDirection === "left" ? "à gauche" : state.passDirection === "right" ? "à droite" : "en face";
      events.push({
        type: "exchange",
        message: `Échange de 3 cartes (${dirFr}) terminé ! ${state.playerNames[starter]} possède le 2♣ et entame.`,
      });

      return {
        state: {
          ...state,
          phase: "play",
          hands: finalHands,
          pendingPasses: [[], [], [], []],
          currentPlayer: starter,
          history: [...state.history, ...events],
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
    let heartsBroken = state.heartsBroken;
    if (!heartsBroken && card.suit === "hearts") {
      heartsBroken = true;
      events.push({ type: "hearts_broken", message: "Les Cœurs sont brisés !" });
    }
    events.push({ type: "play", playerId: p, message: `${pName} joue ${formatCardAnsi(card)}` });

    if (newTrick.length < 4) {
      return {
        state: {
          ...state,
          hands: newHands,
          currentTrick: newTrick,
          heartsBroken,
          currentPlayer: (p + 1) % 4,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    const winnerPlay = evaluateStandardTrickWinner(newTrick, {
      trumpSuit: null,
      mode: "no_trump",
      trumpOrder: RANKS_52,
      plainOrder: RANKS_52,
    });
    const w = winnerPlay.playerId;
    const penaltyCards = newTrick
      .map((tp) => tp.card)
      .filter((c) => cardPenaltyPoints(c, state.config.jackOfDiamondsBonus) !== 0);
    const newPenalty = state.roundPenaltyCards.map((arr, i) =>
      i === w ? [...arr, ...penaltyCards] : arr,
    );
    const tricksPlayed = state.tricksPlayed + 1;

    events.push({
      type: "trick_won",
      playerId: w,
      message: `${state.playerNames[w]} ramasse le pli #${tricksPlayed}${penaltyCards.length > 0 ? ` (${formatHandAnsi(penaltyCards)})` : ""}`,
    });

    if (tricksPlayed < 13) {
      return {
        state: {
          ...state,
          hands: newHands,
          currentTrick: [],
          lastTrick: newTrick,
          heartsBroken,
          tricksPlayed,
          roundPenaltyCards: newPenalty,
          currentPlayer: w,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    // End of round: check Shoot the Moon (Chelem: all 13 hearts + Q♠ = 26 base penalty points!)
    const rawPenalty = newPenalty.map((cards) =>
      cards.reduce((s, c) => s + (isPenaltyCard(c) ? cardPenaltyPoints(c, false) : 0), 0),
    );
    const moonShooter = rawPenalty.findIndex((pts) => pts === 26);

    const roundGained = [0, 0, 0, 0];
    if (moonShooter >= 0) {
      for (let i = 0; i < 4; i++) {
        roundGained[i] = i === moonShooter ? 0 : 26;
      }
      events.push({
        type: "chelem",
        playerId: moonShooter,
        message: `CHELEM ! ${state.playerNames[moonShooter]} ramasse tous les points -> +26 aux 3 adversaires !`,
      });
    } else {
      for (let i = 0; i < 4; i++) {
        roundGained[i] = newPenalty[i]!.reduce(
          (s, c) => s + cardPenaltyPoints(c, state.config.jackOfDiamondsBonus),
          0,
        );
      }
    }

    const newScores = state.scores.map((s, i) => s + roundGained[i]!);
    events.push({
      type: "round_end",
      message: `Fin manche #${state.roundNumber} : ${state.playerNames.map((n, i) => `${n} +${roundGained[i]} (${newScores[i]})`).join(" | ")}`,
    });

    const maxScore = Math.max(...newScores);
    const minScore = Math.min(...newScores);
    const minCount = newScores.filter((s) => s === minScore).length;
    const isOver = maxScore >= state.config.targetScore && minCount === 1;

    if (isOver) {
      const winnerIdx = newScores.indexOf(minScore);
      events.push({
        type: "game_over",
        message: `VICTOIRE Dame de Pique : ${state.playerNames[winnerIdx]} gagne avec ${minScore} pts !`,
      });
      return {
        state: {
          ...state,
          phase: "game_over",
          hands: newHands,
          currentTrick: [],
          lastTrick: newTrick,
          heartsBroken,
          tricksPlayed,
          roundPenaltyCards: newPenalty,
          scores: newScores,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    const rng = SeededRNG.fromState(state.rngState);
    const next = dealDameDePiqueRound(
      rng,
      state.config,
      newScores,
      state.roundNumber + 1,
      state.seed,
      state.playerNames,
      [...state.history, ...events],
    );
    return { state: next, events };
  },

  getPlayerView(state: DameDePiqueState, playerId: number): DameDePiqueView {
    return {
      playerId,
      phase: state.phase,
      passDirection: state.passDirection,
      hand: state.hands[playerId]!,
      handSizes: state.hands.map((h) => h.length),
      pendingPassCount: state.pendingPasses[playerId]!.length,
      currentPlayer: state.currentPlayer,
      heartsBroken: state.heartsBroken,
      tricksPlayed: state.tricksPlayed,
      currentTrick: state.currentTrick,
      roundPoints: state.roundPenaltyCards.map((cards) =>
        cards.reduce((s, c) => s + cardPenaltyPoints(c, state.config.jackOfDiamondsBonus), 0),
      ),
      scores: state.scores,
      targetScore: state.config.targetScore,
      roundNumber: state.roundNumber,
    };
  },

  isGameOver(state: DameDePiqueState): boolean {
    return state.phase === "game_over";
  },

  getScores(state: DameDePiqueState): GameScore[] {
    return state.playerNames.map((name, i) => ({
      playerId: i,
      name,
      score: state.scores[i]!,
    }));
  },

  getWinner(state: DameDePiqueState): WinnerInfo | null {
    if (state.phase !== "game_over") return null;
    const minScore = Math.min(...state.scores);
    const winners = state.scores
      .map((s, i) => ({ s, i }))
      .filter((x) => x.s === minScore)
      .map((x) => x.i);
    return {
      winners,
      reason: `${winners.map((i) => state.playerNames[i]).join(" & ")} gagne avec seulement ${minScore} points`,
    };
  },

  formatAction(action: DameDePiqueAction, state?: DameDePiqueState): string {
    const c = state?.hands.flat().find((x) => x.id === action.cardId);
    const label = c ? formatCardAnsi(c) : action.cardId;
    return action.type === "pass_card" ? `Donner ${label}` : `Jouer ${label}`;
  },

  renderState(state: DameDePiqueState, viewerId: number | "spectator"): string {
    const lines: string[] = [];
    lines.push(`${ANSI.bold}${ANSI.brightRed}═══ LA DAME DE PIQUE — Manche #${state.roundNumber} | Fin à ${state.config.targetScore} pts ═══${ANSI.reset}`);
    lines.push(`Scores : ${state.playerNames.map((n, i) => `${n}: ${state.scores[i]}`).join("  |  ")} | Cœurs brisés: ${state.heartsBroken ? "Oui" : "Non"}`);
    if (state.currentTrick.length > 0) {
      lines.push(`Table  : ${state.currentTrick.map((t) => `${state.playerNames[t.playerId]}:${formatCardAnsi(t.card)}`).join("  ")}`);
    }
    if (viewerId === "spectator") {
      for (let i = 0; i < 4; i++) {
        const m = i === state.currentPlayer && state.phase !== "game_over" ? `${ANSI.brightYellow}▶${ANSI.reset}` : " ";
        lines.push(`${m} ${state.playerNames[i]!.padEnd(6)} (${String(state.hands[i]!.length).padStart(2)}): ${formatHandAnsi(state.hands[i]!)}`);
      }
    } else {
      lines.push(`Votre main (${state.playerNames[viewerId]}): ${formatHandAnsi(state.hands[viewerId]!)}`);
    }
    return lines.join("\n");
  },

  checkInvariants(state: DameDePiqueState): string[] {
    const errs: string[] = [];
    const seen = new Set<string>();
    const add = (c: StandardCard) => {
      if (seen.has(c.id)) errs.push(`Dup ${c.id}`);
      seen.add(c.id);
    };
    state.hands.forEach((h) => h.forEach(add));
    state.pendingPasses.forEach((h) => h.forEach(add));
    state.currentTrick.forEach((tp) => add(tp.card));
    const expected = 52 - state.tricksPlayed * 4;
    if (seen.size !== expected) errs.push(`Expected ${expected} active cards, got ${seen.size}`);
    return errs;
  },
};
