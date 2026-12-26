export type Suit = "spades" | "hearts" | "diamonds" | "clubs";

export const SUITS: readonly Suit[] = ["spades", "hearts", "clubs", "diamonds"];
export const STANDARD_SUITS: readonly Suit[] = ["spades", "hearts", "diamonds", "clubs"];

export type StandardRank =
  | "2"
  | "3"
  | "4"
  | "5"
  | "6"
  | "7"
  | "8"
  | "9"
  | "10"
  | "J"
  | "Q"
  | "K"
  | "A";

export const RANKS_52: readonly StandardRank[] = [
  "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A",
];

export const RANKS_32: readonly StandardRank[] = [
  "7", "8", "9", "10", "J", "Q", "K", "A",
];

export type TarotSuitRank = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14;
// 11 = Valet (V), 12 = Cavalier (C), 13 = Dame (D), 14 = Roi (R)

export interface StandardCard {
  readonly kind: "standard";
  readonly id: string;
  readonly suit: Suit;
  readonly rank: StandardRank;
  readonly deckIndex: number;
}

export interface JokerCard {
  readonly kind: "joker";
  readonly id: string;
  readonly jokerIndex: number;
  readonly deckIndex: number;
}

export interface TarotSuitCard {
  readonly kind: "tarot_suit";
  readonly id: string;
  readonly suit: Suit;
  readonly rank: TarotSuitRank;
}

export interface TarotTrumpCard {
  readonly kind: "tarot_trump";
  readonly id: string;
  readonly number: number; // 1..21
}

export interface TarotExcuseCard {
  readonly kind: "tarot_excuse";
  readonly id: string;
}

export type Card =
  | StandardCard
  | JokerCard
  | TarotSuitCard
  | TarotTrumpCard
  | TarotExcuseCard;

export type PlayCard = StandardCard | JokerCard;
export type TarotCard = TarotSuitCard | TarotTrumpCard | TarotExcuseCard;

export function createDeck32(deckIndex = 0): StandardCard[] {
  const deck: StandardCard[] = [];
  for (const suit of STANDARD_SUITS) {
    for (const rank of RANKS_32) {
      deck.push({
        kind: "standard",
        id: `d${deckIndex}-${rank}-${suit}`,
        suit,
        rank,
        deckIndex,
      });
    }
  }
  return deck;
}

export function createDeck52(deckIndex = 0): StandardCard[] {
  const deck: StandardCard[] = [];
  for (const suit of STANDARD_SUITS) {
    for (const rank of RANKS_52) {
      deck.push({
        kind: "standard",
        id: `d${deckIndex}-${rank}-${suit}`,
        suit,
        rank,
        deckIndex,
      });
    }
  }
  return deck;
}

export function createDeck54(deckIndex = 0): PlayCard[] {
  return [
    ...createDeck52(deckIndex),
    { kind: "joker", id: `d${deckIndex}-joker-0`, jokerIndex: 0, deckIndex },
    { kind: "joker", id: `d${deckIndex}-joker-1`, jokerIndex: 1, deckIndex },
  ];
}

export function createDoubleDeck108(): PlayCard[] {
  return [...createDeck54(0), ...createDeck54(1)];
}

export function createTarotDeck78(): TarotCard[] {
  const deck: TarotCard[] = [];
  for (const suit of STANDARD_SUITS) {
    for (let r = 1 as TarotSuitRank; r <= 14; r = (r + 1) as TarotSuitRank) {
      deck.push({
        kind: "tarot_suit",
        id: `t-${r}-${suit}`,
        suit,
        rank: r,
      });
    }
  }
  for (let n = 1; n <= 21; n++) {
    deck.push({
      kind: "tarot_trump",
      id: `t-atout-${n}`,
      number: n,
    });
  }
  deck.push({
    kind: "tarot_excuse",
    id: "t-excuse",
  });
  return deck;
}

export function suitSymbol(suit: Suit): string {
  switch (suit) {
    case "spades": return "♠";
    case "hearts": return "♥";
    case "diamonds": return "♦";
    case "clubs": return "♣";
  }
}

export function suitFrenchName(suit: Suit): string {
  switch (suit) {
    case "spades": return "Pique";
    case "hearts": return "Cœur";
    case "diamonds": return "Carreau";
    case "clubs": return "Trèfle";
  }
}

export function isRedSuit(suit: Suit): boolean {
  return suit === "hearts" || suit === "diamonds";
}

export function standardRankFr(rank: StandardRank): string {
  switch (rank) {
    case "J": return "V";
    case "Q": return "D";
    case "K": return "R";
    case "A": return "A";
    default: return rank;
  }
}

export function tarotRankFr(rank: TarotSuitRank): string {
  switch (rank) {
    case 11: return "V";
    case 12: return "C";
    case 13: return "D";
    case 14: return "R";
    default: return String(rank);
  }
}

