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
import { evaluateStandardTrickWinner, getBeloteLegalCards, type TrickPlay } from "../core/trick";

export const BELOTE_TRUMP_ORDER: readonly StandardRank[] = ["7", "8", "Q", "K", "10", "A", "9", "J"];
export const BELOTE_PLAIN_ORDER: readonly StandardRank[] = ["7", "8", "9", "J", "Q", "K", "10", "A"];
export const BELOTE_SEQ_ORDER: readonly StandardRank[] = ["7", "8", "9", "10", "J", "Q", "K", "A"];

export type BeloteMode = "normal" | "no_trump" | "all_trump";

export function beloteCardPoints(card: StandardCard, trumpSuit: Suit | null, mode: BeloteMode): number {
  if (mode === "no_trump") {
    const map: Record<StandardRank, number> = { A: 19, "10": 10, K: 4, Q: 3, J: 2, "9": 0, "8": 0, "7": 0, "6": 0, "5": 0, "4": 0, "3": 0, "2": 0 };
    return map[card.rank];
  }
  if (mode === "all_trump") {
    const map: Record<StandardRank, number> = { J: 14, "9": 9, A: 6, "10": 5, K: 3, Q: 1, "8": 0, "7": 0, "6": 0, "5": 0, "4": 0, "3": 0, "2": 0 };
    return map[card.rank];
  }
  if (trumpSuit && card.suit === trumpSuit) {
    const map: Record<StandardRank, number> = { J: 20, "9": 14, A: 11, "10": 10, K: 4, Q: 3, "8": 0, "7": 0, "6": 0, "5": 0, "4": 0, "3": 0, "2": 0 };
    return map[card.rank];
  }
  const map: Record<StandardRank, number> = { A: 11, "10": 10, K: 4, Q: 3, J: 2, "9": 0, "8": 0, "7": 0, "6": 0, "5": 0, "4": 0, "3": 0, "2": 0 };
  return map[card.rank];
}

export interface BeloteAnnouncement {
  readonly playerId: number;
  readonly kind: "tierce" | "cinquante" | "cent" | "carre";
  readonly points: number;
  readonly highRank: StandardRank;
  readonly label: string;
}

export function detectBeloteAnnouncements(hand: readonly StandardCard[], playerId: number): BeloteAnnouncement[] {
  const result: BeloteAnnouncement[] = [];
  // Carrés (4 of a kind for 10, J, Q, K, A, 9)
  const byRank = new Map<StandardRank, StandardCard[]>();
  for (const c of hand) {
    const list = byRank.get(c.rank) ?? [];
    list.push(c);
    byRank.set(c.rank, list);
  }
  const carreUsedIds = new Set<string>();
  const carrePoints: Partial<Record<StandardRank, number>> = {
    J: 200,
    "9": 150,
    A: 100,
    "10": 100,
    K: 100,
    Q: 100,
  };
  for (const [rank, cards] of byRank) {
    const pts = carrePoints[rank];
    if (cards.length === 4 && pts) {
      result.push({
        playerId,
        kind: "carre",
        points: pts,
        highRank: rank,
        label: `Carré de ${rank} (${pts})`,
      });
      cards.forEach((c) => carreUsedIds.add(c.id));
    }
  }

  // Sequences (same suit, consecutive in 7-8-9-10-J-Q-K-A)
  for (const suit of STANDARD_SUITS) {
    const suited = hand
      .filter((c) => c.suit === suit && !carreUsedIds.has(c.id))
      .sort((a, b) => BELOTE_SEQ_ORDER.indexOf(a.rank) - BELOTE_SEQ_ORDER.indexOf(b.rank));
    let run: StandardCard[] = [];
    const flushRun = () => {
      if (run.length >= 3) {
        const high = run[run.length - 1]!.rank;
        if (run.length >= 5) {
          result.push({ playerId, kind: "cent", points: 100, highRank: high, label: `Cent au ${high}${suitSymbol(suit)} (100)` });
        } else if (run.length === 4) {
          result.push({ playerId, kind: "cinquante", points: 50, highRank: high, label: `Cinquante au ${high}${suitSymbol(suit)} (50)` });
        } else {
          result.push({ playerId, kind: "tierce", points: 20, highRank: high, label: `Tierce au ${high}${suitSymbol(suit)} (20)` });
        }
      }
      run = [];
    };
    for (const c of suited) {
      if (run.length === 0) {
        run.push(c);
      } else {
        const prevIdx = BELOTE_SEQ_ORDER.indexOf(run[run.length - 1]!.rank);
        const curIdx = BELOTE_SEQ_ORDER.indexOf(c.rank);
        if (curIdx === prevIdx + 1) {
          run.push(c);
        } else {
          flushRun();
          run.push(c);
        }
      }
    }
    flushRun();
  }
  return result;
}

