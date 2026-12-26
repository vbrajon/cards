// ============================================================
// CLIENT-SIDE TAROT ENGINE FOR SERVERLESS / GITHUB PAGES PWA
// Mirrors the exact serialized session contract of src/ui/server.ts
// so Solo & Duplicate AI Mirror run 100% locally in the browser!
// ============================================================
import { TarotAI, type TarotDifficulty } from "../ai/tarot-ai";
import { suitSymbol, type TarotCard } from "../core/cards";
import {
  createDuplicateStats,
  recordDuplicateResult,
  runDuplicateMirror,
  type DuplicateStats,
} from "../core/duplicate";
import { SeededRNG } from "../core/rng";
import {
  isTarotOudler,
  TAROT_BID_LABEL,
  tarotCardHalfPoints,
  tarotContractThreshold,
  TarotEngine,
  type TarotAction,
  type TarotState,
} from "../games/tarot";

// Anti-clockwise French Tarot order (FFT): Sud -> Est -> Nord -> Ouest -> Sud
const SEAT_KEYS = ["sud", "est", "nord", "ouest"] as const;
const DEFAULT_PLAYER_NAMES = ["Sud", "Est", "Nord", "Ouest"] as const;
const VALID_DIFFICULTIES: readonly TarotDifficulty[] = ["novice", "normal", "expert", "master"];

function normalizeDifficulty(raw?: unknown): TarotDifficulty {
  return typeof raw === "string" && (VALID_DIFFICULTIES as readonly string[]).includes(raw)
    ? (raw as TarotDifficulty)
    : "normal";
}

function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;]*m/g, "").replace(/★/g, "").trim();
}

interface SerializedTarotCard {
  id: string;
  tag: string | null;
  red: boolean;
  isOudler: boolean;
  isTrump: boolean;
  playable: boolean;
  reason?: string;
}

interface AiMirrorRoundInfo {
  passedOut: boolean;
  taker: number | null;
  bidLabel: string;
  multiplier: number;
  attackPoints: number;
  defensePoints: number;
  oudlers: number;
  threshold: number;
  diff: number;
  won: boolean;
  unitScore: number;
  petitAuBoutSide: "attack" | "defense" | null;
  poigneeBonus: number;
  chelemBonus: number;
  deltas: number[];
}

interface RoundHistoryEntry {
  roundNumber: number;
  taker: number;
  won: boolean;
  deltas: number[];
  ai: AiMirrorRoundInfo | null;
}

interface CompletedTrickInfo {
  cards: { seat: string; playerId: number; card: SerializedTarotCard }[];
  winnerId: number;
  trickNumber: number;
}

interface RoundSummaryInfo {
  roundNumber: number;
  taker: number;
  takerName: string;
  bidLabel: string;
  multiplier: number;
  attackPoints: number;
  defensePoints: number;
  oudlers: number;
  threshold: number;
  diff: number;
  won: boolean;
  unitScore: number;
  petitAuBoutSide: "attack" | "defense" | null;
  poigneeBonus: number;
  chelemBonus: number;
  deltas: number[];
  message: string;
  scores: number[];
  lastTrick: { seat: string; playerId: number; card: SerializedTarotCard }[];
  lastTrickWinner: number | null;
  aiRound?: AiMirrorRoundInfo | null;
  duplicate?: {
    humanDelta: number;
    aiDelta: number;
    diff: number;
    verdict: "better" | "equal" | "worse";
    humanSummary: string;
    aiSummary: string;
  } | null;
  duplicateStats?: DuplicateStats | null;
}

interface LocalSession {
  id: string;
  state: TarotState;
  difficulty: TarotDifficulty;
  ais: TarotAI[];
  rng: SeededRNG;
  playerBids: (string | null)[];
  lastEvent: { type: string; message: string; playerId?: number } | null;
  justCompletedTrick: CompletedTrickInfo | null;
  revealedChien: SerializedTarotCard[] | null;
  pendingRoundSummary: RoundSummaryInfo | null;
  roundHistory: RoundHistoryEntry[];
  stepCount: number;
  duplicate: DuplicateStats;
  roundStartState: TarotState;
  lastCompletedRoundStartState: TarotState | null;
}

