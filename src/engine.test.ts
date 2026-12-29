import { describe, expect, test } from "bun:test";
import { createDeck32, createDeck52, createDoubleDeck108, createTarotDeck78 } from "./core/cards";
import { RandomAI, runMatch } from "./core/engine";
import { solveOptimalGinMelds, validateRamiMeld } from "./core/melds";
import { BeloteEngine, beloteCardPoints } from "./games/belote";
import { CoincheEngine } from "./games/coinche";
import { DameDePiqueEngine } from "./games/damedepique";
import { GinRamiEngine } from "./games/ginrami";
import { HuitAmericainEngine } from "./games/huit_americain";
import { ManilleEngine, manilleCardPoints } from "./games/manille";
import { PresidentEngine } from "./games/president";
import { RamiEngine } from "./games/rami";
import { SolitaireEngine } from "./games/solitaire";
import { TarotEngine, tarotCardHalfPoints } from "./games/tarot";
import { createDuplicateStats, recordDuplicateResult, runDuplicateMirror } from "./core/duplicate";
import { TarotAI } from "./ai/tarot-ai";
import { SeededRNG } from "./core/rng";
import { GAME_REGISTRY } from "./registry";

describe("Core Deck & Scoring Math Invariants", () => {
  test("Decks have exact card counts and unique IDs", () => {
    expect(new Set(createDeck32().map((c) => c.id)).size).toBe(32);
    expect(new Set(createDeck52().map((c) => c.id)).size).toBe(52);
    expect(new Set(createDoubleDeck108().map((c) => c.id)).size).toBe(108);
    expect(new Set(createTarotDeck78().map((c) => c.id)).size).toBe(78);
  });

  test("Belote deck sums to 152 card points (+10 de der = 162) in Normal, SA, and TA", () => {
    const deck = createDeck32();
    const normalSum = deck.reduce((s, c) => s + beloteCardPoints(c, "hearts", "normal"), 0);
    const saSum = deck.reduce((s, c) => s + beloteCardPoints(c, null, "no_trump"), 0);
    const taSum = deck.reduce((s, c) => s + beloteCardPoints(c, null, "all_trump"), 0);
    expect(normalSum).toBe(152);
    expect(saSum).toBe(152);
    expect(taSum).toBe(152);
  });

  test("Tarot 78-card deck sums to exactly 91.0 points (182 half-points)", () => {
    const deck = createTarotDeck78();
    const halfPts = deck.reduce((s, c) => s + tarotCardHalfPoints(c), 0);
    expect(halfPts).toBe(182);
  });

  test("Manille 32-card deck sums to exactly 60 card points (+8 tricks = 68)", () => {
    const deck = createDeck32();
    const sum = deck.reduce((s, c) => s + manilleCardPoints(c), 0);
    expect(sum).toBe(60);
  });

  test("Gin Rummy optimal deadwood solver finds exact Gin", () => {
    const deck = createDeck52();
    const pick = (rank: string, suit: string) => deck.find((c) => c.rank === rank && c.suit === suit)!;
    const ginHand = [
      pick("A", "spades"), pick("2", "spades"), pick("3", "spades"),
      pick("7", "hearts"), pick("7", "diamonds"), pick("7", "clubs"),
      pick("10", "clubs"), pick("J", "clubs"), pick("Q", "clubs"), pick("K", "clubs"),
    ];
    const part = solveOptimalGinMelds(ginHand);
    expect(part.deadwoodPoints).toBe(0);
    expect(part.melds.length).toBe(3);
  });

  test("Rami meld validation handles sets, pure runs, and jokers", () => {
    const deck = createDoubleDeck108();
    const s = (rank: string, suit: string) =>
      deck.find((c) => c.kind === "standard" && c.rank === rank && c.suit === suit)!;
    const jk = deck.find((c) => c.kind === "joker")!;

    const pureRun = validateRamiMeld([s("Q", "hearts"), s("K", "hearts"), s("A", "hearts")]);
    expect(pureRun.valid).toBe(true);
    expect(pureRun.isPure).toBe(true);
    expect(pureRun.points).toBe(31);

    const jokerSet = validateRamiMeld([s("K", "spades"), s("K", "hearts"), jk]);
    expect(jokerSet.valid).toBe(true);
    expect(jokerSet.isPure).toBe(false);
    expect(jokerSet.points).toBe(30);

    const invalid = validateRamiMeld([s("2", "spades"), s("5", "hearts"), s("9", "clubs")]);
    expect(invalid.valid).toBe(false);
  });
});

