import {
  ANSI,
  createDeck52,
  formatCardAnsi,
  isRedSuit,
  STANDARD_SUITS,
  suitSymbol,
  type StandardCard,
  type Suit,
} from "../core/cards";
import {
  type BaseGameState,
  type GameEngine,
  type GameEvent,
  type GameScore,
  type TransitionResult,
  type WinnerInfo,
} from "../core/engine";
import { SeededRNG } from "../core/rng";
import { solitaireRankValue } from "./solitaire";

export interface FreeCellConfig {
  readonly maxMoves: number;
}

export type FreeCellAction =
  | { readonly type: "cascade_to_foundation"; readonly col: number; readonly fIdx: number }
  | { readonly type: "cell_to_foundation"; readonly cell: number; readonly fIdx: number }
  | { readonly type: "cascade_to_cascade"; readonly fromCol: number; readonly toCol: number }
  | { readonly type: "cell_to_cascade"; readonly cell: number; readonly col: number }
  | { readonly type: "cascade_to_cell"; readonly col: number; readonly cell: number }
  | { readonly type: "resign" };

export interface FreeCellState extends BaseGameState {
  readonly gameId: "freecell";
  readonly config: FreeCellConfig;
  readonly phase: "play" | "won" | "lost";
  readonly cascades: readonly (readonly StandardCard[])[]; // 8 columns (all face-up!)
  readonly cells: readonly (StandardCard | null)[]; // 4 free cells
  readonly foundations: readonly (readonly StandardCard[])[]; // 4 suits
  readonly moves: number;
}

export interface FreeCellView {
  readonly phase: FreeCellState["phase"];
  readonly cascades: readonly (readonly StandardCard[])[];
  readonly cells: readonly (StandardCard | null)[];
  readonly foundations: readonly (readonly StandardCard[])[];
  readonly moves: number;
}

function canFoundation(card: StandardCard, foundation: readonly StandardCard[], fIdx: number): boolean {
  const expected: Suit = STANDARD_SUITS[fIdx]!;
  if (card.suit !== expected) return false;
  if (foundation.length === 0) return card.rank === "A";
  return solitaireRankValue(card.rank) === solitaireRankValue(foundation.at(-1)!.rank) + 1;
}

function canCascade(card: StandardCard, target: readonly StandardCard[]): boolean {
  if (target.length === 0) return true;
  const top = target.at(-1)!;
  return isRedSuit(card.suit) !== isRedSuit(top.suit) && solitaireRankValue(card.rank) === solitaireRankValue(top.rank) - 1;
}