export interface BeloteConfig {
  readonly targetScore: number;
  readonly withAnnouncements: boolean;
  readonly allowNoTrumpAllTrump: boolean;
  readonly playerNames?: readonly string[];
}

export type BeloteAction =
  | { readonly type: "take" }
  | { readonly type: "choose_suit"; readonly suit: Suit }
  | { readonly type: "choose_mode"; readonly mode: "no_trump" | "all_trump" }
  | { readonly type: "pass" }
  | { readonly type: "play_card"; readonly cardId: string };

export interface BeloteState extends BaseGameState {
  readonly gameId: "belote";
  readonly config: BeloteConfig;
  readonly phase: "bid_round1" | "bid_round2" | "play" | "game_over";
  readonly dealer: number;
  readonly currentPlayer: number;
  readonly hands: readonly (readonly StandardCard[])[];
  readonly stock: readonly StandardCard[];
  readonly turnedCard: StandardCard | null;
  readonly bidPasses: number;
  readonly taker: number | null;
  readonly trumpSuit: Suit | null;
  readonly mode: BeloteMode;
  readonly currentTrick: readonly TrickPlay<StandardCard>[];
  readonly lastTrick: readonly TrickPlay<StandardCard>[] | null;
  readonly tricksWon: readonly [number, number];
  readonly roundPoints: readonly [number, number];
  readonly announcementPoints: readonly [number, number];
  readonly announcements: readonly BeloteAnnouncement[];
  readonly beloteHolder: number | null;
  readonly beloteDeclaredCount: number; // 0, 1 (belote), 2 (rebelote)
  readonly teamScores: readonly [number, number];
  readonly litigePoints: number;
  readonly redeals: number;
}

export interface BeloteView {
  readonly playerId: number;
  readonly phase: BeloteState["phase"];
  readonly hand: readonly StandardCard[];
  readonly handSizes: readonly number[];
  readonly turnedCard: StandardCard | null;
  readonly dealer: number;
  readonly currentPlayer: number;
  readonly taker: number | null;
  readonly trumpSuit: Suit | null;
  readonly mode: BeloteMode;
  readonly currentTrick: readonly TrickPlay<StandardCard>[];
  readonly tricksWon: readonly [number, number];
  readonly roundPoints: readonly [number, number];
  readonly teamScores: readonly [number, number];
  readonly targetScore: number;
  readonly roundNumber: number;
  readonly config: BeloteConfig;
}

function dealBeloteRound(
  rng: SeededRNG,
  dealer: number,
  config: BeloteConfig,
  teamScores: readonly [number, number],
  litigePoints: number,
  roundNumber: number,
  seed: number,
  playerNames: readonly string[],
  history: readonly GameEvent[],
  redeals = 0,
): BeloteState {
  const deck = rng.shuffle(createDeck32(0));
  const hands: StandardCard[][] = [[], [], [], []];
  let idx = 0;
  // 3 + 2 deal
  for (let p = 0; p < 4; p++) {
    const seat = (dealer + 1 + p) % 4;
    hands[seat]!.push(deck[idx++]!, deck[idx++]!, deck[idx++]!);
  }
  for (let p = 0; p < 4; p++) {
    const seat = (dealer + 1 + p) % 4;
    hands[seat]!.push(deck[idx++]!, deck[idx++]!);
  }
  const turnedCard = deck[idx++]!;
  const stock = deck.slice(idx);

  return {
    gameId: "belote",
    seed,
    rngState: rng.getState(),
    playerNames,
    roundNumber,
    phase: "bid_round1",
    config,
    dealer,
    currentPlayer: (dealer + 1) % 4,
    hands: hands.map((h) => sortStandardCards(h, BELOTE_PLAIN_ORDER) as StandardCard[]),
    stock,
    turnedCard,
    bidPasses: 0,
    taker: null,
    trumpSuit: null,
    mode: "normal",
    currentTrick: [],
    lastTrick: null,
    tricksWon: [0, 0],
    roundPoints: [0, 0],
    announcementPoints: [0, 0],
    announcements: [],
    beloteHolder: null,
    beloteDeclaredCount: 0,
    teamScores,
    litigePoints,
    redeals,
    history,
  };
}