function cardToAsset(card: TarotCard, playable = false, reason?: string): SerializedTarotCard {
  if (card.kind === "tarot_excuse") {
    return { id: card.id, tag: "Exc", red: false, isOudler: true, isTrump: false, playable, reason };
  }
  if (card.kind === "tarot_trump") {
    return {
      id: card.id,
      tag: card.number === 1 ? "1" : card.number === 21 ? "21" : null,
      red: false,
      isOudler: card.number === 1 || card.number === 21,
      isTrump: true,
      playable,
      reason,
    };
  }
  const rankTag =
    card.rank === 14 ? "R" : card.rank === 13 ? "D" : card.rank === 12 ? "C" : card.rank === 11 ? "V" : String(card.rank);
  const red = card.suit === "hearts" || card.suit === "diamonds";
  return {
    id: card.id,
    tag: `${rankTag}${suitSymbol(card.suit)}\uFE0E`,
    red,
    isOudler: false,
    isTrump: false,
    playable,
    reason,
  };
}

function unplayableReason(state: TarotState, card: TarotCard): string {
  if (state.phase === "discard") {
    if (isTarotOudler(card)) return "Impossible d'écarter un Bout";
    if (card.kind === "tarot_suit" && card.rank === 14) return "Impossible d'écarter un Roi";
    if (card.kind === "tarot_trump") return "Impossible d'écarter un Atout";
    return "Carte non écartable";
  }
  if (state.phase === "play") {
    const firstReal = state.currentTrick.find((tp) => tp.card.kind !== "tarot_excuse");
    if (firstReal?.card.kind === "tarot_suit") {
      return `Vous devez fournir à ${suitSymbol(firstReal.card.suit)}\uFE0E ou couper à l'Atout`;
    }
    if (firstReal?.card.kind === "tarot_trump") {
      return "Vous devez monter à l'Atout (ou jouer l'Excuse)";
    }
  }
  return "Ce n'est pas votre tour";
}

function buildDuplicateStats(history: readonly RoundHistoryEntry[]): DuplicateStats {
  let stats = createDuplicateStats(true);
  for (const h of history) {
    if (!h.ai) continue;
    const humanDelta = h.deltas[0] ?? 0;
    const aiDelta = h.ai.deltas[0] ?? 0;
    const diff = humanDelta - aiDelta;
    const verdict = diff > 0 ? "better" : diff < 0 ? "worse" : "equal";
    stats = recordDuplicateResult(stats, { humanDelta, aiDelta, diff, verdict });
  }
  return stats;
}

function runAiMirrorRound(
  startState: TarotState,
  endState: TarotState,
  difficulty: TarotDifficulty,
): AiMirrorRoundInfo {
  const mirror = runDuplicateMirror(
    TarotEngine,
    startState,
    endState,
    0,
    [new TarotAI(difficulty), new TarotAI(difficulty), new TarotAI(difficulty), new TarotAI(difficulty)],
    { stopOnRoundEnd: true },
  );
  const aiRes = mirror.aiFinalState.lastRoundResult;
  if (mirror.aiPassedOut || !aiRes) {
    return {
      passedOut: true,
      taker: null,
      bidLabel: "Passe générale",
      multiplier: 0,
      attackPoints: 0,
      defensePoints: 0,
      oudlers: 0,
      threshold: 56,
      diff: 0,
      won: false,
      unitScore: 0,
      petitAuBoutSide: null,
      poigneeBonus: 0,
      chelemBonus: 0,
      deltas: [0, 0, 0, 0],
    };
  }
  return {
    passedOut: false,
    taker: aiRes.taker,
    bidLabel: aiRes.bidLabel,
    multiplier: aiRes.multiplier,
    attackPoints: aiRes.attackPoints,
    defensePoints: aiRes.defensePoints,
    oudlers: aiRes.oudlers,
    threshold: aiRes.threshold,
    diff: aiRes.diff,
    won: aiRes.won,
    unitScore: aiRes.unitScore,
    petitAuBoutSide: aiRes.petitAuBoutSide,
    poigneeBonus: aiRes.poigneeBonus,
    chelemBonus: aiRes.chelemBonus,
    deltas: [...aiRes.deltas],
  };
}

function buildRoundSummary(sum: RoundSummaryInfo, dupStats: DuplicateStats): RoundSummaryInfo {
  const ai = sum.aiRound;
  if (!ai) return { ...sum, duplicateStats: dupStats };
  const humanDelta = sum.deltas[0] ?? 0;
  const aiDelta = ai.deltas[0] ?? 0;
  const diff = humanDelta - aiDelta;
  const verdict = diff > 0 ? "better" : diff < 0 ? "worse" : "equal";
  const shortBid = sum.bidLabel.replace(/ \(.*\)/, "");
  const aiShortBid = ai.bidLabel.replace(/ \(.*\)/, "");
  const humanSummary = sum.taker === 0
    ? `Preneur · ${shortBid}`
    : `Défense · ${sum.attackPoints}/${sum.threshold}`;
  const aiSummary = ai.passedOut
    ? "Passe générale"
    : ai.taker === 0
      ? `Preneur · ${aiShortBid}`
      : `Défense · ${ai.attackPoints}/${ai.threshold}`;
  return {
    ...sum,
    duplicate: { humanDelta, aiDelta, diff, verdict, humanSummary, aiSummary },
    duplicateStats: dupStats,
  };
}