describe("Full-Match End-to-End Proofs (All 10 Eryod Soft Games)", () => {
  for (const reg of GAME_REGISTRY) {
    test(`${reg.engine.name} (${reg.id}) completes cleanly with Tactical AIs & 0 invariant errors`, async () => {
      const state = reg.engine.createInitialState(undefined, 2026);
      const ais = Array.from({ length: state.playerNames.length }, () => reg.createAI());
      const res = await runMatch(reg.engine, state, ais, { checkInvariants: true });

      expect(res.completed).toBe(true);
      expect(res.invariantErrors).toEqual([]);
      expect(res.winner).not.toBeNull();
      expect(res.steps).toBeGreaterThan(0);
    });
  }

  test("Belote reaches >= 1000 points cleanly across multiple seeds", async () => {
    for (const seed of [42, 101, 777]) {
      const state = BeloteEngine.createInitialState({ targetScore: 1000, withAnnouncements: true }, seed);
      const ais = Array.from({ length: 4 }, () => GAME_REGISTRY[0]!.createAI());
      const res = await runMatch(BeloteEngine, state, ais, { checkInvariants: true });
      expect(res.completed).toBe(true);
      expect(res.invariantErrors).toEqual([]);
      expect(Math.max(res.finalState.teamScores[0], res.finalState.teamScores[1])).toBeGreaterThanOrEqual(1000);
    }
  });

  test("Tarot works at 3, 4, and 5 players (Appel au Roi) up to 1000 points with zero-sum & exact 1-card-per-player last trick", async () => {
    for (const numPlayers of [3, 4, 5] as const) {
      const state = TarotEngine.createInitialState({ numPlayers, targetScore: 1000, maxRounds: 60 }, 42 + numPlayers);
      const ais = Array.from({ length: numPlayers }, () => GAME_REGISTRY[1]!.createAI());
      let lastTrickChecks = 0;
      const res = await runMatch(TarotEngine, state, ais, {
        checkInvariants: true,
        onStep: ({ state: s }) => {
          // At the start of every trick in play phase, every player must hold the EXACT same number of cards
          if (s.phase === "play" && s.currentTrick.length === 0) {
            const expectedCards = s.totalTricksPerRound - s.tricksPlayed;
            for (const h of s.hands) expect(h.length).toBe(expectedCards);
            if (expectedCards === 1) lastTrickChecks++;
          }
        },
      });
      expect(res.completed).toBe(true);
      expect(res.invariantErrors).toEqual([]);
      expect(lastTrickChecks).toBeGreaterThanOrEqual(res.rounds);
      expect(res.finalState.hands.every((h) => h.length === 0)).toBe(true);
      const sum = res.finalState.scores.reduce((a, b) => a + b, 0);
      expect(sum).toBe(0);
      expect(Math.max(...res.finalState.scores)).toBeGreaterThanOrEqual(1000);
    }
  });

  test("Tarot bidding allows overbidding after an opponent outbids (Petite -> Garde -> Garde Sans)", () => {
    let s = TarotEngine.createInitialState({ numPlayers: 4, targetScore: 1000 }, 101);
    const p1 = s.currentPlayer;
    const p2 = (p1 + 1) % 4;
    const p3 = (p1 + 2) % 4;
    const p4 = (p1 + 3) % 4;

    // P1 bids Petite, P2 overbids Garde, P3 & P4 pass -> P1 gets another turn!
    s = TarotEngine.applyAction(s, { type: "bid", bid: "prise" }).state;
    expect(s.currentPlayer).toBe(p2);
    s = TarotEngine.applyAction(s, { type: "bid", bid: "garde" }).state;
    expect(s.currentPlayer).toBe(p3);
    s = TarotEngine.applyAction(s, { type: "bid", bid: "pass" }).state;
    expect(s.currentPlayer).toBe(p4);
    s = TarotEngine.applyAction(s, { type: "bid", bid: "pass" }).state;

    expect(s.phase).toBe("bidding");
    expect(s.currentPlayer).toBe(p1);
    const legalForP1 = TarotEngine.getLegalActions(s, p1).map((a) => (a.type === "bid" ? a.bid : ""));
    expect(legalForP1).toEqual(["pass", "garde_sans", "garde_contre"]);

    // P1 overbids Garde Sans -> P2 gets a turn (P3 & P4 already passed and are skipped)
    s = TarotEngine.applyAction(s, { type: "bid", bid: "garde_sans" }).state;
    expect(s.phase).toBe("bidding");
    expect(s.currentPlayer).toBe(p2);
    const legalForP2 = TarotEngine.getLegalActions(s, p2).map((a) => (a.type === "bid" ? a.bid : ""));
    expect(legalForP2).toEqual(["pass", "garde_contre"]);

    // Branch A: P2 passes -> P1 wins with Garde Sans
    const sPass = TarotEngine.applyAction(s, { type: "bid", bid: "pass" }).state;
    expect(sPass.phase).toBe("play");
    expect(sPass.taker).toBe(p1);
    expect(sPass.highestBid).toBe("garde_sans");

    // Branch B: P2 overbids Garde Contre -> closes immediately with P2 as taker
    const sMax = TarotEngine.applyAction(s, { type: "bid", bid: "garde_contre" }).state;
    expect(sMax.phase).toBe("play");
    expect(sMax.taker).toBe(p2);
    expect(sMax.highestBid).toBe("garde_contre");
  });

  test("Universal Duplicate mirror works across any GameEngine (Tarot, Belote, Dame de Pique)", () => {
    // 1. Tarot: identical play -> diff 0 ("equal"); different bid -> exact humanDelta - aiDelta
    const tStart = TarotEngine.createInitialState({ numPlayers: 4, targetScore: 1000 }, 27);
    const tAis = () => [new TarotAI(), new TarotAI(), new TarotAI(), new TarotAI()];
    const rng = new SeededRNG(27);

    let s1 = tStart;
    while (!s1.lastRoundResult) {
      const p = s1.currentPlayer;
      const a = tAis()[p]!.chooseAction(TarotEngine.getPlayerView(s1, p), TarotEngine.getLegalActions(s1, p), rng);
      s1 = TarotEngine.applyAction(s1, a).state;
    }
    const eqComp = runDuplicateMirror(TarotEngine, tStart, s1, 0, tAis(), { stopOnRoundEnd: true });
    expect(eqComp.diff).toBe(0);
    expect(eqComp.verdict).toBe("equal");

    let s2 = tStart;
    while (!s2.lastRoundResult) {
      const p = s2.currentPlayer;
      const legal = TarotEngine.getLegalActions(s2, p);
      let chosen = tAis()[p]!.chooseAction(TarotEngine.getPlayerView(s2, p), legal, rng);
      if (p === 0 && s2.phase === "bidding") {
        const gs = legal.find((a) => a.type === "bid" && a.bid === "garde_sans");
        if (gs) chosen = gs;
      }
      s2 = TarotEngine.applyAction(s2, chosen).state;
    }
    const diffComp = runDuplicateMirror(TarotEngine, tStart, s2, 0, tAis(), { stopOnRoundEnd: true });
    expect(diffComp.diff).toBe(diffComp.humanDelta - diffComp.aiDelta);
    expect(diffComp.aiDelta).toBe(eqComp.aiDelta);

    let stats = createDuplicateStats(true);
    stats = recordDuplicateResult(stats, eqComp);
    stats = recordDuplicateResult(stats, diffComp);
    expect(stats.roundsPlayed).toBe(2);
    expect(stats.diffTotal).toBe(eqComp.diff + diffComp.diff);

    // 2. Same generic runDuplicateMirror works unchanged on Belote & Dame de Pique!
    for (const reg of [GAME_REGISTRY[0]!, GAME_REGISTRY[4]!]) {
      const init = reg.engine.createInitialState(undefined, 77);
      const ais = Array.from({ length: init.playerNames.length }, () => reg.createAI());
      const mirror = runDuplicateMirror(reg.engine, init, init, 0, ais, { stopOnRoundEnd: false, maxSteps: 2000 });
      expect(mirror.diff).toBe(mirror.humanDelta - mirror.aiDelta);
    }
  });

  test("Tarot fixed 10-deal mode (targetScore=0, maxRounds=10) runs exact 10 deals for 3, 4, and 5 players", async () => {
    for (const numPlayers of [3, 4, 5] as const) {
      const state = TarotEngine.createInitialState({ numPlayers, targetScore: 0, maxRounds: 10 }, 300 + numPlayers);
      const ais = Array.from({ length: numPlayers }, () => new TarotAI("normal"));
      const res = await runMatch(TarotEngine, state, ais, { checkInvariants: true });
      expect(res.completed).toBe(true);
      expect(res.invariantErrors).toEqual([]);
      expect(res.finalState.roundNumber).toBe(10);
      expect(res.finalState.lastRoundResult?.roundNumber).toBe(10);
      expect(res.finalState.scores.reduce((a, b) => a + b, 0)).toBe(0);
    }
  });

  test("Browser TarotLocalEngine supports 3/4/5p, 10 deals, undoLastCard, deterministic replayRound & replaySavedRound", async () => {
    await import("./ui/browser-engine");
    const eng = (globalThis as unknown as {
      TarotLocalEngine: {
        createMatch: (opts: Record<string, unknown>) => any;
        applyActions: (actions: any[]) => any;
        stepAi: () => any;
        undoLastCard: () => any;
        replayRound: () => any;
        replaySavedRound: (opts: Record<string, unknown>) => any;
        clearPendingSummary: () => any;
      };
    }).TarotLocalEngine;

    for (const numPlayers of [3, 4, 5] as const) {
      let snap = eng.createMatch({ seed: 4242 + numPlayers, numPlayers, difficulty: "novice" });
      expect(snap.numPlayers).toBe(numPlayers);
      expect(snap.maxRounds).toBe(10);
      expect(snap.canUndoCard).toBe(true);

      // Step until South plays a card in play phase
      let guard = 0;
      let playedCard = false;
      let stateBeforeCard: any = null;
      while (!snap.roundSummary && guard < 400) {
        if (snap.currentPlayer === 0 && snap.legalActions.length > 0) {
          if (snap.phase === "play" && !playedCard) {
            stateBeforeCard = { handLen: snap.southHand.length, tricksPlayed: snap.tricksPlayed, trickLen: snap.currentTrick.length };
            snap = eng.applyActions([snap.legalActions[0]]);
            expect(snap.canUndoCard).toBe(true);
            // Undo right back to before South's card!
            snap = eng.undoLastCard();
            expect(snap.southHand.length).toBe(stateBeforeCard.handLen);
            expect(snap.tricksPlayed).toBe(stateBeforeCard.tricksPlayed);
            expect(snap.currentTrick.length).toBe(stateBeforeCard.trickLen);
            expect(snap.canUndoCard).toBe(true);
            playedCard = true;
            // Now play the card for real
            snap = eng.applyActions([snap.legalActions[0]]);
          } else {
            snap = eng.applyActions([snap.legalActions[0]]);
          }
        } else {
          snap = eng.stepAi();
        }
        if (!snap.roundSummary && snap.phase === "play") {
          expect(snap.completedTricks.length).toBe(snap.tricksPlayed);
        }
        guard++;
      }

      expect(snap.roundSummary).not.toBeNull();
      const firstSummary = snap.roundSummary;
      const expectedTricks = numPlayers === 3 ? 24 : numPlayers === 5 ? 15 : 18;
      expect(firstSummary.initialHands.length).toBe(numPlayers);
      expect(firstSummary.initialChien.length).toBe(numPlayers === 5 ? 3 : 6);
      expect(firstSummary.completedTricks.length).toBe(expectedTricks);
      expect(firstSummary.completedTricks[0].trickNumber).toBe(1);
      expect(firstSummary.completedTricks[expectedTricks - 1].trickNumber).toBe(expectedTricks);
      for (const tr of firstSummary.completedTricks) {
        expect(tr.cards.length).toBe(numPlayers);
        expect(tr.winnerId).toBeGreaterThanOrEqual(0);
        expect(tr.winnerId).toBeLessThan(numPlayers);
      }
      expect(Array.isArray(firstSummary.fallenTrumps)).toBe(true);
      expect(firstSummary.roundReplayData).toBeTruthy();

      // Deterministic replayRound even with novice (RNG-consuming) AI!
      let rSnap = eng.replayRound();
      expect(rSnap.roundNumber).toBe(1);
      expect(rSnap.roundSummary).toBeNull();
      let rGuard = 0;
      while (!rSnap.roundSummary && rGuard < 400) {
        if (rSnap.currentPlayer === 0 && rSnap.legalActions.length > 0) {
          rSnap = eng.applyActions([rSnap.legalActions[0]]);
        } else {
          rSnap = eng.stepAi();
        }
        rGuard++;
      }
      expect(rSnap.roundSummary.deltas).toEqual(firstSummary.deltas);
      expect(rSnap.roundSummary.attackPoints).toBe(firstSummary.attackPoints);

      // Replay saved round from serialized roundReplayData
      const savedSnap = eng.replaySavedRound({
        seed: snap.seed,
        numPlayers,
        difficulty: "novice",
        round: firstSummary.roundReplayData,
      });
      expect(savedSnap.numPlayers).toBe(numPlayers);
      expect(savedSnap.roundNumber).toBe(1);
      expect(savedSnap.southHand.map((c: any) => c.id)).toEqual(firstSummary.initialHands[0].map((c: any) => c.id));
    }
  });

  test("Tarot Chelem declaration gives Taker first lead and applies +400/-200 scoring", async () => {
    // 1. Declare Chelem via bid (Garde Sans + Chelem)
    let st = TarotEngine.createInitialState({ numPlayers: 4, targetScore: 0, maxRounds: 2 }, 77);
    const taker = st.currentPlayer;
    st = TarotEngine.applyAction(st, { type: "bid", bid: "garde_sans", declareChelem: true }).state;
    for (let i = 0; i < 3; i++) {
      st = TarotEngine.applyAction(st, { type: "bid", bid: "pass" }).state;
    }
    expect(st.phase).toBe("play");
    expect(st.chelemDeclared).toBe(true);
    expect(st.currentPlayer).toBe(taker);

    // Play out the round and confirm chelemDeclared & chelemBonus (+400 or -200) are applied
    const ais = Array.from({ length: 4 }, () => new TarotAI("normal"));
    const rng = new SeededRNG(99);
    let guard = 0;
    while (st.roundNumber === 1 && !TarotEngine.isGameOver(st) && guard < 200) {
      const p = st.currentPlayer;
      const legal = TarotEngine.getLegalActions(st, p);
      const act = ais[p]!.chooseAction(TarotEngine.getPlayerView(st, p), legal, rng);
      st = TarotEngine.applyAction(st, act).state;
      guard++;
    }
    expect(st.lastRoundResult).not.toBeNull();
    expect(st.lastRoundResult!.chelemDeclared).toBe(true);
    expect([400, -200]).toContain(st.lastRoundResult!.chelemBonus);

    // 2. Declare Chelem via final discard_card
    let st2 = TarotEngine.createInitialState({ numPlayers: 4, targetScore: 0, maxRounds: 2 }, 88);
    const taker2 = st2.currentPlayer;
    st2 = TarotEngine.applyAction(st2, { type: "bid", bid: "prise" }).state;
    for (let i = 0; i < 3; i++) {
      st2 = TarotEngine.applyAction(st2, { type: "bid", bid: "pass" }).state;
    }
    expect(st2.phase).toBe("discard");
    for (let d = 0; d < 6; d++) {
      const legal = TarotEngine.getLegalActions(st2, taker2);
      const cardId = (legal[0] as { type: "discard_card"; cardId: string }).cardId;
      st2 = TarotEngine.applyAction(st2, { type: "discard_card", cardId, declareChelem: d === 5 }).state;
    }
    expect(st2.phase).toBe("play");
    expect(st2.chelemDeclared).toBe(true);
    expect(st2.currentPlayer).toBe(taker2);
  });

  test("Browser TarotLocalEngine exportSession & importSession preserve mid-deal state cleanly", async () => {
    await import("./ui/browser-engine");
    const eng = (globalThis as unknown as {
      TarotLocalEngine: {
        createMatch: (opts: Record<string, unknown>) => any;
        stepAi: () => any;
        exportSession: () => any;
        importSession: (saved: any) => any;
      };
    }).TarotLocalEngine;

    let snap = eng.createMatch({ seed: 31415, numPlayers: 4, difficulty: "normal" });
    for (let i = 0; i < 35; i++) {
      snap = eng.stepAi();
      if (snap.tricksPlayed >= 4) break;
    }
    const exported = JSON.parse(JSON.stringify(eng.exportSession()));
    expect(exported.v).toBe(1);

    // Overwrite active session with a different match, then restore
    eng.createMatch({ seed: 99999, numPlayers: 3, difficulty: "novice" });
    const restored = eng.importSession(exported);
    expect(restored.seed).toBe(31415);
    expect(restored.numPlayers).toBe(4);
    expect(restored.tricksPlayed).toBe(snap.tricksPlayed);
    expect(restored.completedTricks.length).toBe(snap.completedTricks.length);
    expect(restored.southHand.map((c: any) => c.id)).toEqual(snap.southHand.map((c: any) => c.id));
  });

  test("All 4 Tarot AI difficulty tiers (novice, normal, expert, master) complete full rounds cleanly", async () => {
    for (const diff of ["novice", "normal", "expert", "master"] as const) {
      const init = TarotEngine.createInitialState({ numPlayers: 4, targetScore: 150, maxRounds: 6 }, 55);
      const ais = Array.from({ length: 4 }, () => new TarotAI(diff, { samples: 4 }));
      const res = await runMatch(TarotEngine, init, ais, { checkInvariants: true });
      expect(res.completed).toBe(true);
      expect(res.invariantErrors).toEqual([]);
    }
  });

  test("Deterministic replay: same seed produces byte-for-byte identical match outcome", async () => {
    const s1 = BeloteEngine.createInitialState({ targetScore: 1000 }, 999);
    const s2 = BeloteEngine.createInitialState({ targetScore: 1000 }, 999);
    const r1 = await runMatch(BeloteEngine, s1, Array.from({ length: 4 }, () => GAME_REGISTRY[0]!.createAI()));
    const r2 = await runMatch(BeloteEngine, s2, Array.from({ length: 4 }, () => GAME_REGISTRY[0]!.createAI()));
    expect(r1.steps).toBe(r2.steps);
    expect(r1.finalState.teamScores).toEqual(r2.finalState.teamScores);
  });

  test("Variants work: Coinche SA/TA, Dame de Pique Valet de Carreau, Gin Oklahoma & Straight, President Jokers, Solitaire Vegas", async () => {
    const cases = [
      runMatch(CoincheEngine, CoincheEngine.createInitialState({ targetScore: 1000, allowNoTrumpAllTrump: true }, 12), Array.from({ length: 4 }, () => GAME_REGISTRY[2]!.createAI())),
      runMatch(ManilleEngine, ManilleEngine.createInitialState({ targetScore: 101, allowCoinche: false }, 13), Array.from({ length: 4 }, () => GAME_REGISTRY[3]!.createAI())),
      runMatch(DameDePiqueEngine, DameDePiqueEngine.createInitialState({ jackOfDiamondsBonus: true, targetScore: 100 }, 14), Array.from({ length: 4 }, () => GAME_REGISTRY[4]!.createAI())),
      runMatch(RamiEngine, RamiEngine.createInitialState({ numPlayers: 2, targetScore: 200 }, 15), Array.from({ length: 2 }, () => GAME_REGISTRY[5]!.createAI())),
      runMatch(GinRamiEngine, GinRamiEngine.createInitialState({ variant: "oklahoma", targetScore: 100 }, 16), Array.from({ length: 2 }, () => GAME_REGISTRY[6]!.createAI())),
      runMatch(GinRamiEngine, GinRamiEngine.createInitialState({ variant: "straight", targetScore: 100 }, 17), Array.from({ length: 2 }, () => GAME_REGISTRY[6]!.createAI())),
      runMatch(PresidentEngine, PresidentEngine.createInitialState({ numPlayers: 5, withJokers: true, roundsToPlay: 3 }, 18), Array.from({ length: 5 }, () => GAME_REGISTRY[7]!.createAI())),
      runMatch(HuitAmericainEngine, HuitAmericainEngine.createInitialState({ numPlayers: 3, targetScore: 100 }, 19), Array.from({ length: 3 }, () => GAME_REGISTRY[8]!.createAI())),
      runMatch(SolitaireEngine, SolitaireEngine.createInitialState({ drawCount: 3, scoringMode: "vegas" }, 20), [GAME_REGISTRY[9]!.createAI()]),
    ];

    const results = await Promise.all(cases);
    for (const r of results) {
      expect(r.completed).toBe(true);
      expect(r.invariantErrors).toEqual([]);
    }
  });

  test("RandomAI stress test: zero invariant errors even under random legal moves", async () => {
    for (const reg of GAME_REGISTRY) {
      if (reg.id === "solitaire" || reg.id === "freecell") continue; // Solo patience games allow resign on move 1
      const state = reg.engine.createInitialState(undefined, 555);
      const agents = Array.from({ length: state.playerNames.length }, () => new RandomAI());
      const res = await runMatch(reg.engine, state, agents, { checkInvariants: true, maxSteps: 10000 });
      expect(res.invariantErrors).toEqual([]);
      // Pure random Gin Rummy players rarely assemble <=10 deadwood randomly, so only check completion on non-ginrami
      if (reg.id !== "ginrami") {
        expect(res.completed).toBe(true);
      }
    }
  });
});
