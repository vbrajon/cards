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

export interface SpadesConfig {
  readonly targetScore: number; // 500 classic
  readonly playerNames?: readonly string[];
}

export type SpadesAction =
  | { readonly type: "bid"; readonly tricks: number } // 0 = Nil!
  | { readonly type: "play_card"; readonly cardId: string };

export interface SpadesState extends BaseGameState {
  readonly gameId: "spades";
  readonly config: SpadesConfig;
  readonly phase: "bidding" | "play" | "game_over";
  readonly dealer: number;
  readonly currentPlayer: number;
  readonly hands: readonly (readonly StandardCard[])[];
  readonly bids: readonly (number | null)[];
  readonly tricksByPlayer: readonly [number, number, number, number];
  readonly spadesBroken: boolean;
  readonly tricksPlayed: number;
  readonly currentTrick: readonly TrickPlay<StandardCard>[];
  readonly teamScores: readonly [number, number];
  readonly teamBags: readonly [number, number];
}

export interface SpadesView {
  readonly playerId: number;
  readonly phase: SpadesState["phase"];
  readonly hand: readonly StandardCard[];
  readonly handSizes: readonly number[];
  readonly bids: readonly (number | null)[];
  readonly tricksByPlayer: readonly [number, number, number, number];
  readonly spadesBroken: boolean;
  readonly currentTrick: readonly TrickPlay<StandardCard>[];
  readonly teamScores: readonly [number, number];
  readonly teamBags: readonly [number, number];
  readonly targetScore: number;
  readonly roundNumber: number;
}

function dealSpadesRound(
  rng: SeededRNG,
  dealer: number,
  config: SpadesConfig,
  teamScores: readonly [number, number],
  teamBags: readonly [number, number],
  roundNumber: number,
  seed: number,
  playerNames: readonly string[],
  history: readonly GameEvent[],
): SpadesState {
  const deck = rng.shuffle(createDeck52(0));
  const hands: StandardCard[][] = [[], [], [], []];
  for (let i = 0; i < 52; i++) hands[(dealer + 1 + i) % 4]!.push(deck[i]!);
  return {
    gameId: "spades",
    seed,
    rngState: rng.getState(),
    playerNames,
    roundNumber,
    phase: "bidding",
    config,
    dealer,
    currentPlayer: (dealer + 1) % 4,
    hands: hands.map((h) => sortStandardCards(h, RANKS_52, "spades") as StandardCard[]),
    bids: [null, null, null, null],
    tricksByPlayer: [0, 0, 0, 0],
    spadesBroken: false,
    tricksPlayed: 0,
    currentTrick: [],
    teamScores,
    teamBags,
    history,
  };
}

