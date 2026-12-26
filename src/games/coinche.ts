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
import { evaluateStandardTrickWinner, getBeloteLegalCards, type TrickPlay } from "../core/trick";
import {
  BELOTE_PLAIN_ORDER,
  BELOTE_TRUMP_ORDER,
  beloteCardPoints,
  detectBeloteAnnouncements,
  type BeloteAnnouncement,
  type BeloteMode,
} from "./belote";

export type CoincheContractSuit = Suit | "no_trump" | "all_trump";

export interface CoincheBid {
  readonly playerId: number;
  readonly value: number; // 80..160 step 10, 250 = Capot, 500 = Générale
  readonly suit: CoincheContractSuit;
  readonly isCapot?: boolean;
  readonly isGenerale?: boolean;
}

export interface CoincheConfig {
  readonly targetScore: number;
  readonly withAnnouncements: boolean;
  readonly allowNoTrumpAllTrump: boolean;
  readonly playerNames?: readonly string[];
}

export type CoincheAction =
  | { readonly type: "bid"; readonly value: number; readonly suit: CoincheContractSuit; readonly isCapot?: boolean; readonly isGenerale?: boolean }
  | { readonly type: "pass" }
  | { readonly type: "coinche" }
  | { readonly type: "surcoinche" }
  | { readonly type: "play_card"; readonly cardId: string };

export interface CoincheState extends BaseGameState {
  readonly gameId: "coinche";
  readonly config: CoincheConfig;
  readonly phase: "bidding" | "surcoinche_decision" | "play" | "game_over";
  readonly dealer: number;
  readonly currentPlayer: number;
  readonly hands: readonly (readonly StandardCard[])[];
  readonly currentBid: CoincheBid | null;
  readonly consecutivePasses: number;
  readonly coinchedBy: number | null;
  readonly surcoinchedBy: number | null;
  readonly multiplier: 1 | 2 | 4;
  readonly trumpSuit: Suit | null;
  readonly mode: BeloteMode;
  readonly currentTrick: readonly TrickPlay<StandardCard>[];
  readonly lastTrick: readonly TrickPlay<StandardCard>[] | null;
  readonly tricksWon: readonly [number, number];
  readonly tricksByPlayer: readonly [number, number, number, number];
  readonly roundPoints: readonly [number, number];
  readonly announcementPoints: readonly [number, number];
  readonly announcements: readonly BeloteAnnouncement[];
  readonly beloteHolder: number | null;
  readonly beloteDeclaredCount: number;
  readonly teamScores: readonly [number, number];
}

export interface CoincheView {
  readonly playerId: number;
  readonly phase: CoincheState["phase"];
  readonly hand: readonly StandardCard[];
  readonly handSizes: readonly number[];
  readonly dealer: number;
  readonly currentPlayer: number;
  readonly currentBid: CoincheBid | null;
  readonly multiplier: 1 | 2 | 4;
  readonly trumpSuit: Suit | null;
  readonly mode: BeloteMode;
  readonly currentTrick: readonly TrickPlay<StandardCard>[];
  readonly tricksWon: readonly [number, number];
  readonly roundPoints: readonly [number, number];
  readonly teamScores: readonly [number, number];
  readonly targetScore: number;
  readonly roundNumber: number;
}

const COINCHE_VALUES = [80, 90, 100, 110, 120, 130, 140, 150, 160];

