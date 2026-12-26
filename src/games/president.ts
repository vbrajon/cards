import {
  ANSI,
  createDeck52,
  createDeck54,
  formatCardAnsi,
  formatHandAnsi,
  removeCardsByIds,
  type PlayCard,
  type StandardRank,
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

/** Normal President hierarchy: 3 (lowest) -> ... -> A -> 2 (highest) -> Joker */
export const PRESIDENT_ORDER: readonly StandardRank[] = [
  "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A", "2",
];

export function presidentRankPower(card: PlayCard, revolution: boolean): number {
  if (card.kind === "joker") return revolution ? -1 : 99;
  const idx = PRESIDENT_ORDER.indexOf(card.rank);
  return revolution ? PRESIDENT_ORDER.length - 1 - idx : idx;
}

export function sortPresidentHand(cards: readonly PlayCard[], revolution = false): PlayCard[] {
  return [...cards].sort((a, b) => presidentRankPower(a, revolution) - presidentRankPower(b, revolution));
}

export type PresidentRole =
  | "Président"
  | "Vice-Président"
  | "Neutre"
  | "Vice-Trouduc"
  | "Trouduc";

export interface PresidentConfig {
  readonly numPlayers: 3 | 4 | 5 | 6 | 7;
  readonly roundsToPlay: number;
  readonly withJokers: boolean;
  readonly allowEquality: boolean; // Égaliser la dernière carte jouée
  readonly allowRevolution: boolean; // 4 cartes identiques inversent l'ordre
  readonly playerNames?: readonly string[];
}

export type PresidentAction =
  | { readonly type: "play"; readonly cardIds: readonly string[] }
  | { readonly type: "pass" };

export interface PresidentPilePlay {
  readonly playerId: number;
  readonly cards: readonly PlayCard[];
  readonly power: number;
  readonly count: number;
}

export interface PresidentState extends BaseGameState {
  readonly gameId: "president";
  readonly config: PresidentConfig;
  readonly phase: "play" | "game_over";
  readonly currentPlayer: number;
  readonly hands: readonly (readonly PlayCard[])[];
  readonly tablePlay: PresidentPilePlay | null;
  readonly passedThisTrick: readonly boolean[];
  readonly finishOrder: readonly number[];
  readonly revolution: boolean;
  readonly roles: readonly (PresidentRole | null)[];
  readonly scores: readonly number[];
  readonly discardedCount: number;
}

export interface PresidentView {
  readonly playerId: number;
  readonly numPlayers: number;
  readonly phase: PresidentState["phase"];
  readonly hand: readonly PlayCard[];
  readonly handSizes: readonly number[];
  readonly tablePlay: PresidentPilePlay | null;
  readonly revolution: boolean;
  readonly currentPlayer: number;
  readonly roles: readonly (PresidentRole | null)[];
  readonly scores: readonly number[];
  readonly roundNumber: number;
  readonly roundsToPlay: number;
}

function assignRoles(finishOrder: readonly number[]): PresidentRole[] {
  const n = finishOrder.length;
  const roles: PresidentRole[] = Array(n).fill("Neutre");
  roles[finishOrder[0]!] = "Président";
  roles[finishOrder[n - 1]!] = "Trouduc";
  if (n >= 4) {
    roles[finishOrder[1]!] = "Vice-Président";
    roles[finishOrder[n - 2]!] = "Vice-Trouduc";
  }
  return roles;
}

function dealPresidentRound(
  rng: SeededRNG,
  config: PresidentConfig,
  scores: readonly number[],
  prevRoles: readonly (PresidentRole | null)[],
  roundNumber: number,
  seed: number,
  playerNames: readonly string[],
  history: readonly GameEvent[],
): { state: PresidentState; events: GameEvent[] } {
  const n = config.numPlayers;
  const deck = rng.shuffle(config.withJokers ? createDeck54(0) : createDeck52(0));
  const hands: PlayCard[][] = Array.from({ length: n }, () => []);
  for (let i = 0; i < deck.length; i++) {
    hands[i % n]!.push(deck[i]!);
  }
  for (let i = 0; i < n; i++) {
    hands[i] = sortPresidentHand(hands[i]!, false);
  }

  const events: GameEvent[] = [];
  let starter = 0;

  // Between-round card exchange (Trouduc gives best cards, Président gives lowest cards)
  const pres = prevRoles.indexOf("Président");
  const trouduc = prevRoles.indexOf("Trouduc");
  if (pres >= 0 && trouduc >= 0 && pres !== trouduc) {
    const swapCount = n >= 4 ? 2 : 1;
    const bestFromTrouduc = hands[trouduc]!.splice(hands[trouduc]!.length - swapCount, swapCount);
    const worstFromPres = hands[pres]!.splice(0, swapCount);
    hands[pres]!.push(...bestFromTrouduc);
    hands[trouduc]!.push(...worstFromPres);
    hands[pres] = sortPresidentHand(hands[pres]!, false);
    hands[trouduc] = sortPresidentHand(hands[trouduc]!, false);
    events.push({
      type: "exchange",
      message: `Échange : ${playerNames[trouduc]} (Trouduc) donne ${swapCount} meilleures cartes à ${playerNames[pres]} (Président).`,
    });

    const vp = prevRoles.indexOf("Vice-Président");
    const vt = prevRoles.indexOf("Vice-Trouduc");
    if (vp >= 0 && vt >= 0 && vp !== vt) {
      const bestFromVt = hands[vt]!.splice(hands[vt]!.length - 1, 1);
      const worstFromVp = hands[vp]!.splice(0, 1);
      hands[vp]!.push(...bestFromVt);
      hands[vt]!.push(...worstFromVp);
      hands[vp] = sortPresidentHand(hands[vp]!, false);
      hands[vt] = sortPresidentHand(hands[vt]!, false);
    }
    starter = trouduc; // Trouduc starts next round!
  } else {
    // Round 1: holder of Queen of Hearts or 3 of Clubs starts
    const holder = hands.findIndex((h) => h.some((c) => c.kind === "standard" && c.suit === "clubs" && c.rank === "3"));
    starter = holder >= 0 ? holder : 0;
  }

  return {
    state: {
      gameId: "president",
      seed,
      rngState: rng.getState(),
      playerNames,
      roundNumber,
      phase: "play",
      config,
      currentPlayer: starter,
      hands,
      tablePlay: null,
      passedThisTrick: Array(n).fill(false),
      finishOrder: [],
      revolution: false,
      roles: prevRoles,
      scores,
      discardedCount: 0,
      history: [...history, ...events],
    },
    events,
  };
}

function nextActivePlayer(
  from: number,
  n: number,
  hands: readonly (readonly PlayCard[])[],
  passed: readonly boolean[],
): number {
  for (let step = 1; step <= n; step++) {
    const idx = (from + step) % n;
    if (hands[idx]!.length > 0 && !passed[idx]) return idx;
  }
  return -1;
}

export const PresidentEngine: GameEngine<
  PresidentState,
  PresidentAction,
  PresidentConfig,
  PresidentView
> = {
  id: "president",
  name: "Le Président",
  category: "shedding",
  description: "Président / Trouduc (3 à 7 joueurs, simples/paires/brelans/carrés, 2 coupe, Révolution, échange de cartes)",
  minPlayers: 3,
  maxPlayers: 7,
  defaultConfig: {
    numPlayers: 4,
    roundsToPlay: 5,
    withJokers: false,
    allowEquality: true,
    allowRevolution: true,
  },

  createInitialState(config?: Partial<PresidentConfig>, seed = 42): PresidentState {
    const fullConfig: PresidentConfig = { ...this.defaultConfig, ...config };
    const names = fullConfig.playerNames ?? defaultPlayerNames(fullConfig.numPlayers);
    const rng = new SeededRNG(seed);
    const dealt = dealPresidentRound(
      rng,
      fullConfig,
      Array(fullConfig.numPlayers).fill(0),
      Array(fullConfig.numPlayers).fill(null),
      1,
      seed,
      names,
      [{ type: "match_start", message: `Nouvelle partie de Président (${fullConfig.numPlayers}j, ${fullConfig.roundsToPlay} manches) !` }],
    );
    return dealt.state;
  },

  getCurrentPlayer(state: PresidentState): number {
    return state.currentPlayer;
  },

  getLegalActions(state: PresidentState, playerId = state.currentPlayer): PresidentAction[] {
    if (state.phase === "game_over" || playerId !== state.currentPlayer) return [];
    const hand = state.hands[playerId]!;
    const actions: PresidentAction[] = [];

    // Group cards by power/rank
    const byKey = new Map<string, PlayCard[]>();
    for (const c of hand) {
      const k = c.kind === "joker" ? "joker" : c.rank;
      const arr = byKey.get(k) ?? [];
      arr.push(c);
      byKey.set(k, arr);
    }

    const table = state.tablePlay;
    if (!table) {
      // Lead: play 1, 2, 3, or 4 of any rank
      for (const [, group] of byKey) {
        for (let count = 1; count <= group.length; count++) {
          actions.push({ type: "play", cardIds: group.slice(0, count).map((c) => c.id) });
        }
      }
      return actions;
    }

    // Must match count and beat (or equal if allowEquality) table power
    for (const [, group] of byKey) {
      if (group.length >= table.count) {
        const power = presidentRankPower(group[0]!, state.revolution);
        const ok = state.config.allowEquality ? power >= table.power : power > table.power;
        if (ok) {
          actions.push({ type: "play", cardIds: group.slice(0, table.count).map((c) => c.id) });
        }
      }
    }

    // Can always pass when following
    actions.push({ type: "pass" });
    return actions;
  },

  applyAction(state: PresidentState, action: PresidentAction): TransitionResult<PresidentState> {
    const n = state.config.numPlayers;
    const p = state.currentPlayer;
    const pName = state.playerNames[p]!;
    const events: GameEvent[] = [];

    if (action.type === "pass") {
      events.push({ type: "pass", playerId: p, message: `${pName} passe.` });
      const passed = state.passedThisTrick.map((v, i) => (i === p ? true : v));
      const next = nextActivePlayer(p, n, state.hands, passed);

      // If everyone else passed (or only tablePlay owner remains), trick clears!
      const owner = state.tablePlay!.playerId;
      const activeNonPassed = state.hands
        .map((h, i) => (h.length > 0 && !passed[i] ? i : -1))
        .filter((i) => i >= 0);

      if (next === -1 || (activeNonPassed.length === 1 && activeNonPassed[0] === owner) || activeNonPassed.length === 0) {
        const leader =
          state.hands[owner]!.length > 0
            ? owner
            : nextActivePlayer(owner, n, state.hands, Array(n).fill(false));
        events.push({
          type: "trick_clear",
          message: `Pli remporté par ${state.playerNames[owner]} — ${state.playerNames[leader]} relance !`,
        });
        return {
          state: {
            ...state,
            tablePlay: null,
            passedThisTrick: Array(n).fill(false),
            currentPlayer: leader,
            history: [...state.history, ...events],
          },
          events,
        };
      }

      return {
        state: {
          ...state,
          passedThisTrick: passed,
          currentPlayer: next,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    // Play cards
    const hand = state.hands[p]!;
    const cards = action.cardIds.map((id) => {
      const found = hand.find((c) => c.id === id);
      if (!found) throw new Error(`Card ${id} not in hand`);
      return found;
    });

    let revolution = state.revolution;
    if (state.config.allowRevolution && cards.length === 4) {
      revolution = !revolution;
      events.push({
        type: "revolution",
        playerId: p,
        message: `RÉVOLUTION ! ${pName} pose un carré — l'ordre des cartes est inversé !`,
      });
    }

    const power = presidentRankPower(cards[0]!, revolution);
    const remaining = removeCardsByIds(hand, action.cardIds);
    const newHands = state.hands.map((h, i) =>
      i === p ? sortPresidentHand(remaining, revolution) : sortPresidentHand(h, revolution),
    );
    const discardedCount = state.discardedCount + cards.length;
    events.push({
      type: "play",
      playerId: p,
      message: `${pName} joue ${formatHandAnsi(cards)}`,
    });

    let finishOrder = [...state.finishOrder];
    if (remaining.length === 0) {
      finishOrder.push(p);
      events.push({
        type: "player_out",
        playerId: p,
        message: `${pName} a vidé sa main (#${finishOrder.length}) !`,
      });
    }

    // Check if round is over (only 1 player left with cards)
    const stillPlaying = newHands.map((h, i) => (h.length > 0 ? i : -1)).filter((i) => i >= 0);
    if (stillPlaying.length <= 1) {
      if (stillPlaying.length === 1) finishOrder.push(stillPlaying[0]!);
      const roles = assignRoles(finishOrder);
      const newScores = [...state.scores];
      // Points by finishing position: Président gets n-1, ..., Trouduc gets 0
      finishOrder.forEach((pid, rankIdx) => {
        newScores[pid]! += n - 1 - rankIdx;
      });
      events.push({
        type: "round_end",
        message: `Fin manche #${state.roundNumber} : ${finishOrder.map((pid) => `${state.playerNames[pid]} (${roles[pid]})`).join(" > ")}`,
      });

      if (state.roundNumber >= state.config.roundsToPlay) {
        const maxScore = Math.max(...newScores);
        const winIdx = newScores.indexOf(maxScore);
        events.push({
          type: "game_over",
          message: `FIN DU PRÉSIDENT : ${state.playerNames[winIdx]} remporte la partie (${maxScore} pts) !`,
        });
        return {
          state: {
            ...state,
            phase: "game_over",
            hands: newHands,
            tablePlay: null,
            finishOrder,
            revolution,
            roles,
            scores: newScores,
            discardedCount,
            history: [...state.history, ...events],
          },
          events,
        };
      }

      const rng = SeededRNG.fromState(state.rngState);
      const next = dealPresidentRound(
        rng,
        state.config,
        newScores,
        roles,
        state.roundNumber + 1,
        state.seed,
        state.playerNames,
        [...state.history, ...events],
      );
      return { state: next.state, events: [...events, ...next.events] };
    }

    // Check if unbeatable card (2 in normal mode, 3 in revolution, or Joker) -> immediately clears trick!
    const isTopCard =
      cards[0]!.kind === "joker" ||
      (!revolution && cards[0]!.rank === "2") ||
      (revolution && cards[0]!.rank === "3");

    if (isTopCard) {
      const nextLeader =
        remaining.length > 0 ? p : nextActivePlayer(p, n, newHands, Array(n).fill(false));
      events.push({
        type: "cut",
        playerId: p,
        message: `${pName} coupe le pli ! ${state.playerNames[nextLeader]} relance.`,
      });
      return {
        state: {
          ...state,
          hands: newHands,
          tablePlay: null,
          passedThisTrick: Array(n).fill(false),
          finishOrder,
          revolution,
          currentPlayer: nextLeader,
          discardedCount,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    const newTable: PresidentPilePlay = { playerId: p, cards, power, count: cards.length };
    const next = nextActivePlayer(p, n, newHands, state.passedThisTrick);
    if (next === -1 || next === p) {
      const leader =
        remaining.length > 0 ? p : nextActivePlayer(p, n, newHands, Array(n).fill(false));
      return {
        state: {
          ...state,
          hands: newHands,
          tablePlay: null,
          passedThisTrick: Array(n).fill(false),
          finishOrder,
          revolution,
          currentPlayer: leader,
          discardedCount,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    return {
      state: {
        ...state,
        hands: newHands,
        tablePlay: newTable,
        finishOrder,
        revolution,
        currentPlayer: next,
        discardedCount,
        history: [...state.history, ...events],
      },
      events,
    };
  },

  getPlayerView(state: PresidentState, playerId: number): PresidentView {
    return {
      playerId,
      numPlayers: state.config.numPlayers,
      phase: state.phase,
      hand: state.hands[playerId]!,
      handSizes: state.hands.map((h) => h.length),
      tablePlay: state.tablePlay,
      revolution: state.revolution,
      currentPlayer: state.currentPlayer,
      roles: state.roles,
      scores: state.scores,
      roundNumber: state.roundNumber,
      roundsToPlay: state.config.roundsToPlay,
    };
  },

  isGameOver(state: PresidentState): boolean {
    return state.phase === "game_over";
  },

  getScores(state: PresidentState): GameScore[] {
    return state.playerNames.map((name, i) => ({
      playerId: i,
      name,
      score: state.scores[i]!,
    }));
  },

  getWinner(state: PresidentState): WinnerInfo | null {
    if (state.phase !== "game_over") return null;
    const max = Math.max(...state.scores);
    const winners = state.scores.map((s, i) => ({ s, i })).filter((x) => x.s === max).map((x) => x.i);
    return {
      winners,
      reason: `${winners.map((i) => state.playerNames[i]).join(" & ")} gagne avec ${max} points`,
    };
  },

  formatAction(action: PresidentAction, state?: PresidentState): string {
    if (action.type === "pass") return "Passer";
    if (state) {
      const cards = action.cardIds
        .map((id) => state.hands.flat().find((c) => c.id === id))
        .filter(Boolean) as PlayCard[];
      if (cards.length > 0) return `Jouer ${formatHandAnsi(cards)}`;
    }
    return `Jouer ${action.cardIds.length} carte(s)`;
  },

  renderState(state: PresidentState, viewerId: number | "spectator"): string {
    const lines: string[] = [];
    lines.push(`${ANSI.bold}${ANSI.brightYellow}═══ LE PRÉSIDENT (${state.config.numPlayers}j) — Manche #${state.roundNumber}/${state.config.roundsToPlay}${state.revolution ? " [RÉVOLUTION]" : ""} ═══${ANSI.reset}`);
    lines.push(`Scores : ${state.playerNames.map((n, i) => `${n}: ${state.scores[i]}${state.roles[i] ? ` (${state.roles[i]})` : ""}`).join(" | ")}`);
    lines.push(`Table  : ${state.tablePlay ? `${state.playerNames[state.tablePlay.playerId]} -> ${formatHandAnsi(state.tablePlay.cards)}` : "Libre (entame)"}`);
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

  checkInvariants(state: PresidentState): string[] {
    const errs: string[] = [];
    const expectedTotal = state.config.withJokers ? 54 : 52;
    const inHands = state.hands.reduce((s, h) => s + h.length, 0);
    if (inHands + state.discardedCount !== expectedTotal) {
      errs.push(`Card conservation error: hands(${inHands}) + discarded(${state.discardedCount}) != ${expectedTotal}`);
    }
    return errs;
  },
};
