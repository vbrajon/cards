#!/usr/bin/env bun
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { ANSI } from "../core/cards";
import { RandomAI, runMatch, type AIPlayer, type BaseGameState } from "../core/engine";
import { SeededRNG } from "../core/rng";
import { getRegisteredGame, listRegisteredGames, type RegisteredGame } from "../registry";
import { AsciinemaRecorder } from "./recorder";

function parseArgs(argv: string[]) {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function buildConfig(game: RegisteredGame, flags: Record<string, string | boolean>, humanSeat?: number) {
  const cfg: Record<string, unknown> = { ...game.engine.defaultConfig };
  if (flags.target) cfg.targetScore = Number(flags.target);
  if (flags.players) cfg.numPlayers = Number(flags.players);
  if (flags.rounds) cfg.roundsToPlay = Number(flags.rounds);
  if (flags.maxRounds) cfg.maxRounds = Number(flags.maxRounds);
  if (flags.variant) cfg.variant = String(flags.variant);
  if (flags.draw) cfg.drawCount = Number(flags.draw);
  if (flags.deal) cfg.dealMode = String(flags.deal);

  const playerCount = Number(cfg.numPlayers ?? game.engine.minPlayers);
  if (humanSeat !== undefined && playerCount > 1) {
    const names = Array.from({ length: playerCount }, (_, i) =>
      i === humanSeat
        ? "Vous"
        : playerCount === 4
          ? ["Vous", "Ouest (IA)", "Nord (IA)", "Est (IA)"][i]!
          : `IA ${i}`,
    );
    cfg.playerNames = names;
  }
  return cfg;
}

function printHelp() {
  console.log(`${ANSI.bold}${ANSI.brightCyan}╔══════════════════════════════════════════════════════════════════════╗
║        ERYOD SOFT CARD ENGINE — Moteur CLI Universel (Bun/TS)        ║
╚══════════════════════════════════════════════════════════════════════╝${ANSI.reset}

${ANSI.bold}Commandes disponibles :${ANSI.reset}
  ${ANSI.brightGreen}bun run cli list${ANSI.reset}
      Affiche les 10 jeux disponibles (tous les jeux Eryod Soft).

  ${ANSI.brightGreen}bun run cli play <jeu>${ANSI.reset} [--seed 42] [--target 1000] [--players 4]
      Joue une partie interactive contre les IA tactiques.

  ${ANSI.brightGreen}bun run cli watch <jeu>${ANSI.reset} [--seed 42] [--target 1000] [--players 4] [--delay 80] [--cast out.cast]
      Regarde une partie complète IA vs IA en direct (et exporte en .cast asciinema).

  ${ANSI.brightGreen}bun run cli bench [<jeu> | --all]${ANSI.reset} [--games 10] [--target 1000] [--vs-random]
      Simule des parties complètes, vérifie 100% des invariants et mesure la force des IA.

${ANSI.bold}Exemples :${ANSI.reset}
  bun run cli watch belote --target 1000 --seed 42 --delay 50
  bun run cli watch tarot --target 1000 --players 4 --seed 101 --delay 40
  bun run cli play coinche --target 1000
  bun run cli bench --all --games 10 --vs-random
`);
}

function cmdList() {
  const games = listRegisteredGames();
  console.log(`\n${ANSI.bold}${ANSI.brightCyan}Les ${games.length} jeux du moteur (10 jeux Eryod Soft + 12 grands classiques) :${ANSI.reset}\n`);
  for (const g of games) {
    const e = g.engine;
    const players = e.minPlayers === e.maxPlayers ? `${e.minPlayers}j` : `${e.minPlayers}-${e.maxPlayers}j`;
    const target = (e.defaultConfig as Record<string, unknown>).targetScore
      ? `objectif ${(e.defaultConfig as Record<string, unknown>).targetScore} pts`
      : (e.defaultConfig as Record<string, unknown>).roundsToPlay
        ? `${(e.defaultConfig as Record<string, unknown>).roundsToPlay} manches`
        : "solo";
    console.log(
      `  ${ANSI.bold}${ANSI.brightYellow}${g.id.padEnd(13)}${ANSI.reset} ${ANSI.brightWhite}${e.name.padEnd(25)}${ANSI.reset} ${ANSI.cyan}[${players.padEnd(4)} | ${target}]${ANSI.reset}`,
    );
    console.log(`                ${ANSI.gray}${e.description}${ANSI.reset}`);
  }
  console.log("");
}

async function cmdPlay(gameId: string, flags: Record<string, string | boolean>) {
  const game = getRegisteredGame(gameId);
  if (!game) {
    console.error(`Jeu inconnu : "${gameId}". Utilisez "bun run cli list".`);
    process.exit(1);
  }

  const seed = flags.seed ? Number(flags.seed) : Math.floor(Math.random() * 100000);
  const cfg = buildConfig(game, flags, 0);
  let state: BaseGameState = game.engine.createInitialState(cfg, seed);
  const playerCount = state.playerNames.length;
  const ais: AIPlayer[] = Array.from({ length: playerCount }, () => game.createAI());
  const rng = new SeededRNG(seed ^ 0xabcdef);
  const rl = createInterface({ input, output });

  console.log(`\n${ANSI.bold}Démarrage : ${game.engine.name} (seed=${seed})${ANSI.reset}\n`);
  const recentLogs: string[] = [];

  try {
    while (!game.engine.isGameOver(state)) {
      const p = game.engine.getCurrentPlayer(state);
      const legal = game.engine.getLegalActions(state, p);

      if (p === 0) {
        console.log("\n" + game.engine.renderState(state, 0));
        if (recentLogs.length > 0) {
          console.log(`${ANSI.gray}Derniers événements :${ANSI.reset}`);
          for (const l of recentLogs.slice(-6)) console.log(`  ${ANSI.dim}${l}${ANSI.reset}`);
          recentLogs.length = 0;
        }
        console.log(`\n${ANSI.bold}Coups légaux :${ANSI.reset}`);
        legal.forEach((a, idx) => {
          console.log(`  ${ANSI.brightYellow}[${idx + 1}]${ANSI.reset} ${game.engine.formatAction(a, state)}`);
        });

        let chosenIdx = -1;
        while (chosenIdx < 0 || chosenIdx >= legal.length) {
          const ans = (await rl.question(`${ANSI.brightGreen}Votre choix (1-${legal.length}, ou 'a' pour auto-IA, 'q' pour quitter) > ${ANSI.reset}`)).trim();
          if (ans === "q" || ans === "quit") {
            console.log("Partie interrompue.");
            return;
          }
          if (ans === "a" || ans === "auto") {
            const view = game.engine.getPlayerView(state, 0);
            const aiChoice = ais[0]!.chooseAction(view, legal, rng);
            chosenIdx = legal.indexOf(aiChoice);
            if (chosenIdx < 0) chosenIdx = 0;
            break;
          }
          const num = parseInt(ans, 10);
          if (!Number.isNaN(num) && num >= 1 && num <= legal.length) {
            chosenIdx = num - 1;
          }
        }
        const res = game.engine.applyAction(state, legal[chosenIdx]!);
        state = res.state;
        for (const ev of res.events) recentLogs.push(ev.message);
      } else {
        const view = game.engine.getPlayerView(state, p);
        const action = ais[p]!.chooseAction(view, legal, rng);
        const res = game.engine.applyAction(state, action);
        state = res.state;
        for (const ev of res.events) recentLogs.push(ev.message);
      }
    }

    console.log("\n" + game.engine.renderState(state, "spectator"));
    const winner = game.engine.getWinner(state);
    console.log(`\n${ANSI.bold}${ANSI.brightGreen}🏆 ${winner?.reason ?? "Partie terminée"}${ANSI.reset}\n`);
  } finally {
    rl.close();
  }
}

async function cmdWatch(gameId: string, flags: Record<string, string | boolean>) {
  const game = getRegisteredGame(gameId);
  if (!game) {
    console.error(`Jeu inconnu : "${gameId}". Utilisez "bun run cli list".`);
    process.exit(1);
  }

  const seed = flags.seed ? Number(flags.seed) : 42;
  const delayMs = flags.delay !== undefined ? Number(flags.delay) : 40;
  const compact = Boolean(flags.compact);
  const castPath = typeof flags.cast === "string" ? flags.cast : undefined;
  const htmlPath = typeof flags.html === "string" ? flags.html : undefined;

  const cfg = buildConfig(game, flags);
  const initialState: BaseGameState = game.engine.createInitialState(cfg, seed);
  const n = initialState.playerNames.length;
  const ais = Array.from({ length: n }, () => game.createAI());
  const recorder = castPath || htmlPath
    ? new AsciinemaRecorder({
        width: 110,
        height: 32,
        title: `${game.engine.name} — IA vs IA (seed ${seed})`,
      })
    : null;

  const recentEvents: string[] = [];
  const roundSummaries: string[] = [];
  let lastRound = initialState.roundNumber;

  const renderDashboard = (state: BaseGameState, step: number) => {
    const lines = [
      game.engine.renderState(state, "spectator"),
      `${ANSI.gray}──────────────────────────────────────────────────────────────────────────────${ANSI.reset}`,
      `${ANSI.bold}Journal en direct (coup #${step}) :${ANSI.reset}`,
      ...recentEvents.slice(-8).map((e) => `  • ${e}`),
    ];
    if (roundSummaries.length > 0) {
      lines.push(`${ANSI.gray}──────────────────────────────────────────────────────────────────────────────${ANSI.reset}`);
      lines.push(`${ANSI.bold}Historique des donnes :${ANSI.reset}`);
      for (const s of roundSummaries.slice(-4)) lines.push(`  ${ANSI.brightCyan}★${ANSI.reset} ${s}`);
    }
    return lines.join("\n");
  };

  if (recorder) {
    recorder.frame(renderDashboard(initialState, 0), 0.2);
  }

  const result = await runMatch(game.engine, initialState, ais, {
    checkInvariants: true,
    onStep: async ({ step, state, events }) => {
      let isKeyEvent = false;
      for (const ev of events) {
        recentEvents.push(ev.message);
        if (
          ev.type === "round_end" ||
          ev.type === "game_over" ||
          ev.type === "belote" ||
          ev.type === "petit_au_bout" ||
          ev.type === "chelem" ||
          ev.type === "gin" ||
          ev.type === "big_gin" ||
          ev.type === "undercut" ||
          ev.type === "revolution" ||
          ev.type === "coinche"
        ) {
          isKeyEvent = true;
          if (ev.type === "round_end" || ev.type === "game_over") {
            roundSummaries.push(ev.message);
          }
        }
      }

      const roundChanged = state.roundNumber !== lastRound;
      lastRound = state.roundNumber;

      const shouldRender =
        !compact || isKeyEvent || roundChanged || step <= 24 || step % 8 === 0 || game.engine.isGameOver(state);

      if (shouldRender) {
        const dash = renderDashboard(state, step);
        if (delayMs > 0) {
          process.stdout.write(`\x1b[2J\x1b[H${dash}\n`);
          await Bun.sleep(isKeyEvent ? Math.max(delayMs * 4, 250) : delayMs);
        }
        if (recorder) {
          recorder.frame(dash, isKeyEvent ? 0.85 : 0.09);
        }
      }
    },
  });

  const finalBanner = [
    renderDashboard(result.finalState, result.steps),
    "",
    `${ANSI.bold}${ANSI.brightGreen}╔══════════════════════════════════════════════════════════════════════════════╗${ANSI.reset}`,
    `${ANSI.bold}${ANSI.brightGreen}║  🏆 ${(result.winner?.reason ?? "Fin de partie").padEnd(71)}║${ANSI.reset}`,
    `${ANSI.bold}${ANSI.brightGreen}║  Manches: ${String(result.rounds).padEnd(5)} | Coups: ${String(result.steps).padEnd(6)} | Invariants OK: ${result.invariantErrors.length === 0 ? "OUI (0 erreur)" : "NON"}   ║${ANSI.reset}`,
    `${ANSI.bold}${ANSI.brightGreen}╚══════════════════════════════════════════════════════════════════════════════╝${ANSI.reset}`,
  ].join("\n");

  if (delayMs === 0) {
    console.log(finalBanner);
  } else {
    process.stdout.write(`\x1b[2J\x1b[H${finalBanner}\n`);
  }

  if (recorder) {
    recorder.frame(finalBanner, 0.4);
    recorder.pause(2.5);
    if (castPath) {
      recorder.save(castPath);
      console.log(`${ANSI.brightCyan}✔ Enregistrement Asciinema v2 sauvegardé : ${castPath} (${recorder.getDurationSeconds().toFixed(1)}s)${ANSI.reset}`);
    }
    if (htmlPath) {
      recorder.saveHtmlPlayer(htmlPath);
      console.log(`${ANSI.brightCyan}✔ Lecteur HTML autonome sauvegardé     : ${htmlPath}${ANSI.reset}`);
    }
  }

  if (result.invariantErrors.length > 0 || !result.completed) {
    console.error(`${ANSI.brightRed}Erreurs détectées :${ANSI.reset}`, result.invariantErrors);
    process.exit(1);
  }
}

async function cmdBench(gameArg: string | undefined, flags: Record<string, string | boolean>) {
  const gamesPerTitle = flags.games ? Number(flags.games) : 5;
  const vsRandom = Boolean(flags["vs-random"]);
  const targets =
    flags.all || !gameArg
      ? [...listRegisteredGames()]
      : (() => {
          const g = getRegisteredGame(gameArg);
          if (!g) {
            console.error(`Jeu inconnu : "${gameArg}"`);
            process.exit(1);
          }
          return [g];
        })();

  console.log(
    `\n${ANSI.bold}${ANSI.brightCyan}═══ BENCHMARK & VÉRIFICATION DES INVARIANTS (${gamesPerTitle} parties / jeu${vsRandom ? ", IA Tactique vs Aléatoire" : ""}) ═══${ANSI.reset}\n`,
  );
  console.log(
    `${"Jeu".padEnd(24)} ${"Terminées".padEnd(11)} ${"Invariants".padEnd(12)} ${"Manches".padEnd(9)} ${"Coups".padEnd(9)} ${"Temps".padEnd(10)} ${vsRandom ? "Victoire IA Tactique" : "Exemple Score"}`,
  );
  console.log("─".repeat(100));

  let totalFailures = 0;

  for (const g of targets) {
    let completed = 0;
    let invErrors = 0;
    let totalRounds = 0;
    let totalSteps = 0;
    let tacticalWins = 0;
    let totalMs = 0;
    let lastSummary = "";

    for (let i = 0; i < gamesPerTitle; i++) {
      const seed = 1000 + i * 37;
      const cfg = buildConfig(g, flags);
      const init = g.engine.createInitialState(cfg, seed);
      const n = init.playerNames.length;

      const agents: AIPlayer[] = Array.from({ length: n }, (_, seat) => {
        if (!vsRandom || n === 1) return g.createAI();
        // Team games: Team 0 (seats 0, 2) = Tactical AI, Team 1 (seats 1, 3) = Random AI
        if (
          g.id === "belote" ||
          g.id === "coinche" ||
          g.id === "manille" ||
          g.id === "spades" ||
          g.id === "jass" ||
          g.id === "euchre" ||
          (g.id === "briscola" && n === 4)
        ) {
          return seat % 2 === 0 ? g.createAI() : new RandomAI();
        }
        // Free-for-all / 2-player: Seat 0 = Tactical AI, others = Random AI
        return seat === 0 ? g.createAI() : new RandomAI();
      });

      const res = await runMatch(g.engine, init, agents, { checkInvariants: true });
      if (res.completed) completed++;
      if (res.invariantErrors.length > 0) {
        invErrors += res.invariantErrors.length;
        console.error(`  [ERR ${g.id} seed=${seed}]`, res.invariantErrors[0]);
      }
      totalRounds += res.rounds;
      totalSteps += res.steps;
      totalMs += res.durationMs;
      if (res.winner?.winners.includes(0)) tacticalWins++;
      lastSummary = res.winner?.reason ?? "";
    }

    if (completed !== gamesPerTitle || invErrors > 0) totalFailures++;

    const statusColor = completed === gamesPerTitle && invErrors === 0 ? ANSI.brightGreen : ANSI.brightRed;
    const winRateCol = vsRandom
      ? `${((tacticalWins / gamesPerTitle) * 100).toFixed(0)}% (${tacticalWins}/${gamesPerTitle})`
      : lastSummary.slice(0, 34);

    console.log(
      `${g.engine.name.padEnd(24)} ${statusColor}${`${completed}/${gamesPerTitle}`.padEnd(11)}${ANSI.reset} ${(invErrors === 0 ? `${ANSI.brightGreen}OK (0)${ANSI.reset}` : `${ANSI.brightRed}${invErrors} ERR${ANSI.reset}`).padEnd(21)} ${(totalRounds / gamesPerTitle).toFixed(1).padEnd(9)} ${Math.round(totalSteps / gamesPerTitle).toString().padEnd(9)} ${`${totalMs.toFixed(0)}ms`.padEnd(10)} ${winRateCol}`,
    );
  }

  console.log("");
  if (totalFailures > 0) process.exit(1);
}

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const cmd = positional[0];

  if (!cmd || cmd === "help" || flags.help) {
    printHelp();
    return;
  }
  if (cmd === "list") {
    cmdList();
    return;
  }
  if (cmd === "play") {
    await cmdPlay(positional[1] ?? "belote", flags);
    return;
  }
  if (cmd === "watch") {
    await cmdWatch(positional[1] ?? "belote", flags);
    return;
  }
  if (cmd === "bench") {
    await cmdBench(positional[1], flags);
    return;
  }

  console.error(`Commande inconnue : "${cmd}".`);
  printHelp();
  process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