function applyAction(session: LocalSession, action: TarotAction) {
  const prev = session.state;
  const actor = prev.currentPlayer;
  const { state: next, events } = TarotEngine.applyAction(prev, action);
  session.state = next;
  session.stepCount++;

  if (prev.phase === "bidding" && action.type === "bid") {
    const shortLabels: Record<string, string> = {
      pass: "Passe",
      prise: "Petite",
      garde: "Garde",
      garde_sans: "Garde Sans",
      garde_contre: "Garde Contre",
    };
    session.playerBids[actor] = shortLabels[action.bid] ?? action.bid;
  }

  if (events.some((e) => e.type === "redeal")) {
    session.playerBids = [null, null, null, null];
    session.justCompletedTrick = null;
    session.revealedChien = null;
    session.roundStartState = next;
  }

  if (prev.phase === "bidding" && next.phase === "discard" && prev.chien.length > 0) {
    session.revealedChien = prev.chien.map((c) => cardToAsset(c, false));
  } else {
    session.revealedChien = null;
  }

  const trickWonEv = events.find((e) => e.type === "trick_won");
  const roundEndEv = events.find((e) => e.type === "round_end");

  if (trickWonEv && prev.phase === "play") {
    const playedCard = prev.hands[actor]!.find((c) => action.type === "play_card" && c.id === action.cardId);
    const fullTrick = playedCard
      ? [...prev.currentTrick, { playerId: actor, card: playedCard }]
      : [...prev.currentTrick];
    session.justCompletedTrick = {
      cards: fullTrick.map((tp) => ({
        seat: SEAT_KEYS[tp.playerId] ?? "sud",
        playerId: tp.playerId,
        card: cardToAsset(tp.card, false),
      })),
      winnerId: trickWonEv.playerId ?? 0,
      trickNumber: prev.tricksPlayed + 1,
    };
  } else {
    session.justCompletedTrick = null;
  }

  if (roundEndEv) {
    const res = next.lastRoundResult;
    session.lastCompletedRoundStartState = session.roundStartState;
    const aiRound = res ? runAiMirrorRound(session.roundStartState, next, session.difficulty) : null;
    const roundDeltas = res ? [...res.deltas] : next.scores.map((sc, i) => sc - (prev.scores[i] ?? 0));
    const roundNum = res?.roundNumber ?? prev.roundNumber;
    const takerIdx = res?.taker ?? prev.taker ?? 0;
    const roundWon = res?.won ?? true;

    session.roundHistory.push({
      roundNumber: roundNum,
      taker: takerIdx,
      won: roundWon,
      deltas: roundDeltas,
      ai: aiRound,
    });
    session.duplicate = buildDuplicateStats(session.roundHistory);

    session.pendingRoundSummary = {
      roundNumber: roundNum,
      taker: takerIdx,
      takerName: res?.takerName ?? (prev.taker !== null ? prev.playerNames[prev.taker]! : ""),
      bidLabel: res?.bidLabel ?? (prev.highestBid ? TAROT_BID_LABEL[prev.highestBid] : ""),
      multiplier: res?.multiplier ?? 1,
      attackPoints: res?.attackPoints ?? 0,
      defensePoints: res?.defensePoints ?? 0,
      oudlers: res?.oudlers ?? 0,
      threshold: res?.threshold ?? 56,
      diff: res?.diff ?? 0,
      won: roundWon,
      unitScore: res?.unitScore ?? 0,
      petitAuBoutSide: res?.petitAuBoutSide ?? null,
      poigneeBonus: res?.poigneeBonus ?? 0,
      chelemBonus: res?.chelemBonus ?? 0,
      deltas: roundDeltas,
      message: stripAnsi(roundEndEv.message),
      scores: [...next.scores],
      lastTrick: session.justCompletedTrick?.cards ?? [],
      lastTrickWinner: session.justCompletedTrick?.winnerId ?? null,
      aiRound,
      duplicate: null,
      duplicateStats: session.duplicate,
    };
    if (!TarotEngine.isGameOver(next)) {
      session.playerBids = [null, null, null, null];
      session.roundStartState = next;
    }
  } else {
    session.pendingRoundSummary = null;
  }

  const noteworthy =
    events.find((e) => e.type === "game_over") ??
    events.find((e) => e.type === "round_end") ??
    events.find((e) => e.type === "petit_au_bout") ??
    events.find((e) => e.type === "poignee") ??
    events.find((e) => e.type === "trick_won") ??
    events.at(-1) ??
    null;

  session.lastEvent = noteworthy
    ? { type: noteworthy.type, message: stripAnsi(noteworthy.message), playerId: noteworthy.playerId }
    : null;
}

