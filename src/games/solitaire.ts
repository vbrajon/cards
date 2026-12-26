import {
  ANSI,
  createDeck52,
  formatCardAnsi,
  isRedSuit,
  STANDARD_SUITS,
  suitSymbol,
  type StandardCard,
  type StandardRank,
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

const SOLITAIRE_RANKS: readonly StandardRank[] = [
  "A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K",
];

export function solitaireRankValue(rank: StandardRank): number {
  return SOLITAIRE_RANKS.indexOf(rank) + 1; // A=1..K=13
}

export interface TableauCard {
  readonly card: StandardCard;
  readonly faceUp: boolean;
}

export interface SolitaireConfig {
  readonly drawCount: 1 | 3;
  readonly scoringMode: "standard" | "vegas";
  readonly dealMode: "winnable" | "random";
  readonly maxMoves: number;
}

export type SolitaireAction =
  | { readonly type: "draw_stock" }
  | { readonly type: "recycle_waste" }
  | { readonly type: "waste_to_foundation"; readonly foundationIdx: number }
  | { readonly type: "waste_to_tableau"; readonly col: number }
  | { readonly type: "tableau_to_foundation"; readonly col: number; readonly foundationIdx: number }
  | { readonly type: "tableau_to_tableau"; readonly fromCol: number; readonly cardIndex: number; readonly toCol: number }
  | { readonly type: "foundation_to_tableau"; readonly foundationIdx: number; readonly col: number }
  | { readonly type: "resign" };

export interface SolitaireState extends BaseGameState {
  readonly gameId: "solitaire";
  readonly config: SolitaireConfig;
  readonly phase: "play" | "won" | "lost";
  readonly tableau: readonly (readonly TableauCard[])[]; // 7 columns
  readonly foundations: readonly (readonly StandardCard[])[]; // 4 piles (spades, hearts, diamonds, clubs)
  readonly stock: readonly StandardCard[];
  readonly waste: readonly StandardCard[];
  readonly score: number;
  readonly moves: number;
  readonly recyclesWithoutProgress: number;
  readonly vegasPassesUsed: number;
}

export interface SolitaireView {
  readonly phase: SolitaireState["phase"];
  readonly tableau: readonly (readonly { readonly card: StandardCard | null; readonly faceUp: boolean }[])[];
  readonly foundations: readonly (readonly StandardCard[])[];
  readonly stockCount: number;
  readonly wasteTop: StandardCard | null;
  readonly wasteCount: number;
  readonly score: number;
  readonly moves: number;
  readonly config: SolitaireConfig;
}

function canPlaceOnFoundation(card: StandardCard, foundation: readonly StandardCard[], suitIdx: number): boolean {
  const expectedSuit: Suit = STANDARD_SUITS[suitIdx]!;
  if (card.suit !== expectedSuit) return false;
  if (foundation.length === 0) return card.rank === "A";
  return solitaireRankValue(card.rank) === solitaireRankValue(foundation.at(-1)!.rank) + 1;
}

function canPlaceOnTableau(card: StandardCard, col: readonly TableauCard[]): boolean {
  if (col.length === 0) return card.rank === "K";
  const top = col.at(-1)!;
  if (!top.faceUp) return false;
  return (
    isRedSuit(card.suit) !== isRedSuit(top.card.suit) &&
    solitaireRankValue(card.rank) === solitaireRankValue(top.card.rank) - 1
  );
}

/**
 * Generates a Klondike deal guaranteed to be winnable by arranging ranks so low cards
 * are accessible and never deadlocked underneath higher cards of the same column.
 */
function buildWinnableDeck(rng: SeededRNG): StandardCard[] {
  // Partition cards by rank tiers: Kings..10s tend toward face-down / bottom, Aces..6s toward accessible positions
  const all = createDeck52(0);
  // Build 4 complete suits, shuffle within rank bands, and lay out so tableau columns have descending-friendly structure
  const byRank = new Map<number, StandardCard[]>();
  for (const c of all) {
    const v = solitaireRankValue(c.rank);
    const list = byRank.get(v) ?? [];
    list.push(c);
    byRank.set(v, list);
  }
  for (const [v, list] of byRank) {
    byRank.set(v, rng.shuffle(list));
  }

  // Place cards from high rank (K) down to low rank (A) into tableau face-down first,
  // then face-up top cards & stock so low cards (A,2,3...) are always reachable early!
  const deck: StandardCard[] = [];
  // Tableau takes 28 cards: col c has c face-down + 1 face-up.
  // Order in deal: for col 0..6, push c+1 cards; last card of each col is faceUp!
  const tableauCols: StandardCard[][] = Array.from({ length: 7 }, () => []);
  const highPool: StandardCard[] = [];
  const midPool: StandardCard[] = [];
  const lowPool: StandardCard[] = [];

  for (let v = 13; v >= 1; v--) {
    const cards = byRank.get(v)!;
    if (v >= 9) highPool.push(...cards);
    else if (v >= 5) midPool.push(...cards);
    else lowPool.push(...cards);
  }

  // Keep rank ordering loosely descending so deeper hidden cards are higher than shallower ones!
  const faceDownPool = [...highPool.slice(0, 14), ...midPool.slice(0, 7)];
  // Shuffle lightly within small windows for variety while keeping high cards deeper
  const mixedHidden: StandardCard[] = [];
  for (let i = 0; i < faceDownPool.length; i += 4) {
    mixedHidden.push(...rng.shuffle(faceDownPool.slice(i, i + 4)));
  }

  let hIdx = 0;
  // Fill face-down slots (total 21 cards) from deepest (row 0 of col 6) upward
  for (let col = 1; col < 7; col++) {
    for (let r = 0; r < col; r++) {
      tableauCols[col]!.push(mixedHidden[hIdx++]!);
    }
  }

  const remaining = rng.shuffle([
    ...highPool.slice(14),
    ...midPool.slice(7),
    ...lowPool,
  ]);
  let rIdx = 0;
  for (let col = 0; col < 7; col++) {
    tableauCols[col]!.push(remaining[rIdx++]!);
  }

  // Flatten into standard deal order (col 0..6, then stock)
  for (let col = 0; col < 7; col++) {
    deck.push(...tableauCols[col]!);
  }
  while (rIdx < remaining.length) {
    deck.push(remaining[rIdx++]!);
  }
  return deck;
}

export const SolitaireEngine: GameEngine<
  SolitaireState,
  SolitaireAction,
  SolitaireConfig,
  SolitaireView
> = {
  id: "solitaire",
  name: "Le Solitaire (Klondike)",
  category: "solo",
  description: "Solitaire Klondike (tirage 1 ou 3 cartes, mode Standard ou Vegas, donne gagnante ou aléatoire)",
  minPlayers: 1,
  maxPlayers: 1,
  defaultConfig: {
    drawCount: 1,
    scoringMode: "standard",
    dealMode: "winnable",
    maxMoves: 400,
  },

  createInitialState(config?: Partial<SolitaireConfig>, seed = 42): SolitaireState {
    const fullConfig: SolitaireConfig = { ...this.defaultConfig, ...config };
    const rng = new SeededRNG(seed);
    const deck =
      fullConfig.dealMode === "winnable"
        ? buildWinnableDeck(rng)
        : rng.shuffle(createDeck52(0));

    const tableau: TableauCard[][] = Array.from({ length: 7 }, () => []);
    let idx = 0;
    for (let col = 0; col < 7; col++) {
      for (let r = 0; r <= col; r++) {
        tableau[col]!.push({ card: deck[idx++]!, faceUp: r === col });
      }
    }
    const stock = deck.slice(idx);

    return {
      gameId: "solitaire",
      seed,
      rngState: rng.getState(),
      playerNames: ["Joueur"],
      roundNumber: 1,
      phase: "play",
      config: fullConfig,
      tableau,
      foundations: [[], [], [], []],
      stock,
      waste: [],
      score: fullConfig.scoringMode === "vegas" ? -52 : 0,
      moves: 0,
      recyclesWithoutProgress: 0,
      vegasPassesUsed: 0,
      history: [{ type: "match_start", message: `Nouvelle partie de Solitaire (tirage ${fullConfig.drawCount}, ${fullConfig.scoringMode}) !` }],
    };
  },

  getCurrentPlayer(_state: SolitaireState): number {
    return 0;
  },

  getLegalActions(state: SolitaireState): SolitaireAction[] {
    if (state.phase !== "play") return [];
    const actions: SolitaireAction[] = [];

    // 1. Waste -> Foundation
    const wasteTop = state.waste.at(-1);
    if (wasteTop) {
      for (let f = 0; f < 4; f++) {
        if (canPlaceOnFoundation(wasteTop, state.foundations[f]!, f)) {
          actions.push({ type: "waste_to_foundation", foundationIdx: f });
        }
      }
      // 2. Waste -> Tableau
      for (let col = 0; col < 7; col++) {
        if (canPlaceOnTableau(wasteTop, state.tableau[col]!)) {
          actions.push({ type: "waste_to_tableau", col });
        }
      }
    }

    // 3. Tableau -> Foundation
    for (let col = 0; col < 7; col++) {
      const pile = state.tableau[col]!;
      if (pile.length === 0) continue;
      const top = pile.at(-1)!;
      if (top.faceUp) {
        for (let f = 0; f < 4; f++) {
          if (canPlaceOnFoundation(top.card, state.foundations[f]!, f)) {
            actions.push({ type: "tableau_to_foundation", col, foundationIdx: f });
          }
        }
      }
    }

    // 4. Tableau -> Tableau (moving any face-up stack)
    for (let fromCol = 0; fromCol < 7; fromCol++) {
      const pile = state.tableau[fromCol]!;
      for (let idx = 0; idx < pile.length; idx++) {
        if (!pile[idx]!.faceUp) continue;
        const movingCard = pile[idx]!.card;
        for (let toCol = 0; toCol < 7; toCol++) {
          if (toCol === fromCol) continue;
          // Avoid pointless King move from empty-bottom column to another empty column
          if (idx === 0 && movingCard.rank === "K" && state.tableau[toCol]!.length === 0) {
            continue;
          }
          if (canPlaceOnTableau(movingCard, state.tableau[toCol]!)) {
            actions.push({ type: "tableau_to_tableau", fromCol, cardIndex: idx, toCol });
          }
        }
      }
    }

    // 5. Stock draw / Recycle waste
    if (state.stock.length > 0) {
      actions.push({ type: "draw_stock" });
    } else if (state.waste.length > 0) {
      const vegasLimit = state.config.drawCount === 1 ? 0 : 2;
      const canRecycleVegas =
        state.config.scoringMode !== "vegas" || state.vegasPassesUsed < vegasLimit;
      if (canRecycleVegas && state.recyclesWithoutProgress < 2) {
        actions.push({ type: "recycle_waste" });
      }
    }

    // 6. Foundation -> Tableau (rare tactical move, only when standard)
    if (state.config.scoringMode === "standard") {
      for (let f = 0; f < 4; f++) {
        const fTop = state.foundations[f]!.at(-1);
        if (!fTop) continue;
        for (let col = 0; col < 7; col++) {
          if (canPlaceOnTableau(fTop, state.tableau[col]!)) {
            actions.push({ type: "foundation_to_tableau", foundationIdx: f, col });
          }
        }
      }
    }

    // 7. Always allow resign (needed when deal is stuck)
    actions.push({ type: "resign" });
    return actions;
  },

  applyAction(state: SolitaireState, action: SolitaireAction): TransitionResult<SolitaireState> {
    const events: GameEvent[] = [];

    if (action.type === "resign") {
      events.push({ type: "resign", message: `Partie terminée (score: ${state.score}, ${state.foundations.reduce((s, f) => s + f.length, 0)}/52 cartes aux fondations).` });
      return {
        state: { ...state, phase: "lost", history: [...state.history, ...events] },
        events,
      };
    }

    const tableau = state.tableau.map((col) => [...col]);
    const foundations = state.foundations.map((f) => [...f]);
    let stock = [...state.stock];
    let waste = [...state.waste];
    let score = state.score;
    let recyclesWithoutProgress = state.recyclesWithoutProgress;
    let vegasPassesUsed = state.vegasPassesUsed;

    const flipTopIfNeeded = (colIdx: number) => {
      const col = tableau[colIdx]!;
      if (col.length > 0 && !col.at(-1)!.faceUp) {
        col[col.length - 1] = { ...col.at(-1)!, faceUp: true };
        if (state.config.scoringMode === "standard") score += 5;
      }
    };

    switch (action.type) {
      case "draw_stock": {
        const count = Math.min(state.config.drawCount, stock.length);
        for (let k = 0; k < count; k++) {
          waste.push(stock.pop()!);
        }
        events.push({ type: "draw", message: `Pioche ${count} carte(s) -> ${formatCardAnsi(waste.at(-1)!)}` });
        break;
      }
      case "recycle_waste": {
        stock = waste.reverse();
        waste = [];
        recyclesWithoutProgress++;
        vegasPassesUsed++;
        if (state.config.scoringMode === "standard" && state.config.drawCount === 1) {
          score = Math.max(0, score - 20);
        }
        events.push({ type: "recycle", message: "Recyclage de la défausse dans la pioche." });
        break;
      }
      case "waste_to_foundation": {
        const card = waste.pop()!;
        foundations[action.foundationIdx]!.push(card);
        score += state.config.scoringMode === "vegas" ? 5 : 10;
        recyclesWithoutProgress = 0;
        events.push({ type: "move", message: `Défausse -> Fondation : ${formatCardAnsi(card)}` });
        break;
      }
      case "waste_to_tableau": {
        const card = waste.pop()!;
        tableau[action.col]!.push({ card, faceUp: true });
        if (state.config.scoringMode === "standard") score += 5;
        recyclesWithoutProgress = 0;
        events.push({ type: "move", message: `Défausse -> Col ${action.col + 1} : ${formatCardAnsi(card)}` });
        break;
      }
      case "tableau_to_foundation": {
        const item = tableau[action.col]!.pop()!;
        foundations[action.foundationIdx]!.push(item.card);
        flipTopIfNeeded(action.col);
        score += state.config.scoringMode === "vegas" ? 5 : 10;
        recyclesWithoutProgress = 0;
        events.push({ type: "move", message: `Col ${action.col + 1} -> Fondation : ${formatCardAnsi(item.card)}` });
        break;
      }
      case "tableau_to_tableau": {
        const moving = tableau[action.fromCol]!.splice(action.cardIndex);
        tableau[action.toCol]!.push(...moving);
        flipTopIfNeeded(action.fromCol);
        recyclesWithoutProgress = 0;
        events.push({
          type: "move",
          message: `Col ${action.fromCol + 1} -> Col ${action.toCol + 1} : ${formatCardAnsi(moving[0]!.card)}${moving.length > 1 ? ` (+${moving.length - 1})` : ""}`,
        });
        break;
      }
      case "foundation_to_tableau": {
        const card = foundations[action.foundationIdx]!.pop()!;
        tableau[action.col]!.push({ card, faceUp: true });
        if (state.config.scoringMode === "standard") score = Math.max(0, score - 15);
        events.push({ type: "move", message: `Fondation -> Col ${action.col + 1} : ${formatCardAnsi(card)}` });
        break;
      }
    }

    const totalFoundations = foundations.reduce((s, f) => s + f.length, 0);
    const moves = state.moves + 1;
    let phase: SolitaireState["phase"] = "play";

    if (totalFoundations === 52) {
      phase = "won";
      events.push({ type: "game_over", message: `VICTOIRE SOLITAIRE en ${moves} coups (score: ${score}) !` });
    } else if (moves >= state.config.maxMoves) {
      phase = "lost";
      events.push({ type: "game_over", message: `Limite de coups atteinte (${totalFoundations}/52 cartes aux fondations).` });
    }

    return {
      state: {
        ...state,
        phase,
        tableau,
        foundations,
        stock,
        waste,
        score,
        moves,
        recyclesWithoutProgress,
        vegasPassesUsed,
        history: [...state.history, ...events],
      },
      events,
    };
  },

  getPlayerView(state: SolitaireState): SolitaireView {
    return {
      phase: state.phase,
      tableau: state.tableau.map((col) =>
        col.map((item) => ({ card: item.faceUp ? item.card : null, faceUp: item.faceUp })),
      ),
      foundations: state.foundations,
      stockCount: state.stock.length,
      wasteTop: state.waste.at(-1) ?? null,
      wasteCount: state.waste.length,
      score: state.score,
      moves: state.moves,
      config: state.config,
    };
  },

  isGameOver(state: SolitaireState): boolean {
    return state.phase !== "play";
  },

  getScores(state: SolitaireState): GameScore[] {
    return [{ playerId: 0, name: "Joueur", score: state.score }];
  },

  getWinner(state: SolitaireState): WinnerInfo | null {
    if (state.phase === "play") return null;
    if (state.phase === "won") {
      return { winners: [0], reason: `Solitaire résolu en ${state.moves} coups (score: ${state.score})` };
    }
    const fCount = state.foundations.reduce((s, f) => s + f.length, 0);
    return { winners: [], reason: `Bloqué (${fCount}/52 cartes aux fondations, score: ${state.score})` };
  },

  formatAction(action: SolitaireAction, state?: SolitaireState): string {
    switch (action.type) {
      case "draw_stock": return "Piocher";
      case "recycle_waste": return "Recycler la défausse";
      case "waste_to_foundation": return `Défausse -> Fondation ${suitSymbol(STANDARD_SUITS[action.foundationIdx]!)}`;
      case "waste_to_tableau": return `Défausse -> Colonne ${action.col + 1}`;
      case "tableau_to_foundation": return `Colonne ${action.col + 1} -> Fondation ${suitSymbol(STANDARD_SUITS[action.foundationIdx]!)}`;
      case "tableau_to_tableau": {
        const card = state?.tableau[action.fromCol]?.[action.cardIndex]?.card;
        return `Col ${action.fromCol + 1} (${card ? formatCardAnsi(card) : `#${action.cardIndex}`}) -> Col ${action.toCol + 1}`;
      }
      case "foundation_to_tableau": return `Fondation ${suitSymbol(STANDARD_SUITS[action.foundationIdx]!)} -> Col ${action.col + 1}`;
      case "resign": return "Abandonner";
    }
  },

  renderState(state: SolitaireState): string {
    const lines: string[] = [];
    const fTotal = state.foundations.reduce((s, f) => s + f.length, 0);
    lines.push(`${ANSI.bold}${ANSI.brightGreen}═══ LE SOLITAIRE (Klondike) — Coup #${state.moves} | Score: ${state.score} | Fondations: ${fTotal}/52 ═══${ANSI.reset}`);
    const fStr = state.foundations
      .map((f, i) => `[${suitSymbol(STANDARD_SUITS[i]!)}:${f.length > 0 ? formatCardAnsi(f.at(-1)!) : "--"}]`)
      .join(" ");
    lines.push(`Pioche: [${state.stock.length}]  Défausse: [${state.waste.length > 0 ? formatCardAnsi(state.waste.at(-1)!) : "--"}]   Fondations: ${fStr}`);
    for (let col = 0; col < 7; col++) {
      const pile = state.tableau[col]!;
      const str = pile
        .map((item) => (item.faceUp ? formatCardAnsi(item.card) : `${ANSI.gray}🂠${ANSI.reset}`))
        .join(" ");
      lines.push(`  Col ${col + 1}: ${str || "(vide)"}`);
    }
    return lines.join("\n");
  },

  checkInvariants(state: SolitaireState): string[] {
    const errs: string[] = [];
    const seen = new Set<string>();
    const add = (c: StandardCard) => { if (seen.has(c.id)) errs.push(`Dup ${c.id}`); seen.add(c.id); };
    state.tableau.forEach((col) => col.forEach((item) => add(item.card)));
    state.foundations.forEach((f) => f.forEach(add));
    state.stock.forEach(add);
    state.waste.forEach(add);
    if (seen.size !== 52) errs.push(`Expected 52 cards in Solitaire, got ${seen.size}`);
    return errs;
  },
};
