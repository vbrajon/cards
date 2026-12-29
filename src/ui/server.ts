import { existsSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { extname, normalize, resolve } from "node:path";
import type { ServerWebSocket } from "bun";
import { TarotAI, type TarotDifficulty } from "../ai/tarot-ai";
import { suitSymbol, type Suit, type TarotCard, type TarotSuitRank } from "../core/cards";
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
import {
  createDuplicateStats,
  recordDuplicateResult,
  runDuplicateMirror,
  type DuplicateStats,
} from "../core/duplicate";

const UI_DIR = resolve(import.meta.dir);
const PORT = Number(process.env.PORT ?? 3000);

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
};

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
const AI_STEP_MS = 420;
const TRICK_HOLD_MS = 1050;
const DISCONNECT_GRACE_MS = 3500;

export interface SerializedTarotCard {
  id: string;
  tag: string | null;
  red: boolean;
  isOudler: boolean;
  isTrump: boolean;
  playable: boolean;
  reason?: string;
}

export interface AiMirrorRoundInfo {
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

export interface RoundHistoryEntry {
  roundNumber: number;
  taker: number;
  partner?: number | null;
  won: boolean;
  deltas: number[];
  ai: AiMirrorRoundInfo | null;
}

export interface DuplicateRoundSummary {
  humanDelta: number;
  aiDelta: number;
  diff: number;
  verdict: "better" | "equal" | "worse";
  humanSummary: string;
  aiSummary: string;
}

export interface RoundReplayData {
  roundNumber: number;
  dealer: number;
  rngState: number;
  aiRngState: number;
  scoresBefore: number[];
  hands: string[][];
  chien: string[];
}

export interface RoundSummaryInfo {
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
  duplicate?: DuplicateRoundSummary | null;
  duplicateStats?: DuplicateStats | null;
}

interface CompletedTrickInfo {
  cards: { seat: string; playerId: number; card: SerializedTarotCard }[];
  winnerId: number;
  trickNumber: number;
}

interface UndoEntry {
  state: TarotState;
  rngState: number;
  playerBids: (string | null)[];
  actor: number;
}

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

interface TarotSession {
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
  lastCompletedRoundEndState: TarotState | null;
  preRoundDuplicate: DuplicateStats | null;
  undoStack: UndoEntry[];
}

interface SeatControl {
  clientId: string | null;
  name: string | null;
  autoPlay: boolean;
  disconnectTimer: ReturnType<typeof setTimeout> | null;
}

interface WsClientData {
  tableId: string;
  clientId: string;
  playerName: string | null;
}

interface SharedTable {
  id: string;
  session: TarotSession;
  seats: SeatControl[];
  clients: Set<ServerWebSocket<WsClientData>>;
  aiTimer: ReturnType<typeof setTimeout> | null;
  trickHoldTimer: ReturnType<typeof setTimeout> | null;
  chienHoldTimer: ReturnType<typeof setTimeout> | null;
  queuedRoundSummary: RoundSummaryInfo | null;
}

const sessions = new Map<string, TarotSession>();
const tables = new Map<string, SharedTable>();

function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;]*m/g, "").replace(/★/g, "").trim();
}