function finalizeDealAfterBid(
  state: BeloteState,
  taker: number,
  trumpSuit: Suit | null,
  mode: BeloteMode,
): { state: BeloteState; events: GameEvent[] } {
  const events: GameEvent[] = [];
  const hands = state.hands.map((h) => [...h]);
  const stock = [...state.stock];
  let idx = 0;

  // Taker receives turnedCard + 2 cards; others receive 3 cards
  for (let p = 0; p < 4; p++) {
    const seat = (state.dealer + 1 + p) % 4;
    if (seat === taker) {
      hands[seat]!.push(state.turnedCard!, stock[idx++]!, stock[idx++]!);
    } else {
      hands[seat]!.push(stock[idx++]!, stock[idx++]!, stock[idx++]!);
    }
  }

  const sortOrder = mode === "all_trump" ? BELOTE_TRUMP_ORDER : BELOTE_PLAIN_ORDER;
  const sortedHands = hands.map((h) => sortStandardCards(h, sortOrder, trumpSuit) as StandardCard[]);

  // Detect Belote-Rebelote holder (K + Q of trump in normal mode)
  let beloteHolder: number | null = null;
  if (mode === "normal" && trumpSuit) {
    for (let p = 0; p < 4; p++) {
      const hasK = sortedHands[p]!.some((c) => c.suit === trumpSuit && c.rank === "K");
      const hasQ = sortedHands[p]!.some((c) => c.suit === trumpSuit && c.rank === "Q");
      if (hasK && hasQ) {
        beloteHolder = p;
        break;
      }
    }
  }

  // Announcements if enabled
  let announcements: BeloteAnnouncement[] = [];
  let annPts: [number, number] = [0, 0];
  if (state.config.withAnnouncements) {
    const allAnn = sortedHands.flatMap((h, p) => detectBeloteAnnouncements(h, p));
    if (allAnn.length > 0) {
      const bestOf = (team: number) =>
        allAnn
          .filter((a) => a.playerId % 2 === team)
          .sort((a, b) => b.points - a.points || BELOTE_SEQ_ORDER.indexOf(b.highRank) - BELOTE_SEQ_ORDER.indexOf(a.highRank))[0];
      const b0 = bestOf(0);
      const b1 = bestOf(1);
      let winningTeam = -1;
      if (b0 && !b1) winningTeam = 0;
      else if (b1 && !b0) winningTeam = 1;
      else if (b0 && b1) {
        if (b0.points > b1.points) winningTeam = 0;
        else if (b1.points > b0.points) winningTeam = 1;
        else {
          const r0 = BELOTE_SEQ_ORDER.indexOf(b0.highRank);
          const r1 = BELOTE_SEQ_ORDER.indexOf(b1.highRank);
          if (r0 > r1) winningTeam = 0;
          else if (r1 > r0) winningTeam = 1;
        }
      }
      if (winningTeam >= 0) {
        announcements = allAnn.filter((a) => a.playerId % 2 === winningTeam);
        annPts[winningTeam] = announcements.reduce((s, a) => s + a.points, 0);
        events.push({
          type: "announcements",
          message: `Annonces Équipe ${winningTeam === 0 ? "N/S" : "E/O"} : ${announcements.map((a) => a.label).join(", ")} (+${annPts[winningTeam]} pts)`,
        });
      }
    }
  }

  return {
    state: {
      ...state,
      phase: "play",
      hands: sortedHands,
      stock: [],
      turnedCard: null,
      taker,
      trumpSuit,
      mode,
      currentPlayer: (state.dealer + 1) % 4,
      beloteHolder,
      announcements,
      announcementPoints: annPts,
    },
    events,
  };
}