export const FreeCellEngine: GameEngine<FreeCellState, FreeCellAction, FreeCellConfig, FreeCellView> = {
  id: "freecell",
  name: "FreeCell",
  category: "solo",
  description: "FreeCell (52 cartes toutes visibles, 8 colonnes + 4 cellules libres + 4 fondations, quasi 100 % résoluble)",
  minPlayers: 1,
  maxPlayers: 1,
  defaultConfig: { maxMoves: 300 },

  createInitialState(config?: Partial<FreeCellConfig>, seed = 42): FreeCellState {
    const full: FreeCellConfig = { ...this.defaultConfig, ...config };
    const rng = new SeededRNG(seed);
    const deck = rng.shuffle(createDeck52(0));
    const cascades: StandardCard[][] = Array.from({ length: 8 }, () => []);
    for (let i = 0; i < 52; i++) cascades[i % 8]!.push(deck[i]!);

    return {
      gameId: "freecell",
      seed,
      rngState: rng.getState(),
      playerNames: ["Joueur"],
      roundNumber: 1,
      phase: "play",
      config: full,
      cascades,
      cells: [null, null, null, null],
      foundations: [[], [], [], []],
      moves: 0,
      history: [{ type: "match_start", message: "Nouvelle partie de FreeCell !" }],
    };
  },

  getCurrentPlayer(): number {
    return 0;
  },

  getLegalActions(state: FreeCellState): FreeCellAction[] {
    if (state.phase !== "play") return [];
    const actions: FreeCellAction[] = [];

    // 1. Cascade -> Foundation
    for (let col = 0; col < 8; col++) {
      const top = state.cascades[col]!.at(-1);
      if (!top) continue;
      for (let f = 0; f < 4; f++) {
        if (canFoundation(top, state.foundations[f]!, f)) {
          actions.push({ type: "cascade_to_foundation", col, fIdx: f });
        }
      }
    }

    // 2. Cell -> Foundation & Cell -> Cascade
    for (let cell = 0; cell < 4; cell++) {
      const card = state.cells[cell];
      if (!card) continue;
      for (let f = 0; f < 4; f++) {
        if (canFoundation(card, state.foundations[f]!, f)) {
          actions.push({ type: "cell_to_foundation", cell, fIdx: f });
        }
      }
      for (let col = 0; col < 8; col++) {
        if (canCascade(card, state.cascades[col]!)) {
          actions.push({ type: "cell_to_cascade", cell, col });
        }
      }
    }

    // 3. Cascade -> Cascade
    for (let fromCol = 0; fromCol < 8; fromCol++) {
      const top = state.cascades[fromCol]!.at(-1);
      if (!top) continue;
      for (let toCol = 0; toCol < 8; toCol++) {
        if (fromCol === toCol) continue;
        // Skip pointless move of a single card from a 1-card column to an empty column
        if (state.cascades[fromCol]!.length === 1 && state.cascades[toCol]!.length === 0) continue;
        if (canCascade(top, state.cascades[toCol]!)) {
          actions.push({ type: "cascade_to_cascade", fromCol, toCol });
        }
      }
    }

    // 4. Cascade -> First empty free cell
    const emptyCell = state.cells.indexOf(null);
    if (emptyCell >= 0) {
      for (let col = 0; col < 8; col++) {
        if (state.cascades[col]!.length > 0) {
          actions.push({ type: "cascade_to_cell", col, cell: emptyCell });
        }
      }
    }

    actions.push({ type: "resign" });
    return actions;
  },

  applyAction(state: FreeCellState, action: FreeCellAction): TransitionResult<FreeCellState> {
    const events: GameEvent[] = [];
    if (action.type === "resign") {
      const fTotal = state.foundations.reduce((s, f) => s + f.length, 0);
      events.push({ type: "resign", message: `FreeCell arrêté (${fTotal}/52 aux fondations).` });
      return { state: { ...state, phase: "lost", history: [...state.history, ...events] }, events };
    }

    const cascades = state.cascades.map((c) => [...c]);
    const cells = [...state.cells];
    const foundations = state.foundations.map((f) => [...f]);

    switch (action.type) {
      case "cascade_to_foundation": {
        const c = cascades[action.col]!.pop()!;
        foundations[action.fIdx]!.push(c);
        events.push({ type: "move", message: `Col ${action.col + 1} -> Fondation : ${formatCardAnsi(c)}` });
        break;
      }
      case "cell_to_foundation": {
        const c = cells[action.cell]!;
        cells[action.cell] = null;
        foundations[action.fIdx]!.push(c);
        events.push({ type: "move", message: `Cellule ${action.cell + 1} -> Fondation : ${formatCardAnsi(c)}` });
        break;
      }
      case "cascade_to_cascade": {
        const c = cascades[action.fromCol]!.pop()!;
        cascades[action.toCol]!.push(c);
        events.push({ type: "move", message: `Col ${action.fromCol + 1} -> Col ${action.toCol + 1} : ${formatCardAnsi(c)}` });
        break;
      }
      case "cell_to_cascade": {
        const c = cells[action.cell]!;
        cells[action.cell] = null;
        cascades[action.col]!.push(c);
        events.push({ type: "move", message: `Cellule ${action.cell + 1} -> Col ${action.col + 1} : ${formatCardAnsi(c)}` });
        break;
      }
      case "cascade_to_cell": {
        const c = cascades[action.col]!.pop()!;
        cells[action.cell] = c;
        events.push({ type: "move", message: `Col ${action.col + 1} -> Cellule ${action.cell + 1} : ${formatCardAnsi(c)}` });
        break;
      }
    }

    const fTotal = foundations.reduce((s, f) => s + f.length, 0);
    const moves = state.moves + 1;
    const phase: FreeCellState["phase"] =
      fTotal === 52 ? "won" : moves >= state.config.maxMoves ? "lost" : "play";
    if (phase === "won") events.push({ type: "game_over", message: `VICTOIRE FreeCell en ${moves} coups !` });

    return {
      state: { ...state, phase, cascades, cells, foundations, moves, history: [...state.history, ...events] },
      events,
    };
  },

  getPlayerView(state: FreeCellState): FreeCellView {
    return {
      phase: state.phase,
      cascades: state.cascades,
      cells: state.cells,
      foundations: state.foundations,
      moves: state.moves,
    };
  },

  isGameOver(state: FreeCellState): boolean {
    return state.phase !== "play";
  },

  getScores(state: FreeCellState): GameScore[] {
    const fTotal = state.foundations.reduce((s, f) => s + f.length, 0);
    return [{ playerId: 0, name: "Joueur", score: fTotal * 10 }];
  },

  getWinner(state: FreeCellState): WinnerInfo | null {
    if (state.phase === "play") return null;
    const fTotal = state.foundations.reduce((s, f) => s + f.length, 0);
    return state.phase === "won"
      ? { winners: [0], reason: `FreeCell résolu en ${state.moves} coups (52/52)` }
      : { winners: [], reason: `Arrêté à ${fTotal}/52 cartes aux fondations` };
  },

  formatAction(action: FreeCellAction): string {
    switch (action.type) {
      case "cascade_to_foundation": return `Col ${action.col + 1} -> Fondation ${suitSymbol(STANDARD_SUITS[action.fIdx]!)}`;
      case "cell_to_foundation": return `Cellule ${action.cell + 1} -> Fondation ${suitSymbol(STANDARD_SUITS[action.fIdx]!)}`;
      case "cascade_to_cascade": return `Col ${action.fromCol + 1} -> Col ${action.toCol + 1}`;
      case "cell_to_cascade": return `Cellule ${action.cell + 1} -> Col ${action.col + 1}`;
      case "cascade_to_cell": return `Col ${action.col + 1} -> Cellule ${action.cell + 1}`;
      case "resign": return "Abandonner";
    }
  },

  renderState(state: FreeCellState): string {
    const fTotal = state.foundations.reduce((s, f) => s + f.length, 0);
    const cellStr = state.cells.map((c) => `[${c ? formatCardAnsi(c) : "--"}]`).join(" ");
    const fStr = state.foundations.map((f, i) => `[${suitSymbol(STANDARD_SUITS[i]!)}:${f.length > 0 ? formatCardAnsi(f.at(-1)!) : "--"}]`).join(" ");
    const lines = [
      `${ANSI.bold}${ANSI.brightCyan}═══ FREECELL — Coup #${state.moves} | Fondations: ${fTotal}/52 ═══${ANSI.reset}`,
      `Cellules: ${cellStr}   Fondations: ${fStr}`,
    ];
    for (let i = 0; i < 8; i++) {
      lines.push(`  Col ${i + 1}: ${state.cascades[i]!.map((c) => formatCardAnsi(c)).join(" ") || "(vide)"}`);
    }
    return lines.join("\n");
  },

  checkInvariants(state: FreeCellState): string[] {
    const errs: string[] = [];
    const seen = new Set<string>();
    const add = (c: StandardCard) => { if (seen.has(c.id)) errs.push(`Dup ${c.id}`); seen.add(c.id); };
    state.cascades.forEach((col) => col.forEach(add));
    state.cells.forEach((c) => { if (c) add(c); });
    state.foundations.forEach((f) => f.forEach(add));
    if (seen.size !== 52) errs.push(`Expected 52 cards in FreeCell, got ${seen.size}`);
    return errs;
  },
};