function cardToAsset(card: TarotCard, playable = false, reason?: string): SerializedTarotCard {
  if (card.kind === "tarot_excuse") {
    return {
      id: card.id,
      tag: "Exc",
      red: false,
      isOudler: true,
      isTrump: false,
      playable,
      reason,
    };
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

function relativeSeatKey(playerId: number, viewerSeat: number, numPlayers: 3 | 4 | 5): string {
  const keys = SEAT_KEYS_BY_COUNT[numPlayers];
  const offset = ((playerId - viewerSeat) % numPlayers + numPlayers) % numPlayers;
  return keys[offset] ?? "south";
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
  viewerSeat: number,
  numPlayers: 3 | 4 | 5,
  extraTrick?: readonly TrickPlay<TarotCard>[] | null,
): CompletedTrickInfo[] {
  const all = extraTrick ? [...completedTricks, extraTrick] : completedTricks;
  return all.map((trick, idx) => ({
    trickNumber: idx + 1,
    winnerId: trick.length > 0 ? evaluateTarotTrickWinner(trick).playerId : 0,
    cards: trick.map((tp) => ({
      seat: relativeSeatKey(tp.playerId, viewerSeat, numPlayers),
      playerId: tp.playerId,
      card: cardToAsset(tp.card, false),
    })),
  }));
}

function serializeSessionForViewer(
  session: TarotSession,
  viewerSeat: number | null,
  table?: SharedTable,
) {
  const s = session.state;
  const n = s.config.numPlayers;
  const perspectiveSeat = viewerSeat ?? 0;
  const isSeatedHuman = viewerSeat !== null;
  const legalForCurrent = TarotEngine.getLegalActions(s, s.currentPlayer);
  const myLegalIds = new Set<string>();
  const holdBlocksTurn = Boolean(table && (session.justCompletedTrick || session.revealedChien || session.pendingRoundSummary));
  const isMyTurn = isSeatedHuman && s.currentPlayer === viewerSeat && !holdBlocksTurn && !TarotEngine.isGameOver(s);

  if (isMyTurn) {
    for (const a of legalForCurrent) {
      if (a.type === "play_card" || a.type === "discard_card") myLegalIds.add(a.cardId);
    }
  }

  const hiddenChienIds =
    table && session.revealedChien && viewerSeat === s.taker
      ? new Set(session.revealedChien.map((c) => c.id))
      : null;

  const myHand = isSeatedHuman
    ? s.hands[viewerSeat]!
        .filter((c) => !hiddenChienIds || !hiddenChienIds.has(c.id))
        .map((c) => {
          const playable = isMyTurn && myLegalIds.has(c.id);
          return cardToAsset(c, playable, playable ? undefined : unplayableReason(s, c));
        })
    : [];

  const ecartCards =
    s.phase === "discard" && viewerSeat === s.taker
      ? s.ecart.map((c) => cardToAsset(c, false))
      : [];

  const currentTrick = s.currentTrick.map((tp) => ({
    seat: relativeSeatKey(tp.playerId, perspectiveSeat, n),
    playerId: tp.playerId,
    card: cardToAsset(tp.card, false),
  }));

  const justCompletedTrick = session.justCompletedTrick
    ? {
        ...session.justCompletedTrick,
        cards: session.justCompletedTrick.cards.map((tp) => ({
          ...tp,
          seat: relativeSeatKey(tp.playerId, perspectiveSeat, n),
        })),
      }
    : null;

  const liveLastTrick = s.lastTrick
    ? s.lastTrick.map((tp) => ({
        seat: relativeSeatKey(tp.playerId, perspectiveSeat, n),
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
    s.phase === "discard" && s.taker !== null && s.taker === viewerSeat
      ? s.hands[viewerSeat]!.filter(isTarotOudler).length
      : attackOudlers;

  const humanSeats = table
    ? table.seats.map((seat) => seat.clientId !== null)
    : Array.from({ length: n }, (_, i) => i === 0);
  const autoPlaySeats = table
    ? table.seats.map((seat) => seat.clientId === null || seat.autoPlay)
    : Array.from({ length: n }, (_, i) => i !== 0);
  const humanCount = humanSeats.filter(Boolean).length;

  const viewerDupStats = buildViewerDuplicateStats(session.roundHistory, perspectiveSeat);
  const viewerRoundSummary = session.pendingRoundSummary
    ? buildViewerRoundSummary(session.pendingRoundSummary, perspectiveSeat, viewerDupStats)
    : null;

  const canUndoCard = isSeatedHuman && !TarotEngine.isGameOver(s);

  return {
    sessionId: session.id,
    tableId: table?.id ?? null,
    seed: s.seed,
    numPlayers: n,
    maxRounds: s.config.maxRounds,
    mySeat: viewerSeat,
    perspectiveSeat,
    myAutoPlay: table && viewerSeat !== null ? table.seats[viewerSeat]!.autoPlay : false,
    humanSeats,
    autoPlaySeats,
    humanCount,
    spectatorCount: table ? Math.max(0, table.clients.size - humanCount) : 0,
    phase: s.phase,
    roundNumber: s.roundNumber,
    targetScore: s.config.targetScore,
    dealer: s.dealer,
    dealerSeat: relativeSeatKey(s.dealer, perspectiveSeat, n),
    currentPlayer: s.currentPlayer,
    currentSeat: relativeSeatKey(s.currentPlayer, perspectiveSeat, n),
    taker: s.taker,
    takerName: s.taker !== null ? s.playerNames[s.taker] : null,
    calledCard: s.calledCard,
    partnerRevealed: s.partnerRevealed,
    knownPartner: s.partnerRevealed || (viewerSeat !== null && s.partner === viewerSeat) ? s.partner : null,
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
    justCompletedTrick,
    lastTrick: liveLastTrick,
    lastTrickWinner: liveLastTrickWinner,
    completedTricks: serializeCompletedTricks(s.completedTricks, perspectiveSeat, n),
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
    canUndoCard,
    lastEvent: session.lastEvent,
    roundSummary: viewerRoundSummary,
    roundHistory: session.roundHistory,
    duplicate: viewerDupStats,
    difficulty: session.difficulty,
    isGameOver: TarotEngine.isGameOver(s),
    winner: TarotEngine.getWinner(s),
    stepCount: session.stepCount,
  };
}

function serializeSession(session: TarotSession) {
  return serializeSessionForViewer(session, 0);
}

function buildViewerDuplicateStats(
  history: readonly RoundHistoryEntry[],
  seatIndex: number,
): DuplicateStats {
  let stats = createDuplicateStats(true);
  for (const h of history) {
    if (!h.ai) continue;
    const humanDelta = h.deltas[seatIndex] ?? 0;
    const aiDelta = h.ai.deltas[seatIndex] ?? 0;
    const diff = humanDelta - aiDelta;
    const verdict = diff > 0 ? "better" : diff < 0 ? "worse" : "equal";
    stats = recordDuplicateResult(stats, { humanDelta, aiDelta, diff, verdict });
  }
  return stats;
}

function buildViewerRoundSummary(
  sum: RoundSummaryInfo,
  seatIndex: number,
  dupStats: DuplicateStats,
): RoundSummaryInfo {
  const n = (sum.deltas.length === 3 || sum.deltas.length === 5 ? sum.deltas.length : 4) as 3 | 4 | 5;
  const completedTricks = sum.completedTricks.map((t) => ({
    ...t,
    cards: t.cards.map((tp) => ({
      ...tp,
      seat: relativeSeatKey(tp.playerId, seatIndex, n),
    })),
  }));
  const ai = sum.aiRound;
  if (!ai) return { ...sum, completedTricks, duplicateStats: dupStats };
  const humanDelta = sum.deltas[seatIndex] ?? 0;
  const aiDelta = ai.deltas[seatIndex] ?? 0;
  const diff = humanDelta - aiDelta;
  const verdict = diff > 0 ? "better" : diff < 0 ? "worse" : "equal";
  const shortBid = sum.bidLabel.replace(/ \(.*\)/, "");
  const aiShortBid = ai.bidLabel.replace(/ \(.*\)/, "");
  const humanSummary = sum.taker === seatIndex
    ? `Preneur · ${shortBid}`
    : `Défense · ${sum.attackPoints}/${sum.threshold}`;
  const aiSummary = ai.passedOut
    ? "Passe générale"
    : ai.taker === seatIndex
      ? `Preneur · ${aiShortBid}`
      : `Défense · ${ai.attackPoints}/${ai.threshold}`;
  return {
    ...sum,
    completedTricks,
    duplicate: {
      humanDelta,
      aiDelta,
      diff,
      verdict,
      humanSummary,
      aiSummary,
    },
    duplicateStats: dupStats,
  };
}

function runAiMirrorRound(
  startState: TarotState,
  endState: TarotState,
  difficulty: TarotDifficulty = "normal",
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

function applySessionAction(session: TarotSession, action: TarotAction) {
  const prev = session.state;
  const n = prev.config.numPlayers;
  const actor = prev.currentPlayer;

  if (prev.phase === "play" && action.type === "play_card") {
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

  // Reveal the chien cards whenever bidding (or call_king in 5p) concludes on Petite or Garde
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
        seat: relativeSeatKey(tp.playerId, 0, n),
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
    session.lastCompletedRoundEndState = next;
    session.preRoundDuplicate = session.duplicate;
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
    session.duplicate = buildViewerDuplicateStats(session.roundHistory, 0);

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
      completedTricks: serializeCompletedTricks(prev.completedTricks, 0, n, fullCompletedTrickRaw),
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

function undoSessionLastCard(session: TarotSession, actorSeat: number): boolean {
  const n = session.state.config.numPlayers;
  let idx = -1;
  for (let i = session.undoStack.length - 1; i >= 0; i--) {
    if (session.undoStack[i]!.actor === actorSeat) {
      idx = i;
      break;
    }
  }
  if (idx !== -1) {
    const entry = session.undoStack[idx]!;
    session.undoStack.length = idx;
    session.state = entry.state;
    session.rng = SeededRNG.fromState(entry.rngState);
    session.playerBids = [...entry.playerBids];
    session.justCompletedTrick = null;
    session.revealedChien = null;
    session.pendingRoundSummary = null;
    session.lastEvent = { type: "undo", message: "Pli repris — rejouez votre carte" };
    return true;
  }
  session.state = session.roundStartState;
  session.rng = SeededRNG.fromState(session.roundStartRngState);
  session.playerBids = Array(n).fill(null);
  session.justCompletedTrick = null;
  session.revealedChien = null;
  session.pendingRoundSummary = null;
  session.undoStack = [];
  session.lastEvent = { type: "undo", message: "Donne reprise depuis le début" };
  return true;
}

function setSessionDifficulty(session: TarotSession, difficulty: TarotDifficulty) {
  const n = session.state.config.numPlayers;
  session.difficulty = difficulty;
  session.ais = Array.from({ length: n }, () => new TarotAI(difficulty));
}

function createTarotSession(
  options: {
    seed?: number;
    numPlayers?: number;
    maxRounds?: number;
    targetScore?: number;
    id?: string;
    difficulty?: TarotDifficulty;
    duplicate?: boolean;
    duplicata?: boolean;
  } = {},
): TarotSession {
  const seed = options.seed ?? Math.floor(Math.random() * 100000);
  const numPlayers = normalizeNumPlayers(options.numPlayers);
  const maxRounds = typeof options.maxRounds === "number" && options.maxRounds > 0
    ? Math.floor(options.maxRounds)
    : DEFAULT_MAX_ROUNDS;
  const targetScore = typeof options.targetScore === "number" ? options.targetScore : 0;
  const difficulty = normalizeDifficulty(options.difficulty);
  const playerNames = [...DEFAULT_NAMES_BY_COUNT[numPlayers]];
  const state = TarotEngine.createInitialState(
    {
      numPlayers,
      targetScore,
      maxRounds,
      playerNames,
    },
    seed,
  );
  const id = options.id ?? `t_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const duplicate = createDuplicateStats(true);
  const rng = new SeededRNG(seed ^ 0x51a7c3);
  const session: TarotSession = {
    id,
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
    duplicate,
    roundStartState: state,
    roundStartRngState: rng.getState(),
    lastCompletedRoundStartState: null,
    lastCompletedRoundStartRngState: null,
    lastCompletedRoundEndState: null,
    preRoundDuplicate: null,
    undoStack: [],
  };
  sessions.set(id, session);
  return session;
}

// ============================================================
// SHARED MULTIPLAYER TABLES (Human joins -> replaces an AI!)
// ============================================================

function makeEmptySeat(): SeatControl {
  return { clientId: null, name: null, autoPlay: false, disconnectTimer: null };
}

function getOrCreateTable(tableId: string): SharedTable {
  let table = tables.get(tableId);
  if (!table) {
    const session = createTarotSession({ id: `table_${tableId}`, numPlayers: 4 });
    table = {
      id: tableId,
      session,
      seats: Array.from({ length: session.state.config.numPlayers }, () => makeEmptySeat()),
      clients: new Set(),
      aiTimer: null,
      trickHoldTimer: null,
      chienHoldTimer: null,
      queuedRoundSummary: null,
    };
    tables.set(tableId, table);
  }
  return table;
}

function findClientSeat(table: SharedTable, clientId: string): number | null {
  for (let i = 0; i < table.seats.length; i++) {
    if (table.seats[i]!.clientId === clientId) return i;
  }
  return null;
}

function hasActiveClients(table: SharedTable): boolean {
  return table.clients.size > 0;
}

function syncTablePlayerNames(table: SharedTable) {
  const n = table.session.state.config.numPlayers;
  const defaults = DEFAULT_NAMES_BY_COUNT[n];
  const nextNames = table.seats.slice(0, n).map((seat, i) => seat.name?.trim() || defaults[i]!);
  table.session.state = { ...table.session.state, playerNames: nextNames };
}

function broadcastTable(table: SharedTable) {
  syncTablePlayerNames(table);
  for (const ws of table.clients) {
    const seat = findClientSeat(table, ws.data.clientId);
    const payload = serializeSessionForViewer(table.session, seat, table);
    try {
      ws.send(JSON.stringify({ type: "state", state: payload }));
    } catch {}
  }
}

function clearTableTimers(table: SharedTable) {
  if (table.aiTimer) {
    clearTimeout(table.aiTimer);
    table.aiTimer = null;
  }
  if (table.trickHoldTimer) {
    clearTimeout(table.trickHoldTimer);
    table.trickHoldTimer = null;
  }
  if (table.chienHoldTimer) {
    clearTimeout(table.chienHoldTimer);
    table.chienHoldTimer = null;
  }
}

function finishChienReveal(table: SharedTable) {
  if (table.chienHoldTimer) {
    clearTimeout(table.chienHoldTimer);
    table.chienHoldTimer = null;
  }
  if (!table.session.revealedChien) return;
  table.session.revealedChien = null;
  autoCompleteAiDiscard(table.session, (pid) => isSeatAiControlled(table, pid));
  broadcastTable(table);
  scheduleTableAi(table);
}

function hasManualHuman(table: SharedTable): boolean {
  return table.seats.some((s) => s.clientId !== null && !s.autoPlay);
}

function isSeatAiControlled(table: SharedTable, seatIdx: number): boolean {
  const seat = table.seats[seatIdx];
  return !seat || seat.clientId === null || seat.autoPlay;
}

function autoCompleteAiDiscard(session: TarotSession, isAiFn: (playerId: number) => boolean) {
  let guard = 0;
  while (
    session.state.phase === "discard" &&
    isAiFn(session.state.currentPlayer) &&
    guard < 12
  ) {
    const dp = session.state.currentPlayer;
    const view = TarotEngine.getPlayerView(session.state, dp);
    const legal = TarotEngine.getLegalActions(session.state, dp);
    if (legal.length === 0) break;
    const chosen = session.ais[dp]!.chooseAction(view, legal, session.rng);
    applySessionAction(session, chosen);
    guard++;
  }
}

function scheduleTableAi(table: SharedTable) {
  if (table.aiTimer) {
    clearTimeout(table.aiTimer);
    table.aiTimer = null;
  }
  if (!hasActiveClients(table)) return;
  if (table.trickHoldTimer || table.chienHoldTimer || table.session.revealedChien) return;
  if (table.session.pendingRoundSummary) return;
  if (TarotEngine.isGameOver(table.session.state)) return;

  const current = table.session.state.currentPlayer;
  if (!isSeatAiControlled(table, current)) return;

  if (table.session.state.phase === "discard") {
    autoCompleteAiDiscard(table.session, (pid) => isSeatAiControlled(table, pid));
    broadcastTable(table);
    scheduleTableAi(table);
    return;
  }

  table.aiTimer = setTimeout(() => {
    table.aiTimer = null;
    if (!hasActiveClients(table)) return;
    if (table.trickHoldTimer || table.chienHoldTimer || table.session.revealedChien || table.session.pendingRoundSummary) return;
    if (TarotEngine.isGameOver(table.session.state)) return;

    const p = table.session.state.currentPlayer;
    if (!isSeatAiControlled(table, p)) return;

    const view = TarotEngine.getPlayerView(table.session.state, p);
    const legal = TarotEngine.getLegalActions(table.session.state, p);
    if (legal.length === 0) return;
    const chosen = table.session.ais[p]!.chooseAction(view, legal, table.session.rng);
    commitTableAction(table, chosen);
  }, AI_STEP_MS);
}

function commitTableAction(table: SharedTable, action: TarotAction) {
  if (table.aiTimer) {
    clearTimeout(table.aiTimer);
    table.aiTimer = null;
  }

  applySessionAction(table.session, action);

  if (table.session.revealedChien && table.session.revealedChien.length > 0) {
    broadcastTable(table);
    if (table.chienHoldTimer) {
      clearTimeout(table.chienHoldTimer);
      table.chienHoldTimer = null;
    }
    if (!hasManualHuman(table)) {
      table.chienHoldTimer = setTimeout(() => finishChienReveal(table), 900);
    }
    return;
  }

  autoCompleteAiDiscard(table.session, (pid) => isSeatAiControlled(table, pid));

  if (table.session.justCompletedTrick) {
    const summaryAfterTrick = table.session.pendingRoundSummary;
    if (summaryAfterTrick) {
      table.queuedRoundSummary = summaryAfterTrick;
      table.session.pendingRoundSummary = null;
    }

    broadcastTable(table);

    if (table.trickHoldTimer) clearTimeout(table.trickHoldTimer);
    table.trickHoldTimer = setTimeout(() => {
      table.trickHoldTimer = null;
      table.session.justCompletedTrick = null;
      if (table.queuedRoundSummary) {
        table.session.pendingRoundSummary = table.queuedRoundSummary;
        table.queuedRoundSummary = null;
      }
      broadcastTable(table);
      scheduleTableAi(table);
    }, TRICK_HOLD_MS);
    return;
  }

  broadcastTable(table);
  scheduleTableAi(table);
}

function assignSeatToClient(table: SharedTable, clientId: string, name: string | null): number | null {
  const existing = findClientSeat(table, clientId);
  if (existing !== null) {
    const s = table.seats[existing]!;
    if (s.disconnectTimer) {
      clearTimeout(s.disconnectTimer);
      s.disconnectTimer = null;
    }
    if (name) s.name = name;
    return existing;
  }

  for (let i = 0; i < table.seats.length; i++) {
    const s = table.seats[i]!;
    if (s.clientId === null) {
      s.clientId = clientId;
      s.name = name;
      s.autoPlay = false;
      if (s.disconnectTimer) {
        clearTimeout(s.disconnectTimer);
        s.disconnectTimer = null;
      }
      return i;
    }
  }

  return null;
}

function promoteSpectatorIfPossible(table: SharedTable) {
  const n = table.session.state.config.numPlayers;
  const defaults = DEFAULT_NAMES_BY_COUNT[n];
  for (const ws of table.clients) {
    if (findClientSeat(table, ws.data.clientId) === null) {
      const assigned = assignSeatToClient(table, ws.data.clientId, ws.data.playerName);
      if (assigned !== null) {
        table.session.lastEvent = {
          type: "seat_join",
          message: `Un joueur humain remplace l'IA (${defaults[assigned]})`,
          playerId: assigned,
        };
      }
    }
  }
}

function resetTableMatch(table: SharedTable, numPlayers?: 3 | 4 | 5) {
  clearTableTimers(table);
  table.queuedRoundSummary = null;
  const nextCount = numPlayers ?? table.session.state.config.numPlayers;
  const prevDiff = table.session.difficulty;
  if (table.seats.length !== nextCount) {
    const kept = table.seats.slice(0, nextCount);
    while (kept.length < nextCount) kept.push(makeEmptySeat());
    table.seats = kept;
  }
  table.session = createTarotSession({ id: `table_${table.id}`, numPlayers: nextCount, difficulty: prevDiff });
  syncTablePlayerNames(table);
  broadcastTable(table);
  scheduleTableAi(table);
}

function handleTableJoin(ws: ServerWebSocket<WsClientData>) {
  const table = getOrCreateTable(ws.data.tableId);
  table.clients.add(ws);
  const n = table.session.state.config.numPlayers;
  const defaults = DEFAULT_NAMES_BY_COUNT[n];

  const wasAlreadySeated = findClientSeat(table, ws.data.clientId) !== null;
  const seat = assignSeatToClient(table, ws.data.clientId, ws.data.playerName);

  if (seat !== null && !wasAlreadySeated) {
    table.session.lastEvent = {
      type: "seat_join",
      message: `Un joueur humain rejoint la table (${defaults[seat]}) et remplace l'IA`,
      playerId: seat,
    };
    if (table.session.state.currentPlayer === seat && table.aiTimer) {
      clearTimeout(table.aiTimer);
      table.aiTimer = null;
    }
  }

  broadcastTable(table);
  scheduleTableAi(table);
}

function handleTableLeave(ws: ServerWebSocket<WsClientData>, immediate = false) {
  const table = tables.get(ws.data.tableId);
  if (!table) return;
  table.clients.delete(ws);

  const clientId = ws.data.clientId;
  const stillConnected = [...table.clients].some((c) => c.data.clientId === clientId);
  if (stillConnected) return;

  const seatIdx = findClientSeat(table, clientId);
  if (seatIdx === null) {
    broadcastTable(table);
    return;
  }

  const releaseSeat = () => {
    const seat = table.seats[seatIdx];
    if (!seat || seat.clientId !== clientId) return;
    seat.clientId = null;
    seat.name = null;
    seat.autoPlay = false;
    seat.disconnectTimer = null;

    const defaults = DEFAULT_NAMES_BY_COUNT[table.session.state.config.numPlayers];
    table.session.lastEvent = {
      type: "seat_leave",
      message: `L'IA reprend la place de ${defaults[seatIdx]}`,
      playerId: seatIdx,
    };

    promoteSpectatorIfPossible(table);
    broadcastTable(table);
    scheduleTableAi(table);
  };

  if (immediate) {
    const seat = table.seats[seatIdx]!;
    if (seat.disconnectTimer) clearTimeout(seat.disconnectTimer);
    releaseSeat();
  } else {
    const seat = table.seats[seatIdx]!;
    if (seat.disconnectTimer) clearTimeout(seat.disconnectTimer);
    seat.disconnectTimer = setTimeout(releaseSeat, DISCONNECT_GRACE_MS);
  }
}

function safePath(base: string, rel: string): string | null {
  const cleaned = normalize(decodeURIComponent(rel)).replace(/^(\.\.(\/|\\|$))+/, "");
  const full = resolve(base, cleaned);
  return full.startsWith(base) ? full : null;
}

function getLanIps(): string[] {
  const ips: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const iface of list ?? []) {
      if (iface.family === "IPv4" && !iface.internal) ips.push(iface.address);
    }
  }
  return ips;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

const server = Bun.serve<WsClientData>({
  hostname: "0.0.0.0",
  port: PORT,
  async fetch(req, srv) {
    const url = new URL(req.url);
    let pathname = url.pathname;

    // === SHARED MULTIPLAYER WEBSOCKET ===
    if (pathname === "/ws/tarot") {
      const tableId = (url.searchParams.get("table") || "main").slice(0, 32);
      const clientId =
        (url.searchParams.get("clientId") || `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`).slice(0, 64);
      const rawName = url.searchParams.get("name")?.trim() || null;
      const playerName = rawName ? rawName.slice(0, 20) : null;

      if (srv.upgrade(req, { data: { tableId, clientId, playerName } })) {
        return undefined;
      }
      return new Response("WebSocket upgrade failed", { status: 400 });
    }

    // === SHARED TABLE STATUS ===
    if (pathname === "/api/table/status" && req.method === "GET") {
      const tableId = url.searchParams.get("table") || "main";
      const table = tables.get(tableId);
      if (!table) {
        return jsonResponse({ tableId, exists: false, humans: 0, seats: [false, false, false, false] });
      }
      return jsonResponse({
        tableId,
        exists: true,
        clients: table.clients.size,
        numPlayers: table.session.state.config.numPlayers,
        seats: table.seats.map((s, idx) => ({
          seat: idx,
          name: table.session.state.playerNames[idx],
          isHuman: s.clientId !== null,
          autoPlay: s.clientId === null || s.autoPlay,
        })),
        phase: table.session.state.phase,
        roundNumber: table.session.state.roundNumber,
        currentPlayer: table.session.state.currentPlayer,
      });
    }

    // === SOLO / DUPLICATE / RECORDING TAROT ENGINE REST API ===
    if (pathname === "/api/tarot/new" && req.method === "POST") {
      let body: { seed?: number; numPlayers?: number; maxRounds?: number; targetScore?: number; difficulty?: TarotDifficulty } = {};
      try {
        body = (await req.json()) as typeof body;
      } catch {}
      const session = createTarotSession(body);
      return jsonResponse(serializeSession(session));
    }

    const matchSession = pathname.match(/^\/api\/tarot\/([^/]+)(\/(action|step|replay-round|undo-card|compare-ai|difficulty))?$/);
    if (matchSession) {
      const sid = matchSession[1]!;
      const sub = matchSession[3];
      const session = sessions.get(sid);
      if (!session) return jsonResponse({ error: "Session introuvable" }, 404);

      if (!sub && req.method === "GET") {
        return jsonResponse(serializeSession(session));
      }

      if (sub === "difficulty" && req.method === "POST") {
        try {
          const body = (await req.json()) as { difficulty?: string };
          setSessionDifficulty(session, normalizeDifficulty(body.difficulty));
          return jsonResponse(serializeSession(session));
        } catch (err) {
          return jsonResponse({ error: String(err) }, 400);
        }
      }

      if (sub === "compare-ai" && req.method === "POST") {
        return jsonResponse(serializeSession(session));
      }

      if (sub === "undo-card" && req.method === "POST") {
        undoSessionLastCard(session, 0);
        return jsonResponse(serializeSession(session));
      }

      if (sub === "replay-round" && req.method === "POST") {
        const n = session.state.config.numPlayers;
        const hadSummary = Boolean(session.pendingRoundSummary);
        const targetState = hadSummary && session.lastCompletedRoundStartState
          ? session.lastCompletedRoundStartState
          : session.roundStartState;
        const targetRngState = hadSummary && session.lastCompletedRoundStartRngState !== null
          ? session.lastCompletedRoundStartRngState
          : session.roundStartRngState;
        if (hadSummary && session.roundHistory.length > 0) {
          session.roundHistory.pop();
        }
        session.duplicate = buildViewerDuplicateStats(session.roundHistory, 0);
        session.state = targetState;
        session.roundStartState = targetState;
        session.roundStartRngState = targetRngState;
        session.rng = SeededRNG.fromState(targetRngState);
        session.playerBids = Array(n).fill(null);
        session.justCompletedTrick = null;
        session.revealedChien = null;
        session.pendingRoundSummary = null;
        session.undoStack = [];
        session.lastEvent = null;
        return jsonResponse(serializeSession(session));
      }

      if (sub === "action" && req.method === "POST") {
        try {
          const body = (await req.json()) as { action?: TarotAction; actions?: TarotAction[] };
          const list = Array.isArray(body.actions) ? body.actions : body.action ? [body.action] : [];
          let revealedChien: SerializedTarotCard[] | null = null;
          for (const a of list) {
            applySessionAction(session, a);
            if (session.revealedChien) revealedChien = session.revealedChien;
          }
          autoCompleteAiDiscard(session, (pid) => pid !== 0);
          if (revealedChien) session.revealedChien = revealedChien;
          return jsonResponse(serializeSession(session));
        } catch (err) {
          return jsonResponse({ error: String(err) }, 400);
        }
      }

      if (sub === "step" && req.method === "POST") {
        if (!TarotEngine.isGameOver(session.state)) {
          if (session.state.phase === "discard") {
            autoCompleteAiDiscard(session, () => true);
          } else {
            const p = session.state.currentPlayer;
            const view = TarotEngine.getPlayerView(session.state, p);
            const legal = TarotEngine.getLegalActions(session.state, p);
            const chosen = session.ais[p]!.chooseAction(view, legal, session.rng);
            applySessionAction(session, chosen);
            const revealedChien = session.revealedChien;
            autoCompleteAiDiscard(session, (pid) => pid !== 0);
            if (revealedChien) session.revealedChien = revealedChien;
          }
        }
        return jsonResponse(serializeSession(session));
      }
    }

    // === STATIC FILES (PWA UI) ===
    if (pathname === "/") pathname = "/index.html";
    const filePath = safePath(UI_DIR, pathname.slice(1));
    const ext = filePath ? extname(filePath).toLowerCase() : "";
    if (!filePath || !MIME[ext] || !existsSync(filePath)) {
      return new Response("Not Found", { status: 404 });
    }

    const headers: Record<string, string> = {
      "Content-Type": MIME[ext]!,
      "Cache-Control": pathname.startsWith("/tarot/")
        ? "public, max-age=604800, immutable"
        : "no-cache",
    };
    if (pathname === "/sw.js") {
      headers["Service-Worker-Allowed"] = "/";
    }

    return new Response(Bun.file(filePath), { headers });
  },
  websocket: {
    open(ws) {
      handleTableJoin(ws);
    },
    message(ws, raw) {
      const table = tables.get(ws.data.tableId);
      if (!table) return;
      let msg: {
        type?: string;
        action?: TarotAction;
        actions?: TarotAction[];
        enabled?: boolean;
        seat?: number;
        difficulty?: string;
        numPlayers?: number;
      };
      try {
        msg = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw));
      } catch {
        return;
      }

      const seatIdx = findClientSeat(table, ws.data.clientId);

      if (msg.type === "dismiss_chien") {
        if (table.session.revealedChien) finishChienReveal(table);
        return;
      }

      if ((msg.type === "action" && msg.action) || (msg.type === "actions" && Array.isArray(msg.actions))) {
        if (seatIdx === null) return;
        if (table.trickHoldTimer || table.chienHoldTimer || table.session.revealedChien || table.session.pendingRoundSummary) return;
        if (TarotEngine.isGameOver(table.session.state)) return;
        if (table.session.state.currentPlayer !== seatIdx) return;
        const list = msg.type === "actions" ? msg.actions! : [msg.action!];
        try {
          if (list.length === 1) {
            commitTableAction(table, list[0]!);
          } else if (list.length > 1) {
            if (table.aiTimer) {
              clearTimeout(table.aiTimer);
              table.aiTimer = null;
            }
            for (const a of list) {
              if (table.session.state.currentPlayer !== seatIdx) break;
              applySessionAction(table.session, a);
            }
            broadcastTable(table);
            scheduleTableAi(table);
          }
        } catch (err) {
          try {
            ws.send(JSON.stringify({ type: "error", message: String(err) }));
          } catch {}
        }
        return;
      }

      if (msg.type === "undo_card") {
        if (seatIdx === null) return;
        clearTableTimers(table);
        table.queuedRoundSummary = null;
        if (undoSessionLastCard(table.session, seatIdx)) {
          broadcastTable(table);
          scheduleTableAi(table);
        }
        return;
      }

      if (msg.type === "set_autoplay") {
        if (seatIdx === null) return;
        const nextVal = typeof msg.enabled === "boolean" ? msg.enabled : !table.seats[seatIdx]!.autoPlay;
        table.seats[seatIdx]!.autoPlay = nextVal;
        if (!nextVal && table.session.state.currentPlayer === seatIdx && table.aiTimer) {
          clearTimeout(table.aiTimer);
          table.aiTimer = null;
        }
        if (table.session.revealedChien && !hasManualHuman(table)) {
          finishChienReveal(table);
          return;
        }
        broadcastTable(table);
        scheduleTableAi(table);
        return;
      }

      if (msg.type === "set_seat_ai") {
        const target = typeof msg.seat === "number" ? msg.seat : table.session.state.currentPlayer;
        if (target >= 0 && target < table.seats.length) {
          table.seats[target]!.autoPlay = true;
          broadcastTable(table);
          scheduleTableAi(table);
        }
        return;
      }

      if (msg.type === "replay_round") {
        const s = table.session;
        const n = s.state.config.numPlayers;
        const hadSummary = Boolean(s.pendingRoundSummary);
        const targetState = hadSummary && s.lastCompletedRoundStartState
          ? s.lastCompletedRoundStartState
          : s.roundStartState;
        const targetRngState = hadSummary && s.lastCompletedRoundStartRngState !== null
          ? s.lastCompletedRoundStartRngState
          : s.roundStartRngState;
        if (hadSummary && s.roundHistory.length > 0) {
          s.roundHistory.pop();
        }
        clearTableTimers(table);
        table.queuedRoundSummary = null;
        s.duplicate = buildViewerDuplicateStats(s.roundHistory, 0);
        s.state = targetState;
        s.roundStartState = targetState;
        s.roundStartRngState = targetRngState;
        s.rng = SeededRNG.fromState(targetRngState);
        s.playerBids = Array(n).fill(null);
        s.justCompletedTrick = null;
        s.revealedChien = null;
        s.pendingRoundSummary = null;
        s.undoStack = [];
        s.lastEvent = null;
        broadcastTable(table);
        scheduleTableAi(table);
        return;
      }

      if (msg.type === "set_difficulty") {
        setSessionDifficulty(table.session, normalizeDifficulty(msg.difficulty));
        broadcastTable(table);
        return;
      }

      if (msg.type === "set_num_players") {
        resetTableMatch(table, normalizeNumPlayers(msg.numPlayers));
        return;
      }

      if (msg.type === "compare_ai") {
        broadcastTable(table);
        return;
      }

      if (msg.type === "next_round") {
        if (TarotEngine.isGameOver(table.session.state)) {
          resetTableMatch(table);
        } else if (table.session.pendingRoundSummary) {
          table.session.pendingRoundSummary = null;
          broadcastTable(table);
          scheduleTableAi(table);
        }
        return;
      }

      if (msg.type === "new_match") {
        resetTableMatch(table, msg.numPlayers ? normalizeNumPlayers(msg.numPlayers) : undefined);
        return;
      }

      if (msg.type === "leave") {
        handleTableLeave(ws, true);
      }
    },
    close(ws) {
      handleTableLeave(ws, false);
    },
  },
});

console.log(`\n🃏 Serveur PWA Tarot (3/4/5j · table partagée + remplacement IA) démarré :`);
console.log(`   Local  : http://localhost:${server.port}/?preview=1`);
console.log(`   AutoIA : http://localhost:${server.port}/?preview=1&autoplay=1&seed=101`);
for (const ip of getLanIps()) {
  console.log(`   Mobile : http://${ip}:${server.port}`);
}
console.log();
