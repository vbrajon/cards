# Eryod Soft Card Engine (Bun + TypeScript CLI)

Moteur universel de jeux de cartes en TypeScript/Bun implémentant les **10 jeux du catalogue [eryodsoft.com/fr/jeux](https://www.eryodsoft.com/fr/jeux)**, avec :

- **Architecture moteur générique** (`GameEngine<TState, TAction, TConfig, TView>`) : transitions pures, RNG déterministe (`SeededRNG`), validation stricte des coups légaux (`getLegalActions`), masquage d'information parfaite (`getPlayerView` — les IA ne trichent jamais), et vérification d'invariants à chaque coup (conservation des 32/52/78/108 cartes, somme nulle au Tarot, etc.).
- **IA tactique dédiée** pour chacun des 10 jeux + IA aléatoire de référence.
- **CLI interactive, mode spectateur IA vs IA, benchmark et UI web PWA (`src/ui/`) jouable sans serveur sur [GitHub Pages](https://vbrajon.github.io/cards/)**.

## Les 10 jeux implémentés

| ID | Jeu | Joueurs | Règles clés & variantes |
|---|---|---|---|
| `belote` | **La Belote** | 4 (2×2) | Enchères 2 tours, annonces (Tierce/50/100/Carrés), Belote-Rebelote, Dix de der, Capot, Litige, SA/TA, **1000 pts** |
| `tarot` | **Le Tarot** | 3, 4 ou 5 | 78 cartes FFT, Prise/Garde/Garde Sans/Garde Contre, Appel au Roi (5j), Chien/Écart, Poignées, Petit au bout, Excuse, **1000 pts** |
| `coinche` | **La Coinche** | 4 (2×2) | Contrats 80–160, Capot, Générale, SA/TA, Coinche (×2), Surcoinche (×4), **1000 pts** |
| `manille` | **La Manille** | 4 (2×2) | Ordre 10-A-R-D-V-9-8-7 (60 pts + 8 plis), En face / Voiture, Sans Atout (×2), Manille coinchée/muette, **101 pts** |
| `damedepique` | **La Dame de Pique** | 4 | Échange cyclique 3 cartes, 2♣ entame, Cœurs brisés, Dame de Pique (13 pts), Chelem, variante Valet de Carreau (-10), **100 pts** |
| `rami` | **Le Rami** | 2–4 | 2 jeux de 54 cartes (108 cartes avec 4 Jokers), ouverture 51 pts + tierce franche, complétions, Rami Sec (×2), **300 pts** |
| `ginrami` | **Gin Rami** | 2 | 52 cartes, solveur exact de décomposition optimale du bois mort, Knock/Gin (+25)/Big Gin (+31)/Undercut (+25), Standard / Oklahoma / Straight, **100 pts** |
| `president` | **Le Président** | 3–7 | Simples/paires/brelans/carrés, 2 coupe, égalisation, Révolution, rôles Président..Trouduc + échange automatique entre manches |
| `8americain` | **Le 8 Américain** | 2–4 | 8 change couleur & annule attaque, 2 (+2 cumulable), As saute tour, Valet inverse sens, 10 rejoue, **100 pts** |
| `solitaire` | **Le Solitaire** | 1 | Klondike 7 colonnes / 4 fondations, tirage 1 ou 3 cartes, score Standard ou Vegas, donne gagnante ou aléatoire |

## Les 12 grands classiques supplémentaires (zéro complexité ajoutée au moteur)

| ID | Jeu | Joueurs | Règles clés |
|---|---|---|---|
| `spades` | **Spades (Atout Pique)** | 4 (2×2) | Pique toujours atout brisé, enchères 0 (Nil) à 13, sacs de sable (-100 / 10 bags), **500 pts** |
| `ascenseur` | **L'Ascenseur (Rikiki)** | 3–5 | Manches 1→7→1 cartes, pari exact des plis, règle du donneur interdit d'équilibrer |
| `barbu` | **Le Barbu** | 4 | 7 contrats : Sans Plis, Sans Cœurs, Sans Dames, Barbu (R♥), 2 Derniers, Salade, Atout |
| `jass` | **Le Jass (Chibre)** | 4 (2×2) | 36 cartes (6..A), Atout / Obenabe / Undenufe, Chibre au partenaire, **1000 pts** |
| `skat` | **Le Skat** | 3 | 32 cartes + 2 au Skat, 4 Valets atouts maîtres, Couleur / Grand / Null, 120 pts |
| `euchre` | **L'Euchre** | 4 (2×2) | 24 cartes (9..A), Right & Left Bower, 5 plis par donne, Euchred +2 pts, **10 pts** |
| `briscola` | **La Briscola** | 2 ou 4 | 40 cartes, 3 cartes en main, aucune obligation de fournir, 120 pts |
| `yaniv` | **Le Yaniv** | 2–4 | 54 cartes (Jokers=0), défausse simple/paire/suite, annonce Yaniv ≤ 7, Assaf +30 |
| `tamalou` | **Le Tamalou (Cabo)** | 2–4 | 4 cartes secrètes, Roi rouge = 0, mémoire + échange, annonce Tamalou |
| `pouilleux` | **Le Pouilleux (Mistigri)** | 3–5 | 51 cartes sans Valet de Trèfle, défausse auto des paires de couleur, éviter le V♠ |
| `blackjack` | **Blackjack** | 1 vs Croupier | Sabot 6 jeux, Hit/Stand/Double/Split, Blackjack 3:2, IA stratégie de base |
| `freecell` | **FreeCell** | 1 | 52 cartes visibles, 8 colonnes + 4 cellules libres + 4 fondations, IA résolveuse |

## Commandes CLI

```bash
# Lister les 10 jeux
bun run cli list

# Jouer contre les IA
bun run cli play belote --target 1000
bun run cli play tarot --players 5 --target 1000
bun run cli play ginrami --variant oklahoma

# Regarder une partie IA vs IA en direct (et enregistrer en .cast asciinema)
bun run cli watch belote --target 1000 --seed 42 --delay 60
bun run cli watch tarot --target 1000 --players 4 --seed 101 --delay 40 --cast demos/tarot.cast

# Lancer le benchmark & la preuve d'invariants sur les 10 jeux
bun run cli bench --all --games 10 --vs-random

# Lancer la suite de tests unitaires & d'intégration
bun test

# Builder le moteur navigateur (`src/ui/engine.js`) et lancer le serveur multijoueur local (`src/ui/`)
bun run web
```