export function standardRankIndex(rank: StandardRank): number {
  return RANKS_52.indexOf(rank);
}

export function formatCard(card: Card): string {
  switch (card.kind) {
    case "standard":
      return `${standardRankFr(card.rank)}${suitSymbol(card.suit)}`;
    case "joker":
      return "★JK";
    case "tarot_suit":
      return `${tarotRankFr(card.rank)}${suitSymbol(card.suit)}`;
    case "tarot_trump":
      return card.number === 1 || card.number === 21
        ? `★${card.number}`
        : `T${card.number}`;
    case "tarot_excuse":
      return "★EXC";
  }
}

export const ANSI = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  red: "\x1b[31m",
  brightRed: "\x1b[91m",
  green: "\x1b[32m",
  brightGreen: "\x1b[92m",
  yellow: "\x1b[33m",
  brightYellow: "\x1b[93m",
  blue: "\x1b[34m",
  brightBlue: "\x1b[94m",
  magenta: "\x1b[35m",
  brightMagenta: "\x1b[95m",
  cyan: "\x1b[36m",
  brightCyan: "\x1b[96m",
  white: "\x1b[37m",
  brightWhite: "\x1b[97m",
  gray: "\x1b[90m",
  bgDark: "\x1b[40m",
  bgGreen: "\x1b[42m",
};

export function formatCardAnsi(card: Card, highlight = false): string {
  const text = formatCard(card);
  const bold = highlight ? ANSI.bold : "";
  switch (card.kind) {
    case "standard":
    case "tarot_suit": {
      const color = isRedSuit(card.suit) ? ANSI.brightRed : ANSI.brightWhite;
      return `${bold}${color}${text}${ANSI.reset}`;
    }
    case "joker":
      return `${ANSI.bold}${ANSI.brightMagenta}${text}${ANSI.reset}`;
    case "tarot_trump": {
      const isBout = card.number === 1 || card.number === 21;
      const color = isBout ? `${ANSI.bold}${ANSI.brightYellow}` : ANSI.cyan;
      return `${color}${text}${ANSI.reset}`;
    }
    case "tarot_excuse":
      return `${ANSI.bold}${ANSI.brightYellow}${text}${ANSI.reset}`;
  }
}

export function formatHandAnsi(cards: readonly Card[]): string {
  return cards.map((c) => formatCardAnsi(c)).join(" ");
}

export function removeCardById<T extends Card>(cards: readonly T[], cardId: string): T[] {
  const idx = cards.findIndex((c) => c.id === cardId);
  if (idx === -1) {
    throw new Error(`Card ${cardId} not found in collection`);
  }
  return [...cards.slice(0, idx), ...cards.slice(idx + 1)];
}

export function removeCardsByIds<T extends Card>(cards: readonly T[], cardIds: readonly string[]): T[] {
  const toRemove = new Set(cardIds);
  const remaining: T[] = [];
  let removed = 0;
  for (const c of cards) {
    if (toRemove.has(c.id)) {
      toRemove.delete(c.id);
      removed++;
    } else {
      remaining.push(c);
    }
  }
  if (removed !== cardIds.length) {
    throw new Error(`Expected to remove ${cardIds.length} cards, removed ${removed}`);
  }
  return remaining;
}

export function sortStandardCards(
  cards: readonly PlayCard[],
  rankOrder?: readonly StandardRank[],
  trumpSuit?: Suit | null,
): PlayCard[] {
  const suitOrder: Suit[] = trumpSuit
    ? [trumpSuit, ...SUITS.filter((s) => s !== trumpSuit)]
    : [...SUITS];
  const order = rankOrder ?? RANKS_52;
  return [...cards].sort((a, b) => {
    if (a.kind === "joker" && b.kind === "joker") return a.jokerIndex - b.jokerIndex;
    if (a.kind === "joker") return 1;
    if (b.kind === "joker") return -1;
    const sDiff = suitOrder.indexOf(a.suit) - suitOrder.indexOf(b.suit);
    if (sDiff !== 0) return sDiff;
    return order.indexOf(a.rank) - order.indexOf(b.rank);
  });
}

export function sortTarotCards(cards: readonly TarotCard[]): TarotCard[] {
  return [...cards].sort((a, b) => {
    const group = (c: TarotCard) =>
      c.kind === "tarot_excuse" ? 0 : c.kind === "tarot_trump" ? 1 : 2 + SUITS.indexOf(c.suit);
    const gDiff = group(a) - group(b);
    if (gDiff !== 0) return gDiff;
    if (a.kind === "tarot_trump" && b.kind === "tarot_trump") return a.number - b.number;
    if (a.kind === "tarot_suit" && b.kind === "tarot_suit") return a.rank - b.rank;
    return 0;
  });
}