export const BeloteEngine: GameEngine<BeloteState, BeloteAction, BeloteConfig, BeloteView> = {
  id: "belote",
  name: "La Belote",
  category: "trick",
  description: "Belote classique (avec/sans annonces, Belote-Rebelote, Dix de der, Capot, Litige, 1000 pts)",
  minPlayers: 4,
  maxPlayers: 4,
  defaultConfig: {
    targetScore: 1000,
    withAnnouncements: true,
    allowNoTrumpAllTrump: false,
  },

  createInitialState(config?: Partial<BeloteConfig>, seed = 42): BeloteState {
    const fullConfig: BeloteConfig = { ...this.defaultConfig, ...config };
    const names = fullConfig.playerNames ?? defaultPlayerNames(4);
    const rng = new SeededRNG(seed);
    const dealer = rng.int(4);
    return dealBeloteRound(rng, dealer, fullConfig, [0, 0], 0, 1, seed, names, [
      { type: "match_start", message: `Nouvelle partie de Belote en ${fullConfig.targetScore} points !` },
    ]);
  },

  getCurrentPlayer(state: BeloteState): number {
    return state.currentPlayer;
  },

  getLegalActions(state: BeloteState, playerId = state.currentPlayer): BeloteAction[] {
    if (state.phase === "game_over" || playerId !== state.currentPlayer) return [];

    if (state.phase === "bid_round1") {
      return [{ type: "take" }, { type: "pass" }];
    }

    if (state.phase === "bid_round2") {
      const actions: BeloteAction[] = [];
      for (const suit of STANDARD_SUITS) {
        if (state.turnedCard && suit !== state.turnedCard.suit) {
          actions.push({ type: "choose_suit", suit });
        }
      }
      if (state.config.allowNoTrumpAllTrump) {
        actions.push({ type: "choose_mode", mode: "no_trump" });
        actions.push({ type: "choose_mode", mode: "all_trump" });
      }
      actions.push({ type: "pass" });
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

  applyAction(state: BeloteState, action: BeloteAction): TransitionResult<BeloteState> {
    const p = state.currentPlayer;
    const pName = state.playerNames[p]!;
    const events: GameEvent[] = [];

    if (state.phase === "bid_round1") {
      if (action.type === "take") {
        const suit = state.turnedCard!.suit;
        events.push({
          type: "bid",
          playerId: p,
          message: `${pName} prend ${formatCardAnsi(state.turnedCard!)} — Atout ${suitFrenchName(suit)} ${suitSymbol(suit)}`,
        });
        const res = finalizeDealAfterBid(state, p, suit, "normal");
        const allEvents = [...events, ...res.events];
        return { state: { ...res.state, history: [...state.history, ...allEvents] }, events: allEvents };
      }
      if (action.type === "pass") {
        events.push({ type: "bid", playerId: p, message: `${pName} passe (tour 1)` });
        const passes = state.bidPasses + 1;
        if (passes >= 4) {
          return {
            state: {
              ...state,
              phase: "bid_round2",
              bidPasses: 0,
              currentPlayer: (state.dealer + 1) % 4,
              history: [...state.history, ...events],
            },
            events,
          };
        }
        return {
          state: {
            ...state,
            bidPasses: passes,
            currentPlayer: (p + 1) % 4,
            history: [...state.history, ...events],
          },
          events,
        };
      }
      throw new Error(`Illegal action ${action.type} in bid_round1`);
    }

    if (state.phase === "bid_round2") {
      if (action.type === "choose_suit") {
        if (state.turnedCard && action.suit === state.turnedCard.suit) {
          throw new Error("Cannot choose turned card suit in round 2");
        }
        events.push({
          type: "bid",
          playerId: p,
          message: `${pName} prend à ${suitFrenchName(action.suit)} ${suitSymbol(action.suit)} (tour 2)`,
        });
        const res = finalizeDealAfterBid(state, p, action.suit, "normal");
        const allEvents = [...events, ...res.events];
        return { state: { ...res.state, history: [...state.history, ...allEvents] }, events: allEvents };
      }
      if (action.type === "choose_mode") {
        const label = action.mode === "no_trump" ? "Sans Atout" : "Tout Atout";
        events.push({ type: "bid", playerId: p, message: `${pName} choisit ${label}` });
        const res = finalizeDealAfterBid(state, p, null, action.mode);
        const allEvents = [...events, ...res.events];
        return { state: { ...res.state, history: [...state.history, ...allEvents] }, events: allEvents };
      }
      if (action.type === "pass") {
        events.push({ type: "bid", playerId: p, message: `${pName} passe (tour 2)` });
        const passes = state.bidPasses + 1;
        if (passes >= 4) {
          events.push({ type: "redeal", message: "Tout le monde passe — nouvelle donne !" });
          const rng = SeededRNG.fromState(state.rngState);
          const nextState = dealBeloteRound(
            rng,
            (state.dealer + 1) % 4,
            state.config,
            state.teamScores,
            state.litigePoints,
            state.roundNumber,
            state.seed,
            state.playerNames,
            [...state.history, ...events],
            state.redeals + 1,
          );
          return { state: nextState, events };
        }
        return {
          state: {
            ...state,
            bidPasses: passes,
            currentPlayer: (p + 1) % 4,
            history: [...state.history, ...events],
          },
          events,
        };
      }
      throw new Error(`Illegal action ${action.type} in bid_round2`);
    }

    // Phase: play
    if (action.type !== "play_card") {
      throw new Error(`Expected play_card in play phase, got ${action.type}`);
    }
    const hand = state.hands[p]!;
    const card = hand.find((c) => c.id === action.cardId);
    if (!card) throw new Error(`Card ${action.cardId} not in player ${p} hand`);

    const legal = getBeloteLegalCards(hand, state.currentTrick, p, {
      trumpSuit: state.trumpSuit,
      mode: state.mode,
      trumpOrder: BELOTE_TRUMP_ORDER,
      plainOrder: BELOTE_PLAIN_ORDER,
    });
    if (!legal.some((c) => c.id === card.id)) {
      throw new Error(`Illegal card ${card.id} played by player ${p}`);
    }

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
        message: `${pName} annonce ${beloteDeclaredCount === 1 ? "Belote !" : "Rebelote ! (+20 pts)"}`,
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

    // Complete trick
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
    const isLastTrick = tricksWon[0] + tricksWon[1] === 8;
    const dixDeDer = isLastTrick ? 10 : 0;
    const roundPoints: [number, number] = [
      state.roundPoints[0] + (winnerTeam === 0 ? trickPts + dixDeDer : 0),
      state.roundPoints[1] + (winnerTeam === 1 ? trickPts + dixDeDer : 0),
    ];

    events.push({
      type: "trick_won",
      playerId: winnerPlay.playerId,
      message: `${state.playerNames[winnerPlay.playerId]} remporte le pli (+${trickPts + dixDeDer} pts${dixDeDer ? " dont 10 de der" : ""})`,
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
          roundPoints,
          beloteDeclaredCount,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    // End of round scoring!
    const takerTeam = state.taker! % 2;
    const defTeam = 1 - takerTeam;
    const beloteTeam = state.beloteHolder !== null && beloteDeclaredCount === 2 ? state.beloteHolder % 2 : -1;
    const beloteBonus: [number, number] = [beloteTeam === 0 ? 20 : 0, beloteTeam === 1 ? 20 : 0];

    let gained: [number, number] = [0, 0];
    let nextLitige = 0;

    if (tricksWon[0] === 8 || tricksWon[1] === 8) {
      const capotTeam = tricksWon[0] === 8 ? 0 : 1;
      gained[capotTeam] = 252 + state.announcementPoints[capotTeam]! + state.litigePoints;
      gained[0] += beloteBonus[0];
      gained[1] += beloteBonus[1];
      events.push({
        type: "round_end",
        message: `CAPOT ! Équipe ${capotTeam === 0 ? "N/S" : "E/O"} marque ${gained[capotTeam]} pts !`,
      });
    } else {
      const totalTaker = roundPoints[takerTeam]! + state.announcementPoints[takerTeam]! + beloteBonus[takerTeam]!;
      const totalDef = roundPoints[defTeam]! + state.announcementPoints[defTeam]! + beloteBonus[defTeam]!;
      if (totalTaker > totalDef) {
        gained[takerTeam] = totalTaker + state.litigePoints;
        gained[defTeam] = totalDef;
        events.push({
          type: "round_end",
          message: `Contrat réussi ! N/S +${gained[0]} | E/O +${gained[1]}`,
        });
      } else if (totalTaker === totalDef) {
        // Litige!
        gained[defTeam] = totalDef;
        gained[takerTeam] = beloteBonus[takerTeam]!;
        nextLitige = roundPoints[takerTeam]! + state.announcementPoints[takerTeam]! + state.litigePoints;
        events.push({
          type: "round_end",
          message: `LITIGE (${totalTaker}-${totalDef}) ! Défense marque ${gained[defTeam]}, ${nextLitige} pts remis en jeu !`,
        });
      } else {
        // Dedans!
        gained[defTeam] = 162 + state.announcementPoints[0] + state.announcementPoints[1] + beloteBonus[defTeam]! + state.litigePoints;
        gained[takerTeam] = beloteBonus[takerTeam]!;
        events.push({
          type: "round_end",
          message: `DEDANS ! Équipe ${takerTeam === 0 ? "N/S" : "E/O"} chute — Défense marque ${gained[defTeam]} pts !`,
        });
      }
    }

    const newScores: [number, number] = [state.teamScores[0] + gained[0], state.teamScores[1] + gained[1]];
    const reachedTarget = newScores[0] >= state.config.targetScore || newScores[1] >= state.config.targetScore;
    const isOver = reachedTarget && newScores[0] !== newScores[1];

    if (isOver) {
      const winTeam = newScores[0] > newScores[1] ? 0 : 1;
      events.push({
        type: "game_over",
        message: `VICTOIRE Équipe ${winTeam === 0 ? "Nord/Sud" : "Est/Ouest"} (${newScores[0]} à ${newScores[1]}) !`,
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
          beloteDeclaredCount,
          teamScores: newScores,
          litigePoints: nextLitige,
          history: [...state.history, ...events],
        },
        events,
      };
    }

    // Start next round
    const rng = SeededRNG.fromState(state.rngState);
    const nextState = dealBeloteRound(
      rng,
      (state.dealer + 1) % 4,
      state.config,
      newScores,
      nextLitige,
      state.roundNumber + 1,
      state.seed,
      state.playerNames,
      [...state.history, ...events],
      0,
    );
    return { state: nextState, events };
  },

  getPlayerView(state: BeloteState, playerId: number): BeloteView {
    return {
      playerId,
      phase: state.phase,
      hand: state.hands[playerId]!,
      handSizes: state.hands.map((h) => h.length),
      turnedCard: state.turnedCard,
      dealer: state.dealer,
      currentPlayer: state.currentPlayer,
      taker: state.taker,
      trumpSuit: state.trumpSuit,
      mode: state.mode,
      currentTrick: state.currentTrick,
      tricksWon: state.tricksWon,
      roundPoints: state.roundPoints,
      teamScores: state.teamScores,
      targetScore: state.config.targetScore,
      roundNumber: state.roundNumber,
      config: state.config,
    };
  },

  isGameOver(state: BeloteState): boolean {
    return state.phase === "game_over";
  },

  getScores(state: BeloteState): GameScore[] {
    return state.playerNames.map((name, i) => ({
      playerId: i,
      name,
      score: state.teamScores[i % 2]!,
      teamId: i % 2,
    }));
  },

  getWinner(state: BeloteState): WinnerInfo | null {
    if (state.phase !== "game_over") return null;
    const winTeam = state.teamScores[0] > state.teamScores[1] ? 0 : 1;
    const winners = winTeam === 0 ? [0, 2] : [1, 3];
    return {
      winners,
      teamWinner: winTeam,
      reason: `Équipe ${winTeam === 0 ? "Nord/Sud" : "Est/Ouest"} gagne ${state.teamScores[winTeam]} à ${state.teamScores[1 - winTeam]}`,
    };
  },

  formatAction(action: BeloteAction, state?: BeloteState): string {
    switch (action.type) {
      case "take":
        return state?.turnedCard ? `Prendre ${formatCardAnsi(state.turnedCard)}` : "Prendre";
      case "pass":
        return "Passer";
      case "choose_suit":
        return `Prendre à ${suitFrenchName(action.suit)} ${suitSymbol(action.suit)}`;
      case "choose_mode":
        return action.mode === "no_trump" ? "Sans Atout" : "Tout Atout";
      case "play_card": {
        if (state) {
          const c = state.hands.flat().find((x) => x.id === action.cardId);
          if (c) return `Jouer ${formatCardAnsi(c)}`;
        }
        return `Jouer ${action.cardId}`;
      }
    }
  },

  renderState(state: BeloteState, viewerId: number | "spectator"): string {
    const lines: string[] = [];
    const trumpLabel =
      state.mode === "no_trump"
        ? "Sans Atout"
        : state.mode === "all_trump"
          ? "Tout Atout"
          : state.trumpSuit
            ? `${suitFrenchName(state.trumpSuit)} ${suitSymbol(state.trumpSuit)}`
            : "Enchères";
    lines.push(
      `${ANSI.bold}${ANSI.brightCyan}═══ LA BELOTE — Donne #${state.roundNumber} | Objectif ${state.config.targetScore} pts ═══${ANSI.reset}`,
    );
    lines.push(
      `Scores : ${ANSI.brightGreen}N/S (${state.playerNames[0]}/${state.playerNames[2]}): ${state.teamScores[0]}${ANSI.reset}  |  ${ANSI.brightYellow}E/O (${state.playerNames[1]}/${state.playerNames[3]}): ${state.teamScores[1]}${ANSI.reset}${state.litigePoints > 0 ? `  [Litige: ${state.litigePoints}]` : ""}`,
    );
    lines.push(
      `Atout : ${ANSI.bold}${trumpLabel}${ANSI.reset}${state.taker !== null ? ` (Preneur: ${state.playerNames[state.taker]})` : ""}${state.turnedCard ? ` | Retourne: ${formatCardAnsi(state.turnedCard)}` : ""} | Plis N/S ${state.tricksWon[0]}-${state.tricksWon[1]} E/O (Manche: ${state.roundPoints[0]}-${state.roundPoints[1]})`,
    );
    if (state.currentTrick.length > 0) {
      const trickStr = state.currentTrick
        .map((tp) => `${state.playerNames[tp.playerId]}:${formatCardAnsi(tp.card)}`)
        .join("  ");
      lines.push(`Table  : ${trickStr}`);
    }
    if (viewerId === "spectator") {
      for (let i = 0; i < 4; i++) {
        const marker = i === state.currentPlayer && state.phase !== "game_over" ? `${ANSI.brightYellow}▶${ANSI.reset}` : " ";
        lines.push(`${marker} ${state.playerNames[i]!.padEnd(6)} (${state.hands[i]!.length}): ${formatHandAnsi(state.hands[i]!)}`);
      }
    } else {
      lines.push(`Votre main (${state.playerNames[viewerId]}): ${formatHandAnsi(state.hands[viewerId]!)}`);
    }
    return lines.join("\n");
  },

  checkInvariants(state: BeloteState): string[] {
    const errs: string[] = [];
    const seen = new Set<string>();
    const add = (c: StandardCard) => {
      if (seen.has(c.id)) errs.push(`Duplicate card ${c.id}`);
      seen.add(c.id);
    };
    state.hands.forEach((h) => h.forEach(add));
    state.stock.forEach(add);
    if (state.turnedCard) add(state.turnedCard);
    state.currentTrick.forEach((tp) => add(tp.card));

    const expected =
      state.phase === "bid_round1" || state.phase === "bid_round2"
        ? 32
        : 32 - (state.tricksWon[0] + state.tricksWon[1]) * 4;
    if (seen.size !== expected) {
      errs.push(`Expected ${expected} active cards, found ${seen.size}`);
    }
    return errs;
  },
};
