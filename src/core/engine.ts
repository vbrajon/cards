import { SeededRNG } from "./rng";

export type GameId =
  | "belote"
  | "tarot"
  | "coinche"
  | "manille"
  | "damedepique"
  | "rami"
  | "ginrami"
  | "president"
  | "8americain"
  | "solitaire"
  | "spades"
  | "ascenseur"
  | "barbu"
  | "jass"
  | "skat"
  | "euchre"
  | "briscola"
  | "yaniv"
  | "tamalou"
  | "pouilleux"
  | "blackjack"
  | "freecell";

export type GameCategory = "trick" | "meld" | "shedding" | "solo" | "casino";

export interface GameEvent {
  readonly type: string;
  readonly message: string;
  readonly playerId?: number;
  readonly data?: Record<string, unknown>;
}

export interface TransitionResult<TState> {
  readonly state: TState;
  readonly events: GameEvent[];
}

export interface GameScore {
  readonly playerId: number;
  readonly name: string;
  readonly score: number;
  readonly teamId?: number;
}

export interface WinnerInfo {
  readonly winners: number[];
  readonly teamWinner?: number;
  readonly reason: string;
}

export interface BaseGameState {
  readonly gameId: GameId;
  readonly seed: number;
  readonly rngState: number;
  readonly playerNames: readonly string[];
  readonly roundNumber: number;
  readonly phase: string;
  readonly history: readonly GameEvent[];
}

/**
 * Core universal interface implemented by every card game in the engine.
 * - Pure functional state transitions (`applyAction`)
 * - Strict rule enforcement (`getLegalActions`)
 * - Information hiding (`getPlayerView`)
 * - Reproducible via `seed`
 */
export interface GameEngine<
  TState extends BaseGameState = BaseGameState,
  TAction = unknown,
  TConfig = Record<string, unknown>,
  TView = unknown,
> {
  readonly id: GameId;
  readonly name: string;
  readonly category: GameCategory;
  readonly description: string;
  readonly minPlayers: number;
  readonly maxPlayers: number;
  readonly defaultConfig: TConfig;

  createInitialState(config?: Partial<TConfig>, seed?: number): TState;
  getCurrentPlayer(state: TState): number;
  getLegalActions(state: TState, playerId?: number): TAction[];
  applyAction(state: TState, action: TAction): TransitionResult<TState>;
  getPlayerView(state: TState, playerId: number): TView;
  isGameOver(state: TState): boolean;
  getScores(state: TState): GameScore[];
  getWinner(state: TState): WinnerInfo | null;
  formatAction(action: TAction, state?: TState): string;
  renderState(state: TState, viewerId: number | "spectator"): string;
  checkInvariants?(state: TState): string[];
}

export interface AIPlayer<TView = unknown, TAction = unknown> {
  readonly name: string;
  chooseAction(view: TView, legalActions: readonly TAction[], rng: SeededRNG): TAction;
}

export class RandomAI<TView = unknown, TAction = unknown> implements AIPlayer<TView, TAction> {
  readonly name = "Aléatoire";
  chooseAction(_view: TView, legalActions: readonly TAction[], rng: SeededRNG): TAction {
    return rng.pick(legalActions);
  }
}

export interface RunMatchOptions<TState extends BaseGameState, TAction> {
  maxSteps?: number;
  checkInvariants?: boolean;
  aiSeed?: number;
  onStep?: (info: {
    step: number;
    playerId: number;
    action: TAction;
    state: TState;
    events: GameEvent[];
  }) => void | Promise<void>;
}

export interface MatchResult<TState extends BaseGameState, TAction> {
  finalState: TState;
  steps: number;
  rounds: number;
  completed: boolean;
  winner: WinnerInfo | null;
  scores: GameScore[];
  invariantErrors: string[];
  actionLog: { playerId: number; action: TAction }[];
  durationMs: number;
}

/**
 * Runs a complete match with the given agents until game over or maxSteps.
 * Validates legality and optional invariants at every step.
 */
export async function runMatch<
  TState extends BaseGameState,
  TAction,
  TConfig,
  TView,
>(
  engine: GameEngine<TState, TAction, TConfig, TView>,
  initialState: TState,
  agents: AIPlayer<TView, TAction>[],
  options: RunMatchOptions<TState, TAction> = {},
): Promise<MatchResult<TState, TAction>> {
  const maxSteps = options.maxSteps ?? 15000;
  const checkInv = options.checkInvariants ?? true;
  const rng = new SeededRNG(options.aiSeed ?? initialState.seed ^ 0x51a7c3);
  const start = performance.now();

  let state = initialState;
  let steps = 0;
  const invariantErrors: string[] = [];
  const actionLog: { playerId: number; action: TAction }[] = [];

  if (checkInv && engine.checkInvariants) {
    const errs = engine.checkInvariants(state);
    if (errs.length > 0) invariantErrors.push(`init: ${errs.join("; ")}`);
  }

  while (!engine.isGameOver(state) && steps < maxSteps) {
    const playerId = engine.getCurrentPlayer(state);
    const legal = engine.getLegalActions(state, playerId);
    if (legal.length === 0) {
      invariantErrors.push(`step ${steps}: no legal actions for player ${playerId} in phase ${state.phase}`);
      break;
    }

    const agent = agents[playerId] ?? agents[0]!;
    const view = engine.getPlayerView(state, playerId);
    const action = agent.chooseAction(view, legal, rng);

    const { state: nextState, events } = engine.applyAction(state, action);
    actionLog.push({ playerId, action });
    state = nextState;
    steps++;

    if (checkInv && engine.checkInvariants) {
      const errs = engine.checkInvariants(state);
      if (errs.length > 0) {
        invariantErrors.push(`step ${steps} (${engine.formatAction(action)}): ${errs.join("; ")}`);
        break;
      }
    }

    if (options.onStep) {
      await options.onStep({ step: steps, playerId, action, state, events });
    }
  }

  return {
    finalState: state,
    steps,
    rounds: state.roundNumber,
    completed: engine.isGameOver(state),
    winner: engine.getWinner(state),
    scores: engine.getScores(state),
    invariantErrors,
    actionLog,
    durationMs: performance.now() - start,
  };
}

export function defaultPlayerNames(count: number, humanSeat?: number): string[] {
  const pool = ["Sud", "Ouest", "Nord", "Est", "Nord-Est", "Sud-Est", "Nord-Ouest"];
  const names: string[] = [];
  for (let i = 0; i < count; i++) {
    if (i === humanSeat) {
      names.push("Vous");
    } else if (count === 4) {
      names.push(["Sud", "Ouest", "Nord", "Est"][i]!);
    } else if (count === 2) {
      names.push(i === 0 ? "Joueur 1" : "IA");
    } else if (count === 1) {
      names.push("Joueur");
    } else {
      names.push(pool[i] ?? `Joueur ${i + 1}`);
    }
  }
  return names;
}
