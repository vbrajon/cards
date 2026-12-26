import { BeloteAI, CoincheAI } from "./ai/belote-ai";
import {
  AscenseurAI,
  BarbuAI,
  BlackjackAI,
  BriscolaAI,
  EuchreAI,
  FreeCellAI,
  JassAI,
  PouilleuxAI,
  SkatAI,
  SpadesAI,
  TamalouAI,
  YanivAI,
} from "./ai/classics-ai";
import {
  GinRamiAI,
  HuitAmericainAI,
  PresidentAI,
  RamiAI,
  SolitaireAI,
} from "./ai/other-games-ai";
import { TarotAI } from "./ai/tarot-ai";
import { DameDePiqueAI, ManilleAI } from "./ai/trick-others-ai";
import type { AIPlayer, BaseGameState, GameEngine, GameId } from "./core/engine";
import { AscenseurEngine } from "./games/ascenseur";
import { BarbuEngine } from "./games/barbu";
import { BeloteEngine } from "./games/belote";
import { BlackjackEngine } from "./games/blackjack";
import { BriscolaEngine } from "./games/briscola";
import { CoincheEngine } from "./games/coinche";
import { DameDePiqueEngine } from "./games/damedepique";
import { EuchreEngine } from "./games/euchre";
import { FreeCellEngine } from "./games/freecell";
import { GinRamiEngine } from "./games/ginrami";
import { HuitAmericainEngine } from "./games/huit_americain";
import { JassEngine } from "./games/jass";
import { ManilleEngine } from "./games/manille";
import { PouilleuxEngine } from "./games/pouilleux";
import { PresidentEngine } from "./games/president";
import { RamiEngine } from "./games/rami";
import { SkatEngine } from "./games/skat";
import { SolitaireEngine } from "./games/solitaire";
import { SpadesEngine } from "./games/spades";
import { TamalouEngine } from "./games/tamalou";
import { TarotEngine } from "./games/tarot";
import { YanivEngine } from "./games/yaniv";

export interface RegisteredGame {
  readonly id: GameId;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly engine: GameEngine<any, any, any, any>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly createAI: () => AIPlayer<any, any>;
}

export const GAME_REGISTRY: readonly RegisteredGame[] = [
  // === Catalogue Eryod Soft (10 jeux) ===
  { id: "belote", engine: BeloteEngine, createAI: () => new BeloteAI() },
  { id: "tarot", engine: TarotEngine, createAI: () => new TarotAI() },
  { id: "coinche", engine: CoincheEngine, createAI: () => new CoincheAI() },
  { id: "manille", engine: ManilleEngine, createAI: () => new ManilleAI() },
  { id: "damedepique", engine: DameDePiqueEngine, createAI: () => new DameDePiqueAI() },
  { id: "rami", engine: RamiEngine, createAI: () => new RamiAI() },
  { id: "ginrami", engine: GinRamiEngine, createAI: () => new GinRamiAI() },
  { id: "president", engine: PresidentEngine, createAI: () => new PresidentAI() },
  { id: "8americain", engine: HuitAmericainEngine, createAI: () => new HuitAmericainAI() },
  { id: "solitaire", engine: SolitaireEngine, createAI: () => new SolitaireAI() },

  // === Classiques internationaux compatibles sans complexifier le moteur (12 jeux) ===
  { id: "spades", engine: SpadesEngine, createAI: () => new SpadesAI() },
  { id: "ascenseur", engine: AscenseurEngine, createAI: () => new AscenseurAI() },
  { id: "barbu", engine: BarbuEngine, createAI: () => new BarbuAI() },
  { id: "jass", engine: JassEngine, createAI: () => new JassAI() },
  { id: "skat", engine: SkatEngine, createAI: () => new SkatAI() },
  { id: "euchre", engine: EuchreEngine, createAI: () => new EuchreAI() },
  { id: "briscola", engine: BriscolaEngine, createAI: () => new BriscolaAI() },
  { id: "yaniv", engine: YanivEngine, createAI: () => new YanivAI() },
  { id: "tamalou", engine: TamalouEngine, createAI: () => new TamalouAI() },
  { id: "pouilleux", engine: PouilleuxEngine, createAI: () => new PouilleuxAI() },
  { id: "blackjack", engine: BlackjackEngine, createAI: () => new BlackjackAI() },
  { id: "freecell", engine: FreeCellEngine, createAI: () => new FreeCellAI() },
];

export function getRegisteredGame(id: string): RegisteredGame | undefined {
  const normalized = id.toLowerCase().trim();
  return GAME_REGISTRY.find((g) => g.id === normalized);
}

export function listRegisteredGames(): readonly RegisteredGame[] {
  return GAME_REGISTRY;
}

export type AnyGameState = BaseGameState;
