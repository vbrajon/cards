// ============================================================
// CLIENT-SIDE TAROT ENGINE FOR SERVERLESS / GITHUB PAGES PWA
// Mirrors the exact serialized session contract of src/ui/server.ts
// so Solo, 3/4/5 players, Undo, Stats Replay & Duplicate AI Mirror
// run 100% locally in the browser!
// ============================================================
import { TarotAI, type TarotDifficulty } from "../ai/tarot-ai";
import { createTarotDeck78, sortTarotCards, suitSymbol, type Suit, type TarotCard, type TarotSuitRank } from "../core/cards";
import {
  createDuplicateStats,
  recordDuplicateResult,
  runDuplicateMirror,
  type DuplicateStats,
} from "../core/duplicate";
import { SeededRNG } from "../core/rng";
import type { TrickPlay } from "../core/trick";
import {
  evaluateTarotTrickWinner,
  isTarotOudler,
  TAROT_BID_LABEL,
  tarotCardHalfPoints,
  tarotContractThreshold,
  TarotEngine,
  type TarotAction,
  type TarotState,
} from "../games/tarot";

// Anti-clockwise French Tarot order (FFT) for 3, 4, and 5 players
const SEAT_KEYS_BY_COUNT: Record<3 | 4 | 5, readonly string[]> = {
  3: ["south", "east", "west"],
  4: ["south", "east", "north", "west"],
  5: ["south", "east", "north-east", "north-west", "west"],
};

const DEFAULT_NAMES_BY_COUNT: Record<3 | 4 | 5, readonly string[]> = {
  3: ["Sud", "Est", "Ouest"],
  4: ["Sud", "Est", "Nord", "Ouest"],
  5: ["Sud", "Est", "Nord-Est", "Nord-Ouest", "Ouest"],
};

const DEFAULT_MAX_ROUNDS = 10;
const VALID_DIFFICULTIES: readonly TarotDifficulty[] = ["novice", "normal", "expert", "master"];

function normalizeDifficulty(raw?: unknown): TarotDifficulty {
  return typeof raw === "string" && (VALID_DIFFICULTIES as readonly string[]).includes(raw)
    ? (raw as TarotDifficulty)
    : "normal";
}

function normalizeNumPlayers(raw?: unknown): 3 | 4 | 5 {
  const n = Number(raw);
  return n === 3 || n === 5 ? n : 4;
}

function seatKeyFor(playerId: number, numPlayers: 3 | 4 | 5): string {
  const keys = SEAT_KEYS_BY_COUNT[numPlayers];
  return keys[((playerId % numPlayers) + numPlayers) % numPlayers] ?? "south";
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
  chelemDeclared?: boolean;
  chelemBonus: number;
  deltas: number[];
}

interface RoundHistoryEntry {
  roundNumber: number;
  taker: number;
  partner?: number | null;
  won: boolean;
  deltas: number[];
  ai: AiMirrorRoundInfo | null;
}

interface CompletedTrickInfo {
  cards: { seat: string; playerId: number; card: SerializedTarotCard }[];
  winnerId: number;
  trickNumber: number;
}

interface RoundReplayData {
  roundNumber: number;
  dealer: number;
  rngState: number;
  aiRngState: number;
  scoresBefore: number[];
  hands: string[][];
  chien: string[];
}

interface RoundSummaryInfo {
  roundNumber: number;
  taker: number;
  takerName: string;
  partner: number | null;
  calledCard: { suit: Suit; rank: TarotSuitRank } | null;
  bid: string;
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
  chelemDeclared?: boolean;
  chelemBonus: number;
  deltas: number[];
  message: string;
  scores: number[];
  lastTrick: { seat: string; playerId: number; card: SerializedTarotCard }[];
  lastTrickWinner: number | null;
  completedTricks: CompletedTrickInfo[];
  fallenTrumps: number[];
  excusePlayed: boolean;
  initialHands: SerializedTarotCard[][];
  initialChien: SerializedTarotCard[];
  ecartCards: SerializedTarotCard[];
  roundReplayData: RoundReplayData;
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

interface UndoEntry {
  state: TarotState;
  rngState: number;
  playerBids: (string | null)[];
  actor: number;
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
  roundStartRngState: number;
  lastCompletedRoundStartState: TarotState | null;
  lastCompletedRoundStartRngState: number | null;
  undoStack: UndoEntry[];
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
    if (state.tricksPlayed === 0 && state.calledCard && state.currentTrick.length === 0) {
      return "Impossible d'entamer la couleur du Roi appelé sans le jouer";
    }
  }
  return "Ce n'est pas votre tour";
}