function autoCompleteAiDiscard(session: LocalSession, includeSouth: boolean) {
  let guard = 0;
  while (
    session.state.phase === "discard" &&
    (includeSouth || session.state.currentPlayer !== 0) &&
    guard < 12
  ) {
    const dp = session.state.currentPlayer;
    const view = TarotEngine.getPlayerView(session.state, dp);
    const legal = TarotEngine.getLegalActions(session.state, dp);
    if (legal.length === 0) break;
    const chosen = session.ais[dp]!.chooseAction(view, legal, session.rng);
    applyAction(session, chosen);
    guard++;
  }
}

function serialize(session: LocalSession) {
  const s = session.state;
  const legalForCurrent = TarotEngine.getLegalActions(s, s.currentPlayer);
  const myLegalIds = new Set<string>();
  const isMyTurn = s.currentPlayer === 0 && !session.pendingRoundSummary;
  if (isMyTurn) {
    for (const a of legalForCurrent) {
      if (a.type === "play_card" || a.type === "discard_card") myLegalIds.add(a.cardId);
    }
  }

  const myHand = s.hands[0]!.map((c) => {
    const playable = isMyTurn && myLegalIds.has(c.id);
    return cardToAsset(c, playable, playable ? undefined : unplayableReason(s, c));
  });
  const ecartCards = s.phase === "discard" && s.taker === 0
    ? s.ecart.map((c) => cardToAsset(c, false))
    : [];
  const currentTrick = s.currentTrick.map((tp) => ({
    seat: SEAT_KEYS[tp.playerId]!,
    playerId: tp.playerId,
    card: cardToAsset(tp.card, false),
  }));

  const attackHalf = s.attackCards.reduce((acc, c) => acc + tarotCardHalfPoints(c), 0);
  const defenseHalf = s.defenseCards.reduce((acc, c) => acc + tarotCardHalfPoints(c), 0);
  const attackOudlers = s.attackCards.filter(isTarotOudler).length;
  const defenseOudlers = s.defenseCards.filter(isTarotOudler).length;
  const takerOudlersDisplay =
    s.phase === "discard" && s.taker === 0
      ? s.hands[0]!.filter(isTarotOudler).length
      : attackOudlers;

  const dupStats = buildDuplicateStats(session.roundHistory);
  const roundSummary = session.pendingRoundSummary
    ? buildRoundSummary(session.pendingRoundSummary, dupStats)
    : null;

  return {
    sessionId: session.id,
    tableId: null,
    mySeat: 0,
    perspectiveSeat: 0,
    myAutoPlay: false,
    humanSeats: [true, false, false, false],
    autoPlaySeats: [false, true, true, true],
    humanCount: 1,
    spectatorCount: 0,
    phase: s.phase,
    roundNumber: s.roundNumber,
    targetScore: s.config.targetScore,
    dealer: s.dealer,
    dealerSeat: SEAT_KEYS[s.dealer]!,
    currentPlayer: s.currentPlayer,
    currentSeat: SEAT_KEYS[s.currentPlayer]!,
    taker: s.taker,
    takerName: s.taker !== null ? s.playerNames[s.taker] : null,
    highestBid: s.highestBid,
    highestBidLabel: s.highestBid ? TAROT_BID_LABEL[s.highestBid] : null,
    playerNames: s.playerNames,
    scores: s.scores,
    handSizes: s.hands.map((h) => h.length),
    southHand: myHand,
    ecartCards,
    ecartCount: s.ecart.length,
    chienSize: s.chienSize,
    currentTrick,
    justCompletedTrick: session.justCompletedTrick,
    revealedChien: session.revealedChien,
    tricksPlayed: s.tricksPlayed,
    totalTricksPerRound: s.totalTricksPerRound,
    attackPoints: attackHalf / 2,
    defensePoints: defenseHalf / 2,
    attackOudlers: takerOudlersDisplay,
    defenseOudlers,
    contractThreshold: tarotContractThreshold(takerOudlersDisplay),
    playerBids: session.playerBids,
    legalActions: isMyTurn ? legalForCurrent : [],
    lastEvent: session.lastEvent,
    roundSummary,
    roundHistory: session.roundHistory,
    duplicate: dupStats,
    difficulty: session.difficulty,
    isGameOver: TarotEngine.isGameOver(s),
    winner: TarotEngine.getWinner(s),
    stepCount: session.stepCount,
  };
}