function dealCoincheRound(
  rng: SeededRNG,
  dealer: number,
  config: CoincheConfig,
  teamScores: readonly [number, number],
  roundNumber: number,
  seed: number,
  playerNames: readonly string[],
  history: readonly GameEvent[],
): CoincheState {
  const deck = rng.shuffle(createDeck32(0));
  const hands: StandardCard[][] = [[], [], [], []];
  for (let i = 0; i < 32; i++) {
    hands[(dealer + 1 + i) % 4]!.push(deck[i]!);
  }
  return {
    gameId: "coinche",
    seed,
    rngState: rng.getState(),
    playerNames,
    roundNumber,
    phase: "bidding",
    config,
    dealer,
    currentPlayer: (dealer + 1) % 4,
    hands: hands.map((h) => sortStandardCards(h, BELOTE_PLAIN_ORDER) as StandardCard[]),
    currentBid: null,
    consecutivePasses: 0,
    coinchedBy: null,
    surcoinchedBy: null,
    multiplier: 1,
    trumpSuit: null,
    mode: "normal",
    currentTrick: [],
    lastTrick: null,
    tricksWon: [0, 0],
    tricksByPlayer: [0, 0, 0, 0],
    roundPoints: [0, 0],
    announcementPoints: [0, 0],
    announcements: [],
    beloteHolder: null,
    beloteDeclaredCount: 0,
    teamScores,
    history,
  };
}

function startCoinchePlay(state: CoincheState): { state: CoincheState; events: GameEvent[] } {
  const bid = state.currentBid!;
  const mode: BeloteMode =
    bid.suit === "no_trump" ? "no_trump" : bid.suit === "all_trump" ? "all_trump" : "normal";
  const trumpSuit: Suit | null = mode === "normal" ? (bid.suit as Suit) : null;
  const sortOrder = mode === "all_trump" ? BELOTE_TRUMP_ORDER : BELOTE_PLAIN_ORDER;
  const sortedHands = state.hands.map((h) => sortStandardCards(h, sortOrder, trumpSuit) as StandardCard[]);
  const events: GameEvent[] = [];

  let beloteHolder: number | null = null;
  if (mode === "normal" && trumpSuit) {
    for (let p = 0; p < 4; p++) {
      if (
        sortedHands[p]!.some((c) => c.suit === trumpSuit && c.rank === "K") &&
        sortedHands[p]!.some((c) => c.suit === trumpSuit && c.rank === "Q")
      ) {
        beloteHolder = p;
        break;
      }
    }
  }

  let announcements: BeloteAnnouncement[] = [];
  let annPts: [number, number] = [0, 0];
  if (state.config.withAnnouncements) {
    const allAnn = sortedHands.flatMap((h, p) => detectBeloteAnnouncements(h, p));
    if (allAnn.length > 0) {
      const sum0 = allAnn.filter((a) => a.playerId % 2 === 0).reduce((s, a) => s + a.points, 0);
      const sum1 = allAnn.filter((a) => a.playerId % 2 === 1).reduce((s, a) => s + a.points, 0);
      if (sum0 > sum1) {
        announcements = allAnn.filter((a) => a.playerId % 2 === 0);
        annPts = [sum0, 0];
      } else if (sum1 > sum0) {
        announcements = allAnn.filter((a) => a.playerId % 2 === 1);
        annPts = [0, sum1];
      }
    }
  }

  return {
    state: {
      ...state,
      phase: "play",
      hands: sortedHands,
      trumpSuit,
      mode,
      beloteHolder,
      announcements,
      announcementPoints: annPts,
      currentPlayer: (state.dealer + 1) % 4,
    },
    events,
  };
}

function formatContractSuit(suit: CoincheContractSuit): string {
  if (suit === "no_trump") return "Sans Atout";
  if (suit === "all_trump") return "Tout Atout";
  return `${suitFrenchName(suit)} ${suitSymbol(suit)}`;
}