function collectFallenTrumps(
  completedTricks: readonly (readonly TrickPlay<TarotCard>[])[],
  extraTrick?: readonly TrickPlay<TarotCard>[] | null,
): { fallenTrumps: number[]; excusePlayed: boolean } {
  const trumps: number[] = [];
  let excusePlayed = false;
  const scan = (trick: readonly TrickPlay<TarotCard>[]) => {
    for (const tp of trick) {
      if (tp.card.kind === "tarot_trump") trumps.push(tp.card.number);
      else if (tp.card.kind === "tarot_excuse") excusePlayed = true;
    }
  };
  for (const t of completedTricks) scan(t);
  if (extraTrick) scan(extraTrick);
  trumps.sort((a, b) => a - b);
  return { fallenTrumps: trumps, excusePlayed };
}

function serializeCompletedTricks(
  completedTricks: readonly (readonly TrickPlay<TarotCard>[])[],
  numPlayers: 3 | 4 | 5,
  extraTrick?: readonly TrickPlay<TarotCard>[] | null,
): CompletedTrickInfo[] {
  const all = extraTrick ? [...completedTricks, extraTrick] : completedTricks;
  return all.map((trick, idx) => ({
    trickNumber: idx + 1,
    winnerId: trick.length > 0 ? evaluateTarotTrickWinner(trick).playerId : 0,
    cards: trick.map((tp) => ({
      seat: seatKeyFor(tp.playerId, numPlayers),
      playerId: tp.playerId,
      card: cardToAsset(tp.card, false),
    })),
  }));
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
  const n = startState.config.numPlayers;
  const mirror = runDuplicateMirror(
    TarotEngine,
    startState,
    endState,
    0,
    Array.from({ length: n }, () => new TarotAI(difficulty)),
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
      deltas: Array(n).fill(0),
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
  const n = prev.config.numPlayers;
  const actor = prev.currentPlayer;

  // Record every Seat-0 card play (human or Auto IA) so "Rejouer le pli" works in all cases
  if (prev.phase === "play" && action.type === "play_card" && actor === 0) {
    session.undoStack.push({
      state: prev,
      rngState: session.rng.getState(),
      playerBids: [...session.playerBids],
      actor,
    });
  }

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
    session.playerBids = Array(n).fill(null);
    session.justCompletedTrick = null;
    session.revealedChien = null;
    session.roundStartState = next;
    session.roundStartRngState = session.rng.getState();
    session.undoStack = [];
  }

  if ((prev.phase === "bidding" || prev.phase === "call_king") && next.phase === "discard" && prev.chien.length > 0) {
    session.revealedChien = prev.chien.map((c) => cardToAsset(c, false));
  } else {
    session.revealedChien = null;
  }

  const trickWonEv = events.find((e) => e.type === "trick_won");
  const roundEndEv = events.find((e) => e.type === "round_end");

  let fullCompletedTrickRaw: TrickPlay<TarotCard>[] | null = null;
  if (trickWonEv && prev.phase === "play") {
    const playedCard = prev.hands[actor]!.find((c) => action.type === "play_card" && c.id === action.cardId);
    fullCompletedTrickRaw = playedCard
      ? [...prev.currentTrick, { playerId: actor, card: playedCard }]
      : [...prev.currentTrick];
    session.justCompletedTrick = {
      cards: fullCompletedTrickRaw.map((tp) => ({
        seat: seatKeyFor(tp.playerId, n),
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
    const roundStart = session.roundStartState;
    const roundStartRng = session.roundStartRngState;
    session.lastCompletedRoundStartState = roundStart;
    session.lastCompletedRoundStartRngState = roundStartRng;
    session.undoStack = [];

    const aiRound = res ? runAiMirrorRound(roundStart, next, session.difficulty) : null;
    const roundDeltas = res ? [...res.deltas] : next.scores.map((sc, i) => sc - (prev.scores[i] ?? 0));
    const roundNum = res?.roundNumber ?? prev.roundNumber;
    const takerIdx = res?.taker ?? prev.taker ?? 0;
    const partnerIdx = res?.partner ?? prev.partner ?? null;
    const roundWon = res?.won ?? true;

    const fallen = collectFallenTrumps(prev.completedTricks, fullCompletedTrickRaw);

    session.roundHistory.push({
      roundNumber: roundNum,
      taker: takerIdx,
      partner: partnerIdx,
      won: roundWon,
      deltas: roundDeltas,
      ai: aiRound,
    });
    session.duplicate = buildDuplicateStats(session.roundHistory);

    session.pendingRoundSummary = {
      roundNumber: roundNum,
      taker: takerIdx,
      takerName: res?.takerName ?? (prev.taker !== null ? prev.playerNames[prev.taker]! : ""),
      partner: partnerIdx,
      calledCard: res?.calledCard ?? prev.calledCard ?? null,
      bid: res?.bid ?? prev.highestBid ?? "prise",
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
      chelemDeclared: Boolean(res?.chelemDeclared ?? prev.chelemDeclared),
      chelemBonus: res?.chelemBonus ?? 0,
      deltas: roundDeltas,
      message: stripAnsi(roundEndEv.message),
      scores: [...next.scores],
      lastTrick: session.justCompletedTrick?.cards ?? [],
      lastTrickWinner: session.justCompletedTrick?.winnerId ?? null,
      completedTricks: serializeCompletedTricks(prev.completedTricks, n, fullCompletedTrickRaw),
      fallenTrumps: fallen.fallenTrumps,
      excusePlayed: fallen.excusePlayed,
      initialHands: roundStart.hands.map((h) => h.map((c) => cardToAsset(c, false))),
      initialChien: roundStart.chien.map((c) => cardToAsset(c, false)),
      ecartCards: prev.committedEcart.map((c) => cardToAsset(c, false)),
      roundReplayData: {
        roundNumber: roundNum,
        dealer: roundStart.dealer,
        rngState: roundStart.rngState,
        aiRngState: roundStartRng,
        scoresBefore: [...roundStart.scores],
        hands: roundStart.hands.map((h) => h.map((c) => c.id)),
        chien: roundStart.chien.map((c) => c.id),
      },
      aiRound,
      duplicate: null,
      duplicateStats: session.duplicate,
    };
    if (!TarotEngine.isGameOver(next)) {
      session.playerBids = Array(n).fill(null);
      session.roundStartState = next;
      session.roundStartRngState = session.rng.getState();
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
  const n = s.config.numPlayers;
  const legalForCurrent = TarotEngine.getLegalActions(s, s.currentPlayer);
  const myLegalIds = new Set<string>();
  const isMyTurn = s.currentPlayer === 0 && !TarotEngine.isGameOver(s);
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
    seat: seatKeyFor(tp.playerId, n),
    playerId: tp.playerId,
    card: cardToAsset(tp.card, false),
  }));

  const liveLastTrick = s.lastTrick
    ? s.lastTrick.map((tp) => ({
        seat: seatKeyFor(tp.playerId, n),
        playerId: tp.playerId,
        card: cardToAsset(tp.card, false),
      }))
    : [];
  const liveLastTrickWinner = s.lastTrick && s.lastTrick.length > 0
    ? evaluateTarotTrickWinner(s.lastTrick).playerId
    : null;
  const fallen = collectFallenTrumps(s.completedTricks, s.currentTrick);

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
    seed: s.seed,
    numPlayers: n,
    maxRounds: s.config.maxRounds,
    mySeat: 0,
    perspectiveSeat: 0,
    myAutoPlay: false,
    humanSeats: Array.from({ length: n }, (_, i) => i === 0),
    autoPlaySeats: Array.from({ length: n }, (_, i) => i !== 0),
    humanCount: 1,
    spectatorCount: 0,
    phase: s.phase,
    roundNumber: s.roundNumber,
    targetScore: s.config.targetScore,
    dealer: s.dealer,
    dealerSeat: seatKeyFor(s.dealer, n),
    currentPlayer: s.currentPlayer,
    currentSeat: seatKeyFor(s.currentPlayer, n),
    taker: s.taker,
    takerName: s.taker !== null ? s.playerNames[s.taker] : null,
    calledCard: s.calledCard,
    partnerRevealed: s.partnerRevealed,
    knownPartner: s.partnerRevealed || s.partner === 0 ? s.partner : null,
    highestBid: s.highestBid,
    highestBidLabel: s.highestBid ? TAROT_BID_LABEL[s.highestBid] : null,
    chelemDeclared: Boolean(s.chelemDeclared),
    playerNames: s.playerNames,
    scores: s.scores,
    handSizes: s.hands.map((h) => h.length),
    southHand: myHand,
    ecartCards,
    ecartCount: s.ecart.length,
    chienSize: s.chienSize,
    currentTrick,
    justCompletedTrick: session.justCompletedTrick,
    lastTrick: liveLastTrick,
    lastTrickWinner: liveLastTrickWinner,
    completedTricks: serializeCompletedTricks(s.completedTricks, n),
    fallenTrumps: fallen.fallenTrumps,
    excusePlayed: fallen.excusePlayed,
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
    canUndoCard: !TarotEngine.isGameOver(s),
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
  createMatch(options: { seed?: number; numPlayers?: number; maxRounds?: number; targetScore?: number; difficulty?: string } = {}) {
    const seed = typeof options.seed === "number" && Number.isFinite(options.seed)
      ? options.seed
      : Math.floor(Math.random() * 100000);
    const numPlayers = normalizeNumPlayers(options.numPlayers);
    const maxRounds = typeof options.maxRounds === "number" && options.maxRounds > 0
      ? Math.floor(options.maxRounds)
      : DEFAULT_MAX_ROUNDS;
    const targetScore = typeof options.targetScore === "number" ? options.targetScore : 0;
    const difficulty = normalizeDifficulty(options.difficulty);
    const playerNames = [...DEFAULT_NAMES_BY_COUNT[numPlayers]];
    const state = TarotEngine.createInitialState(
      { numPlayers, targetScore, maxRounds, playerNames },
      seed,
    );
    const rng = new SeededRNG(seed ^ 0x51a7c3);
    activeSession = {
      id: `local_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      state,
      difficulty,
      ais: Array.from({ length: numPlayers }, () => new TarotAI(difficulty)),
      rng,
      playerBids: Array(numPlayers).fill(null),
      lastEvent: { type: "match_start", message: `Nouvelle partie de Tarot ${numPlayers} joueurs (${maxRounds} donnes)` },
      justCompletedTrick: null,
      revealedChien: null,
      pendingRoundSummary: null,
      roundHistory: [],
      stepCount: 0,
      duplicate: createDuplicateStats(true),
      roundStartState: state,
      roundStartRngState: rng.getState(),
      lastCompletedRoundStartState: null,
      lastCompletedRoundStartRngState: null,
      undoStack: [],
    };
    return serialize(activeSession);
  },

  replaySavedRound(options: {
    seed: number;
    numPlayers: number;
    difficulty?: string;
    maxRounds?: number;
    playerNames?: string[];
    round: RoundReplayData;
    priorHistory?: RoundHistoryEntry[];
  }) {
    const numPlayers = normalizeNumPlayers(options.numPlayers);
    const difficulty = normalizeDifficulty(options.difficulty);
    const maxRounds = typeof options.maxRounds === "number" && options.maxRounds > 0
      ? Math.floor(options.maxRounds)
      : DEFAULT_MAX_ROUNDS;
    const playerNames = Array.isArray(options.playerNames) && options.playerNames.length === numPlayers
      ? [...options.playerNames]
      : [...DEFAULT_NAMES_BY_COUNT[numPlayers]];
    const deck = createTarotDeck78();
    const byId = new Map(deck.map((c) => [c.id, c]));
    const round = options.round;
    const chienSize = numPlayers === 5 ? 3 : 6;
    const cardsPerPlayer = (78 - chienSize) / numPlayers;

    const hands = round.hands.map((ids) =>
      sortTarotCards(ids.map((id) => byId.get(id)!).filter(Boolean)),
    );
    const chien = round.chien.map((id) => byId.get(id)!).filter(Boolean);
    const scores = Array.isArray(round.scoresBefore) && round.scoresBefore.length === numPlayers
      ? [...round.scoresBefore]
      : Array(numPlayers).fill(0);

    const state: TarotState = {
      gameId: "tarot",
      seed: options.seed,
      rngState: round.rngState,
      playerNames,
      roundNumber: round.roundNumber,
      phase: "bidding",
      config: { numPlayers, targetScore: 0, maxRounds, playerNames },
      dealer: round.dealer,
      currentPlayer: (round.dealer + 1) % numPlayers,
      hands,
      chien,
      chienSize,
      ecart: [],
      bidsDone: 0,
      passedPlayers: Array(numPlayers).fill(false),
      highestBid: null,
      taker: null,
      calledCard: null,
      partner: null,
      partnerRevealed: false,
      currentTrick: [],
      lastTrick: null,
      completedTricks: [],
      committedEcart: [],
      tricksPlayed: 0,
      totalTricksPerRound: cardsPerPlayer,
      attackCards: [],
      defenseCards: [],
      attackTricksWon: 0,
      defenseTricksWon: 0,
      excusePlayedByAttack: null,
      excuseWonBySameSide: null,
      petitAuBoutSide: null,
      poigneeBonus: 0,
      chelemDeclared: false,
      scores,
      lastRoundResult: null,
      history: [{ type: "match_start", message: `Rejeu de la donne #${round.roundNumber}` }],
    };

    const rng = SeededRNG.fromState(round.aiRngState);
    const priorHistory = Array.isArray(options.priorHistory) ? options.priorHistory.map((h) => ({ ...h })) : [];

    activeSession = {
      id: `replay_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      state,
      difficulty,
      ais: Array.from({ length: numPlayers }, () => new TarotAI(difficulty)),
      rng,
      playerBids: Array(numPlayers).fill(null),
      lastEvent: { type: "replay_saved", message: `Rejeu de la donne #${round.roundNumber}` },
      justCompletedTrick: null,
      revealedChien: null,
      pendingRoundSummary: null,
      roundHistory: priorHistory,
      stepCount: 0,
      duplicate: buildDuplicateStats(priorHistory),
      roundStartState: state,
      roundStartRngState: rng.getState(),
      lastCompletedRoundStartState: null,
      lastCompletedRoundStartRngState: null,
      undoStack: [],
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

  undoLastCard() {
    if (!activeSession) throw new Error("No active local session");
    const n = activeSession.state.config.numPlayers;
    const entry = activeSession.undoStack.pop();
    if (entry) {
      activeSession.state = entry.state;
      activeSession.rng = SeededRNG.fromState(entry.rngState);
      activeSession.playerBids = [...entry.playerBids];
      activeSession.justCompletedTrick = null;
      activeSession.revealedChien = null;
      activeSession.pendingRoundSummary = null;
      activeSession.lastEvent = { type: "undo", message: "Pli repris — rejouez votre carte" };
      return serialize(activeSession);
    }
    // No card played yet by Seat 0 in this deal: cleanly rewind to the start of the current deal
    activeSession.state = activeSession.roundStartState;
    activeSession.rng = SeededRNG.fromState(activeSession.roundStartRngState);
    activeSession.playerBids = Array(n).fill(null);
    activeSession.justCompletedTrick = null;
    activeSession.revealedChien = null;
    activeSession.pendingRoundSummary = null;
    activeSession.undoStack = [];
    activeSession.lastEvent = { type: "undo", message: "Donne reprise depuis le début" };
    return serialize(activeSession);
  },

  clearPendingSummary() {
    if (!activeSession) return null;
    activeSession.pendingRoundSummary = null;
    return serialize(activeSession);
  },

  replayRound() {
    if (!activeSession) throw new Error("No active local session");
    const n = activeSession.state.config.numPlayers;
    const hadSummary = Boolean(activeSession.pendingRoundSummary);
    const targetState = hadSummary && activeSession.lastCompletedRoundStartState
      ? activeSession.lastCompletedRoundStartState
      : activeSession.roundStartState;
    const targetRngState = hadSummary && activeSession.lastCompletedRoundStartRngState !== null
      ? activeSession.lastCompletedRoundStartRngState
      : activeSession.roundStartRngState;
    if (hadSummary && activeSession.roundHistory.length > 0) {
      activeSession.roundHistory.pop();
    }
    activeSession.duplicate = buildDuplicateStats(activeSession.roundHistory);
    activeSession.state = targetState;
    activeSession.roundStartState = targetState;
    activeSession.roundStartRngState = targetRngState;
    activeSession.rng = SeededRNG.fromState(targetRngState);
    activeSession.playerBids = Array(n).fill(null);
    activeSession.justCompletedTrick = null;
    activeSession.revealedChien = null;
    activeSession.pendingRoundSummary = null;
    activeSession.undoStack = [];
    activeSession.lastEvent = null;
    return serialize(activeSession);
  },

  setDifficulty(difficulty: string) {
    if (!activeSession) return null;
    const n = activeSession.state.config.numPlayers;
    const norm = normalizeDifficulty(difficulty);
    activeSession.difficulty = norm;
    activeSession.ais = Array.from({ length: n }, () => new TarotAI(norm));
    return serialize(activeSession);
  },

  exportSession() {
    if (!activeSession) return null;
    const slimState = (st: TarotState): TarotState => ({ ...st, history: [] });
    return {
      v: 1,
      id: activeSession.id,
      state: slimState(activeSession.state),
      difficulty: activeSession.difficulty,
      rngState: activeSession.rng.getState(),
      playerBids: [...activeSession.playerBids],
      lastEvent: activeSession.lastEvent,
      pendingRoundSummary: activeSession.pendingRoundSummary,
      roundHistory: activeSession.roundHistory,
      stepCount: activeSession.stepCount,
      roundStartState: slimState(activeSession.roundStartState),
      roundStartRngState: activeSession.roundStartRngState,
      lastCompletedRoundStartState: activeSession.lastCompletedRoundStartState
        ? slimState(activeSession.lastCompletedRoundStartState)
        : null,
      lastCompletedRoundStartRngState: activeSession.lastCompletedRoundStartRngState,
      undoStack: activeSession.undoStack.slice(-24).map((u) => ({
        state: slimState(u.state),
        rngState: u.rngState,
        playerBids: [...u.playerBids],
        actor: u.actor,
      })),
    };
  },

  importSession(saved: Record<string, unknown> | null | undefined) {
    if (!saved || saved.v !== 1 || !saved.state || typeof saved.state !== "object") return null;
    const st = saved.state as TarotState;
    const n = normalizeNumPlayers(st.config?.numPlayers);
    if (!Array.isArray(st.hands) || st.hands.length !== n || !Array.isArray(st.scores)) return null;
    const difficulty = normalizeDifficulty(saved.difficulty);
    const rngState = typeof saved.rngState === "number" ? saved.rngState : st.rngState;
    const roundHistory = Array.isArray(saved.roundHistory) ? (saved.roundHistory as RoundHistoryEntry[]) : [];
    const roundStartState = (saved.roundStartState as TarotState | undefined) ?? st;
    const roundStartRngState = typeof saved.roundStartRngState === "number" ? saved.roundStartRngState : rngState;
    activeSession = {
      id: typeof saved.id === "string" ? saved.id : `restored_${Date.now().toString(36)}`,
      state: st,
      difficulty,
      ais: Array.from({ length: n }, () => new TarotAI(difficulty)),
      rng: SeededRNG.fromState(rngState),
      playerBids: Array.isArray(saved.playerBids) && saved.playerBids.length === n
        ? (saved.playerBids as (string | null)[])
        : Array(n).fill(null),
      lastEvent: (saved.lastEvent as LocalSession["lastEvent"]) ?? null,
      justCompletedTrick: null,
      revealedChien: null,
      pendingRoundSummary: (saved.pendingRoundSummary as RoundSummaryInfo | null) ?? null,
      roundHistory,
      stepCount: typeof saved.stepCount === "number" ? saved.stepCount : 0,
      duplicate: buildDuplicateStats(roundHistory),
      roundStartState,
      roundStartRngState,
      lastCompletedRoundStartState: (saved.lastCompletedRoundStartState as TarotState | null) ?? null,
      lastCompletedRoundStartRngState:
        typeof saved.lastCompletedRoundStartRngState === "number" ? saved.lastCompletedRoundStartRngState : null,
      undoStack: Array.isArray(saved.undoStack) ? (saved.undoStack as UndoEntry[]) : [],
    };
    return serialize(activeSession);
  },
};

(globalThis as unknown as { TarotLocalEngine: typeof TarotLocalEngine }).TarotLocalEngine = TarotLocalEngine;