let activeSession: LocalSession | null = null;

const TarotLocalEngine = {
  createMatch(options: { seed?: number; targetScore?: number; difficulty?: string } = {}) {
    const seed = typeof options.seed === "number" && Number.isFinite(options.seed)
      ? options.seed
      : Math.floor(Math.random() * 100000);
    const targetScore = options.targetScore ?? 1000;
    const difficulty = normalizeDifficulty(options.difficulty);
    const state = TarotEngine.createInitialState(
      { numPlayers: 4, targetScore, maxRounds: 40, playerNames: [...DEFAULT_PLAYER_NAMES] },
      seed,
    );
    activeSession = {
      id: `local_${Date.now().toString(36)}`,
      state,
      difficulty,
      ais: [new TarotAI(difficulty), new TarotAI(difficulty), new TarotAI(difficulty), new TarotAI(difficulty)],
      rng: new SeededRNG(seed ^ 0x51a7c3),
      playerBids: [null, null, null, null],
      lastEvent: { type: "match_start", message: `Nouvelle partie de Tarot 4 joueurs (objectif ${targetScore} pts)` },
      justCompletedTrick: null,
      revealedChien: null,
      pendingRoundSummary: null,
      roundHistory: [],
      stepCount: 0,
      duplicate: createDuplicateStats(true),
      roundStartState: state,
      lastCompletedRoundStartState: null,
    };
    return serialize(activeSession);
  },

  applyActions(actions: TarotAction[]) {
    if (!activeSession) throw new Error("No active local session");
    let revealedChien: SerializedTarotCard[] | null = null;
    for (const a of actions) {
      applyAction(activeSession, a);
      if (activeSession.revealedChien) revealedChien = activeSession.revealedChien;
    }
    autoCompleteAiDiscard(activeSession, false);
    if (revealedChien) activeSession.revealedChien = revealedChien;
    return serialize(activeSession);
  },

  stepAi() {
    if (!activeSession) throw new Error("No active local session");
    if (!TarotEngine.isGameOver(activeSession.state)) {
      if (activeSession.state.phase === "discard") {
        autoCompleteAiDiscard(activeSession, true);
      } else {
        const p = activeSession.state.currentPlayer;
        const view = TarotEngine.getPlayerView(activeSession.state, p);
        const legal = TarotEngine.getLegalActions(activeSession.state, p);
        const chosen = activeSession.ais[p]!.chooseAction(view, legal, activeSession.rng);
        applyAction(activeSession, chosen);
        const revealedChien = activeSession.revealedChien;
        autoCompleteAiDiscard(activeSession, false);
        if (revealedChien) activeSession.revealedChien = revealedChien;
      }
    }
    return serialize(activeSession);
  },

  replayRound() {
    if (!activeSession) throw new Error("No active local session");
    const hadSummary = Boolean(activeSession.pendingRoundSummary);
    const targetState = hadSummary && activeSession.lastCompletedRoundStartState
      ? activeSession.lastCompletedRoundStartState
      : activeSession.roundStartState;
    if (hadSummary && activeSession.roundHistory.length > 0) {
      activeSession.roundHistory.pop();
    }
    activeSession.duplicate = buildDuplicateStats(activeSession.roundHistory);
    activeSession.state = targetState;
    activeSession.roundStartState = targetState;
    activeSession.playerBids = [null, null, null, null];
    activeSession.justCompletedTrick = null;
    activeSession.revealedChien = null;
    activeSession.pendingRoundSummary = null;
    activeSession.lastEvent = null;
    return serialize(activeSession);
  },

  setDifficulty(difficulty: string) {
    if (!activeSession) return null;
    const norm = normalizeDifficulty(difficulty);
    activeSession.difficulty = norm;
    activeSession.ais = [new TarotAI(norm), new TarotAI(norm), new TarotAI(norm), new TarotAI(norm)];
    return serialize(activeSession);
  },
};

(globalThis as unknown as { TarotLocalEngine: typeof TarotLocalEngine }).TarotLocalEngine = TarotLocalEngine;