export const CoincheEngine: GameEngine<CoincheState, CoincheAction, CoincheConfig, CoincheView> = {
  id: "coinche",
  name: "La Coinche",
  category: "trick",
  description: "Belote Contrée / Coinchée (enchères 80-160, Capot, Générale, SA/TA, Coinche/Surcoinche, 1000 pts)",
  minPlayers: 4,
  maxPlayers: 4,
  defaultConfig: {
    targetScore: 1000,
    withAnnouncements: false,
    allowNoTrumpAllTrump: true,
  },

  createInitialState(config?: Partial<CoincheConfig>, seed = 42): CoincheState {
    const fullConfig: CoincheConfig = { ...this.defaultConfig, ...config };
    const names = fullConfig.playerNames ?? defaultPlayerNames(4);
    const rng = new SeededRNG(seed);
    return dealCoincheRound(rng, rng.int(4), fullConfig, [0, 0], 1, seed, names, [
      { type: "match_start", message: `Nouvelle partie de Coinche en ${fullConfig.targetScore} points !` },
    ]);
  },

  getCurrentPlayer(state: CoincheState): number {
    return state.currentPlayer;
  },

  getLegalActions(state: CoincheState, playerId = state.currentPlayer): CoincheAction[] {
    if (state.phase === "game_over" || playerId !== state.currentPlayer) return [];

    if (state.phase === "surcoinche_decision") {
      return [{ type: "surcoinche" }, { type: "pass" }];
    }

    if (state.phase === "bidding") {
      const actions: CoincheAction[] = [{ type: "pass" }];
      const minVal = state.currentBid ? state.currentBid.value + 10 : 80;
      const suits: CoincheContractSuit[] = state.config.allowNoTrumpAllTrump
        ? [...STANDARD_SUITS, "no_trump", "all_trump"]
        : [...STANDARD_SUITS];

      if (!state.currentBid?.isGenerale) {
        for (const v of COINCHE_VALUES) {
          if (v >= minVal) {
            for (const s of suits) {
              actions.push({ type: "bid", value: v, suit: s });
            }
          }
        }
        if (!state.currentBid?.isCapot) {
          for (const s of suits) {
            actions.push({ type: "bid", value: 250, suit: s, isCapot: true });
          }
        }
        for (const s of suits) {
          actions.push({ type: "bid", value: 500, suit: s, isGenerale: true });
        }
      }

      // Opponent can coinche current bid
      if (state.currentBid && state.currentBid.playerId % 2 !== playerId % 2) {
        actions.push({ type: "coinche" });
      }
      return actions;
    }

    const hand = state.hands[playerId]!;
    const legalCards = getBeloteLegalCards(hand, state.currentTrick, playerId, {
      trumpSuit: state.trumpSuit,
      mode: state.mode,
      trumpOrder: BELOTE_TRUMP_ORDER,
      plainOrder: BELOTE_PLAIN_ORDER,
    });
    return legalCards.map((c) => ({ type: "play_card", cardId: c.id }));
  },

  applyAction(state: CoincheState, action: CoincheAction): TransitionResult<CoincheState> {
    const p = state.currentPlayer;
    const pName = state.playerNames[p]!;
    const events: GameEvent[] = [];

    if (state.phase === "surcoinche_decision") {
      if (action.type === "surcoinche") {
        events.push({ type: "surcoinche", playerId: p, message: `${pName} SURCOINCHE (×4) !` });
        const started = startCoinchePlay({ ...state, surcoinchedBy: p, multiplier: 4 });
        const all = [...events, ...started.events];
        return { state: { ...started.state, history: [...state.history, ...all] }, events: all };
      }
      if (action.type === "pass") {
        events.push({ type: "pass", playerId: p, message: `${pName} ne surcoinche pas.` });
        const started = startCoinchePlay(state);
        const all = [...events, ...started.events];
        return { state: { ...started.state, history: [...state.history, ...all] }, events: all };
      }
      throw new Error(`Invalid action ${action.type} during surcoinche_decision`);
    }

    if (state.phase === "bidding") {
      if (action.type === "coinche") {
        if (!state.currentBid || state.currentBid.playerId % 2 === p % 2) {
          throw new Error("Cannot coinche");
        }
        events.push({ type: "coinche", playerId: p, message: `${pName} COINCHE (×2) !` });
        return {
          state: {
            ...state,
            phase: "surcoinche_decision",
            coinchedBy: p,
            multiplier: 2,
            currentPlayer: state.currentBid.playerId,
            history: [...state.history, ...events],
          },
          events,
        };
      }
      if (action.type === "bid") {
        const label = action.isGenerale ? "Générale (500)" : action.isCapot ? "Capot (250)" : String(action.value);
        events.push({
          type: "bid",
          playerId: p,
          message: `${pName} annonce ${label} ${formatContractSuit(action.suit)}`,
        });
        return {
          state: {
            ...state,
            currentBid: {
              playerId: p,
              value: action.value,
              suit: action.suit,
              isCapot: action.isCapot,
              isGenerale: action.isGenerale,
            },
            consecutivePasses: 0,
            currentPlayer: (p + 1) % 4,
            history: [...state.history, ...events],
          },
          events,
        };
      }
      if (action.type === "pass") {
        events.push({ type: "pass", playerId: p, message: `${pName} passe` });
        const passes = state.consecutivePasses + 1;
        if (!state.currentBid && passes >= 4) {
          events.push({ type: "redeal", message: "Personne n'annonce — nouvelle donne !" });
          const rng = SeededRNG.fromState(state.rngState);
          const next = dealCoincheRound(
            rng,
            (state.dealer + 1) % 4,
            state.config,
            state.teamScores,
            state.roundNumber,
            state.seed,
            state.playerNames,
            [...state.history, ...events],
          );
          return { state: next, events };
        }
        if (state.currentBid && passes >= 3) {
          const started = startCoinchePlay(state);
          const all = [...events, ...started.events];
          return { state: { ...started.state, history: [...state.history, ...all] }, events: all };
        }
        return {
          state: {
            ...state,
            consecutivePasses: passes,
            currentPlayer: (p + 1) % 4,
            history: [...state.history, ...events],
          },
          events,
        };
      }
      throw new Error(`Invalid action ${action.type} during bidding`);
    }

    // Play phase
    if (action.type !== "play_card") throw new Error("Expected play_card");
    const hand = state.hands[p]!;
    const card = hand.find((c) => c.id === action.cardId);
    if (!card) throw new Error(`Card ${action.cardId} not in hand`);

    let beloteDeclaredCount = state.beloteDeclaredCount;
    if (
      state.beloteHolder === p &&
      state.mode === "normal" &&
      card.suit === state.trumpSuit &&
      (card.rank === "K" || card.rank === "Q")
    ) {
      beloteDeclaredCount++;
      events.push({
        type: "belote",
        playerId: p,
        message: `${pName} annonce ${beloteDeclaredCount === 1 ? "Belote !" : "Rebelote ! (+20)"}`,
      });
    }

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
          beloteDeclaredCount,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    const winnerPlay = evaluateStandardTrickWinner(newTrick, {
      trumpSuit: state.trumpSuit,
      mode: state.mode,
      trumpOrder: BELOTE_TRUMP_ORDER,
      plainOrder: BELOTE_PLAIN_ORDER,
    });
    const winnerTeam = winnerPlay.playerId % 2;
    const trickPts = newTrick.reduce(
      (s, tp) => s + beloteCardPoints(tp.card, state.trumpSuit, state.mode),
      0,
    );
    const tricksWon: [number, number] = [
      state.tricksWon[0] + (winnerTeam === 0 ? 1 : 0),
      state.tricksWon[1] + (winnerTeam === 1 ? 1 : 0),
    ];
    const tricksByPlayer: [number, number, number, number] = [
      state.tricksByPlayer[0] + (winnerPlay.playerId === 0 ? 1 : 0),
      state.tricksByPlayer[1] + (winnerPlay.playerId === 1 ? 1 : 0),
      state.tricksByPlayer[2] + (winnerPlay.playerId === 2 ? 1 : 0),
      state.tricksByPlayer[3] + (winnerPlay.playerId === 3 ? 1 : 0),
    ];
    const isLastTrick = tricksWon[0] + tricksWon[1] === 8;
    const dixDeDer = isLastTrick ? 10 : 0;
    const roundPoints: [number, number] = [
      state.roundPoints[0] + (winnerTeam === 0 ? trickPts + dixDeDer : 0),
      state.roundPoints[1] + (winnerTeam === 1 ? trickPts + dixDeDer : 0),
    ];

    events.push({
      type: "trick_won",
      playerId: winnerPlay.playerId,
      message: `${state.playerNames[winnerPlay.playerId]} gagne le pli (+${trickPts + dixDeDer})`,
    });

    if (!isLastTrick) {
      return {
        state: {
          ...state,
          hands: newHands,
          currentTrick: [],
          lastTrick: newTrick,
          currentPlayer: winnerPlay.playerId,
          tricksWon,
          tricksByPlayer,
          roundPoints,
          beloteDeclaredCount,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    // Score the Coinche deal
    const bid = state.currentBid!;
    const takerTeam = bid.playerId % 2;
    const defTeam = 1 - takerTeam;
    const beloteTeam = state.beloteHolder !== null && beloteDeclaredCount === 2 ? state.beloteHolder % 2 : -1;
    const beloteBonus: [number, number] = [beloteTeam === 0 ? 20 : 0, beloteTeam === 1 ? 20 : 0];

    const takerTotal = roundPoints[takerTeam]! + state.announcementPoints[takerTeam]! + beloteBonus[takerTeam]!;
    const defTotal = roundPoints[defTeam]! + state.announcementPoints[defTeam]! + beloteBonus[defTeam]!;

    let succeeded = false;
    if (bid.isGenerale) {
      succeeded = tricksByPlayer[bid.playerId] === 8;
    } else if (bid.isCapot) {
      succeeded = tricksWon[takerTeam] === 8;
    } else {
      succeeded = takerTotal >= bid.value && takerTotal >= defTotal;
    }

    const gained: [number, number] = [0, 0];
    if (succeeded) {
      const capotBonus = !bid.isCapot && !bid.isGenerale && tricksWon[takerTeam] === 8 ? 250 : 0;
      const contractPts = bid.value * state.multiplier;
      if (state.multiplier === 1) {
        gained[takerTeam] = contractPts + (capotBonus > 0 ? 250 : roundPoints[takerTeam]!) + state.announcementPoints[takerTeam]! + beloteBonus[takerTeam]!;
        gained[defTeam] = (capotBonus > 0 ? 0 : roundPoints[defTeam]!) + state.announcementPoints[defTeam]! + beloteBonus[defTeam]!;
      } else {
        // Coinched and made: taker gets (160 + contract) * multiplier + bonuses, defender gets 0 (except belote)
        gained[takerTeam] = (160 + bid.value) * state.multiplier + state.announcementPoints[takerTeam]! + beloteBonus[takerTeam]!;
        gained[defTeam] = beloteBonus[defTeam]!;
      }
      events.push({
        type: "round_end",
        message: `Contrat ${bid.value} réussi ! N/S +${gained[0]} | E/O +${gained[1]}`,
      });
    } else {
      // Failed contract: defenders get (160 + bid) * multiplier + all announcements
      gained[defTeam] = (160 + bid.value) * state.multiplier + state.announcementPoints[0] + state.announcementPoints[1] + beloteBonus[defTeam]!;
      gained[takerTeam] = beloteBonus[takerTeam]!;
      events.push({
        type: "round_end",
        message: `Contrat ${bid.value} CHUTÉ ! Défense marque ${gained[defTeam]} pts !`,
      });
    }

    const newScores: [number, number] = [state.teamScores[0] + gained[0], state.teamScores[1] + gained[1]];
    const isOver =
      (newScores[0] >= state.config.targetScore || newScores[1] >= state.config.targetScore) &&
      newScores[0] !== newScores[1];

    if (isOver) {
      const winTeam = newScores[0] > newScores[1] ? 0 : 1;
      events.push({
        type: "game_over",
        message: `VICTOIRE Coinche Équipe ${winTeam === 0 ? "N/S" : "E/O"} (${newScores[0]} à ${newScores[1]}) !`,
      });
      return {
        state: {
          ...state,
          phase: "game_over",
          hands: newHands,
          currentTrick: [],
          lastTrick: newTrick,
          tricksWon,
          tricksByPlayer,
          roundPoints,
          beloteDeclaredCount,
          teamScores: newScores,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    const rng = SeededRNG.fromState(state.rngState);
    const next = dealCoincheRound(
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

  getPlayerView(state: CoincheState, playerId: number): CoincheView {
    return {
      playerId,
      phase: state.phase,
      hand: state.hands[playerId]!,
      handSizes: state.hands.map((h) => h.length),
      dealer: state.dealer,
      currentPlayer: state.currentPlayer,
      currentBid: state.currentBid,
      multiplier: state.multiplier,
      trumpSuit: state.trumpSuit,
      mode: state.mode,
      currentTrick: state.currentTrick,
      tricksWon: state.tricksWon,
      roundPoints: state.roundPoints,
      teamScores: state.teamScores,
      targetScore: state.config.targetScore,
      roundNumber: state.roundNumber,
    };
  },

  isGameOver(state: CoincheState): boolean {
    return state.phase === "game_over";
  },

  getScores(state: CoincheState): GameScore[] {
    return state.playerNames.map((name, i) => ({
      playerId: i,
      name,
      score: state.teamScores[i % 2]!,
      teamId: i % 2,
    }));
  },

  getWinner(state: CoincheState): WinnerInfo | null {
    if (state.phase !== "game_over") return null;
    const winTeam = state.teamScores[0] > state.teamScores[1] ? 0 : 1;
    return {
      winners: winTeam === 0 ? [0, 2] : [1, 3],
      teamWinner: winTeam,
      reason: `Équipe ${winTeam === 0 ? "N/S" : "E/O"} gagne ${state.teamScores[winTeam]} à ${state.teamScores[1 - winTeam]}`,
    };
  },

  formatAction(action: CoincheAction, state?: CoincheState): string {
    switch (action.type) {
      case "pass": return "Passer";
      case "coinche": return "Coincher ! (×2)";
      case "surcoinche": return "Surcoincher ! (×4)";
      case "bid": {
        const label = action.isGenerale ? "Générale" : action.isCapot ? "Capot" : String(action.value);
        return `${label} ${formatContractSuit(action.suit)}`;
      }
      case "play_card": {
        const c = state?.hands.flat().find((x) => x.id === action.cardId);
        return c ? `Jouer ${formatCardAnsi(c)}` : `Jouer ${action.cardId}`;
      }
    }
  },

  renderState(state: CoincheState, viewerId: number | "spectator"): string {
    const lines: string[] = [];
    const contractStr = state.currentBid
      ? `${state.currentBid.isGenerale ? "Générale" : state.currentBid.isCapot ? "Capot" : state.currentBid.value} ${formatContractSuit(state.currentBid.suit)} (${state.playerNames[state.currentBid.playerId]})${state.multiplier > 1 ? ` ×${state.multiplier}` : ""}`
      : "Enchères en cours";
    lines.push(`${ANSI.bold}${ANSI.brightMagenta}═══ LA COINCHE — Donne #${state.roundNumber} | Objectif ${state.config.targetScore} pts ═══${ANSI.reset}`);
    lines.push(`Scores  : N/S ${state.teamScores[0]}  |  E/O ${state.teamScores[1]}`);
    lines.push(`Contrat : ${contractStr} | Plis N/S ${state.tricksWon[0]}-${state.tricksWon[1]} E/O (Manche: ${state.roundPoints[0]}-${state.roundPoints[1]})`);
    if (state.currentTrick.length > 0) {
      lines.push(`Table   : ${state.currentTrick.map((t) => `${state.playerNames[t.playerId]}:${formatCardAnsi(t.card)}`).join("  ")}`);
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

  checkInvariants(state: CoincheState): string[] {
    const errs: string[] = [];
    const seen = new Set<string>();
    state.hands.forEach((h) => h.forEach((c) => { if (seen.has(c.id)) errs.push(`Dup ${c.id}`); seen.add(c.id); }));
    state.currentTrick.forEach((tp) => { if (seen.has(tp.card.id)) errs.push(`Dup ${tp.card.id}`); seen.add(tp.card.id); });
    const expected = 32 - (state.tricksWon[0] + state.tricksWon[1]) * 4;
    if (seen.size !== expected) errs.push(`Expected ${expected} active cards, got ${seen.size}`);
    return errs;
  },
};