export const SpadesEngine: GameEngine<SpadesState, SpadesAction, SpadesConfig, SpadesView> = {
  id: "spades",
  name: "Spades (Atout Pique)",
  category: "trick",
  description: "Spades en équipes (52 cartes, Pique toujours atout brisé, enchères 0/Nil à 13, sacs de sable, 500 pts)",
  minPlayers: 4,
  maxPlayers: 4,
  defaultConfig: { targetScore: 500 },

  createInitialState(config?: Partial<SpadesConfig>, seed = 42): SpadesState {
    const full: SpadesConfig = { ...this.defaultConfig, ...config };
    const names = full.playerNames ?? defaultPlayerNames(4);
    const rng = new SeededRNG(seed);
    return dealSpadesRound(rng, rng.int(4), full, [0, 0], [0, 0], 1, seed, names, [
      { type: "match_start", message: `Nouvelle partie de Spades en ${full.targetScore} points !` },
    ]);
  },

  getCurrentPlayer(state: SpadesState): number {
    return state.currentPlayer;
  },

  getLegalActions(state: SpadesState, playerId = state.currentPlayer): SpadesAction[] {
    if (state.phase === "game_over" || playerId !== state.currentPlayer) return [];
    if (state.phase === "bidding") {
      return Array.from({ length: 14 }, (_, tricks) => ({ type: "bid", tricks }));
    }
    const hand = state.hands[playerId]!;
    if (state.currentTrick.length === 0) {
      if (!state.spadesBroken) {
        const nonSpades = hand.filter((c) => c.suit !== "spades");
        if (nonSpades.length > 0) return nonSpades.map((c) => ({ type: "play_card", cardId: c.id }));
      }
      return hand.map((c) => ({ type: "play_card", cardId: c.id }));
    }
    const ledSuit = state.currentTrick[0]!.card.suit;
    const same = hand.filter((c) => c.suit === ledSuit);
    const legal = same.length > 0 ? same : hand;
    return legal.map((c) => ({ type: "play_card", cardId: c.id }));
  },

  applyAction(state: SpadesState, action: SpadesAction): TransitionResult<SpadesState> {
    const p = state.currentPlayer;
    const pName = state.playerNames[p]!;
    const events: GameEvent[] = [];

    if (state.phase === "bidding") {
      if (action.type !== "bid") throw new Error("Expected bid");
      const bids = state.bids.map((b, i) => (i === p ? action.tricks : b));
      events.push({
        type: "bid",
        playerId: p,
        message: `${pName} annonce ${action.tricks === 0 ? "NIL (0)" : `${action.tricks} pli(s)`}`,
      });
      const allBid = bids.every((b) => b !== null);
      return {
        state: {
          ...state,
          phase: allBid ? "play" : "bidding",
          bids,
          currentPlayer: allBid ? (state.dealer + 1) % 4 : (p + 1) % 4,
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
    const spadesBroken = state.spadesBroken || card.suit === "spades";
    events.push({ type: "play", playerId: p, message: `${pName} joue ${formatCardAnsi(card)}` });

    if (newTrick.length < 4) {
      return {
        state: {
          ...state,
          hands: newHands,
          currentTrick: newTrick,
          spadesBroken,
          currentPlayer: (p + 1) % 4,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    const win = evaluateStandardTrickWinner(newTrick, {
      trumpSuit: "spades",
      mode: "normal",
      trumpOrder: RANKS_52,
      plainOrder: RANKS_52,
    });
    const tricksByPlayer: [number, number, number, number] = [
      state.tricksByPlayer[0] + (win.playerId === 0 ? 1 : 0),
      state.tricksByPlayer[1] + (win.playerId === 1 ? 1 : 0),
      state.tricksByPlayer[2] + (win.playerId === 2 ? 1 : 0),
      state.tricksByPlayer[3] + (win.playerId === 3 ? 1 : 0),
    ];
    const tricksPlayed = state.tricksPlayed + 1;

    if (tricksPlayed < 13) {
      return {
        state: {
          ...state,
          hands: newHands,
          currentTrick: [],
          spadesBroken,
          tricksByPlayer,
          tricksPlayed,
          currentPlayer: win.playerId,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    // Score Spades round (Nil + team contracts + 10-bag penalty)
    const newScores: [number, number] = [state.teamScores[0], state.teamScores[1]];
    const newBags: [number, number] = [state.teamBags[0], state.teamBags[1]];

    for (let team = 0; team < 2; team++) {
      const members = team === 0 ? [0, 2] : [1, 3];
      let teamBid = 0;
      let teamTricks = 0;
      for (const m of members) {
        const b = state.bids[m]!;
        const t = tricksByPlayer[m]!;
        if (b === 0) {
          // Nil bonus/penalty
          newScores[team]! += t === 0 ? 100 : -100;
          if (t > 0) newBags[team]! += t;
        } else {
          teamBid += b;
          teamTricks += t;
        }
      }
      if (teamBid > 0) {
        if (teamTricks >= teamBid) {
          const over = teamTricks - teamBid;
          newScores[team]! += teamBid * 10 + over;
          newBags[team]! += over;
        } else {
          newScores[team]! -= teamBid * 10;
        }
      }
      while (newBags[team]! >= 10) {
        newBags[team]! -= 10;
        newScores[team]! -= 100;
      }
    }

    events.push({
      type: "round_end",
      message: `Fin manche #${state.roundNumber} : N/S ${newScores[0]} (${newBags[0]} bags) | E/O ${newScores[1]} (${newBags[1]} bags)`,
    });

    const isOver =
      (newScores[0] >= state.config.targetScore ||
        newScores[1] >= state.config.targetScore ||
        state.roundNumber >= 30) &&
      newScores[0] !== newScores[1];

    if (isOver) {
      const winTeam = newScores[0] > newScores[1] ? 0 : 1;
      events.push({
        type: "game_over",
        message: `VICTOIRE Spades Équipe ${winTeam === 0 ? "N/S" : "E/O"} (${newScores[0]} à ${newScores[1]}) !`,
      });
      return {
        state: {
          ...state,
          phase: "game_over",
          hands: newHands,
          currentTrick: [],
          spadesBroken,
          tricksByPlayer,
          tricksPlayed,
          teamScores: newScores,
          teamBags: newBags,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    const rng = SeededRNG.fromState(state.rngState);
    return {
      state: dealSpadesRound(
        rng,
        (state.dealer + 1) % 4,
        state.config,
        newScores,
        newBags,
        state.roundNumber + 1,
        state.seed,
        state.playerNames,
        [...state.history, ...events],
      ),
      events,
    };
  },

  getPlayerView(state: SpadesState, playerId: number): SpadesView {
    return {
      playerId,
      phase: state.phase,
      hand: state.hands[playerId]!,
      handSizes: state.hands.map((h) => h.length),
      bids: state.bids,
      tricksByPlayer: state.tricksByPlayer,
      spadesBroken: state.spadesBroken,
      currentTrick: state.currentTrick,
      teamScores: state.teamScores,
      teamBags: state.teamBags,
      targetScore: state.config.targetScore,
      roundNumber: state.roundNumber,
    };
  },

  isGameOver(state: SpadesState): boolean {
    return state.phase === "game_over";
  },

  getScores(state: SpadesState): GameScore[] {
    return state.playerNames.map((name, i) => ({
      playerId: i,
      name,
      score: state.teamScores[i % 2]!,
      teamId: i % 2,
    }));
  },

  getWinner(state: SpadesState): WinnerInfo | null {
    if (state.phase !== "game_over") return null;
    const winTeam = state.teamScores[0] > state.teamScores[1] ? 0 : 1;
    return {
      winners: winTeam === 0 ? [0, 2] : [1, 3],
      teamWinner: winTeam,
      reason: `Équipe ${winTeam === 0 ? "N/S" : "E/O"} gagne ${state.teamScores[winTeam]} à ${state.teamScores[1 - winTeam]}`,
    };
  },

  formatAction(action: SpadesAction, state?: SpadesState): string {
    if (action.type === "bid") return action.tricks === 0 ? "Annoncer NIL (0)" : `Annoncer ${action.tricks} pli(s)`;
    const c = state?.hands.flat().find((x) => x.id === action.cardId);
    return c ? `Jouer ${formatCardAnsi(c)}` : `Jouer ${action.cardId}`;
  },

  renderState(state: SpadesState, viewerId: number | "spectator"): string {
    const lines = [
      `${ANSI.bold}${ANSI.brightWhite}═══ SPADES (ATOUT PIQUE) — Manche #${state.roundNumber} | Objectif ${state.config.targetScore} pts ═══${ANSI.reset}`,
      `Scores : N/S ${state.teamScores[0]} (bags:${state.teamBags[0]}) | E/O ${state.teamScores[1]} (bags:${state.teamBags[1]}) | Piques brisés: ${state.spadesBroken ? "Oui" : "Non"}`,
      `Enchères/Plis : ${state.playerNames.map((n, i) => `${n}:${state.tricksByPlayer[i]}/${state.bids[i] ?? "?"}`).join(" | ")}`,
    ];
    if (state.currentTrick.length > 0) {
      lines.push(`Table  : ${state.currentTrick.map((t) => `${state.playerNames[t.playerId]}:${formatCardAnsi(t.card)}`).join("  ")}`);
    }
    if (viewerId === "spectator") {
      for (let i = 0; i < 4; i++) {
        lines.push(`  ${state.playerNames[i]!.padEnd(6)} (${state.hands[i]!.length}): ${formatHandAnsi(state.hands[i]!)}`);
      }
    } else {
      lines.push(`Votre main : ${formatHandAnsi(state.hands[viewerId]!)}`);
    }
    return lines.join("\n");
  },

  checkInvariants(state: SpadesState): string[] {
    const errs: string[] = [];
    const seen = new Set<string>();
    state.hands.forEach((h) => h.forEach((c) => { if (seen.has(c.id)) errs.push(`Dup ${c.id}`); seen.add(c.id); }));
    state.currentTrick.forEach((tp) => { if (seen.has(tp.card.id)) errs.push(`Dup ${tp.card.id}`); seen.add(tp.card.id); });
    const expected = 52 - state.tricksPlayed * 4;
    if (seen.size !== expected) errs.push(`Expected ${expected} cards, got ${seen.size}`);
    return errs;
  },
};
