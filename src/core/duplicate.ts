import type { AIPlayer, BaseGameState, GameEngine } from "./engine";
import { SeededRNG } from "./rng";

export interface DuplicateComparison<TState extends BaseGameState = BaseGameState> {
  readonly seatIndex: number;
  readonly humanDelta: number;
  readonly aiDelta: number;
  readonly diff: number; // humanDelta - aiDelta
  readonly verdict: "better" | "equal" | "worse";
  readonly aiPassedOut: boolean;
  readonly aiFinalState: TState;
}

export interface DuplicateStats {
  readonly enabled: boolean;
  readonly roundsPlayed: number;
  readonly roundsBetter: number;
  readonly roundsEqual: number;
  readonly roundsWorse: number;
  readonly humanTotal: number;
  readonly aiTotal: number;
  readonly diffTotal: number;
}

export function createDuplicateStats(enabled: boolean): DuplicateStats {
  return {
    enabled,
    roundsPlayed: 0,
    roundsBetter: 0,
    roundsEqual: 0,
    roundsWorse: 0,
    humanTotal: 0,
    aiTotal: 0,
    diffTotal: 0,
  };
}

export function recordDuplicateResult(
  stats: DuplicateStats,
  comp: Pick<DuplicateComparison, "humanDelta" | "aiDelta" | "diff" | "verdict">,
): DuplicateStats {
  return {
    enabled: stats.enabled,
    roundsPlayed: stats.roundsPlayed + 1,
    roundsBetter: stats.roundsBetter + (comp.verdict === "better" ? 1 : 0),
    roundsEqual: stats.roundsEqual + (comp.verdict === "equal" ? 1 : 0),
    roundsWorse: stats.roundsWorse + (comp.verdict === "worse" ? 1 : 0),
    humanTotal: stats.humanTotal + comp.humanDelta,
    aiTotal: stats.aiTotal + comp.aiDelta,
    diffTotal: stats.diffTotal + comp.diff,
  };
}

function scoreAt<TState extends BaseGameState, TAction, TConfig, TView>(
  engine: GameEngine<TState, TAction, TConfig, TView>,
  state: TState,
  seatIndex: number,
): number {
  const scores = engine.getScores(state);
  return scores.find((s) => s.playerId === seatIndex)?.score ?? scores[seatIndex]?.score ?? 0;
}

/**
 * Universal Duplicate comparator for ANY GameEngine in the codebase.
 * Replays the exact same starting state (same seed / deal / hands) with AIs
 * and compares `seatIndex`'s score delta against the human's actual delta.
 */
export function runDuplicateMirror<TState extends BaseGameState, TAction, TConfig, TView>(
  engine: GameEngine<TState, TAction, TConfig, TView>,
  startState: TState,
  actualEndState: TState,
  seatIndex: number,
  ais: readonly AIPlayer<TView, TAction>[],
  options: { stopOnRoundEnd?: boolean; maxSteps?: number } = {},
): DuplicateComparison<TState> {
  const stopOnRoundEnd = options.stopOnRoundEnd ?? true;
  const maxSteps = options.maxSteps ?? 400;
  const rng = new SeededRNG(((startState.seed ^ (startState.roundNumber * 0x9e3779b1)) >>> 0) || 1);

  const baseScore = scoreAt(engine, startState, seatIndex);
  const humanDelta = scoreAt(engine, actualEndState, seatIndex) - baseScore;

  let sim = startState;
  let aiPassedOut = false;

  for (let step = 0; step < maxSteps && !engine.isGameOver(sim); step++) {
    const p = engine.getCurrentPlayer(sim);
    const legal = engine.getLegalActions(sim, p);
    if (legal.length === 0) break;
    const chosen = ais[p]!.chooseAction(engine.getPlayerView(sim, p), legal, rng);
    const { state: next, events } = engine.applyAction(sim, chosen);
    sim = next;

    if (stopOnRoundEnd) {
      if (events.some((e) => e.type === "redeal")) {
        aiPassedOut = true;
        break;
      }
      if (events.some((e) => e.type === "round_end")) break;
    }
  }

  const aiDelta = aiPassedOut ? 0 : scoreAt(engine, sim, seatIndex) - baseScore;
  const diff = humanDelta - aiDelta;
  return {
    seatIndex,
    humanDelta,
    aiDelta,
    diff,
    verdict: diff > 0 ? "better" : diff < 0 ? "worse" : "equal",
    aiPassedOut,
    aiFinalState: sim,
  };
}
